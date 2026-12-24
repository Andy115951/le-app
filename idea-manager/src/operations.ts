import { z } from 'zod'
import { canvasCards, canvasGroupMove } from './canvas.ts'
import {
  appendReflection, canvasCoordinateLimit, canvasGroupMinimum, canvasGroupTitleLimit, createEntry, editIdea, entryTypes, horizons,
  isArchivableResource, isNoteDate, isScreenshot, isTimestamp, validCanvasRect,
  markReviewed, platformFor, progressStages, recordProgress, searchEntries, setReference, statuses, updateEntry,
  type Entry, type Idea, type IdeaRelation, type Library, type VideoClip,
} from './model.ts'

export const recordId = z.string().min(1).max(200)
export const revisionSchema = z.number().int().nonnegative()
const text = z.string().max(100_000)
const nonEmpty = text.trim().min(1)
const stamp = z.string().refine(isTimestamp)
const date = z.string().refine(isNoteDate)
const screenshot = z.string().refine(isScreenshot, '请使用不超过 2 MB 的 PNG、JPEG 或 WebP 截图。')
const optionalReason = text.optional()
const coordinate = z.number().int().min(0).max(canvasCoordinateLimit)
const canvasPoint = z.strictObject({ x: coordinate, y: coordinate })
const groupBounds = canvasPoint.extend({
  width: coordinate.min(canvasGroupMinimum.width),
  height: coordinate.min(canvasGroupMinimum.height),
}).refine(validCanvasRect, '分组框超出了画布范围。')
const capture = z.strictObject({
  type: z.enum(['idea', 'link', 'note', 'memo', 'tool']),
  content: nonEmpty,
  title: text.optional(),
  reason: optionalReason,
  writtenAt: stamp.optional(),
  originalDate: date.optional(),
})
export const mobileWriteSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('capture'), id: z.uuid(), createdAt: stamp,
    input: capture.extend({ type: z.enum(['idea', 'memo', 'link', 'note']) }), parentId: recordId.optional() })
    .refine(({ input, parentId }) => !parentId || input.type === 'idea', { path: ['parentId'] }),
  z.strictObject({ op: z.literal('reflection'), id: z.uuid(), createdAt: stamp, entryId: recordId, text: nonEmpty }),
])
export type MobileWrite = z.infer<typeof mobileWriteSchema>

export function applyMobileWrite(library: Library, command: MobileWrite): Library {
  if (command.op === 'reflection') {
    if (library.reflections.some(({ id }) => id === command.id)) return library
    return appendReflection(library, command.entryId, command.text, command.id, command.createdAt)
  }
  if (library.entries.some(({ id }) => id === command.id)) return library
  const entry = { ...createEntry(command.input, command.id, command.createdAt), canvas: null }
  return addCapture(library, entry, command.parentId)
}

const ideaFields = z.strictObject({
  why: text.optional(), question: text.optional(), nextStep: text.optional(), parkingReason: text.optional(),
})
const focusChange = z.strictObject({ previousId: recordId, destination: z.enum(['clarify', 'parked']) })
const resourcePatch = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('link'), url: text.optional(), title: text.optional(), reason: optionalReason }),
  z.strictObject({
    type: z.literal('note'), excerpt: nonEmpty.optional(), book: text.optional(),
    originalDate: date.optional(), location: text.optional(), thoughts: text.optional(),
  }),
  z.strictObject({ type: z.literal('memo'), title: text.optional(), text: nonEmpty.optional(), writtenAt: stamp.optional() }),
  z.strictObject({ type: z.literal('tool'), url: nonEmpty }),
])
const clipFields = z.strictObject({
  second: z.number().int().nonnegative(),
  note: text,
  subtitle: text,
  screenshot: screenshot.optional(),
})
const batchItemSchema = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('capture'), input: capture, parentId: recordId.optional(), relationReason: optionalReason,
    position: canvasPoint.optional() }),
  z.strictObject({ op: z.literal('setCanvas'), id: recordId, position: canvasPoint.nullable() }),
  z.strictObject({ op: z.literal('saveCanvasGroup'), id: recordId.optional(), title: z.string().trim().min(1).max(canvasGroupTitleLimit), bounds: groupBounds }),
  z.strictObject({ op: z.literal('moveCanvasGroup'), id: recordId, position: canvasPoint }),
  z.strictObject({ op: z.literal('removeCanvasGroup'), id: recordId }),
  z.strictObject({ op: z.literal('canvasRelation'), from: recordId, to: recordId, linked: z.boolean(), reason: optionalReason }),
  z.strictObject({
    op: z.literal('editIdea'), id: recordId, text: nonEmpty.optional(), fields: ideaFields.optional(),
    status: z.enum(statuses).optional(), horizon: z.enum(horizons).nullable().optional(), replacement: focusChange.optional(),
  }),
  z.strictObject({ op: z.literal('archiveIdea'), id: recordId, archive: z.boolean() }),
  z.strictObject({ op: z.literal('archiveResource'), id: recordId, archive: z.boolean() }),
  z.strictObject({ op: z.literal('editResource'), id: recordId, patch: resourcePatch }),
  z.strictObject({ op: z.literal('progress'), id: recordId, stage: z.enum(progressStages), note: text }),
  z.strictObject({
    op: z.literal('reference'), ideaId: recordId, resourceId: recordId, linked: z.boolean(), reason: optionalReason,
  }),
  z.strictObject({
    op: z.literal('ideaRelation'), ideaId: recordId, otherId: recordId, linked: z.boolean(), reason: optionalReason,
  }),
  z.strictObject({ op: z.literal('review'), id: recordId }),
  z.strictObject({ op: z.literal('reflection'), id: recordId, text: nonEmpty }),
  z.strictObject({ op: z.literal('saveClip'), linkId: recordId, id: recordId.optional(), fields: clipFields }),
])
export const batchSchema = z.strictObject({ op: z.literal('batch'), commands: z.array(batchItemSchema).min(1).max(50) })
export const commandSchema = z.discriminatedUnion('op', [
  ...batchItemSchema.options,
  z.strictObject({ op: z.literal('removeResource'), id: recordId, confirm: z.literal(true) }),
  batchSchema,
])
export type Command = z.infer<typeof commandSchema>

export const paginationSchema = z.strictObject({
  offset: z.number().int().min(0).max(1_000_000).default(0),
  limit: z.number().int().min(1).max(100).default(25),
})

export const listSchema = paginationSchema.extend({
  type: z.enum(entryTypes).optional(),
  query: z.string().max(1000).optional(),
  status: z.enum(statuses).optional(),
  horizon: z.enum(horizons).optional(),
  archived: z.enum(['active', 'archived', 'all']).default('active'),
  linkId: recordId.optional(),
})

export function listEntries(library: Library, input: z.input<typeof listSchema>) {
  const { type, query, status, horizon, archived, linkId, offset, limit } = listSchema.parse(input)
  const candidates = library.entries.filter((entry) => {
    if ((type && entry.type !== type) || (linkId && (entry.type !== 'clip' || entry.linkId !== linkId))) return false
    if (archived !== 'all' && Boolean(entry.archivedAt) !== (archived === 'archived')) return false
    if (entry.type === 'idea') {
      if (status && entry.status !== status || horizon && entry.horizon !== horizon) return false
    } else if (status || horizon) return false
    return true
  })
  const entries = searchEntries(candidates, library.reflections, query).map(({ entry }) => entry)
  return { items: entries.slice(offset, offset + limit).map(withoutScreenshot), total: entries.length, offset, limit }
}

function withoutScreenshot(entry: Entry) {
  if (entry.type !== 'clip') return entry
  const { screenshot, ...rest } = entry
  return { ...rest, hasScreenshot: Boolean(screenshot) }
}

export function entryDetails(library: Library, id: string) {
  const entry = getEntry(library, id)
  return {
    entry,
    references: library.references.filter((reference) => reference.ideaId === id || reference.resourceId === id),
    ideaRelations: library.ideaRelations?.filter(({ a, b }) => a === id || b === id) ?? [],
    resourceRelations: library.resourceRelations?.filter(({ a, b }) => a === id || b === id) ?? [],
    reflections: library.reflections.filter((item) => item.entryId === id),
    clips: library.entries.filter((item) => item.type === 'clip' && item.linkId === id).slice(0, 25).map(withoutScreenshot),
  }
}

function getEntry(library: Library, id: string) {
  const entry = library.entries.find((item) => item.id === id)
  if (!entry) throw new Error('找不到这条记录。')
  return entry
}

function getIdea(library: Library, id: string): Idea {
  const entry = getEntry(library, id)
  if (entry.type !== 'idea') throw new Error('请选择一条想法。')
  return entry
}

function addCapture(library: Library, entry: Entry, parentId?: string, reason?: string): Library {
  const next = { ...library, entries: [entry, ...library.entries] }
  if (!parentId) return next
  const parent = getEntry(library, parentId)
  if (entry.type !== 'idea') throw new Error('只有新想法可以指定来源。')
  if (parent.type === 'idea') return relateIdeas(next, entry.id, parent.id, true, reason)
  if (!isArchivableResource(parent)) throw new Error('请选择想法、链接、随记或书摘作为来源。')
  return setReference(next, entry.id, parent.id, true, reason)
}

function relateIdeas(library: Library, ideaId: string, otherId: string, linked: boolean, reason?: string) {
  if (ideaId === otherId) throw new Error('请选择另一条想法。')
  getIdea(library, ideaId)
  getIdea(library, otherId)
  return { ...library, ideaRelations: setPair(library.ideaRelations, ideaId, otherId, linked, reason) }
}

function setPair(relations: IdeaRelation[] = [], first: string, second: string, linked: boolean, reason?: string) {
  const [a, b] = [first, second].sort()
  const previous = relations.find((item) => item.a === a && item.b === b)
  const next = relations.filter((item) => item.a !== a || item.b !== b)
  if (linked) next.push({ a, b, reason: reason?.trim() ?? previous?.reason ?? '' })
  return next
}

function connectCanvas(library: Library, { from, to, linked, reason }: Extract<Command, { op: 'canvasRelation' }>) {
  if (from === to) throw new Error('请选择两张不同的卡片。')
  const first = getEntry(library, from)
  const second = getEntry(library, to)
  if (first.type === 'idea' && second.type === 'idea') return relateIdeas(library, from, to, linked, reason)
  if (first.type === 'idea') return setReference(library, from, to, linked, reason)
  if (second.type === 'idea') return setReference(library, to, from, linked, reason)
  return { ...library, resourceRelations: setPair(library.resourceRelations, from, to, linked, reason) }
}

function getCanvasGroup(library: Library, id: string) {
  const group = library.canvasGroups?.find((item) => item.id === id)
  if (!group) throw new Error('找不到这个分组。')
  return group
}

function editResource(library: Library, command: Extract<Command, { op: 'editResource' }>, now: string) {
  const entry = getEntry(library, command.id)
  const { patch } = command
  if (entry.type === 'link' && patch.type === 'link') {
    const url = patch.url?.trim() ?? entry.url
    return updateEntry(library, { ...entry, ...patch, url, platform: platformFor(url), updatedAt: now })
  }
  if (entry.type === 'tool' && patch.type === 'tool') {
    platformFor(patch.url)
    return updateEntry(library, { ...entry, url: patch.url, updatedAt: now })
  }
  if (entry.type === 'note' && patch.type === 'note') return updateEntry(library, { ...entry, ...patch, updatedAt: now })
  if (entry.type === 'memo' && patch.type === 'memo') {
    const { title, ...fields } = patch
    const next = { ...entry, ...fields, updatedAt: now }
    if (title !== undefined) {
      if (title.trim()) next.title = title.trim()
      else delete next.title
    }
    return updateEntry(library, next)
  }
  throw new Error('资料类型与操作不匹配。')
}

function saveClip(library: Library, command: Extract<Command, { op: 'saveClip' }>, now: string) {
  if (getEntry(library, command.linkId).type !== 'link') throw new Error('请先保存原视频链接。')
  const previous = command.id ? getEntry(library, command.id) : undefined
  if (previous && (previous.type !== 'clip' || previous.linkId !== command.linkId)) {
    throw new Error('视频片段不属于这条链接。')
  }
  const entry: VideoClip = {
    id: previous?.id ?? crypto.randomUUID(), type: 'clip', linkId: command.linkId,
    capturedAt: previous?.capturedAt ?? now, updatedAt: now, ...command.fields,
    ...(previous?.canvas !== undefined && { canvas: previous.canvas }),
  }
  const next = previous ? updateEntry(library, entry) : { ...library, entries: [entry, ...library.entries] }
  return { next, id: entry.id }
}

export function applyCommand(library: Library, command: Exclude<Command, { op: 'batch' }>,
  now = new Date().toISOString()): { next: Library; id?: string } {
  switch (command.op) {
    case 'capture': {
      const entry = createEntry(command.input, undefined, now)
      if (command.position) entry.canvas = command.position
      const next = addCapture(library, entry, command.parentId, command.relationReason)
      return { next, id: entry.id }
    }
    case 'setCanvas': {
      const entry = getEntry(library, command.id)
      return { next: updateEntry(library, { ...entry, canvas: command.position }) }
    }
    case 'saveCanvasGroup': {
      const groups = library.canvasGroups ?? []
      if (command.id) getCanvasGroup(library, command.id)
      const id = command.id ?? crypto.randomUUID()
      const group = { id, title: command.title, ...command.bounds }
      const canvasGroups = command.id ? groups.map((item) => item.id === id ? group : item) : [...groups, group]
      return { next: { ...library, canvasGroups }, id }
    }
    case 'moveCanvasGroup': {
      const existing = getCanvasGroup(library, command.id)
      const { group, positions } = canvasGroupMove(existing, canvasCards(library), command.position)
      return { next: { ...library, canvasGroups: library.canvasGroups!.map((item) => item.id === group.id ? group : item),
        entries: library.entries.map((entry) => {
          const position = positions.get(entry.id)
          return position ? { ...entry, canvas: position } : entry
        }) } }
    }
    case 'removeCanvasGroup': {
      getCanvasGroup(library, command.id)
      return { next: { ...library, canvasGroups: library.canvasGroups!.filter((item) => item.id !== command.id) } }
    }
    case 'canvasRelation': return { next: connectCanvas(library, command) }
    case 'editIdea': {
      const idea = getIdea(library, command.id)
      if (idea.archivedAt && command.status === 'focus') throw new Error('先恢复这条想法，再设为本周重点。')
      const staged = updateEntry(library, {
        ...idea, text: command.text ?? idea.text,
        horizon: command.horizon === null ? undefined : command.horizon ?? idea.horizon,
      })
      return { next: editIdea(staged, idea.id, { ...ideaFieldsFor(idea), ...command.fields },
        command.status ?? idea.status, command.replacement, now) }
    }
    case 'archiveIdea': {
      const idea = getIdea(library, command.id)
      return { next: updateEntry(library, {
        ...idea, updatedAt: now, archivedAt: command.archive ? idea.archivedAt ?? now : undefined,
        status: command.archive && idea.status === 'focus' ? 'clarify' : idea.status,
      }) }
    }
    case 'archiveResource': {
      const entry = getEntry(library, command.id)
      if (!isArchivableResource(entry)) throw new Error('请选择随记、链接或读书笔记。')
      return { next: updateEntry(library, {
        ...entry, updatedAt: now, archivedAt: command.archive ? entry.archivedAt ?? now : undefined,
      }) }
    }
    case 'editResource': return { next: editResource(library, command, now) }
    case 'progress': return { next: recordProgress(library, command.id, command.stage, command.note, now) }
    case 'reference': return { next: setReference(library, command.ideaId, command.resourceId, command.linked, command.reason) }
    case 'ideaRelation': return { next: relateIdeas(library, command.ideaId, command.otherId, command.linked, command.reason) }
    case 'review': return { next: markReviewed(library, command.id, now) }
    case 'reflection': return { next: appendReflection(library, command.id, command.text, undefined, now) }
    case 'saveClip': return saveClip(library, command, now)
    case 'removeResource': {
      const entry = getEntry(library, command.id)
      if (entry.type !== 'tool' && entry.type !== 'clip') throw new Error('仅支持移除工具链接或视频片段。')
      return { next: { ...library, entries: library.entries.filter(({ id }) => id !== command.id),
        references: library.references.filter(({ resourceId }) => resourceId !== command.id),
        ...(library.resourceRelations && { resourceRelations: library.resourceRelations.filter(({ a, b }) => a !== command.id && b !== command.id) }),
      } }
    }
  }
}

function ideaFieldsFor(idea: Idea) {
  return { why: idea.why, question: idea.question, nextStep: idea.nextStep, parkingReason: idea.parkingReason }
}

export const mobileMemoSchema = z.strictObject({ id: z.uuid(), text: nonEmpty, writtenAt: stamp })
