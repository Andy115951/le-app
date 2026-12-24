import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowUpRight, Check, ChevronDown, Download, Link2, Pencil, Plus, Upload, X } from 'lucide-react'
import {
  entryTitle, exportBackup, horizons, isArchivableResource, progressStages, referencedEntries, supportsReflections,
  statuses,
  type ArchivableResource, type Entry, type Horizon, type Idea, type IdeaFields, type IdeaStatus, type Library, type ProgressStage, type ToolLink,
} from './model'
import { entryMeta, formatDate, horizonNames, progressNames, statusNames, typeNames } from './presentation'
import { checkBackup, readBackup, readLegacyLibrary, type BackupCounts } from './storage'
import { downloadBackup, Feedback, useFormAction } from './forms'
import { ClipEditor, CreateLinkedIdea, IdeaConnections, LinkClips } from './ExtendedDetails'
import { canvasCards, nextCanvasPoint } from './canvas'
import { entryIcons, type Mutate } from './Workspace'
import { RichText } from './RichText'

export function Dialog({ title, onClose, children, sheet = false }: {
  title: string; onClose: () => void; children: ReactNode; sheet?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => {
      if (dialog.open) dialog.close()
    }
  }, [])

  return (
    <dialog ref={ref} className={sheet ? 'dialog detail-sheet' : 'dialog backup-dialog'}
      aria-labelledby={titleId} onCancel={(event) => { event.preventDefault(); onClose() }}>
      <div className="dialog-header">
        <h2 id={titleId}>{title}</h2>
        <button type="button" className="icon-button" aria-label="关闭" onClick={onClose}><X size={21} aria-hidden="true" /></button>
      </div>
      <div className="dialog-content">{children}</div>
    </dialog>
  )
}

function DetailGroup({ title, children, initiallyOpen = false }: {
  title: string; children: ReactNode; initiallyOpen?: boolean
}) {
  return <details className="detail-group" open={initiallyOpen || undefined}>
    <summary>{title}<ChevronDown size={16} aria-hidden="true" /></summary>
    <div className="detail-group-content">{children}</div>
  </details>
}

const ideaPrompts: { key: keyof IdeaFields; name: string }[] = [
  { key: 'why', name: '为什么想做？' },
  { key: 'question', name: '还有什么没想清？' },
  { key: 'parkingReason', name: '为什么先放着？' },
]

function IdeaEditor({ entry, library, mutate }: { entry: Idea; library: Library; mutate: Mutate }) {
  const [text, setText] = useState(entry.text)
  const [fields, setFields] = useState<IdeaFields>({
    why: entry.why, question: entry.question, nextStep: entry.nextStep, parkingReason: entry.parkingReason,
  })
  const [status, setStatus] = useState(entry.status)
  const [horizon, setHorizon] = useState<Horizon | ''>(entry.horizon ?? '')
  const [replacement, setReplacement] = useState<{ previousId: string; destination: '' | 'clarify' | 'parked' }>()
  const otherFocus = status === 'focus' ? library.entries.find((item) =>
    item.type === 'idea' && item.status === 'focus' && item.id !== entry.id,
  ) : undefined
  const { busy, feedback, run } = useFormAction()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      const selected = replacement?.previousId === otherFocus?.id ? replacement : undefined
      if (otherFocus && !selected?.destination) throw new Error('请选择原来的本周重点要移到哪里。')
      const change = selected?.destination ? { previousId: selected.previousId, destination: selected.destination } : undefined
      await mutate({ op: 'editIdea', id: entry.id, text, fields, status, horizon: horizon || null, replacement: change })
    }, '想法已保存。')
  }

  return (
    <form className="detail-form" onSubmit={submit}>
      <label>想法正文<textarea rows={4} required value={text} onChange={(event) => setText(event.target.value)} /></label>
      <DetailGroup title="继续整理" initiallyOpen={Boolean(entry.nextStep)}>
        <label>最小一步是什么？
          <textarea rows={2} value={fields.nextStep}
            onChange={(event) => setFields({ ...fields, nextStep: event.target.value })} />
        </label>
        <div className="idea-fields">
          {ideaPrompts.map(({ key, name }) => <label key={key}>{name}
            <textarea rows={2} value={fields[key]} onChange={(event) => setFields({ ...fields, [key]: event.target.value })} />
          </label>)}
        </div>
      </DetailGroup>
      <DetailGroup title="状态与时间范围">
        <label>当前状态
          <select value={status} onChange={(event) => {
            setStatus(event.target.value as IdeaStatus)
            setReplacement(undefined)
          }}>
            {statuses.map((item) => <option value={item} key={item} disabled={Boolean(entry.archivedAt) && item === 'focus'}>{statusNames[item]}</option>)}
          </select>
        </label>
        {otherFocus && <div className="focus-confirm">
          <p>当前重点是「{entryTitle(otherFocus)}」。</p>
          <label>原来的本周重点移到哪里？
            <select value={replacement?.previousId === otherFocus.id ? replacement.destination : ''}
              onChange={(event) => setReplacement({
                previousId: otherFocus.id, destination: event.target.value as '' | 'clarify' | 'parked',
              })}>
              <option value="">请选择</option>
              <option value="clarify">{statusNames.clarify}</option>
              <option value="parked">{statusNames.parked}</option>
            </select>
          </label>
        </div>}
        <label>时间范围
          <select value={horizon} onChange={(event) => setHorizon(event.target.value as Horizon | '')}>
            <option value="">未设置</option>
            {horizons.map((item) => <option value={item} key={item}>{horizonNames[item]}</option>)}
          </select>
        </label>
        <button className="button secondary" type="button" disabled={busy} onClick={() => {
          void run(async () => {
            await mutate({ op: 'archiveIdea', id: entry.id, archive: !entry.archivedAt })
            if (status === 'focus') setStatus('clarify')
          }, entry.archivedAt ? '想法已恢复。' : '想法已归档。')
        }}>{entry.archivedAt ? '恢复想法' : '归档想法'}</button>
      </DetailGroup>
      <div className="form-actions">
        <Feedback value={feedback} />
        <button className="button primary" type="submit" disabled={busy}>{busy ? '正在保存…' : '保存想法'}</button>
      </div>
    </form>
  )
}

function ProgressEditor({ idea, mutate }: { idea: Idea; mutate: Mutate }) {
  const [editing, setEditing] = useState(false)
  const [stage, setStage] = useState<ProgressStage>('started')
  const [note, setNote] = useState('')
  const { busy, feedback, run } = useFormAction()
  const id = useId()
  const toggleRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!editing && feedback.text && !feedback.error) toggleRef.current?.focus()
  }, [editing, feedback])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      await mutate({ op: 'progress', id: idea.id, stage, note })
      setNote('')
      setEditing(false)
    }, '已记录推进。')
  }

  return (
    <section className="progress-section" aria-labelledby={id + '-heading'}>
      <div className="progress-heading">
        <div>
          <h4 id={id + '-heading'}>实现进度 · {progressNames[idea.progress?.stage ?? 'unstarted']}</h4>
          {idea.progress && <p className="muted">上次推进 · <time dateTime={idea.progress.advancedAt}>{formatDate(idea.progress.advancedAt)}</time></p>}
        </div>
        <button ref={toggleRef} type="button" className="button secondary" disabled={busy} aria-expanded={editing}
          aria-controls={id + '-form'} onClick={() => {
            if (!editing) setStage(idea.progress?.stage ?? 'started')
            setEditing(!editing)
          }}>{editing ? '收起' : '有推进'}</button>
      </div>
      {idea.progress?.note && <p className="progress-note">{idea.progress.note}</p>}
      <div id={id + '-form'} hidden={!editing}>
        <form className="detail-form progress-form" onSubmit={submit}>
          <label htmlFor={id + '-stage'}>推进后的阶段</label>
          <select id={id + '-stage'} value={stage} disabled={busy}
            onChange={(event) => setStage(event.target.value as ProgressStage)}>
            {progressStages.map((item) => <option key={item} value={item}>{progressNames[item]}</option>)}
          </select>
          <label>这次做了什么？（选填）
            <textarea rows={2} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} />
          </label>
          <div className="form-actions">
            <button type="submit" className="button primary" disabled={busy}>{busy ? '正在保存…' : '记录推进'}</button>
          </div>
        </form>
      </div>
      <Feedback value={feedback} />
    </section>
  )
}

function ResourceEditor({ entry, mutate, onClose, onSaved, onCancel }: {
  entry: ArchivableResource | ToolLink; mutate: Mutate; onClose: () => void
  onSaved?: () => void; onCancel?: () => void
}) {
  const { busy, feedback, run } = useFormAction()
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const field = (name: string) => String(data.get(name) ?? '').trim()
    void run(async () => {
      switch (entry.type) {
        case 'link':
          await mutate({ op: 'editResource', id: entry.id, patch: { type: 'link', url: field('url'), title: field('title'), reason: field('reason') } })
          break
        case 'note':
          await mutate({ op: 'editResource', id: entry.id, patch: { type: 'note', book: field('book'),
            excerpt: field('excerpt'), originalDate: field('originalDate'), location: field('location'), thoughts: field('thoughts') } })
          break
        case 'memo':
          await mutate({ op: 'editResource', id: entry.id, patch: { type: 'memo', title: field('title'), text: field('text') } })
          break
        case 'tool':
          await mutate({ op: 'editResource', id: entry.id, patch: { type: 'tool', url: field('url') } })
          break
      }
      onSaved?.()
    }, '资料已保存。')
  }
  return (
    <form className="detail-form" onSubmit={submit}>
      {entry.type === 'link' && <>
        <label>原始网址<input name="url" type="url" required defaultValue={entry.url} autoFocus /></label>
        <label>标题<input name="title" defaultValue={entry.title} /></label>
        <label>为什么存这条链接？<textarea name="reason" rows={3} defaultValue={entry.reason} /></label>
      </>}
      {entry.type === 'note' && <>
        <label>书名<input name="book" defaultValue={entry.book} /></label>
        <label>摘录或观点<textarea name="excerpt" rows={5} required defaultValue={entry.excerpt} autoFocus /></label>
        <label>原笔记日期<input name="originalDate" type="date" min="0001-01-01" max="9999-12-31" defaultValue={entry.originalDate} /></label>
        <label>章节或页码<input name="location" defaultValue={entry.location} /></label>
        <label>自己的思考<textarea name="thoughts" rows={3} defaultValue={entry.thoughts} /></label>
      </>}
      {entry.type === 'memo' && <>
        <label>随记正文<textarea name="text" rows={8} required defaultValue={entry.text} autoFocus /></label>
        <label>标题（选填）<input name="title" defaultValue={entry.title} /></label>
      </>}
      {entry.type === 'tool' && <label>工具 URL<input name="url" type="url" required defaultValue={entry.url} /></label>}
      <div className="form-actions">
        <Feedback value={feedback} />
        {onCancel && <button type="button" className="button secondary" disabled={busy} onClick={onCancel}>取消编辑</button>}
        {entry.type === 'tool' && <button className="button secondary" type="button" disabled={busy} onClick={() => {
          if (!window.confirm('永久移除这个工具链接？')) return
          void run(async () => { await mutate({ op: 'removeResource', id: entry.id, confirm: true }); onClose() }, '已移除工具。')
        }}>移除工具</button>}
        <button className="button primary" type="submit" disabled={busy}>{busy ? '正在保存…' : '保存资料'}</button>
      </div>
    </form>
  )
}

function ReadableResource({ entry, mutate, onClose }: { entry: ArchivableResource; mutate: Mutate; onClose: () => void }) {
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState(false)
  const editButton = useRef<HTMLButtonElement>(null)
  function finishEditing() {
    setEditing(false)
    window.requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true }))
  }
  if (editing) return <ResourceEditor entry={entry} mutate={mutate} onClose={onClose}
    onSaved={() => { setSaved(true); finishEditing() }} onCancel={finishEditing} />

  const body = entry.type === 'memo' ? entry.text : entry.type === 'link' ? entry.reason : entry.excerpt
  return <section className="reading-resource" aria-label={entry.type === 'note' ? '书摘阅读' : typeNames[entry.type] + '阅读'}>
    <div className="reading-toolbar">
      {entry.type === 'memo' && <p className="muted">原写作时间 · <time dateTime={entry.writtenAt}>
        {new Date(entry.writtenAt).toLocaleString('zh-CN')}
      </time></p>}
      {entry.type === 'note' && entry.location && <p className="muted">{entry.location}</p>}
      {entry.type === 'link' && <a className="source-link" href={entry.url} title={entry.url} target="_blank" rel="noreferrer">
        <ArrowUpRight size={18} aria-hidden="true" />打开原文
      </a>}
      {saved && <Feedback value={{ error: false, text: '资料已保存。' }} />}
      <button ref={editButton} className="button secondary" type="button" onClick={() => {
        setSaved(false)
        setEditing(true)
      }}>
        <Pencil size={16} aria-hidden="true" />编辑
      </button>
    </div>
    {body && <RichText text={body} />}
    {entry.type === 'note' && entry.thoughts && <div className="reading-thoughts">
      <h3>自己的思考</h3>
      <RichText text={entry.thoughts} />
    </div>}
  </section>
}

function References({ entry, library, mutate, onOpen }: {
  entry: Entry; library: Library; mutate: Mutate; onOpen: (id: string) => void
}) {
  const [selected, setSelected] = useState('')
  const { busy, feedback, run } = useFormAction()
  const isIdea = entry.type === 'idea'
  const related = referencedEntries(library, entry)
  const relatedIds = new Set(related.map((item) => item.id))
  const available = library.entries.filter((candidate) =>
    (isIdea ? candidate.type !== 'idea' : candidate.type === 'idea') && !candidate.archivedAt && !relatedIds.has(candidate.id),
  )
  const selection = available.some((item) => item.id === selected) ? selected : ''

  function changeReference(id: string, link: boolean, reason?: string) {
    void run(async () => {
      await mutate({ op: 'reference', ideaId: isIdea ? entry.id : id,
        resourceId: isIdea ? id : entry.id, linked: link, reason })
      if (link) setSelected('')
    }, link ? '已关联。' : '已解除关联。')
  }

  return (
    <section className="detail-section">
      <h3><Link2 size={17} aria-hidden="true" />{isIdea ? '关联资料' : '关联想法'}</h3>
      {related.length > 0 && <ul className="related-list">
        {related.map((item) => {
          const reference = library.references.find(({ ideaId, resourceId }) => isIdea
            ? ideaId === entry.id && resourceId === item.id : resourceId === entry.id && ideaId === item.id)
          return <li className="reference-item" key={item.id}>
            <div className="reference-title">
              <button className="related-title" onClick={() => onOpen(item.id)}>{entryTitle(item)}</button>
              <button className="button secondary" disabled={busy} onClick={() => changeReference(item.id, false)}
                aria-label={'解除关联：' + entryTitle(item)}>解除</button>
            </div>
            <form className="reference-form" onSubmit={(event) => {
              event.preventDefault()
              changeReference(item.id, true, String(new FormData(event.currentTarget).get('reason') ?? ''))
            }}>
              <label>资料关联理由<input name="reason" defaultValue={reference?.reason} /></label>
              <button className="button secondary" disabled={busy}>保存理由</button>
            </form>
          </li>
        })}
      </ul>}
      {available.length > 0 ? <form className="reference-form" onSubmit={(event) => {
        event.preventDefault()
        if (selection) changeReference(selection, true)
      }}>
        <label>{isIdea ? '选择资料' : '选择想法'}
          <select value={selection} onChange={(event) => setSelected(event.target.value)}>
            <option value="">请选择</option>
            {available.map((item) => <option key={item.id} value={item.id}>{entryTitle(item)}</option>)}
          </select>
        </label>
        <button className="button secondary" type="submit" disabled={!selection || busy}>
          <Plus size={17} aria-hidden="true" />关联
        </button>
      </form> : <p className="muted">{related.length ? '已关联所有可用记录。' : isIdea ? '从「画布」保存资料后，可以在这里关联。' : '先记下一个想法，就可以关联这条资料。'}</p>}
      <Feedback value={feedback} />
    </section>
  )
}

function Reflections({ entry, library, mutate }: {
  entry: Idea | ArchivableResource; library: Library; mutate: Mutate
}) {
  const [text, setText] = useState('')
  const { busy, feedback, run } = useFormAction()
  const reflections = library.reflections.filter((item) => item.entryId === entry.id)

  return (
    <section className="detail-section">
      {reflections.length > 0 && <ol className="reflection-list">
        {reflections.map((item) => <li key={item.id}>
          <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time>
          <RichText text={item.text} />
        </li>)}
      </ol>}
      <form className="detail-form" onSubmit={(event) => {
        event.preventDefault()
        void run(async () => {
          await mutate({ op: 'reflection', id: entry.id, text })
          setText('')
        }, '感想已保存。')
      }}>
        <label>我现在怎么看？<textarea rows={3} value={text} disabled={busy} maxLength={100_000}
          onChange={(event) => setText(event.target.value)} /></label>
        <div className="form-actions">
          {(entry.type === 'idea' || entry.type === 'note') && <button type="button" className="button secondary" disabled={busy}
            onClick={() => { void run(async () => { await mutate({ op: 'review', id: entry.id }) }, '已标记回顾。') }}>
            <Check size={17} aria-hidden="true" />标记已回顾
          </button>}
          <button className="button primary" type="submit" disabled={busy || !text.trim()}>保存感想</button>
        </div>
        {entry.reviewedAt && <p className="muted">上次回顾 · {formatDate(entry.reviewedAt)}</p>}
        <Feedback value={feedback} />
      </form>
    </section>
  )
}

export function EntryDetails({ entry, library, mutate, onOpen, onClose, reviewing = false }: {
  entry: Entry; library: Library; mutate: Mutate; onOpen: (id: string) => void; onClose: () => void; reviewing?: boolean
}) {
  const Icon = entryIcons[entry.type]
  const canvasAction = useFormAction()
  const cards = canvasCards(library)
  const onCanvas = cards.some(({ entry: card }) => card.id === entry.id)
  const archiveResource = isArchivableResource(entry)
  return (
    <Dialog title={typeNames[entry.type]} onClose={onClose} sheet>
      <div className="record-intro">
        <span className={'entry-icon ' + entry.type}><Icon size={18} aria-hidden="true" /></span>
        <span>{entryMeta(entry)} · {formatDate(entry.capturedAt)}录入</span>
      </div>
      {entry.type !== 'idea' && (entry.type !== 'memo' || entry.title?.trim()) &&
        (entry.type !== 'note' || entry.book) &&
        <h3 className={entry.type === 'link' && !entry.title ? 'record-title link-url-title' : 'record-title'}>{entryTitle(entry)}</h3>}
      {(!entry.archivedAt || archiveResource) && <div className="canvas-detail-action">
        {!entry.archivedAt && <button type="button" className="text-button" disabled={canvasAction.busy} onClick={() => {
          const position = onCanvas ? null : nextCanvasPoint(cards.map((card) => card.position))
          void canvasAction.run(async () => { await mutate({ op: 'setCanvas', id: entry.id, position }) },
            onCanvas ? '已从画布收起' : '已放到画布')
        }}>{onCanvas ? '从画布收起' : '放到画布'}</button>}
        {archiveResource && <button type="button" className="text-button" disabled={canvasAction.busy}
          onClick={() => { void canvasAction.run(async () => {
            await mutate({ op: 'archiveResource', id: entry.id, archive: !entry.archivedAt })
          }, entry.archivedAt ? '已恢复到资料' : '已归档，可在资料里恢复') }}>
          {entry.archivedAt ? '恢复记录' : '归档记录'}
        </button>}
        <Feedback value={canvasAction.feedback} />
      </div>}
      {entry.type === 'tool' && <a className="source-link" href={entry.url} target="_blank" rel="noreferrer">
        <ArrowUpRight size={18} aria-hidden="true" />打开工具
      </a>}
      {entry.type === 'idea' ? <>
        <IdeaEditor entry={entry} library={library} mutate={mutate} />
        <DetailGroup title="推进记录"><ProgressEditor idea={entry} mutate={mutate} /></DetailGroup>
      </> : entry.type === 'clip' ? <ClipEditor linkId={entry.linkId} clip={entry} mutate={mutate} onRemoved={onClose} /> :
        archiveResource ? <ReadableResource entry={entry} mutate={mutate} onClose={onClose} /> :
        <ResourceEditor entry={entry} mutate={mutate} onClose={onClose} />}
      {archiveResource && <CreateLinkedIdea onCreate={async (content) => {
        const { id } = await mutate({ op: 'capture', parentId: entry.id, input: { type: 'idea', content } })
        if (id) onOpen(id)
      }} />}
      {supportsReflections(entry) && <DetailGroup title={entry.type === 'memo' || entry.type === 'link' ? '后续感想' : '回顾感想'}
        initiallyOpen={reviewing || (entry.type === 'link' && library.reflections.some((item) => item.entryId === entry.id))}>
        <Reflections entry={entry} library={library} mutate={mutate} />
      </DetailGroup>}
      {entry.type === 'link' && <DetailGroup title="视频片段">
        <LinkClips link={entry} library={library} mutate={mutate} onOpen={onOpen} />
      </DetailGroup>}
      {entry.type === 'clip' && <button type="button" className="text-button" onClick={() => onOpen(entry.linkId)}>打开原视频链接</button>}
      <DetailGroup title="关联">
        {entry.type === 'idea' && <IdeaConnections entry={entry} library={library} mutate={mutate} onOpen={onOpen} />}
        <References entry={entry} library={library} mutate={mutate} onOpen={onOpen} />
      </DetailGroup>
    </Dialog>
  )
}

export function BackupDialog({ onClose, onRestore }: { onClose: () => void; onRestore: (text: string) => Promise<void> }) {
  const [file, setFile] = useState<File>()
  const fileRef = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState<{ text: string; counts: BackupCounts }>()
  const { busy, feedback, run } = useFormAction()

  function download() {
    void run(async () => {
      const { text } = await readBackup()
      downloadBackup(text, 'idea-manager-backup')
    }, '备份已导出。')
  }


  return (
    <Dialog title="备份与恢复" onClose={onClose}>
      <section className="backup-section">
        <h3>导出备份</h3>
        <p>下载包含条目、分组、关联和回顾感想的 JSON 文件。</p>
        <button type="button" className="button secondary" disabled={busy} onClick={download}>
          <Download size={17} aria-hidden="true" />导出 JSON
        </button>
        <button type="button" className="button secondary" disabled={busy} onClick={() => {
          void run(async () => {
            const legacy = await readLegacyLibrary()
            if (!legacy.entries.length) throw new Error('当前浏览器没有旧版记录。')
            downloadBackup(exportBackup(legacy), 'idea-manager-backup-legacy')
          }, '旧版备份已导出。')
        }}>导出旧浏览器数据</button>
      </section>
      <section className="backup-section">
        <h3>从备份恢复</h3>
        <p>在空资料库中选择拾念导出的备份文件。</p>
        <form className="detail-form" onSubmit={(event) => {
          event.preventDefault()
          if (!file) return
          void run(async () => {
            const text = await file.text()
            setPreview({ text, counts: await checkBackup(text) })
          }, '已校验备份。')
        }}>
          <label>备份文件<input type="file" ref={fileRef} accept=".json,application/json" required
            onChange={(event) => { setPreview(undefined); setFile(event.target.files?.[0]) }} /></label>
          <button type="submit" className="button primary" disabled={!file || busy}>
            <Upload size={17} aria-hidden="true" />检查备份
          </button>
        </form>
        {preview && <div className="focus-confirm backup-preview">
          <p>条目 {preview.counts.entries} · 分组 {preview.counts.canvasGroups} ·
            关联 {preview.counts.references + preview.counts.ideaRelations + preview.counts.resourceRelations} · 感想 {preview.counts.reflections}</p>
          <button type="button" className="button primary" disabled={busy} onClick={() => {
            void run(async () => {
              await onRestore(preview.text)
              setPreview(undefined)
              setFile(undefined)
              if (fileRef.current) fileRef.current.value = ''
            }, '备份已恢复。')
          }}>确认恢复到空资料库</button>
        </div>}
      </section>
      <Feedback value={feedback} />
    </Dialog>
  )
}
