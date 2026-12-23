import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Download, LayoutGrid, LogOut, Search, Settings2 } from 'lucide-react'
import { entryTitle, exportBackup, findLibraryEntries, platforms, supportsReflections, type Entry, type Reflection } from './model'
import { type MobileWrite } from './operations'
import { parseSharedLink } from './sharedLink'
import { RichText } from './RichText'
import { EntryRow } from './Workspace'
import { Dialog } from './Details'
import { captureInput, emptyDraft, readMobileDraft, writeMobileDraft, type MobileDraft } from './mobileDraft'
import { type MobileState, visibleMobileLibrary } from './mobileStorage'
import { downloadBackup, Feedback, useFormAction } from './forms'
import { entryMeta, formatDate, platformNames } from './presentation'
import { Passkeys } from './Passkeys'

export type ShareDraft = { text?: string; title?: string; url?: string }
type SaveMobile = (command: MobileWrite) => Promise<void>
const labels = { memo: '随记', idea: '想法', link: '链接', note: '书摘' } as const

function captureDraft(share: ShareDraft): MobileDraft {
  if (!share.url) return { ...emptyDraft, text: share.text ?? '', title: share.title ?? '' }
  const link = parseSharedLink(share.url)
  return link ? { ...emptyDraft, text: link.url, title: share.title || link.title || share.text?.slice(0, 160) || '' }
    : { ...emptyDraft, text: [share.text, share.url].filter(Boolean).join('\n'), title: share.title ?? '' }
}

export function MobileWorkspace({ state, share, status, save, signOut, onShareUsed }: {
  state: MobileState; share?: ShareDraft; status: string; save: SaveMobile; signOut: () => Promise<void>; onShareUsed: () => void
}) {
  const [page, setPage] = useState<'capture' | 'library'>('capture')
  const [opened, setOpened] = useState('')
  const [draft, setDraft] = useState(readMobileDraft)
  const draftRef = useRef(draft)
  const editor = useRef<HTMLTextAreaElement>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const input = captureInput(draft)

  function updateDraft(next: MobileDraft) {
    draftRef.current = next
    writeMobileDraft(next)
    setDraft(next)
  }

  const [query, setQuery] = useState('')
  const [source, setSource] = useState('all')
  const form = useFormAction()
  const session = useFormAction()
  const library = visibleMobileLibrary(state)
  const entry = library.entries.find(({ id }) => id === opened)
  const books = [...new Set(library.entries.flatMap((item) => item.type === 'note' && !item.archivedAt ? [item.book] : []))].sort()
  const results = findLibraryEntries(library, { query, type: 'all', source })

  useEffect(() => {
    if (!share) return
    const current = draftRef.current
    if ((!current.text && !current.title && !current.reason) || window.confirm('用这次分享替换当前草稿？')) {
      updateDraft(captureDraft(share))
      setPage('capture')
      setOpened('')
    }
    onShareUsed()
  }, [share, onShareUsed])

  const count = state.queue.length
  const syncLabel = status || (count ? `${count} 条待同步` : state.snapshot ? '已同步' : '正在读取资料')

  return <main className="mobile-workspace">
    <header className="mobile-heading">
      <div className="mobile-brand"><img src="/icon.svg" width="38" height="38" alt="" /><h1>拾念</h1></div>
      <div className="mobile-actions">
        <a className="button secondary" href="#canvas" aria-label="打开画布"><LayoutGrid size={18} />画布</a>
        <button className="button secondary" type="button" aria-label="设置" onClick={() => setSettingsOpen(true)}>
          <Settings2 size={18} aria-hidden="true" />
        </button>
      </div>
    </header>
    <p className="mobile-sync" role="status">{syncLabel}{status && count ? ` · ${count} 条待同步` : ''}</p>
    <nav className="mobile-tabs" aria-label="拾念手机版">
      <button type="button" aria-current={page === 'capture' ? 'page' : undefined} onClick={() => { setPage('capture'); setOpened('') }}>随手记</button>
      <button type="button" aria-current={page === 'library' ? 'page' : undefined} onClick={() => { setPage('library'); setOpened('') }}>资料</button>
    </nav>
    {page === 'capture' && <form className="panel mobile-panel detail-form" onSubmit={(event) => {
      event.preventDefault()
      const submitted = draft
      void form.run(async () => {
        await save({ op: 'capture', id: crypto.randomUUID(), createdAt: new Date().toISOString(), input })
        if (draftRef.current === submitted) {
          updateDraft(emptyDraft)
          editor.current?.focus({ preventScroll: true })
        }
      }, '已保存在这台设备上。')
    }}>
      <label><span className="sr-only">正文</span><textarea ref={editor} rows={6} value={draft.text} required maxLength={100_000}
        placeholder="写点什么，或粘贴链接、书摘和表格" onChange={(event) => updateDraft({ ...draft, text: event.target.value })} /></label>
      <div className="mobile-capture-actions">
        <label><span className="sr-only">类型</span><select value={draft.type} onChange={(event) => updateDraft({ ...draft, type: event.target.value as MobileDraft['type'] })}>
          <option value="auto">自动 · {labels[input.type]}</option>
          {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <button className="button primary" disabled={form.busy || !draft.text.trim()}>保存{labels[input.type]}</button>
      </div>
      {input.type !== 'idea' && <details className="mobile-capture-details">
        <summary>{input.type === 'note' ? '书名' : input.type === 'link' ? '标题和备注' : '标题'}（选填）</summary>
        <label>{input.type === 'note' ? '书名' : '标题'}<input value={draft.title} maxLength={100_000}
          onChange={(event) => updateDraft({ ...draft, title: event.target.value })} /></label>
        {input.type === 'link' && <label>备注<input value={draft.reason} maxLength={100_000}
          onChange={(event) => updateDraft({ ...draft, reason: event.target.value })} /></label>}
      </details>}
      <Feedback value={form.feedback} />
    </form>}
    {page === 'library' && (entry ? <MobileEntry key={entry.id} entry={entry} save={save} close={() => setOpened('')}
      reflections={library.reflections.filter((item) => item.entryId === entry.id)} /> : <section className="mobile-library" aria-label="资料">
      <label className="search-box"><Search size={18} /><span className="sr-only">搜索资料</span>
        <input type="search" value={query} placeholder="搜索资料" onChange={(event) => setQuery(event.target.value)} />
      </label>
      <label className="mobile-source-filter">来源<select value={source} onChange={(event) => setSource(event.target.value)}>
        <option value="all">全部来源</option>
        {platforms.map((platform) => <option key={platform} value={platform}>{platformNames[platform]}</option>)}
        {books.map((book) => <option key={book} value={'book:' + book}>{book || '未注明书名'}</option>)}
      </select></label>
      {results.length ? <div className="panel entry-list">{results.map(({ entry, reflection }) => <EntryRow key={entry.id} entry={entry} reflection={reflection} onOpen={setOpened} />)}</div>
        : <p className="muted">{query ? '没有符合条件的资料。' : '还没有资料。'}</p>}
    </section>)}
    {settingsOpen && <Dialog title="设置" onClose={() => setSettingsOpen(false)}>
      <Passkeys />
      <button type="button" className="button secondary" disabled={!state.snapshot && !count}
        onClick={() => downloadBackup(exportBackup(library), 'idea-manager-phone-backup')}>
        <Download size={16} aria-hidden="true" />导出设备备份
      </button>
      <button className="button secondary" type="button" disabled={session.busy}
        onClick={() => { void session.run(signOut, '') }}><LogOut size={16} aria-hidden="true" />退出登录</button>
      <Feedback value={session.feedback} />
    </Dialog>}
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
    <h2>{entry.type === 'idea' ? '想法' : entry.type === 'memo' ? entry.title?.trim() || '随记'
      : entry.type === 'note' ? entry.book || '书摘' : entryTitle(entry)}</h2>
    {entry.type === 'link' && <p className="row-meta">{entryMeta(entry)}</p>}
    {content && <RichText text={content} />}
    {entry.type === 'note' && entry.thoughts && <RichText text={entry.thoughts} />}
    {(entry.type === 'link' || entry.type === 'tool') && <a href={entry.url} target="_blank" rel="noreferrer">{entry.type === 'link' ? '打开原文' : '打开链接'}</a>}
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
