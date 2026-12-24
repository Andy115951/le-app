import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { openSupabaseRepository } from '../server/supabase-repository.ts'
import { digest } from '../server/repository-contract.ts'
import { createEntry, emptyLibrary, exportBackup, type Library } from '../src/model.ts'
import { mobileWriteSchema } from '../src/operations.ts'

const createdAt = '2026-02-01T10:00:00.000Z'
const source = createEntry({ type: 'link', content: 'https://example.com/article' }, 'source', createdAt)
const initial = { ...emptyLibrary, entries: [source] }
const idea = mobileWriteSchema.parse({ op: 'capture', id: crypto.randomUUID(), createdAt, parentId: source.id,
  input: { type: 'idea', content: 'Build a model bridge' } })
const row = (revision: number, library: Library = initial) => [{ revision, body: JSON.stringify(library) }]

function mockStore(t: TestContext, replies: unknown[]) {
  const origin = 'https://db.example.test'
  const calls: { path: string; query: URLSearchParams; method: string; body?: Record<string, string> }[] = []
  t.mock.method(globalThis, 'fetch', async (input: URL, init: RequestInit) => {
    calls.push({ path: input.pathname, query: input.searchParams, method: init.method ?? 'GET',
      body: init.body ? JSON.parse(String(init.body)) : undefined })
    const response = replies.shift()
    return response instanceof Response ? response : Response.json(response)
  })
  t.after(() => assert.equal(replies.length, 0))
  return { store: openSupabaseRepository(origin, 'test-only'), calls }
}

test('cloud mobile retries a revision conflict with the latest content and commits the source in the same RPC', async (t) => {
  const edited = { ...initial, entries: [{ ...source, title: 'Updated by desktop' }] }
  const { store, calls } = mockStore(t, [[], row(2), 'conflict', row(3, edited), 'committed'])
  assert.deepEqual(await store.acceptMobile(idea), { id: idea.id, revision: 4 })
  const commits = calls.filter(({ path }) => path === '/rest/v1/rpc/idea_commit')
  assert.deepEqual(commits.map(({ body }) => body?.expected_revision), [2, 3])
  const saved = commits[1].body!
  assert.equal(saved.receipt_id, idea.id)
  assert.equal(saved.receipt_hash, digest(JSON.stringify(idea)))
  const result = JSON.parse(saved.next_body)
  assert.deepEqual(result.entries[1], edited.entries[0])
  assert.equal(result.entries[0].id, idea.id)
  assert.deepEqual(result.references, [{ ideaId: idea.id, resourceId: source.id }])
})

test('a lost or concurrent receipt returns the original revision and a changed source is a conflict', async (t) => {
  assert.equal(idea.op, 'capture')
  const receipt = [{ id: idea.id, payload_hash: digest(JSON.stringify(idea)), revision: 9 }]
  const { store, calls } = mockStore(t, [receipt, receipt, [], row(8), 'duplicate', receipt])
  const expected = { id: idea.id, revision: 9 }
  assert.deepEqual(await store.acceptMobile(idea), expected)
  await assert.rejects(store.acceptMobile({ ...idea, parentId: 'other' }), { status: 409 })
  assert.deepEqual(await store.acceptMobile(idea), expected)
  assert.equal(calls.filter(({ method }) => method === 'POST').length, 1)
})

test('shortcut retry hashes ignore the server timestamp but still identify the supplied content', async (t) => {
  const command = mobileWriteSchema.parse({ op: 'capture', id: crypto.randomUUID(), createdAt,
    input: { type: 'link', content: 'https://example.com/shared' } })
  assert.equal(command.op, 'capture')
  const receipt = [{ id: command.id, payload_hash: digest(JSON.stringify({ ...command, createdAt: null })), revision: 6 }]
  const { store } = mockStore(t, [receipt, receipt])
  assert.equal((await store.acceptMobile({ ...command, createdAt: '2026-02-02T08:00:00.000Z' }, true)).revision, 6)
  await assert.rejects(store.acceptMobile({ ...command, input: { type: 'memo', content: 'Other' } }, true), { status: 409 })
})

test('desktop writes enforce the observed revision before and during commit, including an approved restore', async (t) => {
  const { store, calls } = mockStore(t, [row(3), row(3), 'conflict', row(0, emptyLibrary), 'approval'])
  const command = { op: 'reflection' as const, id: source.id, text: 'Add a walkway' }
  await assert.rejects(store.write(command, 2), { status: 409 })
  assert.equal(calls.length, 1)
  await assert.rejects(store.write(command, 3), { status: 409 })
  assert.equal(calls.length, 3)
  const backup = exportBackup(initial)
  await assert.rejects(store.restore(backup, 0, 'invalid'), { status: 403 })
  assert.equal(calls.at(-1)?.body?.approval_subject, digest(backup))
  assert.equal(calls.at(-1)?.body?.approval_kind, 'restore')
})

test('cloud rejects embedded screenshots and oversized exports before committing, and hides upstream errors', async (t) => {
  const { store } = mockStore(t, [new Response('Upstream details', { status: 502 })])
  const clip = { type: 'clip' as const, id: 'clip', linkId: source.id, second: 1, note: '', subtitle: '',
    screenshot: 'data:image/png;base64,iVBORw0KGgo=', capturedAt: createdAt, updatedAt: createdAt }
  const withImage = exportBackup({ ...initial, entries: [source, clip] })
  assert.throws(() => store.previewBackup(withImage), { status: 413 })
  const entries = Array.from({ length: 8 }, (_, index) =>
    createEntry({ type: 'memo', content: '字'.repeat(100_000) }, 'sample-' + index, createdAt))
  assert.throws(() => store.previewBackup(exportBackup({ ...emptyLibrary, entries })), { status: 413 })
  await assert.rejects(store.snapshot(), { status: 503, message: '云端资料库暂时不可用，请稍后再试。' })
})

test('passkey counter comparison and single-use challenge consumption propagate conflicts', async (t) => {
  const { store, calls } = mockStore(t, [[{ id: 'sample' }], [], true, false])
  assert.equal(await store.passkeys.updateCounter('sample', 3, 4), true)
  assert.equal(await store.passkeys.updateCounter('sample', 3, 4), false)
  assert.equal(calls[0].method, 'PATCH')
  assert.equal(calls[0].query.get('counter'), 'eq.3')
  assert.deepEqual(calls[0].body, { counter: 4 })
  assert.equal(await store.passkeys.consume('fixture', new Date(createdAt)), true)
  assert.equal(await store.passkeys.consume('fixture', new Date(createdAt)), false)
  assert.equal(calls[2].path, '/rest/v1/rpc/idea_consume_passkey_challenge')
  assert.deepEqual(calls[2].body, { challenge_hash: 'fixture', deadline: createdAt })
})
