import { useId, useState } from 'react'
import {
  BookOpen, ChevronRight,
  ClipboardList, Film, Link2, ListFilter, NotebookPen, Search, Sparkles, Wrench,
} from 'lucide-react'
import {
  entryTitle, findLibraryEntries, ideaReviewCooldownDays, platforms, reviewEntries,
  type Entry, type EntryType, type IdeaReviewWeight, type Library,
} from './model'
import { canvasCards, nextCanvasPoint } from './canvas'
import type { Command } from './operations'
import { Feedback, useFormAction } from './forms'
import { markdownPreview } from './markdown'
import { entryMeta, formatDate, idleLabel, platformNames, progressNames } from './presentation'

export type Mutate = (command: Command) => Promise<{ id?: string }>
export type OpenEntry = (id: string) => void

export const entryIcons = { idea: Sparkles, link: Link2, note: BookOpen, memo: NotebookPen, tool: Wrench, clip: Film }

function EntryIcon({ type }: { type: EntryType }) {
  const Icon = entryIcons[type]
  return <span className={'entry-icon ' + type}><Icon size={18} aria-hidden="true" /></span>
}

export function EntryRow({ entry, onOpen, weight, reflection, action, disabled }: {
  entry: Entry; onOpen: OpenEntry; weight?: IdeaReviewWeight; reflection?: string; action?: string; disabled?: boolean
}) {
  const title = entryTitle(entry)
  const description = entry.type === 'link' ? entry.reason : entry.type === 'clip' ? entry.subtitle
    : (entry.type === 'memo' && entry.title?.trim()) ? markdownPreview(entry.text, true)
    : (entry.type === 'note' && entry.book) ? markdownPreview(entry.excerpt, true) : ''
  return (
    <button type="button" className="entry-row" disabled={disabled} onClick={() => onOpen(entry.id)}>
      <EntryIcon type={entry.type} />
      <span className="row-content">
        <strong>{title}</strong>
        {reflection ? <span className="row-preview">感想 · {reflection}</span>
          : description && description !== title && <span className="row-preview">{description}</span>}
        <span className="row-meta">{entryMeta(entry)} <span aria-hidden="true">·</span> {formatDate(entry.capturedAt)}</span>
        {entry.type === 'idea' && weight && <span className="row-meta review-reasons">
          <span>{progressNames[entry.progress?.stage ?? 'unstarted']} +{weight.progressPoints}</span>
          <span>{idleLabel(entry, weight.days)} +{weight.idlePoints}</span>
        </span>}
      </span>
      {weight && <span className="review-score">{weight.total} 分</span>}
      {action ? <span className="row-meta">{action}</span> : <ChevronRight size={17} className="row-arrow" aria-hidden="true" />}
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

export function LibraryView({ library, onOpen, mutate }: { library: Library; onOpen: OpenEntry; mutate: Mutate }) {
  const { entries } = library
  const [query, setQuery] = useState('')
  const [type, setType] = useState<'all' | EntryType>('all')
  const [archived, setArchived] = useState(false)
  const [source, setSource] = useState('all')
  const filterLabel = useId()
  const [toolUrl, setToolUrl] = useState('')
  const [toolError, setToolError] = useState('')
  const [toolBusy, setToolBusy] = useState(false)
  const books = Array.from(new Set(entries.flatMap((entry) => entry.type === 'note' ? [entry.book] : []))).sort()
  const results = findLibraryEntries(library, { query, type, source, archived })

  return (
    <section aria-label="查找资料">
      <div className="library-filters">
        <label className="search-box">
          <Search size={19} aria-hidden="true" />
          <span className="sr-only">搜索资料</span>
          <input type="search" placeholder="搜索想法、随记、链接、书名或摘录" value={query}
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
              <option value="idea">想法</option>
              <option value="link">链接</option>
              <option value="note">读书笔记</option>
              <option value="memo">随记</option>
              <optgroup label="其他资料">
                <option value="tool">工具箱</option>
                <option value="clip">视频片段</option>
              </optgroup>
            </select>
          </label>
          <label>
            <span id={filterLabel + '-source'}>来源</span>
            <select aria-labelledby={filterLabel + '-source'} value={source} onChange={(event) => setSource(event.target.value)}>
              <option value="all">全部来源</option>
              {(type === 'all' || type === 'link') && platforms.map((platform) => <option key={platform} value={platform}>{platformNames[platform]}</option>)}
              {(type === 'all' || type === 'note') && books.map((book) => <option key={book} value={'book:' + book}>{book || '未注明书名'}</option>)}
            </select>
          </label>
        </div>
      </div>
      <button type="button" className="button secondary archive-filter" aria-pressed={archived} onClick={() => {
        setArchived(!archived)
        setType('all')
        setSource('all')
      }}>{archived ? '返回当前资料' : '查看已归档'}</button>
      {type === 'tool' && !archived && <form className="tool-capture" onSubmit={async (event) => {
        event.preventDefault()
        setToolBusy(true)
        setToolError('')
        try {
          await mutate({ op: 'capture', input: { type: 'tool', content: toolUrl } })
          setToolUrl('')
        } catch (error) {
          setToolError((error as Error).message)
        } finally { setToolBusy(false) }
      }}>
        <label>工具 URL<input type="url" required value={toolUrl} disabled={toolBusy}
          onChange={(event) => setToolUrl(event.target.value)} /></label>
        <button type="submit" className="button primary" disabled={toolBusy}>保存工具</button>
        {toolError && <p role="alert" className="form-error">{toolError}</p>}
      </form>}
      <div className="section-heading"><h2><ListFilter size={17} aria-hidden="true" />资料列表</h2><span aria-live="polite">{results.length} 条</span></div>
      <div className="panel entry-list">
        {results.length ? results.map(({ entry, reflection }) => <EntryRow key={entry.id} onOpen={onOpen} entry={entry} reflection={reflection} />) :
          <EmptyState title={query || type !== 'all' || source !== 'all' ? '没有符合条件的资料' : '还没有资料'}>
            {type === 'tool' && !archived && !query ? '把常用工具的网址存到这里。' :
              query || type !== 'all' || source !== 'all' ? '可以试试其他关键词或筛选条件。' :
                archived ? '归档的记录会出现在这里。' : '可以从画布记一条链接或读书笔记。'}
          </EmptyState>}
      </div>
    </section>
  )
}

export function ReviewView({ library, onOpen, mutate }: { library: Library; onOpen: OpenEntry; mutate: Mutate }) {
  const review = reviewEntries(library.entries)
  const placement = useFormAction()
  const cards = canvasCards(library)
  const visible = new Set(cards.map(({ entry }) => entry.id))

  function renderCandidate(entry: Entry, weight?: IdeaReviewWeight) {
    return <div key={entry.id} className="review-candidate">
      <EntryRow entry={entry} weight={weight} onOpen={onOpen} />
      {!visible.has(entry.id) && <button type="button" className="text-button" disabled={placement.busy}
        aria-label={'放到画布 · ' + entryTitle(entry)} onClick={() => {
          const position = nextCanvasPoint(cards.map((card) => card.position))
          void placement.run(async () => { await mutate({ op: 'setCanvas', id: entry.id, position }) }, '已放到画布')
        }}>放到画布</button>}
    </div>
  }
  return (
    <><div className="review-layout">
      <section aria-labelledby="review-ideas">
        <div className="section-heading"><h2 id="review-ideas"><Sparkles size={18} aria-hidden="true" />回看想法</h2></div>
        <div className="panel entry-list">
          {review.ideas.length ? review.ideas.map(({ entry, weight }) => renderCandidate(entry, weight)) :
            <EmptyState title="没有待回看的想法">{
              '待厘清或先放着的想法会出现在这里。标记已回顾的想法需等 ' + ideaReviewCooldownDays + ' 天再出现。'
            }</EmptyState>}
        </div>
      </section>
      <section aria-labelledby="review-notes">
        <div className="section-heading"><h2 id="review-notes"><BookOpen size={18} aria-hidden="true" />重读笔记</h2></div>
        <div className="panel entry-list">
          {review.notes.length ? review.notes.map((entry) => renderCandidate(entry)) :
            <EmptyState title="没有待回看的笔记">在画布保存的读书笔记可以在这里重读。</EmptyState>}
        </div>
      </section>
    </div><Feedback value={placement.feedback} /></>
  )
}
