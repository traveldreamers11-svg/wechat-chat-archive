// Exercise the real upstream HTTP, grants, task queue and download implementation.
// The account, conversation pages and files are synthetic and kept in an isolated directory.
import { randomBytes, randomUUID } from 'node:crypto'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { IntegrationArtifacts } from '../weflow/apps/desktop/src/main/integration-artifacts.ts'
import { IntegrationHttpServer } from '../weflow/apps/desktop/src/main/integration-http.ts'
import { IntegrationService } from '../weflow/apps/desktop/src/main/integration-service.ts'
import { fail } from '../weflow/apps/desktop/src/main/integration-policy.ts'

export const rooms = [
  ['山野徒步社', 'group'], ['陈小满', 'direct'], ['春日市集筹备组', 'group'], ['周南', 'direct'],
  ['周末去哪儿', 'official'], ['剪辑交流小组', 'group'], ['木棉工作室', 'direct'], ['小林', 'direct']
].map(([displayName, kind], i) => ({ displayName, kind: i < 5 ? { direct: 1, group: 2, official: 3 }[kind] : kind, id: 'example_' + i }))

export const example = name => ({
  meta: { name, platform: 'wechat', type: 'group' },
  members: [{ platformId: 'a', groupNickname: '小满' }, { platformId: 'b', accountName: '小周' }],
  messages: [
    { sender: 'a', timestamp: 1769990400, content: '周末徒步，谁想一起走？' },
    { sender: 'b', timestamp: 1769990450, content: '我报名，带上相机。' },
    { sender: 'a', timestamp: 1769990520, content: '另外，工作室正在招聘视频剪辑师。' },
    { sender: 'a', timestamp: 1769990590, content: '刚刚收到消息，岗位已经招满。' }
  ]
})

export async function fixture(root, attachmentSet) {
  let app, token, runs = 0
  const log = { starts: [], cancels: 0, state: 'completed', pageCount: 0, partial: false }
  const backend = {
    applications: async () => app ? [app] : [],
    async create(draft) {
      app = { ...draft, id: randomUUID(), createdAt: Date.now() }
      token = 'wfi_' + randomBytes(32).toString('base64url')
      return { application: app, token }
    },
    async authenticate(value) {
      if (value !== token) fail('UNAUTHORIZED', 401)
      return app
    },
    async admit(id) {
      if (id !== 'test-account') fail('ACCOUNT_NOT_ACTIVE', 409)
      return { binding: 'test-only', check() {} }
    },
    supported() { return ['conversations.list', 'exports.start'] },
    async query(op, id, input) {
      if (op !== 'conversations.list') fail('SCOPE_DENIED', 403)
      log.pageCount++
      // The first page is entirely outside the application's authorized selection.
      return !input.cursor ? { items: [{id: 'hidden'}], nextCursor: 'p2' }
        : input.cursor === 'p2' ? { items: rooms.slice(0, 4), nextCursor: 'p3' }
          : { items: rooms.slice(4), nextCursor: '' }
    },
    async startExport(account, input, directory, check) {
      check()
      log.starts.push(input)
      for (const id of input.conversationIds) {
        const name = rooms.find(row => row.id === id).displayName
        const dir = join(directory, name)
        await mkdir(dir, { recursive: true })
        if (attachmentSet && input.format === 'chatlab-json') {
          await writeFile(join(dir, name + '.json'), JSON.stringify(attachmentSet.data))
          await writeFile(join(dir, name + '.json.media-manifest.json'), JSON.stringify({ version: 1, items: attachmentSet.items }))
          await mkdir(join(dir, 'media'), { recursive: true })
          for (const item of attachmentSet.items) {
            await copyFile(join(attachmentSet.directory, item.relative_path), join(dir, item.relative_path))
          }
        } else if (input.format === 'chatlab-json') {
          await writeFile(join(dir, name + '.json'), JSON.stringify(example(name)))
          await writeFile(join(dir, name + '.json.media-manifest.json'), '{"version":1,"items":[]}')
        } else if (input.format === 'txt') {
          await writeFile(join(dir, '聊天记录.txt'), name + '\n' + '模拟消息\n'.repeat(32000))
        } else throw Error('Unexpected format')
      }
      return 'fixture-job-' + (++runs)
    },
    async watchExport() {
      return { state: log.state, progress: {
        messages: log.starts.at(-1).conversationIds.length * (attachmentSet?.data.messages.length ?? 4), mediaSaved: attachmentSet?.items.length ?? 0,
        mediaFailed: log.state === 'completed_with_errors' ? 1 : 0 } }
    },
    async cancelExport() { log.cancels++; return true }
  }
  const service = new IntegrationService({ load: async () => null, save: async () => {} },
    backend, new IntegrationArtifacts(join(root, 'results')))
  const server = new IntegrationHttpServer(service)
  await service.create({ name: '本机测试', accountId: 'test-account',
    conversationIds: rooms.map(row => row.id), operations: backend.supported(), expiresAt: Date.now() + 3600000 })
  await server.listen(0)
  await service.configure(true, Number(new URL(server.baseUrl).port))
  return { port: Number(new URL(server.baseUrl).port), token, log, close: () => server.close() }
}
