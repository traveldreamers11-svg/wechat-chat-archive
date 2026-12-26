import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { createServer as httpServer } from 'node:http'
import { environmentFromJson } from '../weflow/apps/desktop/src/main/studio/environment.ts'
import { inspectEndpoint } from '../weflow/apps/desktop/src/main/studio/diagnostics.ts'
import { WeFlow } from '../weflow/apps/desktop/src/main/studio/weflow.ts'
import { startupSummary, readStartup, connectionReport, diagnosticText } from '../weflow/apps/desktop/src/main/studio/diagnostics.ts'
import { parseTranscript } from '../weflow/apps/desktop/src/shared/transcript.ts'
import { isManifest, LocalLibrary, workerCommand } from '../weflow/apps/desktop/src/main/studio/worker.ts'
import { iterateJsonlLines } from '../weflow/apps/desktop/src/main/studio/jsonlLineReader.ts'
import { ExportSession } from '../weflow/apps/desktop/src/main/studio/jobs.ts'

const scratch = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'studio-input-'))
  t.after(() => rm(dir, {recursive: true, force: true}))
  return dir
}
const line = (operation, outcome, extra = {}) => JSON.stringify({schema:'alpha.diagnostic.v1',
  at:'2026-02-01T01:00:00Z', operation, outcome, ...extra})

test('仅取得最近一次启动状态，排除其他日志、路径与令牌', async t => {
  const folder = await scratch(t)
  await mkdir(join(folder, 'logs'))
  const data = ['unstructured '.repeat(55000), line('startup_attempt', 'failed', { code: '222222222222222' }),
    line('startup_watch_handshake', 'timeout'), line('startup_runtime_verify', 'completed'),
    line('startup_watch_handshake','completed'), line('startup_data_host_parent', 'failed', {
      code:'531034942779526',durationMs:24.12,user:'do-not-include',token:'wfi_testonly',path:folder
    }), line('startup_engine_hello', 'cancelled', {code:'private', durationMs: 99999999}),
    line('startup_attempt','failed',{code:'871895616215737'}),line('runtime_state','completed',
      {state:{backend:{state:'unavailable'}},at:'2026-02-01T01:05:00Z'}), line('unexpected','started'),
    '{"incomplete":'].join('\n')
  await writeFile(join(folder,'logs','weflow-lite-diagnostics.jsonl'),data)
  const summary = await readStartup(folder)
  assert.deepEqual(summary, startupSummary(data))
  assert.equal(summary.state,'unavailable')
  assert.equal(summary.steps.length,4)
  assert.equal(summary.code,'871895616215737')
  assert.equal(summary.lastAt,Date.parse('2026-02-01T01:00:00Z'))
  const report = diagnosticText({...summary,reachable:false})
  assert.match(report,/startup_data_host_parent.*531034942779526.*24.12 ms/)
  assert.ok(!report.includes(folder))
  assert.doesNotMatch(report,/do-not-include|wfi_|222222222222222|private|99999999|unexpected/)
  const success = startupSummary(data + '\n' + [line('startup_attempt','started'),
    line('startup_engine_hello','completed'),line('startup_attempt','completed')].join('\n'))
  assert.equal(success.state,'ready')
  assert.equal(success.code,undefined)
  assert.equal(success.steps.length,1)
})
test('检测只探测指定本机端口，不发送凭据或其他字节', async t => {
  const folder = await scratch(t)
  let bytes = 0
  const server = createServer(s => s.on('data', buf => { bytes += buf.length }))
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve))
  const port = server.address().port
  try { assert.equal((await connectionReport(folder,port)).reachable,true) }
  finally { await new Promise(resolve => server.close(resolve)) }
  assert.equal(bytes,0)
  const absent = await connectionReport(folder,port)
  assert.equal(absent.reachable,false)
  assert.equal(absent.state,'unknown')
  for (const n of [0,80,65536,1024.5,NaN]) await assert.rejects(connectionReport(folder,n),/端口/)
})
test('中文日期、跨行和半角日期，保留空行和缺失时间', () => {
  const s = parseTranscript(' 群聊 ', '\uFEFF张三 2026/12/03 09:25:00\r\n第一句\r\n\r\n继续\r\n' +
    '2026年12月3日 下午2:09 李四：回复\r\n[2026-12-04 18:00] 小明: 再见')
  assert.equal(s.meta.name,'群聊')
  assert.equal(s.meta.type,'group')
  assert.deepEqual(s.messages.map(m => m.timestamp),['2026-12-03T09:25:00','2026-12-03T14:09:00','2026-12-04T18:00:00'])
  assert.equal(s.messages[0].content,'第一句\n\n继续')
  assert.equal(s.messages[1].sender,'李四')
  assert.equal(s.messages[2].content,'再见')
  const simple = parseTranscript('', '我：明天\nhttps://example.invalid/\n10:10 出发\n明明: 收到')
  assert.equal(simple.messages.length,2)
  assert.ok(!simple.messages[1].timestamp)
  assert.equal(simple.messages[0].content,'明天\nhttps://example.invalid/\n10:10 出发')
  const invalid = '2026-02-30 12:33 记录'
  assert.equal(parseTranscript('', invalid).messages[0].content, invalid)
  assert.equal(parseTranscript('', '  所有\r\n文字 \n',true).messages[0].content,'  所有\n文字 \n')
  for(const text of ['', ' '.repeat(100), 'X'.repeat(8388609), 'X\n'.repeat(150001)]) {
    assert.throws(() => parseTranscript('name',text))
  }
})
test('逐行流不能在正文中的 U+2028 和 U+2029 断开', async () => {
  const bytes = Buffer.from('{"content":"文字\u2028段落\u2029尾"}\r\n{"n":2}\n')
  const pieces = [...bytes].map(n => Buffer.from([n]))
  const rows = []
  for await (const s of iterateJsonlLines(pieces)) rows.push(JSON.parse(s))
  assert.equal(rows[0].content,'文字\u2028段落\u2029尾')
  assert.equal(rows.length,2)
  assert.ok(isManifest('群聊.json.media-manifest.json'))
  assert.ok(!isManifest('群聊.json'))
})
test('纯文本源在内存中解析，导出前检查原文件，不覆盖旧归档', async t => {
  const dir = await scratch(t)
  const library = new LocalLibrary(workerCommand('.'))
  const file = join(dir, '示例.txt')
  await writeFile(file,'小明：你好\n小林：再见')
  const list = await library.add([file, file, join(dir,'media-manifest.json')])
  assert.equal(list.items.length,1)
  assert.equal(list.warnings.length,1)
  assert.equal(list.items[0].missingDates,2)
  const session = new ExportSession(library,dir,false)
  const scope = {source:'local',ids:[list.items[0].id],format:'txt',media:[],ocr:false,insights:false,transcribe:false,articles:false}
  await writeFile(file,'已更改的消息数据')
  await assert.rejects(session.run(scope,()=>{}),/源文件已更新/)
  assert.equal(await readFile(file,'utf8'),'已更改的消息数据')
  assert.equal(session.job,undefined)
})
test('识别本机版本时只保留布尔值和版本数字', () => {
  const env = environmentFromJson(JSON.stringify({
    clientRunning: true, clientVersion: '4.2.1.53', coreVersion:'4.2.1.11', userName:'ignore', path:'ignore',
    engineVersions: ['1.2.1.0', '1.7.0', 'text', null, '0.0.1\nother']
  }))
  assert.deepEqual(env,{clientRunning:true,clientVersion:'4.2.1.53',coreVersion:'4.2.1.11',engineVersions:['1.2.1.0','1.7.0']})
  const reset = environmentFromJson('{}')
  assert.deepEqual(reset,{clientRunning:false,clientVersion:'',coreVersion:'',engineVersions:[]})
  assert.equal(environmentFromJson('{"windowsBuild":"26340.10280"}').windowsBuild, '26340.10280')
  assert.equal(environmentFromJson('{"windowsBuild":"26340.10280.extra"}').windowsBuild, undefined)
})
test('不接受其他本机 HTTP 服务，授权信息不会发到错误端口', async () => {
  const requests = []
  const fake = httpServer((req,res) => {
    requests.push([req.method,req.url,req.headers.authorization])
    res.writeHead(401, {'www-authenticate':'Bearer realm="different application"'})
    res.end('unexpected')
  })
  await new Promise(resolve => fake.listen(0, '127.0.0.1', resolve))
  const port = fake.address().port
  try {
    assert.equal(await inspectEndpoint(port), 'other')
    await assert.rejects(new WeFlow(port, 'should-never-send').library(), /端口/)
    assert.deepEqual(requests,[['GET','/v1/capabilities',undefined],['GET','/v1/capabilities',undefined]])
  } finally {
    await new Promise(resolve => fake.close(resolve))
  }
  assert.equal(await inspectEndpoint(port), 'closed')
})
