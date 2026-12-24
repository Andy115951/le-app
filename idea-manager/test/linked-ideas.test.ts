import assert from 'node:assert/strict'
import test from 'node:test'
import { openRepository } from '../server/repository.ts'
import {
  createEntry, emptyLibrary, exportBackup, findLibraryEntries, parseBackup, referencedEntries, reviewEntries,
} from '../src/model.ts'
import { applyMobileWrite, mobileWriteSchema } from '../src/operations.ts'
import { findDuplicateLink } from '../src/sharedLink.ts'

const createdAt = '2026-01-12T08:00:00.000Z'
const article = 'https://mp.weixin.qq.com/s?__biz=sample&mid=42&idx=1&sn=example'

test('link reflections and their source survive search, archive, restore and a v2 backup', () => {
  const repository = openRepository(':memory:')
  const restored = openRepository(':memory:')
  try {
    const source = repository.write({ op: 'capture', input: { type: 'link', content: article, title: 'Paper route' } }, 0)
    const id = source.id!
    const batch = repository.write({ op: 'batch', commands: [
      { op: 'reflection', id, text: '  Sketch a switchback.  ' },
      { op: 'capture', parentId: id, input: { type: 'idea', content: 'Make a folding map' }, relationReason: 'Test the scale' },
    ] }, source.revision)
    const ideaId = batch.ids![1]!
    const record = repository.detail(id)
    assert.equal(batch.revision, 2)
    assert.equal(record.reflections[0].text, 'Sketch a switchback.')
    assert.ok(Number.isFinite(Date.parse(record.reflections[0].createdAt)))
    assert.deepEqual(record.references, [{ ideaId, resourceId: id, reason: 'Test the scale' }])
    assert.deepEqual(repository.detail(ideaId).references, record.references)
    assert.deepEqual(referencedEntries(batch.library, record.entry), [repository.detail(ideaId).entry])
    assert.deepEqual(referencedEntries(batch.library, repository.detail(ideaId).entry), [record.entry])
    assert.equal(repository.entries({ query: 'route switchback' }).total, 1)
    assert.deepEqual(findLibraryEntries(batch.library, { type: 'link', source: 'wechat', query: 'switchback' }),
      [{ entry: record.entry, reflection: 'Sketch a switchback.' }])
    assert.equal(reviewEntries(batch.library.entries).notes.length, 0)
    assert.throws(() => repository.write({ op: 'review', id }, 2))
    assert.throws(() => repository.write({ op: 'reflection', id, text: 'stale' }, 1), { status: 409 })
    const archived = repository.write({ op: 'archiveResource', id, archive: true }, 2)
    assert.equal(repository.entries({ query: 'switchback' }).total, 0)
    repository.write({ op: 'archiveResource', id, archive: false }, archived.revision)
    const { text } = repository.backup()
    const { approval } = restored.approveRestore(text, 0)
    restored.restore(text, 0, approval)
    assert.deepEqual(restored.snapshot().library, repository.snapshot().library)
    assert.deepEqual(restored.detail(id).reflections, record.reflections)
  } finally {
    repository.close()
    restored.close()
  }
})

test('only valid idea sources commit and a failed batch leaves no partial reflection or idea', () => {
  const repository = openRepository(':memory:')
  try {
    const start = repository.write({ op: 'batch', commands: [
      { op: 'capture', input: { type: 'memo', content: 'Sample memo' } },
      { op: 'capture', input: { type: 'note', content: 'Sample chapter' } },
      { op: 'capture', input: { type: 'tool', content: 'https://example.com/tool' } },
    ] }, 0)
    const [memo, note, tool] = start.ids! as string[]
    for (const parentId of [tool, 'missing']) {
      assert.throws(() => repository.write({ op: 'batch', commands: [
        { op: 'reflection', id: memo, text: 'Discard this draft' },
        { op: 'capture', input: { type: 'idea', content: 'No source' }, parentId },
      ] }, 1))
    }
    assert.throws(() => repository.write({ op: 'capture', input: { type: 'note', content: 'Not an idea' }, parentId: memo }, 1))
    assert.throws(() => repository.write({ op: 'reflection', id: tool, text: 'Invalid' }, 1))
    assert.deepEqual(repository.snapshot(), { library: start.library, revision: 1 })
    const next = repository.write({ op: 'batch', commands: [memo, note].map((parentId) => ({
      op: 'capture', input: { type: 'idea', content: 'Take a walk' }, parentId,
    })) }, 1)
    assert.deepEqual(next.library.references.map((reference) => reference.resourceId), [memo, note])
  } finally { repository.close() }
})

test('mobile replay preserves timestamps and never re-creates a source, reflection or association', () => {
  for (const type of ['link', 'memo', 'note'] as const) {
    const parentId = crypto.randomUUID()
    const source = mobileWriteSchema.parse({ op: 'capture', id: parentId, createdAt,
      input: { type, content: type === 'link' ? article : 'Sample text' } })
    const observation = mobileWriteSchema.parse({ op: 'reflection', id: crypto.randomUUID(), createdAt, entryId: parentId, text: 'A detail' })
    const idea = mobileWriteSchema.parse({ op: 'capture', id: crypto.randomUUID(), createdAt, parentId,
      input: { type: 'idea', content: 'Explore the detail' } })
    const commands = [source, observation, idea]
    const result = commands.reduce(applyMobileWrite, emptyLibrary)
    assert.equal(commands.reduce(applyMobileWrite, result), result)
    assert.equal(result.entries.length, 2)
    assert.ok(result.entries.every((entry) => entry.canvas === null))
    assert.deepEqual(result.references, [{ ideaId: idea.id, resourceId: parentId }])
    assert.deepEqual(result.reflections, [{ id: observation.id, entryId: parentId, createdAt, text: 'A detail' }])
    assert.deepEqual(parseBackup(exportBackup(result)), result)
    assert.throws(() => applyMobileWrite(emptyLibrary, idea))
    assert.throws(() => mobileWriteSchema.parse({ ...source, parentId }))
    assert.throws(() => mobileWriteSchema.parse({ ...idea, parentId: '' }))
    const broken = JSON.parse(exportBackup(result))
    broken.reflections[0].entryId = 'missing'
    assert.throws(() => parseBackup(JSON.stringify(broken)))
  }
})

test('WeChat duplicates ignore share parameters and keep the original article identifiers and URL', () => {
  const url = article + '&chksm=old&scene=1&utm_source=example#wechat_redirect'
  const saved = createEntry({ type: 'link', content: url }, 'saved', createdAt)
  const variant = 'https://mp.weixin.qq.com/s?sn=example&scene=2&mid=42&idx=1&__biz=sample&chksm=new&UTM_source=demo'
  assert.equal(findDuplicateLink([saved], variant)?.url, url)
  for (const other of [article.replace('idx=1', 'idx=2'), article.replace('mid=42', 'mid=43'), article + '&lang=en']) {
    assert.equal(findDuplicateLink([saved], other), undefined)
  }
  assert.equal(findDuplicateLink([{ ...saved, archivedAt: createdAt }], variant), undefined)
  const newer = { ...saved, id: 'newer', capturedAt: '2026-01-13T08:00:00.000Z' }
  assert.equal(findDuplicateLink([saved, newer], variant)?.id, 'newer')
})

test('X aliases and repeated tracking parameters match without dropping meaningful queries on other sites', () => {
  const post = createEntry({ type: 'link', content: 'https://twitter.com/example/status/123?s=one&t=abc' })
  assert.equal(findDuplicateLink([post], 'https://x.com/example/status/123?si=test&s=two&t=xyz&utm_x=1&utm_y=2'), post)
  assert.equal(findDuplicateLink([post], 'https://x.com/example/status/124'), undefined)
  for (const host of ['example.com', 'x.com.example.test', 'mp.weixin.qq.com.example.test']) {
    const original = 'https://' + host + '/items?s=blue&t=5&scene=4#example'
    const saved = createEntry({ type: 'link', content: original })
    assert.equal(findDuplicateLink([saved], original.replace('#', '&utm_medium=share#')), saved)
    assert.equal(findDuplicateLink([saved], original.replace('blue', 'red')), undefined)
    assert.equal(findDuplicateLink([saved], original.replace('#example', '#another')), undefined)
    assert.equal(findDuplicateLink([saved], 'invalid'), undefined)
    assert.equal(findDuplicateLink([createEntry({ type: 'tool', content: original })], original), undefined)
  }
})
