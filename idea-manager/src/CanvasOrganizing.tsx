import { useState } from 'react'
import { Link2 } from 'lucide-react'
import { Dialog } from './Details'
import { Feedback, useFormAction } from './forms'
import { canvasGroupTitleLimit, type CanvasGroup, type CanvasPoint, type CanvasRect } from './model'
import type { CanvasConnection, canvasLinkControl } from './canvas'
import type { useCanvasGroups } from './useCanvasGroups'
import type { Mutate } from './Workspace'

export function CanvasLine({ start, end, label, control, onOpen }: {
  start: CanvasPoint; end: CanvasPoint; label?: string; control?: ReturnType<typeof canvasLinkControl>; onOpen?: () => void
}) {
  const dx = end.x - start.x
  const dy = end.y - start.y
  return <>
    <span aria-hidden="true" className={'canvas-connection' + (onOpen ? '' : ' connection-preview')}
      style={{ left: start.x, top: start.y, width: Math.hypot(dx, dy), transform: 'rotate(' + Math.atan2(dy, dx) + 'rad)' }} />
    {onOpen && control && <button type="button"
      className={'canvas-connection-edit' + (control.overlaps ? ' over-cards' : '')} aria-label={label} title={label}
      style={{ left: control.point.x, top: control.point.y }} onClick={onOpen}>
      <Link2 size={12} aria-hidden="true" />
    </button>}
  </>
}

function rectStyle({ x, y, width, height }: CanvasRect) {
  return { left: x, top: y, width, height }
}

export function CanvasGroupLayer({ groups, editing, disabled }: {
  groups: CanvasGroup[]; editing: ReturnType<typeof useCanvasGroups>; disabled: boolean
}) {
  return <>
    {groups.map((group) => {
      const display = editing.preview?.group.id === group.id ? editing.preview.group : group
      return <div key={group.id} className="canvas-group" data-canvas-group={group.id} style={rectStyle(display)}>
        <button type="button" className="canvas-group-title" aria-label={'编辑或移动分组 · ' + group.title}
          title={'点击编辑，拖动分组 · ' + group.title} disabled={disabled}
          onPointerDown={(event) => editing.startGroupDrag(event, group)}
          onPointerMove={editing.moveGroupDrag} onPointerUp={editing.finishGroupDrag} onPointerCancel={editing.cancel}
          onClick={(event) => { if (!event.detail || !editing.swallowClick()) editing.edit(group) }}>
          {group.title}
        </button>
      </div>
    })}
    {editing.outline && <span aria-hidden="true" className="canvas-group drawing" style={rectStyle(editing.outline)} />}
    {editing.firstCorner && <span aria-hidden="true" className="canvas-group-corner"
      style={{ left: editing.firstCorner.x, top: editing.firstCorner.y }} />}
  </>
}

export function CanvasGroupDialog({ group, mutate, onClose, onMove }: {
  group: { id?: string; title: string; bounds: CanvasRect }; mutate: Mutate
  onClose: () => void; onMove: (group: CanvasGroup) => void
}) {
  const [title, setTitle] = useState(group.title)
  const action = useFormAction()
  return <Dialog title={group.id ? '编辑分组' : '新建分组'} onClose={onClose}>
    <form className="detail-form" onSubmit={(event) => {
      event.preventDefault()
      if (!title.trim()) return
      void action.run(async () => {
        await mutate({ op: 'saveCanvasGroup', id: group.id, title, bounds: group.bounds })
        onClose()
      }, '分组已保存')
    }}>
      <label>分组名称<input value={title} maxLength={canvasGroupTitleLimit} onChange={(event) => setTitle(event.target.value)}
        autoFocus required disabled={action.busy} /></label>
      <div className="form-actions">
        {group.id && <>
          <button type="button" className="button secondary" disabled={action.busy} onClick={() => {
            if (group.id) onMove({ ...group.bounds, id: group.id, title: group.title })
          }}>移动分组</button>
          <button type="button" className="button secondary" disabled={action.busy} onClick={() => {
            if (!group.id) return
            const id = group.id
            void action.run(async () => { await mutate({ op: 'removeCanvasGroup', id }); onClose() }, '已移除分组框')
          }}>移除分组框</button>
        </>}
        <button type="submit" className="button primary" disabled={action.busy || !title.trim()}>保存分组</button>
      </div>
      <Feedback value={action.feedback} />
    </form>
  </Dialog>
}

export function CanvasLinkDialog({ link, titles, mutate, onClose }: {
  link: CanvasConnection; titles: [string, string]; mutate: Mutate; onClose: () => void
}) {
  const [reason, setReason] = useState(link.reason ?? '')
  const action = useFormAction()
  function save(linked: boolean) {
    void action.run(async () => {
      await mutate({ op: 'canvasRelation', from: link.from, to: link.to, linked, reason })
      onClose()
    }, linked ? '连线已保存' : '已解除连线')
  }
  return <Dialog title="卡片连线" onClose={onClose}>
    <form className="detail-form" onSubmit={(event) => { event.preventDefault(); save(true) }}>
      <p>{titles[0]} ↔ {titles[1]}</p>
      <label>关联理由（选填）<textarea rows={3} value={reason} onChange={(event) => setReason(event.target.value)} /></label>
      <div className="form-actions">
        <button type="button" className="button secondary" disabled={action.busy} onClick={() => save(false)}>解除连线</button>
        <button type="submit" className="button primary" disabled={action.busy}>保存理由</button>
      </div>
      <Feedback value={action.feedback} />
    </form>
  </Dialog>
}
