import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openRepository, ServiceError } from '../server/repository.ts'
import { createEntry, emptyLibrary, entryTitle, reviewEntries, type Idea, type Memo } from '../src/model.ts'
import { commandSchema } from '../src/operations.ts'

const at = '2026-01-12T04:00:00.000Z'

test('memo titles and reflections survive writes and backups, and an empty title restores the preview', () => {
  const store = openRepository(':memory:')
  const restored = openRepository(':memory:')
  const body = '| Place | Observation |\n| --- | --- |\n| Rivers | Shade |'
  try {
    const initial = store.write({ op: 'capture', input: {
      type: 'memo', content: body, title: '  Walking notes  ', writtenAt: at,
    }, position: { x: 35, y: 90 } }, 0)
    assert.equal(entryTitle(store.detail(initial.id!).entry), 'Walking notes')
    const organized = store.write(commandSchema.parse({ op: 'batch', commands: [
      { op: 'editResource', id: initial.id, patch: { type: 'memo', title: 'Route observations' } },
      { op: 'reflection', id: initial.id, text: 'A later fictional observation' },
    ] }), initial.revision)
    assert.equal(store.canvas({ offset: 0, limit: 25 }).items[0].title, 'Route observations')
    assert.equal(store.entries({ type: 'memo', query: 'observations rivers' }).total, 1)
    const record = store.detail(initial.id!)
    assert.equal((record.entry as Memo).text, body)
    assert.equal((record.entry as Memo).writtenAt, at)
    assert.equal(record.reflections.length, 1)
    assert.equal(reviewEntries(organized.library.entries).notes.length, 0)
    const backup = store.backup().text
    const { approval } = restored.approveRestore(backup, 0)
    restored.restore(backup, 0, approval)
    assert.deepEqual(restored.detail(initial.id!).reflections, record.reflections)
    assert.equal((restored.detail(initial.id!).entry as Memo).title, 'Route observations')
    store.write({ op: 'editResource', id: initial.id!, patch: { type: 'memo', title: '' } }, organized.revision)
    assert.equal((store.detail(initial.id!).entry as Memo).title, undefined)
    assert.equal(entryTitle(store.detail(initial.id!).entry), 'Place · Observation')
  } finally {
    restored.close()
    store.close()
  }
})

test('moving a group moves its visible members, and removing the group preserves cards and connections', () => {
  const store = openRepository(':memory:')
  const restored = openRepository(':memory:')
  try {
    const placed = store.write({ op: 'batch', commands: [
      { op: 'capture', input: { type: 'memo', content: 'A fictional observation' }, position: { x: 90, y: 100 } },
      { op: 'capture', input: { type: 'note', content: 'A fictional excerpt' }, position: { x: 365, y: 100 } },
      { op: 'capture', input: { type: 'idea', content: 'A separate idea' }, position: { x: 760, y: 100 } },
      { op: 'saveCanvasGroup', title: 'Examples', bounds: { x: 55, y: 50, width: 570, height: 230 } },
    ] }, 0)
    const [memo, note, idea, group] = placed.ids! as string[]
    const connected = store.write({ op: 'batch', commands: [
      { op: 'canvasRelation', from: memo, to: note, linked: true, reason: 'A common topic' },
      { op: 'canvasRelation', from: note, to: memo, linked: true },
      { op: 'canvasRelation', from: memo, to: idea, linked: true },
      { op: 'moveCanvasGroup', id: group, position: { x: 210, y: 470 } },
    ] }, placed.revision)
    const board = store.canvas({ offset: 0, limit: 25 })
    assert.deepEqual(board.groups[0].cardIds, [memo, note])
    assert.deepEqual(board.items.find((item) => item.id === memo)?.position, { x: 245, y: 520 })
    assert.deepEqual(board.items.find((item) => item.id === idea)?.position, { x: 760, y: 100 })
    assert.deepEqual(store.detail(note).resourceRelations.map(({ reason }) => reason), ['A common topic'])
    assert.equal(store.detail(idea).references[0].resourceId, memo)
    const backup = store.backup().text
    const { approval } = restored.approveRestore(backup, 0)
    restored.restore(backup, 0, approval)
    assert.deepEqual(restored.canvas({ offset: 0, limit: 25 }).groups, board.groups)
    store.write({ op: 'removeCanvasGroup', id: group }, connected.revision)
    assert.equal(store.canvas({ offset: 0, limit: 25 }).groups.length, 0)
    assert.equal(store.canvas({ offset: 0, limit: 25 }).connections.length, 2)
    assert.equal(store.canvas({ offset: 0, limit: 25 }).total, 3)
  } finally {
    restored.close()
    store.close()
  }
})

test('a library with a group alone requires removal before restoring into it', () => {
  const store = openRepository(':memory:')
  try {
    const empty = store.backup().text
    store.write({ op: 'saveCanvasGroup', title: 'An empty frame', bounds: { x: 0, y: 0, width: 220, height: 180 } }, 0)
    assert.throws(() => store.approveRestore(empty, 1), (error) => error instanceof ServiceError && error.status === 409)
  } finally { store.close() }
})

test('organizing canvas entries in a batch commits once and rolls back on a failing item', () => {
  const store = openRepository(':memory:')
  try {
    const idea = store.write({ op: 'capture', input: { type: 'idea', content: 'A sample idea' } }, 0)
    const link = store.write({ op: 'capture', input: {
      type: 'link', content: 'https://example.org/article', title: 'A sample article',
    }, position: { x: 12, y: 95 } }, idea.revision)
    const move = { op: 'setCanvas', id: idea.id!, position: { x: 400, y: 82 } } as const
    const remark = { op: 'editResource', id: link.id!, patch: { type: 'link', reason: 'Useful for the sample idea' } } as const
    const relation = { op: 'reference', ideaId: idea.id!, resourceId: link.id!, linked: true } as const
    const previous = store.snapshot()
    assert.throws(() => store.write({ op: 'batch', commands: [move, { ...relation, resourceId: 'missing' }] }, link.revision))
    assert.deepEqual(store.snapshot(), previous)
    assert.throws(() => store.write({ op: 'batch', commands: [move, remark] }, idea.revision),
      (error) => error instanceof ServiceError && error.status === 409)
    assert.equal(commandSchema.safeParse({ op: 'batch', commands: Array(51).fill(move) }).success, false)
    assert.equal(commandSchema.safeParse({ op: 'batch', commands: [{ op: 'removeResource', id: link.id, confirm: true }] }).success, false)
    const saved = store.write({ op: 'batch', commands: [move, remark, relation] }, link.revision)
    assert.equal(saved.revision, link.revision + 1)
    assert.deepEqual(saved.ids, [null, null, null])
    const canvas = store.canvas({ offset: 0, limit: 25 })
    assert.deepEqual(canvas.items.find((item) => item.id === idea.id)?.position, move.position)
    assert.equal(canvas.items.find((item) => item.id === link.id)?.title, 'A sample article')
    assert.equal(canvas.connections.length, 1)
  } finally { store.close() }
})

test('archiving a placed note hides it from ordinary searches and review and preserves its placement', () => {
  const store = openRepository(':memory:')
  try {
    const position = { x: 318, y: 120 }
    const entry = store.write({ op: 'capture', input: { type: 'note', content: 'A fictional excerpt' }, position }, 0)
    const archived = store.write({ op: 'archiveResource', id: entry.id!, archive: true }, entry.revision)
    assert.equal(store.entries({ type: 'note' }).total, 0)
    assert.equal(store.entries({ type: 'note', archived: 'archived' }).items[0].id, entry.id)
    assert.equal(store.canvas({ offset: 0, limit: 25 }).total, 0)
    store.previewBackup(store.backup().text)
    store.write({ op: 'archiveResource', id: entry.id!, archive: false }, archived.revision)
    assert.deepEqual(store.canvas({ offset: 0, limit: 25 }).items[0].position, position)
  } finally { store.close() }
})

test('validated migration restores v1 IDs, dates, associations and reflections atomically', () => {
  const directory = mkdtempSync(join(tmpdir(), 'shinian-test-'))
  const path = join(directory, 'library.sqlite')
  let store = openRepository(path)
  const idea = { ...createEntry({ type: 'idea', content: 'Fictional research' }, 'idea-a', at), reviewedAt: at }
  const note = createEntry({ type: 'note', content: 'Sample excerpt', title: 'A fictional book', originalDate: '2025-06-03' }, 'book-a', at)
  const library = {
    entries: [idea, note], references: [{ ideaId: idea.id, resourceId: note.id }],
    reflections: [{ id: 'review-a', entryId: idea.id, text: 'A later thought', createdAt: at }],
  }
  const backup = JSON.stringify({ format: 'idea-manager', version: 1, ...library })
  try {
    assert.throws(() => store.approveRestore('{"invalid":true}', 0))
    assert.deepEqual(store.snapshot(), { library: emptyLibrary, revision: 0 })
    const { approval } = store.approveRestore(backup, 0)
    assert.throws(() => store.restore(backup + ' ', 0, approval))
    assert.deepEqual(store.restore(backup, 0, approval).library, library)
    assert.throws(() => store.restore(backup, 0, approval))
    store.close()
    store = openRepository(path)
    assert.deepEqual(store.snapshot(), { library, revision: 1 })
    assert.throws(() => store.approveRestore(backup, 1))
  } finally {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('shared writes preserve focus, relation symmetry, and reject stale revisions', () => {
  const store = openRepository(':memory:')
  try {
    const about = store.write({ op: 'capture', input: { type: 'idea', content: 'Study paper models' } }, 0)
    const chosen = store.write({ op: 'editIdea', id: about.id!, horizon: 'long', status: 'focus' }, about.revision)
    const child = store.write({ op: 'capture', input: { type: 'idea', content: 'Fold one shape' }, parentId: about.id }, chosen.revision)
    const linked = store.write({ op: 'ideaRelation', ideaId: child.id!, otherId: about.id!, linked: true, reason: 'A sample' }, child.revision)
    assert.equal(linked.library.ideaRelations?.length, 1)
    assert.deepEqual(store.detail(child.id!).ideaRelations, store.detail(about.id!).ideaRelations)
    assert.equal(store.entries({ horizon: 'long' }).items[0].id, about.id)
    assert.throws(() => store.write({ op: 'editIdea', id: child.id!, status: 'focus' }, linked.revision))
    assert.throws(() => store.write({ op: 'editIdea', id: about.id!, fields: { why: 'Stale' } }, chosen.revision),
      (error) => error instanceof ServiceError && error.status === 409)
    const archived = store.write({ op: 'archiveIdea', id: about.id!, archive: true }, linked.revision)
    assert.equal(store.entries({ archived: 'archived' }).total, 1)
    const reopened = store.write({ op: 'archiveIdea', id: about.id!, archive: false }, archived.revision)
    assert.equal((reopened.library.entries.find(({ id }) => id === about.id) as Idea).status, 'clarify')
  } finally { store.close() }
})

test('late mobile retries return original receipts and preserve desktop edits', () => {
  const store = openRepository(':memory:')
  try {
    const note = { id: '600de3d3-145e-449e-a639-de755c2de297', text: 'A sample phone memo', writtenAt: at }
    const receipt = store.acceptMemo(note)
    assert.deepEqual(store.acceptMemo(note), receipt)
    const edited = store.write({ op: 'editResource', id: note.id, patch: { type: 'memo', text: 'Edited on desktop' } }, 1)
    assert.deepEqual(store.acceptMemo(note), receipt)
    assert.equal(store.snapshot().revision, edited.revision)
    const saved = store.snapshot().library.entries[0] as Memo
    assert.equal(saved.writtenAt, at)
    assert.equal(saved.text, 'Edited on desktop')
    assert.equal(saved.receivedAt, receipt.receivedAt)
  } finally { store.close() }
})

test('canvas placement and hiding survive backup without changing idea content or progress', () => {
  const store = openRepository(':memory:')
  const restored = openRepository(':memory:')
  try {
    const old = store.write({ op: 'capture', input: { type: 'idea', content: 'Study a fictional garden' } }, 0)
    const position = { x: 42, y: 54 }
    const newCard = store.write({
      op: 'capture', input: { type: 'idea', content: 'Sketch a sample path' }, position, parentId: old.id,
    }, old.revision)
    const board = store.canvas({ offset: 0, limit: 10 })
    assert.equal(board.total, 2)
    assert.equal(board.connections.length, 1)
    assert.deepEqual(board.items.find(({ id }) => id === newCard.id)?.position, position)
    assert.notDeepEqual(board.items.find(({ id }) => id === old.id)?.position, position)
    const hidden = store.write({ op: 'setCanvas', id: old.id!, position: null }, newCard.revision)
    assert.deepEqual(store.canvas({ offset: 0, limit: 10 }).items.map(({ id }) => id), [newCard.id])
    const text = store.backup().text
    const { approval } = restored.approveRestore(text, 0)
    restored.restore(text, 0, approval)
    assert.deepEqual(restored.detail(old.id!).entry, { ...old.library.entries[0], canvas: null })
    assert.deepEqual(restored.detail(newCard.id!).entry.canvas, position)
    assert.equal(store.snapshot().revision, hidden.revision)
    const invalid = JSON.parse(text)
    invalid.entries[0].canvas.x = Number.MAX_SAFE_INTEGER
    assert.throws(() => restored.previewBackup(JSON.stringify(invalid)))
  } finally {
    restored.close()
    store.close()
  }
})

test('MCP and mobile access are separately scoped and revocable', () => {
  const store = openRepository(':memory:')
  try {
    const ai = store.setAI(true, false, false).token!
    const mobile = store.setMobile(true).token!
    assert.equal(store.permits(ai, 'read'), true)
    assert.equal(store.permits(ai, 'write'), false)
    assert.equal(store.permits(mobile, 'read'), false)
    assert.equal(store.permits(mobile, 'mobile'), true)
    store.setAI(false, true, false)
    assert.equal(store.permits(ai, 'read'), false)
    assert.equal(store.permits(ai, 'write'), true)
    store.setAI(false, false, false)
    store.setMobile(false)
    assert.equal(store.permits(ai, 'write'), false)
    assert.equal(store.permits(mobile, 'mobile'), false)
  } finally { store.close() }
})
