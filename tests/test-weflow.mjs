import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture, rooms } from './weflow-fixture.mjs'
import { WeFlow, artifactPath } from '../weflow/apps/desktop/src/main/studio/weflow.ts'
import { checkScope } from '../weflow/apps/desktop/src/shared/studio.ts'

const scope = {
  source: 'weflow', ids: [rooms[0].id, rooms[1].id], format: 'txt', media: ['image', 'voice'],
  startTimeUnixMs: 1750000000000, endTimeUnixMs: 1770000000000,
  insights: false, transcribe: true, ocr: false, articles: false
}
test('路径与选项边界', () => {
  for (const path of ['../notes', 'c:\\foo', '/root', 'm/./x', 'ab:cd.txt', 'con', 'aux.png', 'dir/name.']) {
    assert.throws(() => artifactPath('root', path))
  }
  const ids = new Set(scope.ids)
  assert.equal(checkScope(scope, ids, false), scope)
  for (const invalid of [{ids:['X']}, {format:'exe'}, {media:['x']}, {ocr:true}, {endTimeUnixMs:1}, {articles:true}]) {
    assert.throws(() => checkScope({...scope, ...invalid}, ids, false))
  }
})
test('官方集成服务器对接、权限检查、空页续读、流式下载、部分完成和取消', async t => {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'studio-test-'))
  const api = await fixture(root)
  t.after(async () => { await api.close(); await rm(root, { recursive:true, force:true }) })
  const gateway = new WeFlow(api.port, api.token)
  await assert.rejects(new WeFlow(api.port, 'invalid-test').library(), /凭据/)
  const library = await gateway.library()
  assert.equal(library.items.length, rooms.length)
  assert.deepEqual(library.items.slice(0, 5).map(row => row.kind), ['group', 'direct', 'group', 'direct', 'official'])
  assert.equal(api.log.pageCount, 3)
  assert.ok(!JSON.stringify(library).includes(api.token))
  const signal = new AbortController().signal
  const out = await gateway.export(scope, join(root, 'one'), signal, () => {})
  assert.equal(out.paths.length, 2)
  assert.equal(await readFile(out.paths[0], 'utf8').then(s => s.split('\n').length), 32002)
  assert.equal(api.log.starts[0].startTimeUnixMs, scope.startTimeUnixMs)
  assert.deepEqual(api.log.starts[0].conversationIds, scope.ids)
  assert.deepEqual(api.log.starts[0].media, scope.media)
  assert.equal(api.log.starts[0].voiceTranscripts, true)
  api.log.state = 'completed_with_errors'
  const next = await gateway.export({...scope, format:'html'}, join(root, 'two'), signal, () => {})
  assert.equal(api.log.starts[1].format, 'chatlab-json')
  assert.equal(next.partial, true)
  assert.equal(next.progress.mediaFailed, 1)
  api.log.state = 'running'
  const controller = new AbortController()
  await assert.rejects(gateway.export(scope, join(root, 'three'), controller.signal, step => {
    if (step.phase === 'export') controller.abort()
  }), /aborted/i)
  assert.equal(api.log.cancels, 1)
})
