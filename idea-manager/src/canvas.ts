import {
  canvasCoordinateLimit, canvasGroupMinimum, entryTitle, recentEntries,
  type CanvasGroup, type CanvasPoint, type CanvasRect, type Entry, type Library,
} from './model.ts'

export const canvasCardWidth = 216
export const canvasCardHeight = 132
const scatteredPositions = [
  { x: 42, y: 54 }, { x: 332, y: 100 }, { x: 630, y: 46 },
  { x: 112, y: 254 }, { x: 408, y: 294 }, { x: 672, y: 234 },
  { x: 42, y: 450 }, { x: 332, y: 492 }, { x: 630, y: 440 },
]

interface CanvasCard { entry: Entry; position: CanvasPoint }
export type CanvasConnection = { from: string; to: string; reason?: string }

export function canvasLinkControl(start: CanvasPoint, end: CanvasPoint, occupied: CanvasPoint[]) {
  const along = (fraction: number) => ({
    x: start.x + (end.x - start.x) * fraction, y: start.y + (end.y - start.y) * fraction,
  })
  const padding = 15
  for (const fraction of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9]) {
    const point = along(fraction)
    if (occupied.every(({ x, y }) => point.x < x - padding || point.x > x + canvasCardWidth + padding ||
        point.y < y - padding || point.y > y + canvasCardHeight + padding)) return { point, overlaps: false }
  }
  return { point: along(0.5), overlaps: true }
}

export function canvasGroupRect(first: CanvasPoint, second: CanvasPoint): CanvasRect {
  const width = Math.max(canvasGroupMinimum.width, Math.abs(first.x - second.x))
  const height = Math.max(canvasGroupMinimum.height, Math.abs(first.y - second.y))
  return { x: Math.min(first.x, second.x, canvasCoordinateLimit - width),
    y: Math.min(first.y, second.y, canvasCoordinateLimit - height), width, height }
}

export function canvasGroupMembers(group: CanvasRect, cards: CanvasCard[]) {
  return cards.filter(({ position }) => {
    const x = position.x + canvasCardWidth / 2
    const y = position.y + canvasCardHeight / 2
    return x >= group.x && x < group.x + group.width && y >= group.y && y < group.y + group.height
  })
}

export function canvasGroupMove(group: CanvasGroup, cards: CanvasCard[], target: CanvasPoint) {
  const members = canvasGroupMembers(group, cards)
  const bounds = members.reduce((limits, { position }) => ({
    minX: Math.max(limits.minX, group.x - position.x),
    minY: Math.max(limits.minY, group.y - position.y),
    maxX: Math.min(limits.maxX, group.x + canvasCoordinateLimit - position.x),
    maxY: Math.min(limits.maxY, group.y + canvasCoordinateLimit - position.y),
  }), { minX: 0, minY: 0, maxX: canvasCoordinateLimit - group.width, maxY: canvasCoordinateLimit - group.height })
  const x = Math.min(bounds.maxX, Math.max(bounds.minX, target.x))
  const y = Math.min(bounds.maxY, Math.max(bounds.minY, target.y))
  return { group: { ...group, x, y }, positions: new Map(members.map(({ entry, position }) => [entry.id, {
    x: position.x + x - group.x, y: position.y + y - group.y,
  }])) }
}

export function nextCanvasPoint(occupied: CanvasPoint[]): CanvasPoint {
  const available = (point: CanvasPoint) => occupied.every(({ x, y }) =>
    Math.abs(point.x - x) >= canvasCardWidth + 24 || Math.abs(point.y - y) >= canvasCardHeight + 24)
  const scattered = scatteredPositions.find(available)
  if (scattered) return scattered
  for (let y = 640; y <= canvasCoordinateLimit; y += 174) {
    for (let x = 42; x <= canvasCoordinateLimit; x += 264) {
      const point = { x, y }
      if (available(point)) return point
    }
  }
  return scatteredPositions[0]
}

export function canvasPointInView(occupied: CanvasPoint[], view: CanvasRect) {
  const left = Math.max(0, Math.ceil(view.x + 12))
  const top = Math.max(0, Math.ceil(view.y + 12))
  const right = Math.min(canvasCoordinateLimit, Math.floor(view.x + view.width - canvasCardWidth - 12))
  const bottom = Math.min(canvasCoordinateLimit, Math.floor(view.y + view.height - canvasCardHeight - 12))
  const nearby = occupied.filter(({ x, y }) => x + canvasCardWidth + 12 >= left && x - canvasCardWidth - 12 <= right &&
    y + canvasCardHeight + 12 >= top && y - canvasCardHeight - 12 <= bottom)
  const rows = [top, ...nearby.map(({ y }) => y + canvasCardHeight + 12)].sort((a, b) => a - b)
  for (const y of rows) {
    if (y < top || y > bottom) continue
    let x = left
    for (const card of nearby.filter((card) => Math.abs(card.y - y) < canvasCardHeight + 12).sort((a, b) => a.x - b.x)) {
      if (x + canvasCardWidth + 12 <= card.x) break
      x = Math.max(x, card.x + canvasCardWidth + 12)
    }
    if (x <= right) return { x, y }
  }
  return nextCanvasPoint(occupied)
}

export function canvasCards(library: Library): CanvasCard[] {
  const entries = library.entries.filter((entry) => !entry.archivedAt)
  const placed = entries.flatMap((entry) => entry.canvas ? [{ entry, position: entry.canvas }] : [])
  const occupied = placed.map(({ position }) => position)
  const unplaced = entries.filter((entry) => entry.canvas === undefined &&
    (entry.type === 'idea' || entry.type === 'memo'))
  const focus = unplaced.find((entry) => entry.type === 'idea' && entry.status === 'focus')
  const recent = recentEntries(unplaced.filter((entry) => entry !== focus)).slice(0, focus ? 8 : 9)
  if (focus) recent.unshift(focus)
  for (const entry of recent) {
    const position = nextCanvasPoint(occupied)
    placed.push({ entry, position })
    occupied.push(position)
  }
  return placed.sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x ||
    a.entry.id.localeCompare(b.entry.id))
}

export function canvasConnections(library: Library, ids: Set<string>): CanvasConnection[] {
  return [
    ...(library.ideaRelations ?? []).map(({ a, b, reason }) => ({ from: a, to: b, reason })),
    ...library.references.map(({ ideaId, resourceId, reason }) => ({ from: ideaId, to: resourceId, reason })),
    ...(library.resourceRelations ?? []).map(({ a, b, reason }) => ({ from: a, to: b, reason })),
  ].filter(({ from, to }) => ids.has(from) && ids.has(to))
}

export function queryCanvas(library: Library, { offset, limit }: { offset: number; limit: number }) {
  const cards = canvasCards(library)
  const items = cards.slice(offset, offset + limit).map(({ entry, position }) => ({
    id: entry.id, type: entry.type, title: entryTitle(entry), position, placed: Boolean(entry.canvas),
    ...(entry.type === 'link' && { url: entry.url, reason: entry.reason }),
    ...(entry.type === 'idea' && { status: entry.status }),
  }))
  const pageIds = new Set(items.map(({ id }) => id))
  const connections = canvasConnections(library, new Set(cards.map(({ entry }) => entry.id)))
    .filter(({ from }) => pageIds.has(from))
  const groups = (library.canvasGroups ?? []).map((group) => ({
    ...group, cardIds: canvasGroupMembers(group, cards).map(({ entry }) => entry.id),
  }))
  return { items, total: cards.length, offset, limit, connections, groups }
}
