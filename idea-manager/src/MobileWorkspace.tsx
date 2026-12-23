import { useEffect, useState } from 'react'
import { ArrowLeft, Download, LayoutGrid, LogOut, Search } from 'lucide-react'
import { entryTitle, exportBackup, findLibraryEntries, recentEntries, supportsReflections, type Entry, type Reflection } from './model'
import { type MobileWrite } from './operations'
import { parseSharedLink } from './sharedLink'
import { RichText } from './RichText'
import { EntryRow } from './Workspace'
import { type MobileState, visibleMobileLibrary } from './mobileStorage'
import { downloadBackup, Feedback, useFormAction } from './forms'
import { formatDate } from './presentation'
import { Passkeys } from './Passkeys'

export type ShareDraft = { text?: string; title?: string; url?: string }
type SaveMobile = (command: MobileWrite) => Promise<void>
type CaptureType = Extract<MobileWrite, { op: 'capture' }>['input']['type']
const labels = { memo: '随记', idea: '想法', link: '链接', note: '书摘' } as const

function captureDraft(share?: ShareDraft) {
  const text = share?.text ?? ''
  const shared = parseSharedLink(share?.url || text)
  if (shared) return { type: 'link' as const, content: shared.url, title: share?.title || shared.title || (share?.url ? text.slice(0, 160) : '') }
  return { type: 'memo' as const, content: [text, share?.url].filter(Boolean).join('\n'), title: share?.title ?? '' }
}

export function MobileWorkspace({ state, share, status, save, signOut, onShareUsed }: {
  state: MobileState; share?: ShareDraft; status: string; save: SaveMobile; signOut: () => Promise<void>; onShareUsed: () => void
}) {
  const [page, setPage] = useState<'capture' | 'library'>('capture')
  const [opened, setOpened] = useState('')
  const [type, setType] = useState<CaptureType>('memo')
  const [content, setContent] = useState('')
  const [title, setTitle] = useState('')
  const [reason, setReason] = useState('')
  const [query, setQuery] = useState('')
  const form = useFormAction()
  const session = useFormAction()
  const library = visibleMobileLibrary(state)
  const entry = library.entries.find(({ id }) => id === opened)
  const results = findLibraryEntries(recentEntries(library.entries), { query, type: 'all', source: 'all', archived: false })

  useEffect(() => {
    if (!share) return
    const draft = captureDraft(share)
    setType(draft.type)
    setTitle(draft.title)
    setContent(draft.content)
    setReason('')
    setPage('capture')
    setOpened('')
    onShareUsed()
  }, [share, onShareUsed])

  const count = state.queue.length
  const syncLabel = status || (count ? `${count} 条待同步` : state.snapshot ? '已同步' : '正在读取资料')

  return <main className="mobile-workspace">
    <header className="mobile-heading">
      <div className="mobile-brand"><img src="/icon.svg" width="38" height="38" alt="" /><h1>拾念</h1></div>
      <div className="mobile-actions">
        <a className="button secondary" href="#canvas" aria-label="打开画布"><LayoutGrid size={18} />画布</a>
        <button className="button secondary" type="button" aria-label="退出登录" disabled={session.busy}
          onClick={() => { void session.run(signOut, '') }}><LogOut size={18} /></button>
      </div>
    </header>
    <p className="mobile-sync" role="status">{syncLabel}{status && count ? ` · ${count} 条待同步` : ''}</p>
    <Feedback value={session.feedback} />
    <nav className="mobile-tabs" aria-label="拾念手机版">
      <button type="button" aria-current={page === 'capture' ? 'page' : undefined} onClick={() => { setPage('capture'); setOpened('') }}>随手记</button>
      <button type="button" aria-current={page === 'library' ? 'page' : undefined} onClick={() => { setPage('library'); setOpened('') }}>资料</button>
    </nav>
    {page === 'capture' && <form className="panel mobile-panel detail-form" onSubmit={(event) => {
      event.preventDefault()
      void form.run(async () => {
        await save({ op: 'capture', id: crypto.randomUUID(), createdAt: new Date().toISOString(), input: { type, content, title, reason } })
        setContent('')
        setTitle('')
        setReason('')
      }, '已保存在这台设备上。')
    }}>
      <label>类型<select value={type} onChange={(event) => setType(event.target.value as CaptureType)}>
        {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label>{type === 'link' ? '网址' : '正文'}<textarea rows={type === 'link' ? 2 : 7} value={content} required maxLength={100_000}
        placeholder={type === 'link' ? '粘贴微信文章、X 或其他链接' : '写一句话，或粘贴整段表格、书摘和聊天总结'}
        onChange={(event) => setContent(event.target.value)} onPaste={(event) => {
          if (content.trim() || (type !== 'memo' && type !== 'link')) return
          const draft = captureDraft({ text: event.clipboardData.getData('text/plain') })
          if (draft.type !== 'link') return
          event.preventDefault()
          setType('link')
          setContent(draft.content)
          if (!title) setTitle(draft.title)
        }} /></label>
      {type !== 'idea' && <label>{type === 'note' ? '书名（选填）' : '标题（选填）'}<input value={title} maxLength={100_000}
        onChange={(event) => setTitle(event.target.value)} /></label>}
      {type === 'link' && <label>备注（选填）<input value={reason} maxLength={100_000} onChange={(event) => setReason(event.target.value)} /></label>}
      <button className="button primary" disabled={form.busy || !content.trim()}>保存{labels[type]}</button>
      <Feedback value={form.feedback} />
    </form>}
    {page === 'library' && (entry ? <MobileEntry key={entry.id} entry={entry} save={save} close={() => setOpened('')}
      reflections={library.reflections.filter((item) => item.entryId === entry.id)} /> : <section className="mobile-library" aria-label="资料">
      <label className="search-box"><Search size={18} /><span className="sr-only">搜索资料</span>
        <input type="search" value={query} placeholder="搜索资料" onChange={(event) => setQuery(event.target.value)} />
      </label>
      {results.length ? <div className="panel entry-list">{results.map((item) => <EntryRow key={item.id} entry={item} onOpen={setOpened} />)}</div>
        : <p className="muted">{query ? '没有符合条件的资料。' : '还没有资料。'}</p>}
    </section>)}
    <footer className="mobile-footer">
      <Passkeys />
      <button type="button" className="button secondary" disabled={!state.snapshot && !count}
        onClick={() => downloadBackup(exportBackup(library), 'idea-manager-phone-backup')}>
        <Download size={16} aria-hidden="true" />导出设备备份
      </button>
    </footer>
  </main>
}

function MobileEntry({ entry, reflections, save, close }: {
  entry: Entry; reflections: Reflection[]; save: SaveMobile; close: () => void
}) {
  const [text, setText] = useState('')
  const form = useFormAction()
  const content = entry.type === 'idea' || entry.type === 'memo' ? entry.text : entry.type === 'note' ? entry.excerpt
    : entry.type === 'link' ? entry.reason : entry.type === 'clip' ? [entry.note, entry.subtitle].filter(Boolean).join('\n\n') : ''
  return <article className="panel mobile-panel mobile-reading">
    <button className="button secondary" type="button" onClick={close}><ArrowLeft size={16} />资料</button>
    <h2>{entryTitle(entry)}</h2>
    {content && <RichText text={content} />}
    {entry.type === 'note' && entry.thoughts && <RichText text={entry.thoughts} />}
    {(entry.type === 'link' || entry.type === 'tool') && <a href={entry.url} target="_blank" rel="noreferrer">打开链接</a>}
    {supportsReflections(entry) && <section className="mobile-reflections">
      <h3>后续感想</h3>
      {reflections.map((item) => <div key={item.id} className="mobile-reflection">
        <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time><RichText text={item.text} />
      </div>)}
      <form className="detail-form" onSubmit={(event) => {
        event.preventDefault()
        void form.run(async () => {
          await save({ op: 'reflection', id: crypto.randomUUID(), entryId: entry.id, createdAt: new Date().toISOString(), text })
          setText('')
        }, '感想已保存。')
      }}>
        <label>补一条感想<textarea value={text} required rows={3} maxLength={100_000} onChange={(event) => setText(event.target.value)} /></label>
        <button className="button secondary" disabled={form.busy || !text.trim()}>保存感想</button>
        <Feedback value={form.feedback} />
      </form>
    </section>}
  </article>
}
