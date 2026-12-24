import { useRef, useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import { entryTitle, formatClipTime, isScreenshot, matchesText, type Idea, type Library, type SavedLink, type VideoClip } from './model'
import { Feedback, useFormAction } from './forms'
import type { Mutate, OpenEntry } from './Workspace'

export function CreateLinkedIdea({ onCreate }: { onCreate: (text: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const toggle = useRef<HTMLButtonElement>(null)
  const { busy, feedback, run, clearFeedback } = useFormAction()

  if (!editing) return <button className="button secondary linked-idea-toggle" type="button" ref={toggle}
    onClick={() => { clearFeedback(); setEditing(true) }}>
    <Plus size={16} aria-hidden="true" />由此新建想法
  </button>

  return <form className="detail-form relation-card" onSubmit={(event) => {
    event.preventDefault()
    void run(async () => {
      await onCreate(text)
      setText('')
      setEditing(false)
    }, '')
  }}>
    <label>新想法的内容
      <textarea rows={3} autoFocus value={text} required maxLength={100_000} disabled={busy}
        onChange={(event) => setText(event.target.value)} />
    </label>
    <div className="form-actions">
      <button type="button" className="button secondary" disabled={busy} onClick={() => {
        setEditing(false)
        window.requestAnimationFrame(() => toggle.current?.focus())
      }}>取消</button>
      <button className="button primary" disabled={busy || !text.trim()}>新建并关联想法</button>
    </div>
    <Feedback value={feedback} />
  </form>
}

export function IdeaConnections({ entry, library, mutate, onOpen }: {
  entry: Idea; library: Library; mutate: Mutate; onOpen: OpenEntry
}) {
  const [query, setQuery] = useState('')
  const [reason, setReason] = useState('')
  const [otherId, setOtherId] = useState('')
  const [experiment, setExperiment] = useState('')
  const { busy, feedback, run } = useFormAction()
  const ideas = library.entries.filter((item): item is Idea => item.type === 'idea')
  const related = (library.ideaRelations ?? []).filter(({ a, b }) => a === entry.id || b === entry.id)
  const linkedIds = new Set(related.map(({ a, b }) => a === entry.id ? b : a))
  const candidates = ideas.filter((item) => item.id !== entry.id && !item.archivedAt && !linkedIds.has(item.id) &&
    matchesText(query.toLowerCase().trim().split(/\s+/u), item))
  const canLink = candidates.some((candidate) => candidate.id === otherId)

  function linkIdea(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canLink) return
    void run(async () => {
      await mutate({ op: 'ideaRelation', ideaId: entry.id, otherId, linked: true, reason })
      setOtherId('')
      setReason('')
    }, '已关联想法。')
  }

  return (
    <section className="detail-section">
      <h3>关联其他想法</h3>
      {related.map((relation) => {
        const id = relation.a === entry.id ? relation.b : relation.a
        return <form className="detail-form relation-card" key={id} onSubmit={(event) => {
          event.preventDefault()
          const reason = String(new FormData(event.currentTarget).get('reason'))
          void run(async () => { await mutate({ op: 'ideaRelation', ideaId: entry.id, otherId: id, linked: true, reason }) }, '关联理由已保存。')
        }}>
          <button type="button" className="related-title" onClick={() => onOpen(id)}>{ideas.find((idea) => idea.id === id)?.text}</button>
          <label>关联理由<input name="reason" defaultValue={relation.reason} /></label>
          <div className="form-actions">
            <button type="button" className="button secondary" disabled={busy} onClick={() => {
              void run(async () => { await mutate({ op: 'ideaRelation', ideaId: entry.id, otherId: id, linked: false }) }, '已解除。')
            }}>解除想法关联</button>
            <button className="button secondary" disabled={busy}>保存理由</button>
          </div>
        </form>
      })}
      <form className="detail-form relation-card" onSubmit={linkIdea}>
        <label>搜索想法<input type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
        <label>另一条想法<select value={canLink ? otherId : ''} onChange={(event) => setOtherId(event.target.value)}>
          <option value="">请选择</option>
          {candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.text}</option>)}
        </select></label>
        <label>为什么关联？（选填）<input value={reason} onChange={(event) => setReason(event.target.value)} /></label>
        <button className="button secondary" disabled={busy || !canLink}>关联这条想法</button>
      </form>
      <form className="detail-form relation-card" onSubmit={(event) => {
        event.preventDefault()
        void run(async () => {
          const { id } = await mutate({ op: 'capture', parentId: entry.id, input: { type: 'idea', content: experiment } })
          if (id) onOpen(id)
        }, '已新建并关联想法。')
      }}>
        <label>小实验内容
          <textarea rows={2} value={experiment} required onChange={(event) => setExperiment(event.target.value)} />
        </label>
        <button className="button secondary" disabled={busy}>新建小实验</button>
      </form>
      <Feedback value={feedback} />
    </section>
  )
}

async function readScreenshot(file: File): Promise<string> {
  if (file.size > 2 * 1024 * 1024) throw new Error('截图不能超过 2 MB。')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('无法读取截图。'))
    reader.onload = () => {
      if (isScreenshot(reader.result)) resolve(reader.result)
      else reject(new Error('请选择 PNG、JPEG 或 WebP 图片。'))
    }
    reader.readAsDataURL(file)
  })
}

export function ClipEditor({ linkId, clip, mutate, onSaved, onRemoved }: {
  linkId: string; clip?: VideoClip; mutate: Mutate; onSaved?: (id: string) => void; onRemoved?: () => void
}) {
  const [removeScreenshot, setRemoveScreenshot] = useState(false)
  const { busy, feedback, run } = useFormAction()
  return (
    <form className="detail-form relation-card" onSubmit={(event) => {
      event.preventDefault()
      const form = new FormData(event.currentTarget)
      void run(async () => {
        const file = form.get('screenshot')
        const screenshot = file instanceof File && file.size > 0 ? await readScreenshot(file) :
          removeScreenshot ? undefined : clip?.screenshot
        const { id } = await mutate({ op: 'saveClip', linkId, id: clip?.id, fields: {
          second: Number(form.get('second')), note: String(form.get('note')).trim(),
          subtitle: String(form.get('subtitle')).trim(), screenshot,
        } })
        if (id) onSaved?.(id)
      }, '视频片段已保存。')
    }}>
      <label>时间戳（秒）<input type="number" name="second" min={0} step={1} required defaultValue={clip?.second ?? ''} /></label>
      {clip && <span className="muted">当前时间戳 · {formatClipTime(clip.second)}</span>}
      <label>片段备注<textarea name="note" rows={2} defaultValue={clip?.note} /></label>
      <label>字幕摘录<textarea name="subtitle" rows={3} defaultValue={clip?.subtitle} /></label>
      {clip?.screenshot && !removeScreenshot && <img className="clip-screenshot" src={clip.screenshot} alt="已保存的视频截图" />}
      {clip?.screenshot && <label className="checkbox-label">
        <input type="checkbox" checked={removeScreenshot} onChange={(event) => setRemoveScreenshot(event.target.checked)} />清除原截图
      </label>}
      {import.meta.env.VITE_IDEA_CLOUD !== '1' &&
        <label>截图（选填）<input name="screenshot" type="file" accept="image/png,image/jpeg,image/webp" /></label>}
      <div className="form-actions">
        {clip && <button type="button" className="button secondary" disabled={busy} onClick={() => {
          if (!window.confirm('永久移除这个视频片段和截图？')) return
          void run(async () => {
            await mutate({ op: 'removeResource', id: clip.id, confirm: true })
            onRemoved?.()
          }, '已移除片段。')
        }}>移除片段</button>}
        <button type="submit" className="button primary" disabled={busy}>保存片段</button>
      </div>
      <Feedback value={feedback} />
    </form>
  )
}

export function LinkClips({ link, library, mutate, onOpen }: {
  link: SavedLink; library: Library; mutate: Mutate; onOpen: OpenEntry
}) {
  const [adding, setAdding] = useState(false)
  const clips = library.entries.filter((entry): entry is VideoClip => entry.type === 'clip' && entry.linkId === link.id)
    .sort((a, b) => a.second - b.second)
  return (
    <section className="detail-section">
      {clips.map((clip) => <button type="button" key={clip.id} className="text-button clip-row" onClick={() => onOpen(clip.id)}>
        {entryTitle(clip)}
      </button>)}
      <button type="button" className="button secondary" aria-expanded={adding} onClick={() => setAdding(!adding)}>
        {adding ? '收起片段表单' : '添加视频片段'}
      </button>
      {adding && <ClipEditor linkId={link.id} mutate={mutate} onSaved={onOpen} />}
    </section>
  )
}
