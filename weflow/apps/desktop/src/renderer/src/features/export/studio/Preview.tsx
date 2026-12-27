import { Fragment, useLayoutEffect, useRef } from 'react'
import { ArrowLeft, Check, Eye, FileText, LockKeyhole, MessageSquareText, Plus } from 'lucide-react'
import type { Conversation, Source } from '../../../../../shared/studio'
import { EXPORT_KIND_LABELS } from '../export-center-model'

function Initial({ name }: { name: string }) {
  return <span className={'avatar tone-' + (name.codePointAt(0) || 0) % 6} aria-hidden="true">
    {Array.from(name)[0] || '?'}
  </span>
}

export function Avatar({ row }: { row: Conversation }) {
  return row.avatarUri ? <span className="avatar has-image">
    <img src={row.avatarUri} alt="" draggable={false}/>
  </span> : <Initial name={row.name}/>
}

export function ConversationLabel({ row }: { row: Conversation }) {
  return <span className="chat-text">
    <b>{row.name}</b>
    <small>{EXPORT_KIND_LABELS[row.kind]}{row.count != null && ' · ' + row.count.toLocaleString('zh-CN') + ' 条消息'}</small>
  </span>
}

function EmptyPreview({ hasItems, source }: { hasItems: boolean; source: Source }) {
  return <section className="panel preview preview-empty" aria-label="会话预览">
    <div className="panel-title"><h2>会话预览</h2></div>
    <div className="preview-placeholder">
      <div className="sample-thread" aria-hidden="true">
        <div><i/><span/></div><div><i/><span/></div><div><i/><span/></div>
      </div>
      <h3>{hasItems ? '点击会话，查看预览' : '还没有可预览的会话'}</h3>
      <p>{hasItems ? '预览不会改变勾选状态。'
        : source === 'local' ? '添加聊天记录文件后，在这里查看会话信息。' : '会话列表加载后，点击会话名称即可预览。'}</p>
    </div>
  </section>
}

type Props = {
  source: Source; row?: Conversation; hasItems: boolean; selected: boolean; readOnly: boolean
  toggle: () => void; close: () => void
}

export function Preview({ source, row, hasItems, selected, readOnly, toggle, close }: Props) {
  const thread = useRef<HTMLDivElement>(null)
  const messages = row?.previewMessages?.slice(-30) ?? []
  useLayoutEffect(() => {
    const view = thread.current
    if (view) view.scrollTop = view.scrollHeight
  }, [row?.id, row?.previewMessages])

  if (!row) return <EmptyPreview source={source} hasItems={hasItems}/>
  const dates = [row.firstDate, row.lastDate !== row.firstDate ? row.lastDate : ''].filter(Boolean).join(' 至 ')
  return <section className="panel preview" aria-label="会话预览">
    <div className="preview-head">
      <button className="key round preview-back" onClick={close} aria-label="返回会话列表"><ArrowLeft size={17}/></button>
      <Avatar row={row}/>
      <ConversationLabel row={row}/>
      {readOnly ? <span className="read-only"><LockKeyhole size={14}/>仅预览</span> :
        <button className="key compact select-preview" aria-pressed={selected} onClick={toggle}
          aria-label={selected ? '取消选择此会话' : '选择此会话'} title={selected ? '取消选择此会话' : '选择此会话'}>
          {selected ? <Check size={16}/> : <Plus size={16}/>}{selected ? '已选择' : '选择此会话'}
        </button>}
    </div>
    {messages.length > 0 ?
      <div className="preview-thread" ref={thread} tabIndex={0} role="region" aria-label="最近消息预览">
        {messages.map((message, index) => {
          const [first, clock] = message.time.split(/[T ]/)
          const date = /^\d{4}-\d\d-\d\d$/.test(first) ? first : ''
          const time = date ? clock : first
          const previous = messages[index - 1]
          const newDay = date && date !== previous?.time.split(/[T ]/)[0]
          const own = message.sender === '我'
          return <Fragment key={index}>
            {newDay && <div className="day-divider"><time>{date}</time></div>}
            <article className={'preview-message' + (own ? ' own' : '')}>
              <Initial name={message.sender}/>
              <div className="message-content">
                <div className="preview-by">
                  <strong>{message.sender}</strong>
                  <time title={message.time}>{time?.slice(0, 5)}</time>
                </div>
                <div className="preview-body">{message.body}</div>
              </div>
            </article>
          </Fragment>
        })}
      </div>
      : <div className="preview-placeholder">
        {row.filename ? <FileText size={40}/> : <MessageSquareText size={40}/>}
        <h3>{row.filename || '暂无可预览的消息'}</h3>
        <p>{source === 'local' ? '此文件只提供会话信息，未提供消息预览。' : '此会话未提供消息预览。'}</p>
      </div>}
    <div className="preview-foot">
      <span><Eye size={15}/>{messages.length ? '仅预览最近 ' + messages.length + ' 条消息' : '会话信息'}</span>
      {dates && <span title="会话时间范围">{dates}</span>}
    </div>
  </section>
}
