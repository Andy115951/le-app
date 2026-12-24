import { markdownPreview } from './markdown.ts'

export const statuses = ['clarify', 'focus', 'parked'] as const
export const platforms = ['wechat', 'x', 'web'] as const
export const progressStages = ['started', 'usable', 'finishing'] as const
export const horizons = ['near', 'long'] as const
export type IdeaStatus = (typeof statuses)[number]
export type Platform = (typeof platforms)[number]
export type ProgressStage = (typeof progressStages)[number]
export type Horizon = (typeof horizons)[number]

interface IdeaProgress {
  stage: ProgressStage
  advancedAt: string
  note: string
}

export const canvasCoordinateLimit = 12_000
export interface CanvasPoint { x: number; y: number }
export interface CanvasRect extends CanvasPoint { width: number; height: number }
export interface CanvasGroup extends CanvasRect { id: string; title: string }
export const canvasGroupMinimum = { width: 120, height: 88 }
export const canvasGroupTitleLimit = 80

export function validCanvasRect(value: CanvasRect) {
  return [value.x, value.y, value.width, value.height].every(Number.isInteger) &&
    value.x >= 0 && value.y >= 0 && value.width >= canvasGroupMinimum.width && value.height >= canvasGroupMinimum.height &&
    value.x + value.width <= canvasCoordinateLimit && value.y + value.height <= canvasCoordinateLimit
}

interface EntryBase {
  id: string
  capturedAt: string
  updatedAt: string
  reviewedAt?: string
  canvas?: CanvasPoint | null
  archivedAt?: string
}

export interface IdeaFields {
  why: string
  question: string
  nextStep: string
  parkingReason: string
}

export interface Idea extends EntryBase, IdeaFields {
  type: 'idea'
  text: string
  status: IdeaStatus
  progress?: IdeaProgress
  horizon?: Horizon
}

export interface SavedLink extends EntryBase {
  type: 'link'
  url: string
  platform: Platform
  title: string
  reason: string
}

export interface Note extends EntryBase {
  type: 'note'
  excerpt: string
  book: string
  originalDate: string
  location?: string
  thoughts?: string
}

export interface Memo extends EntryBase {
  type: 'memo'
  text: string
  title?: string
  writtenAt: string
  receivedAt?: string
}

export interface ToolLink extends EntryBase {
  type: 'tool'
  url: string
}

export interface VideoClip extends EntryBase {
  type: 'clip'
  linkId: string
  second: number
  note: string
  subtitle: string
  screenshot?: string
}

export type ArchivableResource = SavedLink | Note | Memo
export type Resource = ArchivableResource | ToolLink | VideoClip
export type Entry = Idea | Resource
export type EntryType = Entry['type']
export const entryTypes = ['idea', 'link', 'note', 'memo', 'tool', 'clip'] as const

export function isArchivableResource(entry: Entry): entry is ArchivableResource {
  return entry.type === 'link' || entry.type === 'note' || entry.type === 'memo'
}

export interface Reference {
  ideaId: string
  resourceId: string
  reason?: string
}

export interface IdeaRelation {
  a: string
  b: string
  reason: string
}

export interface Reflection {
  id: string
  entryId: string
  text: string
  createdAt: string
}

export interface Library {
  entries: Entry[]
  references: Reference[]
  reflections: Reflection[]
  ideaRelations?: IdeaRelation[]
  canvasGroups?: CanvasGroup[]
  resourceRelations?: IdeaRelation[]
}

export const emptyLibrary: Library = { entries: [], references: [], reflections: [] }

export function isEmptyLibrary(library: Library) {
  return library.entries.length === 0 && !library.canvasGroups?.length
}

export function platformFor(url: string): Platform {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error('请输入完整的网址，例如 https://example.com。')
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('链接需要以 http:// 或 https:// 开头。')
  }
  const host = parsed.hostname
  if (host === 'mp.weixin.qq.com') return 'wechat'
  if (['x.com', 'twitter.com'].some((domain) => host === domain || host.endsWith('.' + domain))) {
    return 'x'
  }
  return 'web'
}

export type Capture = {
  type: Exclude<EntryType, 'clip'>
  content: string
  title?: string
  reason?: string
  originalDate?: string
  writtenAt?: string
}

export function createEntry(input: Capture, id: string = crypto.randomUUID(), timestamp = new Date().toISOString()): Entry {
  const content = input.content.trim()
  if (!content) throw new Error('请先写一点内容。')
  const base = { id, capturedAt: timestamp, updatedAt: timestamp }

  switch (input.type) {
    case 'idea':
      return {
        ...base, type: 'idea', text: content, status: 'clarify',
        why: '', question: '', nextStep: '', parkingReason: '',
      }
    case 'link':
      return {
        ...base, type: 'link', url: content, platform: platformFor(content),
        title: input.title?.trim() ?? '', reason: input.reason?.trim() ?? '',
      }
    case 'tool':
      platformFor(content)
      return { ...base, type: 'tool', url: content }
    case 'memo': {
      const writtenAt = input.writtenAt ?? timestamp
      if (!isTimestamp(writtenAt)) throw new Error('请输入有效的写作时间。')
      const title = input.title?.trim()
      return { ...base, type: 'memo', text: content, writtenAt, ...(title && { title }) }
    }
    case 'note': {
      const originalDate = input.originalDate ?? ''
      if (!isNoteDate(originalDate)) throw new Error('请输入有效的原笔记日期。')
      return { ...base, type: 'note', excerpt: content, book: input.title?.trim() ?? '', originalDate }
    }
  }
}

export function updateEntry(library: Library, entry: Entry): Library {
  return { ...library, entries: library.entries.map((item) => item.id === entry.id ? entry : item) }
}

export interface FocusChange {
  previousId: string
  destination: Exclude<IdeaStatus, 'focus'>
}

export function editIdea(
  library: Library,
  id: string,
  fields: IdeaFields,
  status: IdeaStatus,
  replacement?: FocusChange,
  timestamp = new Date().toISOString(),
): Library {
  const idea = library.entries.find((entry): entry is Idea => entry.id === id && entry.type === 'idea')
  if (!idea) throw new Error('找不到这条想法。')

  const current = library.entries.find((entry) => entry.type === 'idea' && entry.status === 'focus' && entry.id !== id)
  if (status === 'focus' && current && current.id !== replacement?.previousId) {
    throw new Error('本周重点已经变化，请重新确认原来的想法移到哪里。')
  }

  const next = updateEntry(library, { ...idea, ...fields, status, updatedAt: timestamp })
  if (status === 'focus' && current?.type === 'idea' && replacement) {
    return updateEntry(next, { ...current, status: replacement.destination, updatedAt: timestamp })
  }
  return next
}

export function recordProgress(
  library: Library,
  ideaId: string,
  stage: ProgressStage,
  note: string,
  timestamp = new Date().toISOString(),
): Library {
  const idea = library.entries.find((entry): entry is Idea => entry.id === ideaId && entry.type === 'idea')
  if (!idea) throw new Error('找不到这条想法。')
  return updateEntry(library, { ...idea, progress: { stage, advancedAt: timestamp, note: note.trim() }, updatedAt: timestamp })
}

export function setReference(library: Library, ideaId: string, resourceId: string, linked: boolean, reason?: string): Library {
  const ideaExists = library.entries.some((entry) => entry.id === ideaId && entry.type === 'idea')
  const resourceExists = library.entries.some((entry) => entry.id === resourceId && entry.type !== 'idea')
  if (!ideaExists || !resourceExists) throw new Error('找不到要关联的想法或资料。')

  const references = library.references.filter((reference) => reference.ideaId !== ideaId || reference.resourceId !== resourceId)
  const previous = library.references.find((reference) => reference.ideaId === ideaId && reference.resourceId === resourceId)
  const annotation = reason?.trim() ?? previous?.reason
  if (linked) references.push(annotation ? { ideaId, resourceId, reason: annotation } : { ideaId, resourceId })
  return { ...library, references }
}

export function referencedEntries(library: Library, entry: Entry) {
  const isIdea = entry.type === 'idea'
  const ids = new Set(library.references
    .filter((reference) => isIdea ? reference.ideaId === entry.id : reference.resourceId === entry.id)
    .map((reference) => isIdea ? reference.resourceId : reference.ideaId))
  return library.entries.filter((candidate) => ids.has(candidate.id))
}

export function markReviewed(library: Library, id: string, timestamp = new Date().toISOString()): Library {
  const entry = library.entries.find((item) => item.id === id)
  if (!entry || (entry.type !== 'idea' && entry.type !== 'note')) throw new Error('找不到这条回顾记录。')
  return updateEntry(library, { ...entry, reviewedAt: timestamp, updatedAt: timestamp })
}

export function appendReflection(
  library: Library,
  entryId: string,
  text: string,
  id: string = crypto.randomUUID(),
  createdAt = new Date().toISOString(),
): Library {
  if (!text.trim()) throw new Error('请先写下你的感想。')
  if (!library.entries.some((entry) => entry.id === entryId && supportsReflections(entry))) {
    throw new Error('找不到可以追加感想的记录。')
  }
  return { ...library, reflections: [...library.reflections, { id, entryId, text: text.trim(), createdAt }] }
}

export function supportsReflections(entry: Entry): entry is Idea | ArchivableResource {
  return entry.type === 'idea' || isArchivableResource(entry)
}

export function recentEntries(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => b.capturedAt.localeCompare(a.capturedAt) || b.id.localeCompare(a.id))
}

const dayMs = 24 * 60 * 60 * 1000
export const ideaReviewCooldownDays = 7

export function ideaReviewWeight(idea: Idea, now = Date.now()) {
  const days = Math.max(0, Math.floor((now - Date.parse(idea.progress?.advancedAt ?? idea.capturedAt)) / dayMs))
  const progressPoints = idea.progress ? progressStages.indexOf(idea.progress.stage) + 1 : 0
  const idlePoints = days >= 30 ? 3 : days >= 14 ? 2 : days >= 7 ? 1 : 0
  return { days, progressPoints, idlePoints, total: progressPoints + idlePoints }
}

export type IdeaReviewWeight = ReturnType<typeof ideaReviewWeight>

function compareLastReview(a: Entry, b: Entry) {
  return (a.reviewedAt ?? '').localeCompare(b.reviewedAt ?? '') ||
    a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id)
}

export function reviewEntries(entries: Entry[], now = Date.now()) {
  const ideas = entries.filter((entry): entry is Idea => entry.type === 'idea' && !entry.archivedAt && entry.status !== 'focus' &&
    (!entry.reviewedAt || now - Date.parse(entry.reviewedAt) >= ideaReviewCooldownDays * dayMs))
    .map((entry) => ({ entry, weight: ideaReviewWeight(entry, now) }))
    .sort((a, b) => b.weight.total - a.weight.total || compareLastReview(a.entry, b.entry))

  return {
    ideas: ideas.slice(0, 2),
    notes: entries.filter((item): item is Note => item.type === 'note' && !item.archivedAt).sort(compareLastReview).slice(0, 2),
  }
}

type SearchFilters = {
  query: string
  type: 'all' | EntryType
  source: string
  archived?: boolean
}

export function findLibraryEntries(library: Library, { query, type, source, archived = false }: SearchFilters) {
  const entries = library.entries.filter((entry) => {
    if (Boolean(entry.archivedAt) !== archived) return false
    if (type === 'all' ? entry.type === 'tool' || entry.type === 'clip' : type !== entry.type) return false
    const entrySource = entry.type === 'link' ? entry.platform : entry.type === 'note' ? 'book:' + entry.book : entry.type
    return source === 'all' || source === entrySource
  })
  return searchEntries(entries, library.reflections, query)
}

export function searchEntries(entries: Entry[], reflections: Reflection[], query = '') {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean)
  const byEntry = new Map<string, string[]>()
  if (terms.length) for (const { entryId, text } of reflections) {
    const fields = byEntry.get(entryId)
    if (fields) fields.push(text)
    else byEntry.set(entryId, [text])
  }
  return recentEntries(entries).flatMap<{ entry: Entry; reflection?: string }>((entry) => {
    const extra = byEntry.get(entry.id) ?? []
    if (!matchesText(terms, entry, extra)) return []
    for (const field of extra) {
      const text = field.replace(/\s+/gu, ' ')
      const lower = text.toLocaleLowerCase()
      const index = terms.map((term) => lower.indexOf(term)).filter((match) => match >= 0).sort((a, b) => a - b)[0]
      if (index !== undefined) {
        const start = Math.max(0, index - 20)
        const end = start + 90
        return [{ entry, reflection: (start ? '…' : '') + text.slice(start, end) + (text.length > end ? '…' : '') }]
      }
    }
    return [{ entry }]
  })
}

export function matchesText(terms: string[], entry: Entry, extra: string[] = []) {
  const fields = (() => {
    switch (entry.type) {
      case 'idea': return [entry.text, entry.why, entry.question, entry.nextStep, entry.parkingReason, entry.progress?.note ?? '']
      case 'link': return [entry.title, entry.url, entry.reason]
      case 'note': return [entry.book, entry.excerpt, entry.location ?? '', entry.thoughts ?? '']
      case 'memo': return [entry.title ?? '', entry.text]
      case 'tool': return [entry.url]
      case 'clip': return [entry.note, entry.subtitle, formatClipTime(entry.second)]
    }
  })()
  const text = [...fields, ...extra].map((field) => field.toLocaleLowerCase())
  return terms.every((term) => text.some((field) => field.includes(term)))
}

export function formatClipTime(second: number) {
  const seconds = Math.floor(second)
  const hours = Math.floor(seconds / 3600)
  const part = (value: number) => String(value).padStart(2, '0')
  return (hours ? hours + ':' : '') + part(Math.floor(seconds / 60) % 60) + ':' + part(seconds % 60)
}

export function entryTitle(entry: Entry): string {
  switch (entry.type) {
    case 'idea': return entry.text
    case 'link': return entry.title || entry.url
    case 'note': return entry.book || markdownPreview(entry.excerpt) || entry.excerpt
    case 'memo': return entry.title?.trim() || markdownPreview(entry.text) || '随记'
    case 'tool': return entry.url
    case 'clip': return formatClipTime(entry.second) + (entry.note ? ' · ' + entry.note : '')
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const stamp = new Date(value)
  return Number.isFinite(stamp.getTime()) && stamp.toISOString() === value
}

export function isNoteDate(value: unknown): value is string {
  return value === '' || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    isTimestamp(value + 'T00:00:00.000Z'))
}

export function validEntry(value: unknown): value is Entry {
  if (!isRecord(value) || !isText(value.id) || !isTimestamp(value.capturedAt) || !isTimestamp(value.updatedAt)) return false
  if (value.reviewedAt !== undefined && !isTimestamp(value.reviewedAt)) return false
  if (value.canvas !== undefined && value.canvas !== null && !validCanvasPoint(value.canvas)) return false
  if (value.archivedAt !== undefined && (!isTimestamp(value.archivedAt) ||
      value.type === 'tool' || value.type === 'clip' || value.status === 'focus')) return false

  switch (value.type) {
    case 'idea':
      return isText(value.text) && statuses.some((status) => status === value.status) &&
        ['why', 'question', 'nextStep', 'parkingReason'].every((key) => typeof value[key] === 'string') &&
        (value.progress === undefined || validProgress(value.progress)) &&
        (value.horizon === undefined || horizons.some((horizon) => horizon === value.horizon))
    case 'link':
      if (!isText(value.url) || typeof value.title !== 'string' || typeof value.reason !== 'string') return false
      try {
        return value.platform === platformFor(value.url) && value.reviewedAt === undefined
      } catch {
        return false
      }
    case 'note':
      return isText(value.excerpt) && typeof value.book === 'string' && isNoteDate(value.originalDate) &&
        (value.location === undefined || typeof value.location === 'string') &&
        (value.thoughts === undefined || typeof value.thoughts === 'string')
    case 'memo':
      return isText(value.text) && isTimestamp(value.writtenAt) && value.reviewedAt === undefined &&
        (value.receivedAt === undefined || isTimestamp(value.receivedAt)) &&
        (value.title === undefined || typeof value.title === 'string')
    case 'tool':
      if (!isText(value.url) || value.reviewedAt !== undefined) return false
      try { platformFor(value.url); return true } catch { return false }
    case 'clip':
      return isText(value.linkId) && Number.isSafeInteger(value.second) && Number(value.second) >= 0 &&
        typeof value.note === 'string' && typeof value.subtitle === 'string' && value.reviewedAt === undefined &&
        (value.screenshot === undefined || isScreenshot(value.screenshot))
    default:
      return false
  }
}

function validCanvasPoint(value: unknown) {
  return isRecord(value) && Object.keys(value).length === 2 && [value.x, value.y].every((coordinate) =>
    typeof coordinate === 'number' && Number.isInteger(coordinate) && coordinate >= 0 && coordinate <= canvasCoordinateLimit)
}

export function isScreenshot(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2_800_000) return false
  const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match) return false
  const [, type, content] = match
  if (content.length % 4 !== 0) return false
  if (type === 'png') return content.startsWith('iVBORw0KGgo')
  if (type === 'jpeg') return content.startsWith('/9j/')
  return content.startsWith('UklGR') && atob(content.slice(0, 16)).slice(8) === 'WEBP'
}

function validProgress(value: unknown): value is IdeaProgress {
  return isRecord(value) && progressStages.some((stage) => stage === value.stage) &&
    isTimestamp(value.advancedAt) && typeof value.note === 'string'
}

export function exportBackup(library: Library) {
  return JSON.stringify({ format: 'idea-manager', version: 2, ...library }, null, 2) + '\n'
}

function parseRelations(raw: unknown, accepts: (id: string) => boolean): IdeaRelation[] | undefined {
  if (raw === undefined) return
  if (!Array.isArray(raw)) throw new Error('备份包含无效的连线。')
  const pairs = new Set<string>()
  return raw.map((item: unknown) => {
    if (!isRecord(item) || !isText(item.a) || !isText(item.b) || item.a >= item.b ||
        typeof item.reason !== 'string' || !accepts(item.a) || !accepts(item.b)) {
      throw new Error('备份包含无效的连线。')
    }
    const pair = JSON.stringify([item.a, item.b])
    if (pairs.has(pair)) throw new Error('备份包含重复的连线。')
    pairs.add(pair)
    return { a: item.a, b: item.b, reason: item.reason }
  })
}

function parseCanvasGroups(raw: unknown): CanvasGroup[] | undefined {
  if (raw === undefined) return
  if (!Array.isArray(raw)) throw new Error('备份包含无效的画布分组。')
  const ids = new Set<string>()
  return raw.map((item: unknown) => {
    if (!isRecord(item)) throw new Error('备份包含无效的画布分组。')
    const { id, title, x, y, width, height } = item
    if (!isText(id) || id.length > 200 || ids.has(id) || !isText(title) || title.length > canvasGroupTitleLimit ||
        typeof x !== 'number' || typeof y !== 'number' || typeof width !== 'number' || typeof height !== 'number' ||
        !validCanvasRect({ x, y, width, height })) throw new Error('备份包含无效的画布分组。')
    ids.add(id)
    return { id, title, x, y, width, height }
  })
}

export function parseBackup(text: string): Library {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('文件不是有效的 JSON 备份。')
  }
  if (!isRecord(raw) || raw.format !== 'idea-manager' || (raw.version !== 1 && raw.version !== 2) ||
      !Array.isArray(raw.entries) || !Array.isArray(raw.references) || !Array.isArray(raw.reflections)) {
    throw new Error('这不是受支持的拾念备份。')
  }

  const entries: Entry[] = []
  const byId = new Map<string, Entry>()
  let hasFocus = false
  for (const entry of raw.entries as unknown[]) {
    if (!validEntry(entry) || byId.has(entry.id)) throw new Error('备份包含无效或重复的记录。')
    if (entry.type === 'idea' && entry.status === 'focus') {
      if (hasFocus) throw new Error('备份包含多个本周重点。')
      hasFocus = true
    }
    entries.push(entry)
    byId.set(entry.id, entry)
  }

  const references: Reference[] = []
  for (const entry of entries) {
    if (entry.type === 'clip' && byId.get(entry.linkId)?.type !== 'link') throw new Error('视频片段缺少原视频链接。')
  }
  const pairs = new Set<string>()
  for (const item of raw.references as unknown[]) {
    if (!isRecord(item) || !isText(item.ideaId) || !isText(item.resourceId) ||
        (item.reason !== undefined && typeof item.reason !== 'string')) throw new Error('备份包含无效的关联。')
    const resource = byId.get(item.resourceId)
    const pair = JSON.stringify([item.ideaId, item.resourceId])
    if (byId.get(item.ideaId)?.type !== 'idea' || !resource || resource.type === 'idea' || pairs.has(pair)) {
      throw new Error('备份包含缺失目标或重复的关联。')
    }
    pairs.add(pair)
    references.push(item.reason === undefined ? { ideaId: item.ideaId, resourceId: item.resourceId } :
      { ideaId: item.ideaId, resourceId: item.resourceId, reason: item.reason })
  }

  const reflections: Reflection[] = []
  const reflectionIds = new Set<string>()
  for (const item of raw.reflections as unknown[]) {
    if (!isRecord(item) || !isText(item.id) || !isText(item.entryId) ||
        !isText(item.text) || !isTimestamp(item.createdAt) || reflectionIds.has(item.id)) {
      throw new Error('备份包含无效或重复的感想。')
    }
    const entry = byId.get(item.entryId)
    if (!entry || !supportsReflections(entry)) throw new Error('感想对应的想法、链接、随记或笔记不存在。')
    reflectionIds.add(item.id)
    reflections.push({ id: item.id, entryId: item.entryId, text: item.text, createdAt: item.createdAt })
  }

  const ideaRelations = parseRelations(raw.ideaRelations, (id) => byId.get(id)?.type === 'idea')
  const resourceRelations = parseRelations(raw.resourceRelations, (id) => byId.has(id) && byId.get(id)?.type !== 'idea')
  const canvasGroups = parseCanvasGroups(raw.canvasGroups)
  return { entries, references, reflections, ...(ideaRelations && { ideaRelations }),
    ...(resourceRelations && { resourceRelations }), ...(canvasGroups && { canvasGroups }) }
}
