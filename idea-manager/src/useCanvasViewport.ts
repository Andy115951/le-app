import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CanvasPoint } from './model'

const viewKey = 'shinian-canvas-view'
const minimumZoom = 0.01
const maximumZoom = 3
const zoomStep = 1.25

function readView() {
  try {
    const [x, y, zoom = 1] = (localStorage.getItem(viewKey) ?? '').split(',').map(Number)
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(zoom)) {
      return { x, y, zoom: Math.min(maximumZoom, Math.max(minimumZoom, zoom)) }
    }
  } catch { /* Fall back to the default view when browser storage is unavailable. */ }
  return { x: 0, y: 0, zoom: 1 }
}

export function useCanvasViewport() {
  const viewport = useRef<HTMLDivElement>(null)
  const [initialView] = useState(readView)
  const [zoom, setZoom] = useState(initialView.zoom)
  const pending = useRef<CanvasPoint | null>(initialView)

  const rememberView = useCallback(() => {
    const node = viewport.current
    if (!node) return
    try {
      localStorage.setItem(viewKey, [node.scrollLeft, node.scrollTop, zoom].join(','))
    } catch { /* The viewport can still move without browser storage. */ }
  }, [zoom])

  useLayoutEffect(() => {
    if (pending.current && viewport.current) {
      viewport.current.scrollTo(pending.current.x, pending.current.y)
      pending.current = null
    }
    rememberView()
  }, [rememberView])

  const changeView = useCallback((scale: number, point?: CanvasPoint, center?: CanvasPoint) => {
    const node = viewport.current
    if (!node) return
    const next = Math.min(maximumZoom, Math.max(minimumZoom, scale))
    const anchor = point ?? { x: node.clientWidth / 2, y: node.clientHeight / 2 }
    const world = center ?? { x: (node.scrollLeft + anchor.x) / zoom, y: (node.scrollTop + anchor.y) / zoom }
    const position = { x: world.x * next - anchor.x, y: world.y * next - anchor.y }
    if (next === zoom) {
      if (center) node.scrollTo(position.x, position.y)
      return
    }
    pending.current = position
    setZoom(next)
  }, [zoom])

  useEffect(() => {
    const node = viewport.current
    if (!node) return
    function onWheel(event: WheelEvent) {
      if (!event.ctrlKey && !event.metaKey) return
      if (!event.cancelable || event.deltaY === 0 || !node) return
      event.preventDefault()
      const bounds = node.getBoundingClientRect()
      const delta = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
      const scale = Math.exp(Math.max(-0.35, Math.min(0.35, -delta * 0.008)))
      changeView(zoom * scale, {
        x: event.clientX - bounds.left - node.clientLeft,
        y: event.clientY - bounds.top - node.clientTop,
      })
    }
    node.addEventListener('wheel', onWheel, { passive: false })
    return () => node.removeEventListener('wheel', onWheel)
  }, [changeView, zoom])

  function fitContents(bounds: { left: number; top: number; right: number; bottom: number }) {
    const node = viewport.current
    if (!node) return
    const scale = Math.min(1, (node.clientWidth - 48) / (bounds.right - bounds.left),
      (node.clientHeight - 48) / (bounds.bottom - bounds.top))
    changeView(scale, undefined, { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 })
  }

  return {
    viewport, zoom, rememberView, changeView, fitContents,
    zoomOut: () => changeView(zoom / zoomStep),
    zoomIn: () => changeView(zoom * zoomStep),
    canZoomOut: zoom > minimumZoom,
    canZoomIn: zoom < maximumZoom,
  }
}
