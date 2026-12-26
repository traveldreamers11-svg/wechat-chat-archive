/** Parse only text explicitly provided by the user. No automatic clipboard access. */
export type TextMessage = {
  sender: string; content: string; timestamp?: string; accountName?: string
  platformMessageId?: string; voiceTranscript?: string
}
export type TextConversation = {
  meta: { name: string; type: 'group' | 'private' }
  messages: TextMessage[]
}
const stamp = /(?:^|[\s[（(【])((?:19|20)\d{2})[-年/.](\d{1,2})[-月/.](\d{1,2})日?[ T]+(上午|下午|晚上|中午|凌晨)?\s*(\d{1,2})[:：](\d{2})(?:[:：](\d{2}))?(?=$|[\s\]】)）:：])/
const speaker = /^([^:：\r\n]{1,60})[:：][ \t]*(.*)$/u
const trimName = (text: string) => text.replace(/^[\s\[【（(]+|[\s\]】)）:：]+$/gu, '').trim()
const two = (n: number) => String(n).padStart(2, '0')

function dateHeader(line: string) {
  const m = stamp.exec(line.slice(0, 152))
  if (!m) return
  const y = Number(m[1]), month = Number(m[2]), day = Number(m[3]), minute = Number(m[6]), second = Number(m[7] || 0)
  let hour = Number(m[5])
  if (m[4] && hour > 12) return
  if (m[4] && /下午|晚上|中午/.test(m[4]) && hour < 12) hour += 12
  if (m[4] && /凌晨|上午/.test(m[4]) && hour === 12) hour = 0
  const check = new Date(y, month - 1, day, hour, minute, second)
  if (check.getFullYear() !== y || check.getMonth() !== month - 1 || check.getDate() !== day ||
      check.getHours() !== hour || check.getMinutes() !== minute || check.getSeconds() !== second) return
  const timestamp = `${y}-${two(month)}-${two(day)}T${two(hour)}:${two(minute)}:${two(second)}`
  const before = trimName(line.slice(0, m.index))
  const after = line.slice(m.index + m[0].length).replace(/^[\s\]】）):：]+/u, '')
  if (before && before.length <= 64 && !/[:：]/.test(before) && !/[，。！？]/.test(before)) {
    return { sender: before, timestamp, content: after }
  }
  if (before) return
  const parts = speaker.exec(after)
  const who = trimName(parts ? parts[1] : after)
  if (who.length > 64) return
  return { sender: who || '未知', timestamp, content: parts?.[2] || '' }
}

export function parseTranscript(name: string, input: string, verbatim = false): TextConversation {
  if (typeof input !== 'string' || !input.trim()) throw Error('请先粘贴聊天文字。')
  if (input.length > 8 * 1024 * 1024) throw Error('文本过长，请分段添加。')
  if (typeof name !== 'string' || name.length > 100) throw Error('会话名称最多 100 个字符。')
  const text = input.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const messages: TextMessage[] = []
  if (verbatim) messages.push({ sender: '原文', content: text })
  else {
    let lineCount = 1
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10 && ++lineCount > 150000) throw Error('行数过多，请分段导入或合并为原文。')
    }
    const lines = text.trim().split('\n')
    const dated = lines.some(line => dateHeader(line.trim()))
    let current: TextMessage | undefined
    const body: string[] = []
    function flush() {
      const content = body.join('\n').trim()
      if (content || current) messages.push({ ...(current || { sender: '未知' }), content })
      body.length = 0
    }
    for (const raw of lines) {
      const line = raw.trim()
      let header = dated ? dateHeader(line) : undefined
      if (!dated && !/^(?:[a-z][a-z\d+.-]*:\/\/|\d{1,2}[:：]\d{2}|[a-z]:[\\/]|\d{4}[-年/.]\d{1,2}[-月/.])/i.test(line)) {
        const match = speaker.exec(line)
        if (match && !/[，。！？]/u.test(match[1])) header = { sender: match[1].trim(), timestamp: '', content: match[2] }
      }
      if (!header) { body.push(raw); continue }
      flush()
      current = header
      if (header.content) body.push(header.content)
    }
    flush()
  }
  const participants = new Set(messages.map(r => r.sender).filter(v => v !== '未知'))
  return { meta: { name: name.trim() || '微信聊天记录', type: participants.size > 2 ? 'group' : 'private' }, messages }
}
