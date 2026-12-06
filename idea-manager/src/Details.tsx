import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowUpRight, Check, Download, Link2, Plus, Upload, X } from 'lucide-react'
import {
  appendReflection, editIdea, entryTitle, exportBackup, isNoteDate, markReviewed, progressStages, recordProgress,
  setReference, statuses, updateEntry,
  type Entry, type Idea, type IdeaFields, type IdeaStatus, type Library, type ProgressStage, type Resource,
} from './model'
import { entryMeta, formatDate, progressNames, statusNames, typeNames } from './presentation'
import { readLibrary } from './storage'
import { entryIcons, type Mutate } from './Workspace'

export function Dialog({ title, onClose, children, sheet = false }: {
  title: string; onClose: () => void; children: ReactNode; sheet?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useEffect(() => {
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

function Feedback({ value }: { value: { error: boolean; text: string } }) {
  return value.text && <p className={value.error ? 'form-error' : 'form-success'}
    role={value.error ? 'alert' : 'status'}>{value.text}</p>
}

function useFormAction() {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState({ text: '', error: false })

  async function run(action: () => Promise<void>, success: string) {
    if (busy) return
    setBusy(true)
    setFeedback({ text: '', error: false })
    try {
      await action()
      setFeedback({ text: success, error: false })
    } catch (error) {
      setFeedback({ text: (error as Error).message, error: true })
    } finally {
      setBusy(false)
    }
  }

  return { busy, feedback, run }
}

const ideaPrompts: { key: keyof IdeaFields; name: string }[] = [
  { key: 'why', name: '为什么想做？' },
  { key: 'question', name: '还有什么没想清？' },
  { key: 'nextStep', name: '最小一步是什么？' },
  { key: 'parkingReason', name: '为什么先放着？' },
]

function IdeaEditor({ entry, library, mutate }: { entry: Idea; library: Library; mutate: Mutate }) {
  const [fields, setFields] = useState<IdeaFields>({
    why: entry.why, question: entry.question, nextStep: entry.nextStep, parkingReason: entry.parkingReason,
  })
  const [status, setStatus] = useState(entry.status)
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
      await mutate((previous) => editIdea(previous, entry.id, fields, status, change))
    }, '想法已保存。')
  }

  return (
    <form className="detail-form" onSubmit={submit}>
      <label>当前状态
        <select value={status} onChange={(event) => {
          setStatus(event.target.value as IdeaStatus)
          setReplacement(undefined)
        }}>
          {statuses.map((item) => <option value={item} key={item}>{statusNames[item]}</option>)}
        </select>
      </label>
      {otherFocus && <div className="focus-confirm">
        <p>当前重点是「{entryTitle(otherFocus)}」。</p>
        <label>原来的本周重点移到哪里？
          <select required value={replacement?.previousId === otherFocus.id ? replacement.destination : ''}
            onChange={(event) => setReplacement({
              previousId: otherFocus.id, destination: event.target.value as '' | 'clarify' | 'parked',
            })}>
            <option value="">请选择</option>
            <option value="clarify">{statusNames.clarify}</option>
            <option value="parked">{statusNames.parked}</option>
          </select>
        </label>
      </div>}
      <div className="idea-fields">
        {ideaPrompts.map(({ key, name }) => <label key={key}>{name}
          <textarea rows={2} value={fields[key]} onChange={(event) => setFields({ ...fields, [key]: event.target.value })} />
        </label>)}
      </div>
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
      await mutate((previous) => recordProgress(previous, idea.id, stage, note))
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

function ResourceEditor({ entry, mutate }: { entry: Resource; mutate: Mutate }) {
  const [title, setTitle] = useState(entry.type === 'link' ? entry.title : entry.book)
  const [reason, setReason] = useState(entry.type === 'link' ? entry.reason : '')
  const [originalDate, setOriginalDate] = useState(entry.type === 'note' ? entry.originalDate : '')
  const { busy, feedback, run } = useFormAction()

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run(async () => {
      if (entry.type === 'note' && !isNoteDate(originalDate)) throw new Error('请输入有效的原笔记日期。')
      await mutate((library) => {
        const current = library.entries.find((item) => item.id === entry.id)
        if (!current || current.type === 'idea') throw new Error('找不到这条资料。')
        const updatedAt = new Date().toISOString()
        return current.type === 'link'
          ? updateEntry(library, { ...current, title: title.trim(), reason: reason.trim(), updatedAt })
          : updateEntry(library, { ...current, book: title.trim(), originalDate, updatedAt })
      })
    }, '资料已保存。')
  }

  return (
    <form className="detail-form" onSubmit={submit}>
      <label>{entry.type === 'link' ? '标题' : '书名'}
        <input value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      {entry.type === 'link'
        ? <label>为什么存这条链接？<textarea value={reason} rows={3} onChange={(event) => setReason(event.target.value)} /></label>
        : <label>原笔记日期<input type="date" min="0001-01-01" max="9999-12-31" value={originalDate}
          onChange={(event) => setOriginalDate(event.target.value)} /></label>}
      <div className="form-actions">
        <Feedback value={feedback} />
        <button className="button primary" type="submit" disabled={busy}>{busy ? '正在保存…' : '保存资料'}</button>
      </div>
    </form>
  )
}

function References({ entry, library, mutate, onOpen }: {
  entry: Entry; library: Library; mutate: Mutate; onOpen: (id: string) => void
}) {
  const [selected, setSelected] = useState('')
  const { busy, feedback, run } = useFormAction()
  const isIdea = entry.type === 'idea'
  const relatedIds = new Set(library.references
    .filter((reference) => isIdea ? reference.ideaId === entry.id : reference.resourceId === entry.id)
    .map((reference) => isIdea ? reference.resourceId : reference.ideaId))
  const related = library.entries.filter((candidate) => relatedIds.has(candidate.id))
  const available = library.entries.filter((candidate) =>
    (isIdea ? candidate.type !== 'idea' : candidate.type === 'idea') && !relatedIds.has(candidate.id),
  )
  const selection = available.some((item) => item.id === selected) ? selected : ''

  function changeReference(id: string, link: boolean) {
    void run(async () => {
      await mutate((previous) => isIdea
        ? setReference(previous, entry.id, id, link)
        : setReference(previous, id, entry.id, link))
      if (link) setSelected('')
    }, link ? '已关联。' : '已解除关联。')
  }

  return (
    <section className="detail-section">
      <h3><Link2 size={17} aria-hidden="true" />{isIdea ? '关联资料' : '关联想法'}</h3>
      {related.length > 0 && <ul className="related-list">
        {related.map((item) => <li key={item.id}>
          <button className="related-title" onClick={() => onOpen(item.id)}>{entryTitle(item)}</button>
          <button className="button secondary" disabled={busy} onClick={() => changeReference(item.id, false)}
            aria-label={'解除关联：' + entryTitle(item)}>解除</button>
        </li>)}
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
      </form> : <p className="muted">{related.length ? '已关联所有可用记录。' : isIdea ? '从「最近」保存资料后，可以在这里关联。' : '先记下一个想法，就可以关联这条资料。'}</p>}
      <Feedback value={feedback} />
    </section>
  )
}

function Reflections({ entry, library, mutate }: {
  entry: Exclude<Entry, { type: 'link' }>; library: Library; mutate: Mutate
}) {
  const [text, setText] = useState('')
  const { busy, feedback, run } = useFormAction()
  const reflections = library.reflections.filter((item) => item.entryId === entry.id)

  return (
    <section className="detail-section">
      <h3>回顾感想</h3>
      {reflections.length > 0 && <ol className="reflection-list">
        {reflections.map((item) => <li key={item.id}>
          <time dateTime={item.createdAt}>{formatDate(item.createdAt)}</time>
          <p>{item.text}</p>
        </li>)}
      </ol>}
      <form className="detail-form" onSubmit={(event) => {
        event.preventDefault()
        void run(async () => {
          await mutate((previous) => appendReflection(previous, entry.id, text))
          setText('')
        }, '感想已保存。')
      }}>
        <label>我现在怎么看？<textarea rows={3} value={text} disabled={busy}
          onChange={(event) => setText(event.target.value)} /></label>
        <div className="form-actions">
          <button type="button" className="button secondary" disabled={busy}
            onClick={() => { void run(() => mutate((previous) => markReviewed(previous, entry.id)), '已标记回顾。') }}>
            <Check size={17} aria-hidden="true" />标记已回顾
          </button>
          <button className="button primary" type="submit" disabled={busy}>保存感想</button>
        </div>
        {entry.reviewedAt && <p className="muted">上次回顾 · {formatDate(entry.reviewedAt)}</p>}
        <Feedback value={feedback} />
      </form>
    </section>
  )
}

export function EntryDetails({ entry, library, mutate, onOpen, onClose }: {
  entry: Entry; library: Library; mutate: Mutate; onOpen: (id: string) => void; onClose: () => void
}) {
  const Icon = entryIcons[entry.type]
  return (
    <Dialog title={typeNames[entry.type]} onClose={onClose} sheet>
      <div className="record-intro">
        <span className={'entry-icon ' + entry.type}><Icon size={18} aria-hidden="true" /></span>
        <span>{entryMeta(entry)} · {formatDate(entry.capturedAt)}录入</span>
      </div>
      <h3 className="record-title">{entryTitle(entry)}</h3>
      {entry.type === 'link' && <a className="source-link" href={entry.url} target="_blank" rel="noreferrer">
        <ArrowUpRight size={18} aria-hidden="true" /><span>{entry.title ? entry.url : '打开原文'}</span>
      </a>}
      {entry.type === 'note' && entry.book && <blockquote>{entry.excerpt}</blockquote>}
      {entry.type === 'idea' ? <>
        <ProgressEditor idea={entry} mutate={mutate} />
        <IdeaEditor entry={entry} library={library} mutate={mutate} />
      </> :
        <ResourceEditor entry={entry} mutate={mutate} />}
      <References entry={entry} library={library} mutate={mutate} onOpen={onOpen} />
      {entry.type !== 'link' && <Reflections entry={entry} library={library} mutate={mutate} />}
    </Dialog>
  )
}

export function BackupDialog({ onClose, onRestore }: { onClose: () => void; onRestore: (text: string) => Promise<void> }) {
  const [file, setFile] = useState<File>()
  const fileRef = useRef<HTMLInputElement>(null)
  const { busy, feedback, run } = useFormAction()

  function download() {
    void run(async () => {
      const library = await readLibrary()
      const url = URL.createObjectURL(new Blob([exportBackup(library)], { type: 'application/json' }))
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = 'idea-manager-backup-' + new Date().toISOString().slice(0, 10) + '.json'
      anchor.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    }, '备份已导出。')
  }

  return (
    <Dialog title="备份与恢复" onClose={onClose}>
      <section className="backup-section">
        <h3>导出备份</h3>
        <p>下载包含条目、关联和回顾感想的 JSON 文件。</p>
        <button type="button" className="button secondary" disabled={busy} onClick={download}>
          <Download size={17} aria-hidden="true" />导出 JSON
        </button>
      </section>
      <section className="backup-section">
        <h3>从备份恢复</h3>
        <p>在空资料库中选择拾念导出的备份文件。</p>
        <form className="detail-form" onSubmit={(event) => {
          event.preventDefault()
          if (!file) return
          void run(async () => {
            await onRestore(await file.text())
            setFile(undefined)
            if (fileRef.current) fileRef.current.value = ''
          }, '备份已恢复。')
        }}>
          <label>备份文件<input type="file" ref={fileRef} accept=".json,application/json" required
            onChange={(event) => setFile(event.target.files?.[0])} /></label>
          <button type="submit" className="button primary" disabled={!file || busy}>
            <Upload size={17} aria-hidden="true" />恢复备份
          </button>
        </form>
      </section>
      <Feedback value={feedback} />
    </Dialog>
  )
}
