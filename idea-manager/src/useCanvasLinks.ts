import { useRef, useState, type PointerEvent } from 'react'
import type { CanvasConnection } from './canvas'
import type { CanvasPoint } from './model'
import { useFormAction } from './forms'
import type { Mutate } from './Workspace'

export function useCanvasLinks(atPointer: (x: number, y: number) => CanvasPoint, mutate: Mutate) {
  const [source, setSource] = useState<string>()
  const [endpoint, setEndpoint] = useState<CanvasPoint>()
  const [dialog, setDialog] = useState<CanvasConnection>()
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const skipClick = useRef(false)
  const action = useFormAction()

  function cancel() {
    setSource(undefined)
    setEndpoint(undefined)
    drag.current = null
  }

  function connect(from: string, to: string) {
    cancel()
    if (from === to) return
    void action.run(async () => {
      await mutate({ op: 'canvasRelation', from, to, linked: true })
    }, '已连线')
  }

  function choose(id: string, count: number) {
    if (count && skipClick.current) { skipClick.current = false; return }
    if (source) connect(source, id)
    else setSource(id)
  }

  function begin(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || !event.isPrimary) return
    skipClick.current = false
    drag.current = { x: event.clientX, y: event.clientY, moved: false }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function move(event: PointerEvent<HTMLButtonElement>, id: string) {
    const active = drag.current
    if (!active || (!active.moved && Math.hypot(event.clientX - active.x, event.clientY - active.y) < 5)) return
    active.moved = true
    setSource(id)
    setEndpoint(atPointer(event.clientX, event.clientY))
  }

  function finish(event: PointerEvent<HTMLButtonElement>, id: string) {
    const active = drag.current
    drag.current = null
    if (!active?.moved) return
    skipClick.current = true
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-canvas-id]')
    if (target?.dataset.canvasId) connect(id, target.dataset.canvasId)
    else cancel()
  }

  return { source, endpoint, dialog, setDialog, action, cancel, choose, connect, begin, move, finish }
}
