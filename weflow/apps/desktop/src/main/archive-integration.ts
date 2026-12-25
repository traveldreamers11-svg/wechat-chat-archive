import { spawn } from 'node:child_process'
import { join } from 'node:path'
import type { ChatExportJobSnapshot } from '../shared/chat-export-v2.ts'

const pending = new Set<string>()
let queue = Promise.resolve()

export function registerArchive(jobId: string) {
  if (process.env.CHAT_ARCHIVE_ROOT) pending.add(jobId)
}

export function finishArchive(snapshot: ChatExportJobSnapshot) {
  const root = process.env.CHAT_ARCHIVE_ROOT
  const python = process.env.CHAT_ARCHIVE_PYTHON
  if (!root || !python || !pending.has(snapshot.jobId)) return
  if (!['completed', 'completed_with_errors', 'failed', 'canceled'].includes(snapshot.state)) return
  pending.delete(snapshot.jobId)
  if (snapshot.format !== 'chatlab-json' || (snapshot.kind && snapshot.kind !== 'chat')) return
  for (const item of snapshot.items) {
    if (item.state !== 'completed' || !item.path?.toLowerCase().endsWith('.json')) continue
    const args = ['-X', 'utf8', join(root, 'picker.py'), item.path]
    if (item.mediaManifestPath) args.push(item.mediaManifestPath)
    queue = queue.then(() => new Promise<void>(resolve => {
      const child = spawn(python, args, { cwd: root, stdio: 'inherit', windowsHide: true })
      child.on('error', err => console.error('归档启动失败', err.message))
      child.on('close', code => {
        if (code !== 0) console.error('归档失败，可在启动菜单重试', code)
        resolve()
      })
    }))
  }
}
