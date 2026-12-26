// Build a repeatable 276-message, 24-image fixture. No chat or account data is used.
import assert from 'node:assert/strict'
import { fixture, rooms } from './weflow-fixture.mjs'
import { WeFlow } from '../weflow/apps/desktop/src/main/studio/weflow.ts'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { LocalLibrary, workerCommand, invoke } from '../weflow/apps/desktop/src/main/studio/worker.ts'
import { ExportSession } from '../weflow/apps/desktop/src/main/studio/jobs.ts'
import { projectExportManifest } from '../weflow/apps/desktop/src/main/chat-export-manifest.ts'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const { chromium } = createRequire(join(project, '.build/node-tools/package.json'))('playwright-core')
const scratch = await mkdtemp(join(project, '.build/local-export-'))
const dir = join(scratch, '示例 会话')
await mkdir(join(dir, 'media'), { recursive: true })
const browser = await chromium.launch({ channel: process.env.STUDIO_BROWSER || 'chrome', headless: true })
const page = await browser.newPage({ viewport: { width: 640, height: 240 }, locale: 'zh-CN' })
const errors = []
const outgoing = []
page.on('pageerror', e => errors.push(e.message))
page.on('request', req => { if (/^https?:/i.test(req.url())) outgoing.push(req.url()) })
await page.route(/^https?:\/\//i, route => route.abort())
const ocr = process.argv.includes('--ocr') && process.platform === 'win32'
const source = join(dir, '周末出行.jsonl')
const worker = workerCommand(process.env.STUDIO_RESOURCES || join(project, 'weflow/apps/desktop/resources/studio'))
const lib = new LocalLibrary(worker)
const session = new ExportSession(lib, join(scratch, '导出 结果'), ocr)
try {
  console.log('Synthetic output', scratch)
  const check = await invoke(worker, {action: 'check'})
  assert.equal(check.silk, true)
  assert.equal(check.chinese, '转写')
  console.log('PASS packaged worker dependencies', check)
  const records = [{ _type: 'header', meta: { name: '周末出行 · 示例', type: 'group', platform: 'wechat' } },
    { _type: 'member', platformId: 'test-1', groupNickname: '小溪' },
    { _type: 'member', platformId: 'test-2', groupNickname: '小江' }]
  const items = []
  const specials = ['文字中有\u2028内嵌换行\u2029仍应完整', '招募视频剪辑师一名', '简历已收到', '求推荐旅行路线', '会议主题是城市徒步',
    '报名已截止', '看看这里 </script><script>window.example=1</script>', 'https://example.invalid/my-travel']
  for (let i = 1; i <= 276; i++) {
    const row = { _type: 'message', sender: 'test-' + (1 + i % 2), type: 0, platformMessageId: 'msg-' + i,
      timestamp: 1770000000 + i, content: specials[i - 1] || '第 ' + i + ' 条合成旅行记录' }
    if (i % 11 === 0 && items.length < 24) {
      const n = items.length + 1
      row.type = 1
      row.content = '[图片]'
      const path = 'media/行程 ' + n + '.png'
      await page.setContent(`<html lang="zh-CN"><body style="margin:24px;background:white;color:#10242b;font:56px/1.55 'Microsoft YaHei',system-ui">
        招聘 设计师<br>旅行工作室 ${String(n).padStart(2,'0')}</body></html>`)
      await page.screenshot({ path: join(dir, path) })
      items.push({ status: 'included', message_index_1based: i, relative_path: path, media_kind: 'image',
        original_filename: '行程 ' + n + '.png', message_id: row.platformMessageId })
    }
    records.push(row)
  }
  await writeFile(source, '\ufeff' + records.map(x => JSON.stringify(x)).join('\r\n'))
  await writeFile(source + '.media-manifest.json', JSON.stringify({ version: 1, items }))
  const list = await lib.add([source])
  assert.deepEqual(list.warnings, [])
  const [row] = list.items
  assert.equal(row.count, 276)
  assert.equal(row.manifest, '周末出行.jsonl.media-manifest.json')
  const scope = { source: 'local', ids: [row.id], format: 'html', media: ['image'],
    transcribe: false, ocr, insights: true, articles: false }
  const steps = new Set()
  const result = await session.run(scope, p => steps.add(p.phase))
  console.log('HTML result', result.count, result.files, result.issues, result.folder)
  assert.equal(result.count, 276)
  assert.equal(result.imageFiles, 24)
  assert.ok(steps.has('messages') && steps.has('insights') && steps.has('finish'))
  const media = await readdir(join(result.folder, 'media'))
  assert.equal(media.filter(f => f.endsWith('.png')).length, 24)
  const infos = JSON.parse(await readFile(join(result.folder, '信息线索.json'), 'utf8'))
  assert.ok(infos.items.some(item => item.categories.includes('招聘')))
  assert.ok(infos.items.some(item => item.categories.includes('需求')))
  assert.ok(infos.items.some(item => item.categories.includes('简历')))
  assert.ok(infos.items.some(item => item.categories.includes('其他有价值信息')))
  if (ocr) {
    const evidence = infos.items.filter(item => item.evidence.some(([key]) => key === '图片 OCR')).length
    console.log('OCR evidence', evidence, 'OCR files', media.filter(f => f.endsWith('.ocr.txt')).length)
    assert.ok(evidence > 0)
  }
  assert.equal(result.issues, 0)
  await page.goto(pathToFileURL(join(result.folder, 'index.html')).href)
  assert.equal(await page.locator('article').count(), 100)
  assert.equal(await page.evaluate(() => window.example), undefined)
  await page.locator('#more').click()
  await page.locator('#more').click()
  assert.equal(await page.locator('article').count(), 276)
  assert.equal(await page.locator('img').count(), 24)
  assert.ok(await page.evaluate(async () => {
    const images = [...document.images]
    images.forEach(i => i.loading = 'eager')
    await Promise.all(images.map(i => i.decode()))
    return images.every(i => i.naturalWidth === 640)
  }))
  await page.locator('#sender').fill('小溪')
  assert.match(await page.locator('#count').innerText(), /138 \/ 276/)
  await page.locator('#sender').fill('')
  await page.locator('#key').fill('内嵌换行')
  assert.equal(await page.locator('article').count(), 1)
  await page.locator('#key').fill('')
  const minute = await page.evaluate(() => JSON.parse(document.querySelector('#data').textContent)[0].time.slice(0, 16))
  await page.locator('#start').fill(minute)
  await page.locator('#end').fill(minute)
  assert.equal(await page.locator('article').count(), 59)
  await page.goto(pathToFileURL(join(result.folder, '信息清单.html')).href)
  await page.locator('[data-filter="简历"]').click()
  assert.equal(await page.locator('article:visible').count(), 1)
  assert.deepEqual(errors, [])
  assert.deepEqual(outgoing, [])
  console.log('PASS 276 messages, 24 decoded images, off-line viewer, filters, categories and escaping')
  const json = await session.run({ ...scope, format: 'json', insights: false, ocr: false }, () => {})
  const manifest = projectExportManifest(await readFile(join(json.folder, 'media-manifest.json'), 'utf8'))
  assert.equal(manifest.saved, 24)
  const again = await lib.add([join(json.folder, json.main)])
  assert.equal(again.items[1].count, 276)
  const replay = await session.run({ ...scope, ids: [again.items[1].id], insights: false, ocr: false }, () => {})
  assert.equal(replay.issues, 0)
  assert.equal(replay.count, 276)
  assert.equal((await readdir(join(replay.folder, 'media'))).length, 24)
  assert.equal((await readdir(session.destination)).length, 3)
  console.log('PASS JSON round trip and WeFlow manifest projection with all 24 images')
  const service = await fixture(scratch, {
    directory: dir, items, data: { meta: records[0].meta, members: records.slice(1,3), messages: records.slice(3) }
  })
  try {
    const remote = await session.connect(new WeFlow(service.port, service.token))
    assert.equal(remote.items.length, rooms.length)
    const livescope = { ...scope, ids: [remote.items[0].id], source: 'weflow', ocr: false }
    let downloaded = 0
    const live = await session.run(livescope, p => { if (p.phase === 'download') downloaded = p.current })
    assert.equal(downloaded, 26)
    assert.equal(live.count, 276)
    assert.equal(live.imageFiles, 24)
    assert.deepEqual(service.log.starts[0].conversationIds, [rooms[0].id])
    assert.deepEqual(service.log.starts[0].media, ['image'])
    assert.equal(live.issues, 0)
    assert.equal(live.partial, false)
    assert.equal((await readdir(join(live.folder,'media'))).length, 24)
    await page.goto(pathToFileURL(join(live.folder, live.main)).href)
    await page.locator('#more').click()
    await page.locator('#more').click()
    assert.equal(await page.locator('article').count(), 276)
    assert.equal(await page.locator('img').count(), 24)
    assert.ok(await page.evaluate(async () => {
      const images = [...document.images]
      images.forEach(i => i.loading = 'eager')
      await Promise.all(images.map(i => i.decode()))
      return images.every(i => i.naturalWidth === 640)
    }))
    assert.deepEqual(errors, [])
    assert.deepEqual(outgoing, [])
    console.log('PASS synthetic WeFlow session selection -> upstream integration HTTP -> 26 files -> 276 messages & 24 images')
  } finally { session.disconnect(); await service.close() }
} finally {
  await browser.close()
}
