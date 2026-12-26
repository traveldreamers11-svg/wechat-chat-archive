/** Shared between the new export window, sandboxed preload and main process. */
import { CHAT_EXPORT_OFFERED_FORMATS } from './chat-export-formats.ts'
import { CHAT_EXPORT_MEDIA_KINDS, type ChatExportMediaKind } from './chat-export-v2.ts'
import { validateExportRange } from './export-range.ts'
import type { ExportSessionRow } from '../renderer/src/features/export/export-center-model.ts'

export type Source = 'native' | 'local'
export type Format = typeof CHAT_EXPORT_OFFERED_FORMATS[number]['id'] | 'csv' | 'native-html'
export const LOCAL_FORMATS: readonly Format[] = ['html', 'xlsx', 'txt', 'json', 'csv', 'markdown']
export const MORE_FORMATS = [
  { id: 'csv', name: 'CSV 表格' }, { id: 'markdown', name: 'Markdown' }
] as const
export const DEFAULT_PORT = 17870
export type PreviewMessage = { sender: string; time: string; body: string; type: string }
export type AccountInfo = { id: string; label: string; itemCount: number; lastReadAt: number; status: 'unlocked' | 'offline' | 'cached' }
export type Conversation = ExportSessionRow & {
  textOnly?: boolean
  missingDates?: number
  count?: number
  filename?: string
  manifest?: string
  firstDate?: string
  lastDate?: string
  previewMessages?: PreviewMessage[]
  accountId?: string
  accountLabel?: string
}
export type Scope = {
  source: Source
  ids: string[]
  format: Format
  media: ChatExportMediaKind[]
  startTimeUnixMs?: number
  endTimeUnixMs?: number
  transcribe: boolean
  insights: boolean
  ocr: boolean
  articles: boolean
  /** Native direct mode: upsert into a persistent warehouse and rewrite the same readable file. */
  incremental?: boolean
}
export type JobProgress = {
  phase: 'request' | 'queue' | 'export' | 'download' | 'messages' | 'voice' | 'writing' | 'insights' | 'finish'
  detail?: string
  count?: number
  media?: number
  current?: number
  total?: number
  fraction?: number
}
export type Receipt = {
  id: string
  folder: string
  main?: string
  count: number
  sessions: number
  files: number
  imageFiles?: number
  issues: number
  partial: boolean
  format: Format
  time: number
  warnings: string[]
  incremental?: boolean
  added?: number
  updated?: number
  unchanged?: number
  archiveDb?: string
}
export type Info = {
  platform: string
  destination: string
  canLaunch: boolean
  ocr: boolean
  connected: boolean
  formats: string[]
  version: string
}
export type HealthStep = {
  label: string
  operation: string
  durationMs?: number
  outcome: 'started' | 'completed' | 'failed' | 'timeout' | 'cancelled'
  code?: string
}
export type ClientEnvironment = {
  windowsBuild?: string
  clientRunning: boolean
  clientVersion: string
  coreVersion: string
  engineVersions: string[]
}
export type PackageCheck = {
  total: number; checked: number; missing: number; different: number; restored?: boolean; backedUp?: boolean
}
export type ConnectionReport = {
  environment?: ClientEnvironment
  files?: PackageCheck
  endpoint?: 'weflow' | 'other' | 'closed'
  state: 'unknown' | 'ready' | 'starting' | 'unavailable'
  lastAt: number
  steps: HealthStep[]
  reachable: boolean
  code?: string
}
export type Library = {
  items: Conversation[]
  warnings: string[]
  accounts?: AccountInfo[]
  formats?: string[]
  port?: number
}
export type StudioBridge = {
  info(): Promise<Info>
  theme(dark: boolean): void
  nativeLibrary(): Promise<Library>
  nativeCached(): Promise<Library>
  importFiles(files?: File[]): Promise<Library>
  manifest(id: string, clear: boolean): Promise<Library>
  remove(ids: string[]): Promise<Library>
  chooseDirectory(): Promise<string>
  export(scope: Scope): Promise<Receipt>
  cancel(): Promise<void>
  reveal(id: string, target: 'folder' | 'file'): Promise<void>
  onProgress(listener: (progress: JobProgress) => void): () => void
}

export function checkScope(input: Scope, allowed: ReadonlySet<string>, supportsOcr: boolean): Scope {
  if (!input || !['native', 'local'].includes(input.source) || !Array.isArray(input.ids) ||
      !input.ids.length || new Set(input.ids).size !== input.ids.length || !input.ids.every(id => allowed.has(id))) {
    throw Error('请重新选择有效的会话。')
  }
  const formats = LOCAL_FORMATS
  if (!formats.includes(input.format)) throw Error('当前来源不支持所选格式。')
  if (!Array.isArray(input.media) || input.media.some(m => !CHAT_EXPORT_MEDIA_KINDS.includes(m)) ||
      new Set(input.media).size !== input.media.length) throw Error('附件类型选择无效。')
  const { transcribe, insights, ocr, articles, startTimeUnixMs: from, endTimeUnixMs: to } = input
  if (![transcribe, insights, ocr, articles].every(v => typeof v === 'boolean') ||
      (input.incremental !== undefined && typeof input.incremental !== 'boolean') ||
      (transcribe && !input.media.includes('voice')) || (insights && input.format !== 'html') ||
      (articles && !insights) || (ocr && (!insights || !supportsOcr || !input.media.includes('image')))) {
    throw Error('请检查附加处理设置。')
  }
  if ([from, to].some(v => v !== undefined && (!Number.isSafeInteger(v) || v < 1 || v > 8640000000000000))) {
    throw Error('请选择有效的日期。')
  }
  try {
    validateExportRange({ startTimeUnixMs: from?.toString(), endTimeUnixMs: to?.toString() })
  } catch { throw Error('结束日期不能早于开始日期。') }
  return input
}

/** The local searchable viewer needs structured messages instead of a pre-rendered document. */
export function gatewayFormat(format: Format) {
  if (format === 'html' || format === 'csv') return 'chatlab-json'
  return format === 'native-html' ? 'html' : format
}
