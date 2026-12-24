import { useState } from 'react'
import { Dialog } from './Details'
import { Feedback, type useFormAction } from './forms'
import type { SavedLink } from './model'
import { EntryRow, type OpenEntry } from './Workspace'

export function DuplicateLinkDialog({ entry, reason, action, onOpen, onClose, onCopy, onReflect }: {
  entry: SavedLink; reason: string; action: ReturnType<typeof useFormAction>
  onOpen: OpenEntry; onClose: () => void; onCopy: () => void; onReflect: (text: string) => void
}) {
  const [text, setText] = useState(reason)
  return <Dialog title="这条链接已收藏" onClose={() => { if (!action.busy) onClose() }}>
    <EntryRow entry={entry} onOpen={onOpen} action="查看原记录" disabled={action.busy} />
    <form className="detail-form duplicate-reflection" onSubmit={(event) => {
      event.preventDefault()
      if (text.trim()) onReflect(text)
    }}>
      <label>给原记录补一条感想
        <textarea rows={3} maxLength={100_000} value={text} disabled={action.busy}
          onChange={(event) => setText(event.target.value)} />
      </label>
      <div className="form-actions">
        <button type="button" className="button secondary" disabled={action.busy} onClick={onCopy}>另存一份</button>
        <button type="submit" className="button primary" disabled={action.busy || !text.trim()}>保存感想</button>
      </div>
      <Feedback value={action.feedback} />
    </form>
  </Dialog>
}
