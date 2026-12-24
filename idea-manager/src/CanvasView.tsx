import { useId, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Link2, Maximize, Minus, Move, Plus, Search, SquareDashed, Target } from 'lucide-react'
import { canvasCards, canvasCardHeight, canvasCardWidth, canvasConnections, canvasGroupRect, canvasLinkControl, canvasPointInView, nextCanvasPoint } from './canvas'
import { canvasCoordinateLimit, entryTitle, recentEntries, type CanvasPoint, type Library, type SavedLink } from './model'
import { platformNames, typeNames } from './presentation'
import { findDuplicateLink, parseSharedLink } from './sharedLink'
import { DuplicateLinkDialog } from './DuplicateLinkDialog'
import { markdownPreview } from './markdown'
import { Feedback, useFormAction } from './forms'
import { useCanvasViewport } from './useCanvasViewport'
import { CanvasSearch } from './CanvasSearch'
import { CanvasGroupDialog, CanvasGroupLayer, CanvasLine, CanvasLinkDialog } from './CanvasOrganizing'
import { useCanvasGroups } from './useCanvasGroups'
import { useCanvasLinks } from './useCanvasLinks'
import { EntryRow, type Mutate, type OpenEntry } from './Workspace'

const directions: Record<string, CanvasPoint> = {
  ArrowLeft: { x: -24, y: 0 }, ArrowRight: { x: 24, y: 0 },
  ArrowUp: { x: 0, y: -24 }, ArrowDown: { x: 0, y: 24 },
}

type MoveState = { id: string; position: CanvasPoint }
type PointerOrigin = { pointer: CanvasPoint; scroll: CanvasPoint }
type Drag = PointerOrigin & { card: MoveState; moved: boolean }
const captureKinds = ['idea', 'memo', 'link', 'note'] as const
type CaptureKind = (typeof captureKinds)[number]
const draftLabels = { idea: '新想法', memo: '新随记', link: '链接地址', note: '读书摘录' }

function canvasPoint(x: number, y: number): CanvasPoint {
  const clamp = (coordinate: number) => Math.max(0, Math.min(canvasCoordinateLimit, Math.round(coordinate)))
  return { x: clamp(x), y: clamp(y) }
}

export function CanvasView({ library, onOpen, mutate }: { library: Library; onOpen: OpenEntry; mutate: Mutate }) {
  const plane = useRef<HTMLDivElement>(null)
  const draftForm = useRef<HTMLFormElement>(null)
  const draftInput = useRef<HTMLTextAreaElement>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const drag = useRef<Drag | null>(null)
  const pan = useRef<PointerOrigin | null>(null)
  const draggedId = useRef('')
  const [draft, setDraft] = useState<CanvasPoint | null>(null)
  const [text, setText] = useState('')
  const [kind, setKind] = useState<CaptureKind>('idea')
  const [draftTitle, setDraftTitle] = useState('')
  const [draftReason, setDraftReason] = useState('')
  const [duplicate, setDuplicate] = useState<SavedLink>()
  const [searchOpen, setSearchOpen] = useState(false)
  const [focusCard, setFocusCard] = useState<{ id: string }>()
  const [move, setMove] = useState<MoveState | null>(null)
  const [preview, setPreview] = useState<MoveState | null>(null)
  const editor = useFormAction()
  const movement = useFormAction()
  const placement = useFormAction()
  const textId = useId()
  const hintId = useId()
  const { viewport, zoom, rememberView, changeView, fitContents, zoomIn, zoomOut, canZoomIn, canZoomOut } = useCanvasViewport()
  const cards = canvasCards(library)
  const groups = useCanvasGroups(cards, atPointer, mutate)
  const links = useCanvasLinks(atPointer, mutate)
  const frames = library.canvasGroups ?? []
  const organizing = groups.drawing || Boolean(groups.placing || links.source)
  const busy = placement.busy || movement.busy || groups.action.busy || links.action.busy
  const weeklyFocus = library.entries.find((entry) => entry.type === 'idea' && entry.status === 'focus' && !entry.archivedAt)
  const draftHeight = kind === 'link' ? 355 : kind === 'idea' ? 245 : 310
  const positions = new Map(cards.map(({ entry, position }) => [entry.id, position]))
  const placed = new Set(positions.keys())
  const activeEntries = library.entries.filter((entry) => !entry.archivedAt)
  const collected = recentEntries(activeEntries.filter((entry) => !placed.has(entry.id) &&
    (entry.type === 'idea' || entry.type === 'memo' || entry.type === 'link' || entry.type === 'note'))).slice(0, 8)
  const cardNames = new Map(cards.map(({ entry }) => [entry.id, entryTitle(entry)]))
  if (preview && positions.has(preview.id)) positions.set(preview.id, preview.position)
  groups.preview?.positions.forEach((position, id) => { if (positions.has(id)) positions.set(id, position) })
  const occupied = [...positions.values()]
  const extent = occupied.reduce((size, point) => ({
    x: Math.max(size.x, point.x + canvasCardWidth + 48),
    y: Math.max(size.y, point.y + canvasCardHeight + 52),
  }), { x: 2600, y: 1800 })
  for (const frame of [...frames, ...(groups.preview ? [groups.preview.group] : [])]) {
    extent.x = Math.max(extent.x, frame.x + frame.width + 48)
    extent.y = Math.max(extent.y, frame.y + frame.height + 52)
  }
  if (draft) {
    extent.x = Math.max(extent.x, draft.x + canvasCardWidth + 48)
    extent.y = Math.max(extent.y, draft.y + draftHeight + 30)
  }

  useLayoutEffect(() => {
    if (draft) draftForm.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [draft, kind])

  useLayoutEffect(() => {
    if (!focusCard) return
    const frame = window.requestAnimationFrame(() => {
      plane.current?.querySelector<HTMLButtonElement>(
        '[data-canvas-id="' + CSS.escape(focusCard.id) + '"] .canvas-card-open',
      )?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [focusCard])

  function atPointer(clientX: number, clientY: number) {
    const bounds = plane.current!.getBoundingClientRect()
    return canvasPoint((clientX - bounds.left) / zoom, (clientY - bounds.top) / zoom)
  }

  function beginDraft(position: CanvasPoint) {
    const node = viewport.current!
    if (zoom < 0.8 || canvasCardWidth * zoom > node.clientWidth - 16 || 245 * zoom > node.clientHeight) {
      changeView(1, undefined, { x: position.x + canvasCardWidth / 2, y: position.y + 122 })
    }
    setMove(null)
    setPreview(null)
    setText('')
    setKind('idea')
    setDraftTitle('')
    setDraftReason('')
    editor.clearFeedback()
    movement.clearFeedback()
    setDraft(position)
  }

  function captureInView() {
    const node = viewport.current!
    const next = nextCanvasPoint([...positions.values()])
    const left = node.scrollLeft / zoom
    const top = node.scrollTop / zoom
    const width = node.clientWidth / zoom
    const height = node.clientHeight / zoom
    const nextIsVisible = next.x >= left && next.x + canvasCardWidth <= left + width &&
      next.y >= top && next.y + draftHeight <= top + height
    beginDraft(nextIsVisible ? next : canvasPoint(left + (width - canvasCardWidth) / 2, top + (height - draftHeight) / 2))
  }

  function fitCards() {
    const rectangles = [...frames, ...[...positions.values()].map((point) => ({
      ...point, width: canvasCardWidth, height: canvasCardHeight,
    }))]
    fitContents(rectangles.reduce((bounds, rect) => ({
      left: Math.min(bounds.left, rect.x), top: Math.min(bounds.top, rect.y),
      right: Math.max(bounds.right, rect.x + rect.width), bottom: Math.max(bounds.bottom, rect.y + rect.height),
    }), { left: Infinity, top: Infinity, right: 0, bottom: 0 }))
  }

  function locateCard(id: string) {
    const position = positions.get(id)
    if (!position) { placeCard(id); return }
    revealCard(id, position)
  }

  function revealCard(id: string, position: CanvasPoint) {
    setSearchOpen(false)
    cancelMove()
    groups.cancel()
    links.cancel()
    changeView(1, undefined, { x: position.x + canvasCardWidth / 2, y: position.y + canvasCardHeight / 2 })
    setFocusCard({ id })
  }

  function placeCard(id: string) {
    const node = viewport.current
    if (!node) return
    const position = canvasPointInView(occupied, { x: node.scrollLeft / zoom, y: node.scrollTop / zoom,
      width: node.clientWidth / zoom, height: node.clientHeight / zoom })
    void placement.run(async () => {
      await mutate({ op: 'setCanvas', id, position })
      window.requestAnimationFrame(() => revealCard(id, position))
    }, '已放上画布')
  }

  function closeDraft() {
    setDraft(null)
    window.requestAnimationFrame(() => addButton.current?.focus({ preventScroll: true }))
  }

  function saveDraft() {
    if (!draft) return
    const input = { type: kind, content: text,
      ...(kind !== 'idea' && { title: draftTitle }),
      ...(kind === 'link' && { reason: draftReason }),
    }
    void editor.run(async () => {
      const { id } = await mutate({ op: 'capture', input, position: draft })
      setDuplicate(undefined)
      setDraft(null)
      if (id) setFocusCard({ id })
    }, typeNames[kind] + '已保存')
  }

  function changeKind(type: CaptureKind) {
    setKind(type)
    draftInput.current?.focus({ preventScroll: true })
  }

  async function commitMove(card: MoveState, position: CanvasPoint) {
    setMove(null)
    editor.clearFeedback()
    setPreview({ id: card.id, position })
    await movement.run(async () => {
      await mutate({ op: 'setCanvas', id: card.id, position })
    }, '位置已保存')
    setPreview(null)
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>, card: MoveState) {
    if (event.button !== 0 || !event.isPrimary || draft || busy || organizing) return
    draggedId.current = ''
    drag.current = { ...pointerOrigin(event), card, moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function pointerOrigin(event: PointerEvent): PointerOrigin {
    const node = viewport.current!
    return { pointer: { x: event.clientX, y: event.clientY }, scroll: { x: node.scrollLeft, y: node.scrollTop } }
  }

  function draggedPosition(active: Drag, event: PointerEvent<HTMLButtonElement>) {
    const current = pointerOrigin(event)
    const dx = current.pointer.x - active.pointer.x + current.scroll.x - active.scroll.x
    const dy = current.pointer.y - active.pointer.y + current.scroll.y - active.scroll.y
    return canvasPoint(active.card.position.x + dx / zoom, active.card.position.y + dy / zoom)
  }

  function duringDrag(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current
    if (!active || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    if (!active.moved && Math.hypot(event.clientX - active.pointer.x, event.clientY - active.pointer.y) < 5) return
    active.moved = true
    setMove(null)
    setPreview({ id: active.card.id, position: draggedPosition(active, event) })
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
    const active = drag.current
    drag.current = null
    if (!active?.moved) return
    draggedId.current = active.card.id
    void commitMove(active.card, draggedPosition(active, event))
  }

  function cancelMove() {
    drag.current = null
    setMove(null)
    setPreview(null)
  }

  function completedDrag(id: string, clickCount: number) {
    if (!clickCount || draggedId.current !== id) return false
    draggedId.current = ''
    return true
  }

  function onBlank(target: EventTarget, container: EventTarget) {
    return target === container || target === plane.current
  }

  function panCanvas(event: PointerEvent<HTMLDivElement>) {
    const active = pan.current
    if (!active) return
    if (!(event.buttons & 1)) { pan.current = null; return }
    const dx = event.clientX - active.pointer.x
    const dy = event.clientY - active.pointer.y
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) {
      if (Math.hypot(dx, dy) < 5) return
      event.currentTarget.setPointerCapture(event.pointerId)
    }
    viewport.current?.scrollTo(active.scroll.x - dx, active.scroll.y - dy)
  }

  function cardCenter(position: CanvasPoint) {
    return { x: position.x + canvasCardWidth / 2, y: position.y + canvasCardHeight / 2 }
  }

  function titleFor(id: string) {
    return cardNames.get(id)?.slice(0, 80) ?? '卡片'
  }

  function canvasHint() {
    if (groups.placing) return '点击空白处放置分组，或用方向键移动后按 Enter。'
    if (groups.drawing) return groups.firstCorner ? '点选分组的另一角。' : '在空白处拖出分组框，或逐个点选两角。'
    if (links.source) return '选另一张卡片来连线，或按 Esc 取消。'
    return move ? '点空白处移动，或用方向键调整并按 Enter 保存。' : '双击空白处记录，拖动空白处平移。'
  }

  return <section className="idea-canvas" aria-label="自由画布">
    <div className="canvas-tools">
      <div className={'canvas-context' + (draft || move || organizing ? ' active' : '')}><p id={hintId} className="muted">
        {canvasHint()}
      </p>
        {weeklyFocus && <button className="canvas-focus-shortcut" type="button"
          disabled={Boolean(draft) || busy} onClick={() => locateCard(weeklyFocus.id)}>
          <Target size={15} aria-hidden="true" /><span>本周重点 · {entryTitle(weeklyFocus)}</span>
        </button>}
      </div>
      <div className="canvas-actions">
        <button type="button" className="icon-button canvas-search-button" aria-label="搜索全库" title="搜索全库"
          disabled={!activeEntries.length || Boolean(draft) || busy} onClick={() => { placement.clearFeedback(); setSearchOpen(true) }}>
          <Search size={19} aria-hidden="true" />
        </button>
        <div className="canvas-zoom" role="group" aria-label="画布缩放">
          <button type="button" className="icon-button" onClick={zoomOut} disabled={!canZoomOut}
            aria-label="缩小画布" title="缩小画布"><Minus size={17} aria-hidden="true" /></button>
          <button type="button" className="canvas-zoom-reset" onClick={() => changeView(1)} title="恢复 100%"
            aria-label={'当前缩放 ' + Math.round(zoom * 100) + '%，恢复原始大小'}>{Math.round(zoom * 100)}%</button>
          <button type="button" className="icon-button" onClick={zoomIn} disabled={!canZoomIn}
            aria-label="放大画布" title="放大画布"><Plus size={17} aria-hidden="true" /></button>
          <button type="button" className="icon-button" onClick={fitCards} disabled={!positions.size && !frames.length}
            aria-label="查看全部卡片" title="查看全部卡片"><Maximize size={16} aria-hidden="true" /></button>
        </div>
        <button type="button" className="button secondary" aria-pressed={groups.drawing} disabled={Boolean(draft) || busy}
          onClick={() => {
            if (groups.drawing) { groups.cancel(); return }
            cancelMove()
            links.cancel()
            groups.startDrawing()
            viewport.current?.focus({ preventScroll: true })
          }}><SquareDashed size={17} aria-hidden="true" />分组</button>
        <button ref={addButton} type="button" className="button primary" disabled={Boolean(draft) || busy || organizing}
          onClick={captureInView}><Plus size={18} aria-hidden="true" />记一条</button>
      </div>
    </div>
    <div className="canvas-with-collection">
    <div ref={viewport} className="canvas-viewport" tabIndex={0} role="region" aria-label="画布工作区"
      aria-describedby={hintId} onScroll={rememberView} onKeyDown={(event) => {
        if (event.key === 'Escape') { cancelMove(); groups.cancel(); links.cancel() }
        if (event.target === event.currentTarget && groups.placing) {
          if (event.key === 'Enter') {
            event.preventDefault()
            groups.commitMove(groups.placing, groups.preview?.group ?? groups.placing)
          } else if (Object.hasOwn(directions, event.key)) {
            event.preventDefault()
            groups.nudge(directions[event.key])
          }
          return
        }
        if (event.target === event.currentTarget && groups.drawing && event.key === 'Enter') {
          event.preventDefault()
          const bounds = event.currentTarget.getBoundingClientRect()
          const center = atPointer(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2)
          groups.newGroup(canvasGroupRect(canvasPoint(center.x - 175, center.y - 100),
            canvasPoint(center.x + 175, center.y + 100)))
        }
        if (event.key === '/' && event.target === event.currentTarget && !draft && activeEntries.length) {
          event.preventDefault()
          placement.clearFeedback()
          setSearchOpen(true)
        }
      }}>
      <div className={'canvas-extent' + (move || groups.drawing || groups.placing ? ' placing' : '')}
        style={{ width: Math.ceil(extent.x * zoom), height: Math.ceil(extent.y * zoom) }}
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || !onBlank(event.target, event.currentTarget)) return
          groups.blankDown(event)
          if (event.pointerType === 'mouse' && !move && !groups.drawing && !groups.placing) pan.current = pointerOrigin(event)
        }}
        onPointerMove={(event) => { groups.blankMove(event); panCanvas(event) }}
        onPointerUp={(event) => { groups.blankUp(event); pan.current = null }}
        onPointerCancel={() => { if (pan.current || groups.drawing) groups.cancel(); pan.current = null }}
        onClick={(event) => {
          if (!onBlank(event.target, event.currentTarget) || groups.swallowClick()) return
          const point = atPointer(event.clientX, event.clientY)
          if (groups.drawing || groups.placing) groups.chooseBlank(point)
          else if (move) void commitMove(move, point)
        }}
        onDoubleClick={(event) => {
          if (onBlank(event.target, event.currentTarget) && !draft && !move && !busy && !organizing) {
            beginDraft(atPointer(event.clientX, event.clientY))
          }
        }}>
        <div ref={plane} className="canvas-plane" style={{ width: extent.x, height: extent.y, transform: 'scale(' + zoom + ')' }}>
          <CanvasGroupLayer groups={frames} editing={groups} disabled={Boolean(draft) || busy || organizing} />
          {canvasConnections(library, new Set(positions.keys())).map((link) => {
            const start = cardCenter(positions.get(link.from)!)
            const end = cardCenter(positions.get(link.to)!)
            return <CanvasLine key={JSON.stringify([link.from, link.to])} start={start} end={end}
              control={canvasLinkControl(start, end, occupied)}
              label={'编辑连线 · ' + titleFor(link.from) + ' ↔ ' + titleFor(link.to)}
              onOpen={() => { if (!organizing && !draft && !busy) links.setDialog(link) }} />
          })}
          {links.source && links.endpoint && positions.has(links.source) &&
            <CanvasLine start={cardCenter(positions.get(links.source)!)} end={links.endpoint} />}
          {cards.map(({ entry, position }) => {
            const display = positions.get(entry.id)!
            const card = { id: entry.id, position }
            const title = entry.type === 'link' && !entry.title ? platformNames[entry.platform] + '链接' : entryTitle(entry)
            const memoPreview = entry.type === 'memo' && entry.title?.trim() ? markdownPreview(entry.text, true) : ''
            const isFocus = entry.id === weeklyFocus?.id
            const moving = move?.id === entry.id
            return <article key={entry.id} data-canvas-id={entry.id}
              className={'canvas-card ' + entry.type + (isFocus ? ' weekly-focus' : '') +
                (preview?.id === entry.id ? ' moving' : '') + (links.source === entry.id ? ' connecting' : '')}
              style={{ left: display.x, top: display.y, width: canvasCardWidth, height: canvasCardHeight }}>
              <button type="button" className="canvas-card-open" onClick={(event) => {
                if (completedDrag(entry.id, event.detail) || busy || groups.drawing || groups.placing) return
                if (links.source) links.connect(links.source, entry.id)
                else onOpen(entry.id)
              }}
                onPointerDown={(event) => { if (event.pointerType === 'mouse') startDrag(event, card) }}
                onPointerMove={duringDrag} onPointerUp={finishDrag}
                onPointerCancel={(event) => { if (event.pointerType === 'mouse') cancelMove() }}>
                <span className="canvas-card-type">{isFocus ? '本周重点' : typeNames[entry.type]}</span>
                <strong>{title}</strong>
                {memoPreview && memoPreview !== title && <span className="canvas-card-preview">{memoPreview}</span>}
              </button>
              <button type="button" className="canvas-move" aria-label={'移动 ' + title} aria-pressed={moving}
                title="拖动，或点一下再选位置" disabled={Boolean(draft) || busy || organizing}
                onPointerDown={(event) => startDrag(event, card)} onPointerMove={duringDrag}
                onPointerUp={finishDrag} onPointerCancel={cancelMove}
                onClick={(event) => {
                  if (completedDrag(entry.id, event.detail)) return
                  if (moving) void commitMove(card, display)
                  else { setPreview(null); setMove(card) }
                }}
                onKeyDown={(event) => {
                  if (!moving || !Object.hasOwn(directions, event.key)) return
                  event.preventDefault()
                  const direction = directions[event.key]
                  setPreview({ id: entry.id, position: canvasPoint(display.x + direction.x, display.y + direction.y) })
                }}><Move size={16} aria-hidden="true" /></button>
              <button type="button" className="canvas-connect" aria-label={'从这张卡片拉线 · ' + title}
                aria-pressed={links.source === entry.id} title="拖到另一张卡片，或点两张卡片连线"
                disabled={Boolean(draft || move || groups.drawing || groups.placing) || busy}
                onPointerDown={links.begin} onPointerMove={(event) => links.move(event, entry.id)}
                onPointerUp={(event) => links.finish(event, entry.id)} onPointerCancel={links.cancel}
                onClick={(event) => links.choose(entry.id, event.detail)}><Link2 size={16} aria-hidden="true" /></button>
            </article>
          })}
          {draft && <form ref={draftForm} className="canvas-draft" style={{ left: draft.x, top: draft.y, width: canvasCardWidth }}
            onSubmit={(event) => {
              event.preventDefault()
              if (!text.trim()) return
              const existing = kind === 'link' && findDuplicateLink(library.entries, text)
              if (existing) {
                editor.clearFeedback()
                setDuplicate(existing)
              } else saveDraft()
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !editor.busy) { event.stopPropagation(); closeDraft() }
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                event.preventDefault()
                event.currentTarget.requestSubmit()
              }
            }}>
            <div className="canvas-draft-types" role="group" aria-label="记录类型">
              {captureKinds.map((type) => <button key={type} type="button" aria-pressed={kind === type}
                disabled={editor.busy} onClick={() => changeKind(type)}>{type === 'note' ? '书摘' : typeNames[type]}</button>)}
            </div>
            <label htmlFor={textId} className="sr-only">{draftLabels[kind]}</label>
            <textarea ref={draftInput} id={textId} rows={kind === 'link' ? 2 : 3} maxLength={100_000} required
              value={text} autoFocus disabled={editor.busy} onChange={(event) => setText(event.target.value)}
              onPaste={(event) => {
                if (kind !== 'idea' && kind !== 'link') return
                const field = event.currentTarget
                if (text.trim() && (field.selectionStart !== 0 || field.selectionEnd !== text.length)) return
                const link = parseSharedLink(event.clipboardData.getData('text/plain'))
                if (!link) return
                event.preventDefault()
                setKind('link')
                setText(link.url)
                if (link.title) setDraftTitle(link.title)
              }} />
            {kind !== 'idea' && <label className="canvas-draft-field">
              {kind === 'note' ? '书名（选填）' : '标题（选填）'}
              <input value={draftTitle} onChange={(event) => setDraftTitle(event.target.value)} disabled={editor.busy} />
            </label>}
            {kind === 'link' && <label className="canvas-draft-field">
              备注（选填）<input value={draftReason} onChange={(event) => setDraftReason(event.target.value)} disabled={editor.busy} />
            </label>}
            <div className="canvas-draft-actions">
              <button type="button" className="button secondary" disabled={editor.busy} onClick={closeDraft}>取消</button>
              <button className="button primary" disabled={editor.busy || !text.trim()}>保存</button>
            </div>
            {!duplicate && editor.feedback.error && <Feedback value={editor.feedback} />}
          </form>}
        </div>
      </div>
    </div>
    {collected.length > 0 && <details className="canvas-recent panel">
      <summary>最近收藏</summary>
      <div className="canvas-recent-list">{collected.map((entry) => <EntryRow key={entry.id} entry={entry} disabled={busy || Boolean(draft)}
        action="放上画布" onOpen={placeCard} />)}</div>
    </details>}
    </div>
    <div className="canvas-feedback">
      {!searchOpen && <Feedback value={placement.feedback} />}
      <Feedback value={movement.feedback} />
      <Feedback value={groups.action.feedback} />
      <Feedback value={links.action.feedback} />
      {!draft && <Feedback value={editor.feedback} />}
    </div>
    {searchOpen && <CanvasSearch library={library} placed={placed} busy={placement.busy} feedback={placement.feedback}
      onChoose={locateCard} onClose={() => setSearchOpen(false)} />}
    {duplicate && <DuplicateLinkDialog entry={duplicate} reason={draftReason} action={editor}
      onClose={() => setDuplicate(undefined)} onOpen={(id) => { setDuplicate(undefined); onOpen(id) }}
      onCopy={saveDraft} onReflect={(text) => {
        void editor.run(async () => {
          await mutate({ op: 'reflection', id: duplicate.id, text })
          setDuplicate(undefined)
          closeDraft()
        }, '感想已保存。')
      }} />}
    {groups.draft && <CanvasGroupDialog group={groups.draft} mutate={mutate} onClose={() => groups.setDraft(undefined)}
      onMove={(group) => {
        groups.placeGroup(group)
        window.requestAnimationFrame(() => viewport.current?.focus({ preventScroll: true }))
      }} />}
    {links.dialog && <CanvasLinkDialog link={links.dialog} titles={[titleFor(links.dialog.from), titleFor(links.dialog.to)]}
      mutate={mutate} onClose={() => links.setDialog(undefined)} />}
  </section>
}
