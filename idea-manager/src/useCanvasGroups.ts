import { useRef, useState, type PointerEvent } from 'react'
import { canvasGroupMove, canvasGroupRect, type canvasCards } from './canvas'
import { canvasCoordinateLimit, type CanvasGroup, type CanvasPoint, type CanvasRect } from './model'
import { useFormAction } from './forms'
import type { Mutate } from './Workspace'

type PointerPosition = (x: number, y: number) => CanvasPoint
type GroupDraft = { id?: string; title: string; bounds: CanvasRect }
type Gesture = { point: CanvasPoint; x: number; y: number; moved: boolean }

function gesture(event: PointerEvent, atPointer: PointerPosition): Gesture {
  return { point: atPointer(event.clientX, event.clientY), x: event.clientX, y: event.clientY, moved: false }
}

function moved(event: PointerEvent, origin: Gesture) {
  return origin.moved || Math.hypot(event.clientX - origin.x, event.clientY - origin.y) >= 5
}

export function useCanvasGroups(cards: ReturnType<typeof canvasCards>, atPointer: PointerPosition, mutate: Mutate) {
  const [drawing, setDrawing] = useState(false)
  const [firstCorner, setFirstCorner] = useState<CanvasPoint>()
  const [outline, setOutline] = useState<CanvasRect>()
  const [draft, setDraft] = useState<GroupDraft>()
  const [placing, setPlacing] = useState<CanvasGroup>()
  const [preview, setPreview] = useState<ReturnType<typeof canvasGroupMove>>()
  const drawGesture = useRef<Gesture | null>(null)
  const moveGesture = useRef<(Gesture & { group: CanvasGroup }) | null>(null)
  const skipClick = useRef(false)
  const action = useFormAction()

  function cancel() {
    setDrawing(false)
    setFirstCorner(undefined)
    setOutline(undefined)
    setPlacing(undefined)
    setPreview(undefined)
    drawGesture.current = null
    moveGesture.current = null
  }

  function newGroup(bounds: CanvasRect) {
    cancel()
    setDraft({ title: '', bounds })
  }

  function edit(group: CanvasGroup) {
    const { id, title, ...bounds } = group
    cancel()
    setDraft({ id, title, bounds })
  }

  function swallowClick() {
    const skip = skipClick.current
    skipClick.current = false
    return skip
  }

  function blankDown(event: PointerEvent<HTMLDivElement>) {
    skipClick.current = false
    if (drawing && !firstCorner && event.pointerType !== 'touch') {
      drawGesture.current = gesture(event, atPointer)
    }
  }

  function blankMove(event: PointerEvent<HTMLDivElement>) {
    const active = drawGesture.current
    if (!active || !moved(event, active)) return
    if (!(event.buttons & 1)) { drawGesture.current = null; return }
    active.moved = true
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId)
    setOutline(canvasGroupRect(active.point, atPointer(event.clientX, event.clientY)))
  }

  function blankUp(event: PointerEvent<HTMLDivElement>) {
    const active = drawGesture.current
    drawGesture.current = null
    if (!active?.moved) return
    skipClick.current = true
    newGroup(canvasGroupRect(active.point, atPointer(event.clientX, event.clientY)))
  }

  function commitMove(group: CanvasGroup, { x, y }: CanvasPoint) {
    const position = { x, y }
    setPlacing(undefined)
    setPreview(canvasGroupMove(group, cards, position))
    void action.run(async () => {
      await mutate({ op: 'moveCanvasGroup', id: group.id, position })
    }, '分组位置已保存').finally(() => setPreview(undefined))
  }

  function chooseBlank(point: CanvasPoint) {
    if (placing) commitMove(placing, point)
    else if (firstCorner) newGroup(canvasGroupRect(firstCorner, point))
    else setFirstCorner(point)
  }

  function startGroupDrag(event: PointerEvent<HTMLButtonElement>, group: CanvasGroup) {
    if (event.button !== 0 || !event.isPrimary) return
    skipClick.current = false
    moveGesture.current = { ...gesture(event, atPointer), group }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function requestedPosition(event: PointerEvent, active: Gesture & { group: CanvasGroup }) {
    const point = atPointer(event.clientX, event.clientY)
    return { x: Math.min(canvasCoordinateLimit, Math.max(0, active.group.x + point.x - active.point.x)),
      y: Math.min(canvasCoordinateLimit, Math.max(0, active.group.y + point.y - active.point.y)) }
  }

  function moveGroupDrag(event: PointerEvent<HTMLButtonElement>) {
    const active = moveGesture.current
    if (!active || !moved(event, active)) return
    active.moved = true
    setPreview(canvasGroupMove(active.group, cards, requestedPosition(event, active)))
  }

  function finishGroupDrag(event: PointerEvent<HTMLButtonElement>) {
    const active = moveGesture.current
    moveGesture.current = null
    if (!active?.moved) return
    skipClick.current = true
    commitMove(active.group, requestedPosition(event, active))
  }

  function placeGroup(group: CanvasGroup) {
    setDraft(undefined)
    setPlacing(group)
  }

  function nudge(delta: CanvasPoint) {
    if (!placing) return
    const point = preview?.group ?? placing
    setPreview(canvasGroupMove(placing, cards, { x: point.x + delta.x, y: point.y + delta.y }))
  }

  return {
    drawing, firstCorner, outline, draft, setDraft, placing, preview, action,
    startDrawing: () => { cancel(); setDrawing(true) }, cancel, newGroup, edit,
    blankDown, blankMove, blankUp, chooseBlank, swallowClick, commitMove,
    startGroupDrag, moveGroupDrag, finishGroupDrag, placeGroup, nudge,
  }
}
