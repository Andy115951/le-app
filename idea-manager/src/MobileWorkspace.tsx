import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Download, LayoutGrid, LogOut, Search, Settings2 } from 'lucide-react'
import {
  entryTitle, exportBackup, findLibraryEntries, isArchivableResource, platforms, referencedEntries, supportsReflections,
  type Entry, type Library, type SavedLink,
} from './model'
import { type MobileWrite } from './operations'
import { findDuplicateLink, parseSharedLink } from './sharedLink'
import { RichText } from './RichText'
import { EntryRow } from './Workspace'
import { Dialog } from './Details'
import { DuplicateLinkDialog } from './DuplicateLinkDialog'
import { CreateLinkedIdea } from './ExtendedDetails'
import { captureInput, emptyDraft, readMobileDraft, writeMobileDraft, type MobileDraft } from './mobileDraft'
import { type MobileState, visibleMobileLibrary } from './mobileStorage'
import { downloadBackup, Feedback, useFormAction } from './forms'
import { entryMeta, formatDate, platformNames } from './presentation'
import { Passkeys } from './Passkeys'

export type ShareDraft = { text?: string; title?: string; url?: string }
type SaveMobile = (command: MobileWrite) => Promise<void>
type LibraryFilter = { query: string; source: string }
const labels = { memo: '随记', idea: '想法', link: '链接', note: '书摘' } as const

function reflection(entryId: string, text: string): MobileWrite {
  return { op: 'reflection', id: crypto.randomUUID(), entryId, createdAt: new Date().toISOString(), text }
}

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
  const [duplicate, setDuplicate] = useState<SavedLink>()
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

  const [filter, setFilter] = useState<LibraryFilter>({ query: '', source: 'all' })
  const form = useFormAction()
  const session = useFormAction()
  const library = useMemo(() => visibleMobileLibrary(state), [state])
  const entry = library.entries.find(({ id }) => id === opened)

  function saveDraft(observation?: string) {
    const submitted = draft
    const command: MobileWrite = duplicate && observation ? reflection(duplicate.id, observation)
      : { op: 'capture', id: crypto.randomUUID(), createdAt: new Date().toISOString(), input }
    void form.run(async () => {
      await save(command)
      setDuplicate(undefined)
      if (draftRef.current === submitted) {
        updateDraft(emptyDraft)
        editor.current?.focus({ preventScroll: true })
      }
    }, command.op === 'reflection' ? '感想已保存。' : '已保存在这台设备上。')
  }

  useEffect(() => {
    if (!share) return
    const current = draftRef.current
    if ((!current.text && !current.title && !current.reason) || window.confirm('用这次分享替换当前草稿？')) {
      updateDraft(captureDraft(share))
      setPage('capture')
      setOpened('')
      setDuplicate(undefined)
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
    {page === 'capture' && !entry && <form className="panel mobile-panel detail-form" onSubmit={(event) => {
      event.preventDefault()
      const existing = input.type === 'link' && findDuplicateLink(library.entries, input.content)
      if (existing) {
        form.clearFeedback()
        setDuplicate(existing)
      } else saveDraft()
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
          placeholder={input.type === 'link' ? input.title : undefined}
          onChange={(event) => updateDraft({ ...draft, title: event.target.value })} /></label>
        {input.type === 'link' && <label>备注<input value={draft.reason} maxLength={100_000}
          onChange={(event) => updateDraft({ ...draft, reason: event.target.value })} /></label>}
      </details>}
      {!duplicate && <Feedback value={form.feedback} />}
    </form>}
    {duplicate && <DuplicateLinkDialog entry={duplicate} reason={draft.reason} action={form}
      onClose={() => setDuplicate(undefined)} onOpen={(id) => { setDuplicate(undefined); setOpened(id) }}
      onCopy={() => saveDraft()} onReflect={saveDraft} />}
    {entry && <MobileEntry key={entry.id} entry={entry} library={library} save={save} onOpen={setOpened}
      backLabel={page === 'capture' ? '返回随手记' : '资料'} />}
    {page === 'library' && !entry && <MobileLibrary library={library} filter={filter} onChange={setFilter} onOpen={setOpened} />}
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

export function MobileLibrary({ library, filter, onChange, onOpen }: {
  library: Library; filter: LibraryFilter; onChange: (next: LibraryFilter) => void; onOpen: (id: string) => void
}) {
  const { query, source } = filter
  const books = [...new Set(library.entries.flatMap((item) => item.type === 'note' && !item.archivedAt ? [item.book] : []))].sort()
  const results = findLibraryEntries(library, { query, type: 'all', source })
  return <section className="mobile-library" aria-label="资料">
    <label className="search-box"><Search size={18} /><span className="sr-only">搜索资料</span>
      <input type="search" value={query} placeholder="搜索资料" onChange={(event) => onChange({ ...filter, query: event.target.value })} />
    </label>
    <label className="mobile-source-filter">来源<select value={source} onChange={(event) => onChange({ ...filter, source: event.target.value })}>
      <option value="all">全部来源</option>
      {platforms.map((platform) => <option key={platform} value={platform}>{platformNames[platform]}</option>)}
      {books.map((book) => <option key={book} value={'book:' + book}>{book || '未注明书名'}</option>)}
    </select></label>
    {results.length ? <div className="panel entry-list">{results.map(({ entry, reflection }) =>
      <EntryRow key={entry.id} entry={entry} reflection={reflection} onOpen={onOpen} />)}</div>
      : <p className="muted">{query.trim() || source !== 'all' ? '没有符合条件的资料。' : '还没有资料。'}</p>}
  </section>
}

export function MobileEntry({ entry, library, save, onOpen, backLabel }: {
  entry: Entry; library: Library; save: SaveMobile; onOpen: (id: string) => void; backLabel: string
}) {
  const [text, setText] = useState('')
  const form = useFormAction()
  const reflections = library.reflections.filter((item) => item.entryId === entry.id)
  const related = referencedEntries(library, entry).filter((item) => !item.archivedAt)
  const content = entry.type === 'idea' || entry.type === 'memo' ? entry.text : entry.type === 'note' ? entry.excerpt
    : entry.type === 'link' ? entry.reason : entry.type === 'clip' ? [entry.note, entry.subtitle].filter(Boolean).join('\n\n') : ''
  return <article className="panel mobile-panel mobile-reading">
    <button className="button secondary" type="button" onClick={() => onOpen('')}><ArrowLeft size={16} />{backLabel}</button>
    <h2 className={entry.type === 'link' && !entry.title ? 'link-url-title' : undefined}>
      {entry.type === 'idea' ? '想法' : entry.type === 'memo' ? entry.title?.trim() || '随记'
        : entry.type === 'note' ? entry.book || '书摘' : entryTitle(entry)}
    </h2>
    {entry.type === 'link' && <p className="row-meta">{entryMeta(entry)}</p>}
    {content && <RichText text={content} />}
    {entry.type === 'note' && entry.thoughts && <RichText text={entry.thoughts} />}
    {(entry.type === 'link' || entry.type === 'tool') && <a href={entry.url} target="_blank" rel="noreferrer">{entry.type === 'link' ? '打开原文' : '打开链接'}</a>}
    {isArchivableResource(entry) && <CreateLinkedIdea onCreate={async (content) => {
      const id = crypto.randomUUID()
      await save({ op: 'capture', id, createdAt: new Date().toISOString(), input: { type: 'idea', content }, parentId: entry.id })
      onOpen(id)
    }} />}
    {related.length > 0 && <section>
      <h3>{entry.type === 'idea' ? '关联资料' : '关联想法'}</h3>
      {related.map((item) => <EntryRow key={item.id} entry={item} onOpen={onOpen} />)}
    </section>}
    {supportsReflections(entry) && <section className="mobile-reflections">
      <h3>后续感想</h3>
      {reflections.map((item) => <div key={item.id} className="mobile-reflection">
        <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time><RichText text={item.text} />
      </div>)}
      <form className="detail-form" onSubmit={(event) => {
        event.preventDefault()
        void form.run(async () => {
          await save(reflection(entry.id, text))
          setText('')
        }, '感想已保存。')
      }}>
        <label>补一条感想<textarea value={text} required rows={3} disabled={form.busy} maxLength={100_000} onChange={(event) => setText(event.target.value)} /></label>
        <button className="button secondary" disabled={form.busy || !text.trim()}>保存感想</button>
        <Feedback value={form.feedback} />
      </form>
    </section>}
  </article>
}
