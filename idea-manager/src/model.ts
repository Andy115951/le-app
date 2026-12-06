export const statuses = ['clarify', 'focus', 'parked'] as const
export const platforms = ['wechat', 'x', 'web'] as const
export const progressStages = ['started', 'usable', 'finishing'] as const
export type IdeaStatus = (typeof statuses)[number]
export type Platform = (typeof platforms)[number]
export type ProgressStage = (typeof progressStages)[number]

interface IdeaProgress {
  stage: ProgressStage
  advancedAt: string
  note: string
}

interface EntryBase {
  id: string
  capturedAt: string
  updatedAt: string
  reviewedAt?: string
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
}

export type Entry = Idea | SavedLink | Note
export type Resource = SavedLink | Note
export type EntryType = Entry['type']

export interface Reference {
  ideaId: string
  resourceId: string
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
}

export const emptyLibrary: Library = { entries: [], references: [], reflections: [] }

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

type Capture = {
  type: EntryType
  content: string
  title?: string
  reason?: string
  originalDate?: string
}

export function createEntry(input: Capture, id = crypto.randomUUID(), timestamp = new Date().toISOString()): Entry {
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

export function setReference(library: Library, ideaId: string, resourceId: string, linked: boolean): Library {
  const ideaExists = library.entries.some((entry) => entry.id === ideaId && entry.type === 'idea')
  const resourceExists = library.entries.some((entry) => entry.id === resourceId && entry.type !== 'idea')
  if (!ideaExists || !resourceExists) throw new Error('找不到要关联的想法或资料。')

  const references = library.references.filter((reference) => reference.ideaId !== ideaId || reference.resourceId !== resourceId)
  if (linked) references.push({ ideaId, resourceId })
  return { ...library, references }
}

export function markReviewed(library: Library, id: string, timestamp = new Date().toISOString()): Library {
  const entry = library.entries.find((item) => item.id === id)
  if (!entry || entry.type === 'link') throw new Error('找不到这条回顾记录。')
  return updateEntry(library, { ...entry, reviewedAt: timestamp, updatedAt: timestamp })
}

export function appendReflection(
  library: Library,
  entryId: string,
  text: string,
  id = crypto.randomUUID(),
  createdAt = new Date().toISOString(),
): Library {
  if (!text.trim()) throw new Error('请先写下你的感想。')
  if (!library.entries.some((entry) => entry.id === entryId && entry.type !== 'link')) {
    throw new Error('找不到这条回顾记录。')
  }
  return { ...library, reflections: [...library.reflections, { id, entryId, text: text.trim(), createdAt }] }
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
  const ideas = entries.filter((entry): entry is Idea => entry.type === 'idea' && entry.status !== 'focus' &&
    (!entry.reviewedAt || now - Date.parse(entry.reviewedAt) >= ideaReviewCooldownDays * dayMs))
    .map((entry) => ({ entry, weight: ideaReviewWeight(entry, now) }))
    .sort((a, b) => b.weight.total - a.weight.total || compareLastReview(a.entry, b.entry))

  return {
    ideas: ideas.slice(0, 2),
    notes: entries.filter((item): item is Note => item.type === 'note').sort(compareLastReview).slice(0, 2),
  }
}

type SearchFilters = {
  query: string
  type: 'all' | Resource['type']
  source: string
}

export function findResources(entries: Entry[], { query, type, source }: SearchFilters): Resource[] {
  const terms = query.trim().toLocaleLowerCase().split(/\s+/u).filter(Boolean)
  return recentEntries(entries).filter((entry): entry is Resource => {
    if (entry.type === 'idea' || (type !== 'all' && type !== entry.type)) return false
    const entrySource = entry.type === 'link' ? entry.platform : 'book:' + entry.book
    if (source !== 'all' && source !== entrySource) return false
    const fields = entry.type === 'link' ? [entry.title, entry.url, entry.reason] : [entry.book, entry.excerpt]
    return terms.every((term) => fields.some((field) => field.toLocaleLowerCase().includes(term)))
  })
}

export function entryTitle(entry: Entry): string {
  switch (entry.type) {
    case 'idea': return entry.text
    case 'link': return entry.title || entry.url
    case 'note': return entry.book || entry.excerpt
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const stamp = new Date(value)
  return Number.isFinite(stamp.getTime()) && stamp.toISOString() === value
}

export function isNoteDate(value: unknown): value is string {
  return value === '' || (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    isTimestamp(value + 'T00:00:00.000Z'))
}

function validEntry(value: unknown): value is Entry {
  if (!isRecord(value) || !isText(value.id) || !isTimestamp(value.capturedAt) || !isTimestamp(value.updatedAt)) return false
  if (value.reviewedAt !== undefined && !isTimestamp(value.reviewedAt)) return false

  switch (value.type) {
    case 'idea':
      return isText(value.text) && statuses.some((status) => status === value.status) &&
        ['why', 'question', 'nextStep', 'parkingReason'].every((key) => typeof value[key] === 'string') &&
        (value.progress === undefined || validProgress(value.progress))
    case 'link':
      if (!isText(value.url) || typeof value.title !== 'string' || typeof value.reason !== 'string') return false
      try {
        return value.platform === platformFor(value.url) && value.reviewedAt === undefined
      } catch {
        return false
      }
    case 'note':
      return isText(value.excerpt) && typeof value.book === 'string' && isNoteDate(value.originalDate)
    default:
      return false
  }
}

function validProgress(value: unknown): value is IdeaProgress {
  return isRecord(value) && progressStages.some((stage) => stage === value.stage) &&
    isTimestamp(value.advancedAt) && typeof value.note === 'string'
}

export function exportBackup(library: Library) {
  return JSON.stringify({ format: 'idea-manager', version: 1, ...library }, null, 2) + '\n'
}

export function parseBackup(text: string): Library {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('文件不是有效的 JSON 备份。')
  }
  if (!isRecord(raw) || raw.format !== 'idea-manager' || raw.version !== 1 ||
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
  const pairs = new Set<string>()
  for (const item of raw.references as unknown[]) {
    if (!isRecord(item) || !isText(item.ideaId) || !isText(item.resourceId)) throw new Error('备份包含无效的关联。')
    const resource = byId.get(item.resourceId)
    const pair = JSON.stringify([item.ideaId, item.resourceId])
    if (byId.get(item.ideaId)?.type !== 'idea' || !resource || resource.type === 'idea' || pairs.has(pair)) {
      throw new Error('备份包含缺失目标或重复的关联。')
    }
    pairs.add(pair)
    references.push({ ideaId: item.ideaId, resourceId: item.resourceId })
  }

  const reflections: Reflection[] = []
  const reflectionIds = new Set<string>()
  for (const item of raw.reflections as unknown[]) {
    if (!isRecord(item) || !isText(item.id) || !isText(item.entryId) ||
        !isText(item.text) || !isTimestamp(item.createdAt) || reflectionIds.has(item.id)) {
      throw new Error('备份包含无效或重复的感想。')
    }
    const entry = byId.get(item.entryId)
    if (!entry || entry.type === 'link') throw new Error('感想对应的想法或读书笔记不存在。')
    reflectionIds.add(item.id)
    reflections.push({ id: item.id, entryId: item.entryId, text: item.text, createdAt: item.createdAt })
  }

  return { entries, references, reflections }
}
