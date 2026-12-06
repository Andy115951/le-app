import { useId, useState, type FormEvent } from 'react'
import {
  ArrowDownLeft, ArrowRight, ArrowUpRight, BookOpen, ChevronRight, Circle,
  ClipboardList, Link2, ListFilter, Plus, RotateCcw, Search, Sparkles, Target,
} from 'lucide-react'
import {
  createEntry, entryTitle, findResources, ideaReviewCooldownDays, platforms, reviewEntries, statuses,
  type Entry, type EntryType, type Idea, type IdeaReviewWeight, type Library, type Resource,
} from './model'
import { entryMeta, formatDate, idleLabel, platformNames, progressNames, statusNames, typeNames } from './presentation'

export type Mutate = (update: (previous: Library) => Library) => Promise<void>
export type OpenEntry = (id: string) => void

export const entryIcons = { idea: Sparkles, link: Link2, note: BookOpen }

function EntryIcon({ type }: { type: EntryType }) {
  const Icon = entryIcons[type]
  return <span className={'entry-icon ' + type}><Icon size={18} aria-hidden="true" /></span>
}

export function EntryRow({ entry, onOpen, weight }: { entry: Entry; onOpen: OpenEntry; weight?: IdeaReviewWeight }) {
  const description = entry.type === 'link' ? entry.reason : entry.type === 'note' && entry.book ? entry.excerpt : ''
  return (
    <button type="button" className="entry-row" onClick={() => onOpen(entry.id)}>
      <EntryIcon type={entry.type} />
      <span className="row-content">
        <strong>{entryTitle(entry)}</strong>
        {description && <span className="row-preview">{description}</span>}
        <span className="row-meta">{entryMeta(entry)} <span aria-hidden="true">·</span> {formatDate(entry.capturedAt)}</span>
        {entry.type === 'idea' && weight && <span className="row-meta review-reasons">
          <span>{progressNames[entry.progress?.stage ?? 'unstarted']} +{weight.progressPoints}</span>
          <span>{idleLabel(entry, weight.days)} +{weight.idlePoints}</span>
        </span>}
      </span>
      {weight && <span className="review-score">{weight.total} 分</span>}
      <ChevronRight size={17} className="row-arrow" aria-hidden="true" />
    </button>
  )
}

export function EmptyState({ title, children }: { title: string; children?: string }) {
  return (
    <div className="empty-state">
      <span className="empty-icon"><ClipboardList size={20} aria-hidden="true" /></span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  )
}

const captureTypes = ['idea', 'link', 'note'] as const
const prompts = { idea: '写下一句话', link: '粘贴网址', note: '粘贴一段摘录' }
const placeholders = { idea: '最近在想什么？', link: 'https://…', note: '哪段话想留到以后再看？' }

type Drafts = Record<EntryType, string>

export function CaptureForm({ mutate }: { mutate: Mutate }) {
  const [type, setType] = useState<EntryType>('idea')
  const [drafts, setDrafts] = useState<Drafts>({ idea: '', link: '', note: '' })
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState({ text: '', error: false })
  const fieldId = useId()

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setFeedback({ text: '', error: false })
    try {
      const entry = createEntry({ type, content: drafts[type] })
      await mutate((library) => ({ ...library, entries: [entry, ...library.entries] }))
      setDrafts((previous) => ({ ...previous, [type]: '' }))
      setFeedback({ text: '已保存' + typeNames[type], error: false })
    } catch (error) {
      setFeedback({ text: (error as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="capture" onSubmit={submit}>
      <div className="capture-tabs" role="group" aria-label="记录类型">
        {captureTypes.map((item) => {
          const Icon = entryIcons[item]
          return <button type="button" key={item} disabled={busy} aria-pressed={item === type}
            onClick={() => { setType(item); setFeedback({ text: '', error: false }) }}>
            <Icon size={16} aria-hidden="true" />{typeNames[item]}
          </button>
        })}
      </div>
      <label className="capture-label" htmlFor={fieldId}>{prompts[type]}</label>
      <textarea id={fieldId} rows={3} value={drafts[type]} disabled={busy}
        placeholder={placeholders[type]} inputMode={type === 'link' ? 'url' : undefined}
        aria-invalid={feedback.error || undefined} aria-describedby={feedback.text ? fieldId + '-feedback' : undefined}
        onChange={(event) => {
          setDrafts({ ...drafts, [type]: event.target.value })
          if (feedback.text) setFeedback({ text: '', error: false })
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }} />
      <div className="capture-footer">
        <div id={fieldId + '-feedback'} className={feedback.error ? 'capture-error' : 'capture-feedback'}
          role={feedback.error ? 'alert' : 'status'}>{feedback.text}</div>
        <button className="button capture-submit" disabled={busy} type="submit">
          <Plus size={18} aria-hidden="true" />{busy ? '正在保存…' : '保存' + typeNames[type]}
        </button>
      </div>
    </form>
  )
}

export function RecentView({ library, mutate, onOpen, onIdeas, onReview }: {
  library: Library; mutate: Mutate; onOpen: OpenEntry; onIdeas: () => void; onReview: () => void
}) {
  const entries = library.entries
  const focus = entries.find((entry): entry is Idea => entry.type === 'idea' && entry.status === 'focus')
  const review = reviewEntries(entries)
  const reviewCount = review.ideas.length + review.notes.length

  return (
    <div className="recent-layout">
      <div className="recent-main">
        <CaptureForm mutate={mutate} />
        <section aria-labelledby="recent-entries">
          <div className="section-heading">
            <h2 id="recent-entries">最近记录</h2>
            <span>{entries.length} 条</span>
          </div>
          <div className="panel entry-list">
            {entries.length ? entries.map((entry) => <EntryRow entry={entry} onOpen={onOpen} key={entry.id} />) :
              <EmptyState title="还没有记录">保存的想法、链接和读书笔记会出现在这里。</EmptyState>}
          </div>
        </section>
      </div>
      <aside className="recent-aside" aria-label="接下来">
        <section className="side-card focus-card">
          <span className="side-icon"><Target size={19} aria-hidden="true" /></span>
          <h2>本周重点</h2>
          {focus ? <>
            <p className="focus-title">{focus.text}</p>
            {focus.nextStep && <p className="focus-preview">{focus.nextStep}</p>}
            <button className="text-button" onClick={() => onOpen(focus.id)}>打开想法 <ArrowRight size={16} aria-hidden="true" /></button>
          </> : <>
            <p>还没选定本周要试的想法。</p>
            <button className="text-button" onClick={onIdeas}>去想法看板 <ArrowRight size={16} aria-hidden="true" /></button>
          </>}
        </section>
        <section className="side-card review-card">
          <span className="side-icon"><RotateCcw size={18} aria-hidden="true" /></span>
          <h2>回顾</h2>
          <p>{reviewCount ? '有 ' + reviewCount + ' 条想法和笔记可以回看。' : '这里会重新翻出搁置的想法和以前的读书笔记。'}</p>
          <button className="text-button" onClick={onReview}>打开回顾 <ArrowUpRight size={16} aria-hidden="true" /></button>
        </section>
      </aside>
    </div>
  )
}

export function IdeasView({ entries, onOpen }: { entries: Entry[]; onOpen: OpenEntry }) {
  const ideas = entries.filter((entry): entry is Idea => entry.type === 'idea')
  const columnIcons = { clarify: Circle, focus: Target, parked: ArrowDownLeft }

  return (
    <div className="board">
      {statuses.map((status) => {
        const list = ideas.filter((idea) => idea.status === status)
        const Icon = columnIcons[status]
        return (
          <section key={status} className={'board-column ' + status} aria-label={statusNames[status]}>
            <div className="board-heading">
              <Icon size={17} aria-hidden="true" />
              <h2>{statusNames[status]}</h2>
              <span>{list.length}</span>
            </div>
            {list.length ? list.map((idea) => (
              <button className="idea-card" key={idea.id} onClick={() => onOpen(idea.id)}>
                <strong>{idea.text}</strong>
                {idea.progress && <span>{progressNames[idea.progress.stage]}</span>}
                {idea.nextStep && <span>{idea.nextStep}</span>}
                {status === 'parked' && idea.parkingReason && <span>搁置原因 · {idea.parkingReason}</span>}
                <small>{formatDate(idea.capturedAt)}</small>
              </button>
            )) : <p className="column-empty">暂无想法</p>}
          </section>
        )
      })}
    </div>
  )
}

export function LibraryView({ entries, onOpen }: { entries: Entry[]; onOpen: OpenEntry }) {
  const [query, setQuery] = useState('')
  const [type, setType] = useState<'all' | Resource['type']>('all')
  const [source, setSource] = useState('all')
  const filterLabel = useId()
  const books = Array.from(new Set(entries.flatMap((entry) => entry.type === 'note' ? [entry.book] : []))).sort()
  const results = findResources(entries, { query, type, source })

  return (
    <section aria-label="查找资料">
      <div className="library-filters">
        <label className="search-box">
          <Search size={19} aria-hidden="true" />
          <span className="sr-only">搜索资料</span>
          <input type="search" placeholder="搜索标题、链接、书名或摘录" value={query}
            onChange={(event) => setQuery(event.target.value)} />
        </label>
        <div className="filter-selects">
          <label>
            <span id={filterLabel + '-type'}>类型</span>
            <select aria-labelledby={filterLabel + '-type'} value={type} onChange={(event) => {
              setType(event.target.value as typeof type)
              setSource('all')
            }}>
              <option value="all">全部类型</option>
              <option value="link">链接</option>
              <option value="note">读书笔记</option>
            </select>
          </label>
          <label>
            <span id={filterLabel + '-source'}>来源</span>
            <select aria-labelledby={filterLabel + '-source'} value={source} onChange={(event) => setSource(event.target.value)}>
              <option value="all">全部来源</option>
              {type !== 'note' && platforms.map((platform) => <option key={platform} value={platform}>{platformNames[platform]}</option>)}
              {type !== 'link' && books.map((book) => <option key={book} value={'book:' + book}>{book || '未注明书名'}</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="section-heading"><h2><ListFilter size={17} aria-hidden="true" />资料列表</h2><span aria-live="polite">{results.length} 条</span></div>
      <div className="panel entry-list">
        {results.length ? results.map((entry) => <EntryRow key={entry.id} onOpen={onOpen} entry={entry} />) :
          <EmptyState title={query || type !== 'all' || source !== 'all' ? '没有符合条件的资料' : '还没有资料'}>
            {query || type !== 'all' || source !== 'all' ? '可以试试其他关键词或筛选条件。' : '从「最近」保存一条链接或读书笔记。'}
          </EmptyState>}
      </div>
    </section>
  )
}

export function ReviewView({ entries, onOpen }: { entries: Entry[]; onOpen: OpenEntry }) {
  const review = reviewEntries(entries)
  return (
    <div className="review-layout">
      <section aria-labelledby="review-ideas">
        <div className="section-heading"><h2 id="review-ideas"><Sparkles size={18} aria-hidden="true" />回看想法</h2></div>
        <div className="panel entry-list">
          {review.ideas.length ? review.ideas.map(({ entry, weight }) =>
            <EntryRow key={entry.id} entry={entry} weight={weight} onOpen={onOpen} />) :
            <EmptyState title="没有待回看的想法">{
              '待厘清或先放着的想法会出现在这里。标记已回顾的想法需等 ' + ideaReviewCooldownDays + ' 天再出现。'
            }</EmptyState>}
        </div>
      </section>
      <section aria-labelledby="review-notes">
        <div className="section-heading"><h2 id="review-notes"><BookOpen size={18} aria-hidden="true" />重读笔记</h2></div>
        <div className="panel entry-list">
          {review.notes.length ? review.notes.map((entry) => <EntryRow key={entry.id} entry={entry} onOpen={onOpen} />) :
            <EmptyState title="没有待回看的笔记">从「最近」录入一段旧摘录，就能在这里重读。</EmptyState>}
        </div>
      </section>
    </div>
  )
}
