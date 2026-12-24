import assert from 'node:assert/strict'
import test, { afterEach, type TestContext } from 'node:test'
import 'fake-indexeddb/auto'
import { emptyLibrary, exportBackup, parseBackup, type Library } from '../src/model.ts'
import { applyMobileWrite, type MobileWrite } from '../src/operations.ts'
import {
  clearMobileSession, queueMobile, readMobileState, startMobileSession, syncMobile, visibleMobileLibrary,
} from '../src/mobileStorage.ts'

const createdAt = '2026-01-08T05:00:00.000Z'
const link = { op: 'capture', id: crypto.randomUUID(), createdAt,
  input: { type: 'link', content: 'https://example.com/trail' } } satisfies MobileWrite
const reflection = { op: 'reflection', id: crypto.randomUUID(), createdAt, entryId: link.id, text: 'Blue trail' } satisfies MobileWrite
const idea = { op: 'capture', id: crypto.randomUUID(), createdAt, parentId: link.id,
  input: { type: 'idea', content: 'Draw the trail' } } satisfies MobileWrite

afterEach(() => new Promise<void>((resolve, reject) => {
  const request = indexedDB.deleteDatabase('idea-manager-cloud')
  request.onsuccess = () => resolve()
  request.onerror = () => reject(request.error)
}))

function mockSync(t: TestContext, onWrite: (command: MobileWrite) => Promise<Response>, onRead: () => Response) {
  return t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/v1/mobile') return onWrite(JSON.parse(String(init.body)))
    assert.match(path, /^\/api\/v1\/snapshot(\?after=\d+)?$/)
    return onRead()
  })
}

test('offline capture, reflection and linked idea stay visible through a lost receipt and partial retry', async (t) => {
  const { session } = await startMobileSession()
  assert.ok(session)
  await assert.rejects(queueMobile(idea, session), /找不到/)
  for (const command of [link, reflection, idea]) await queueMobile(command, session)
  const pending = await readMobileState()
  const expected = visibleMobileLibrary(pending)
  assert.deepEqual(expected.references, [{ ideaId: idea.id, resourceId: link.id }])
  assert.deepEqual(parseBackup(exportBackup(expected)), expected)
  let library: Library = emptyLibrary
  let offline = true
  let loseReceipt = true
  const sent: string[] = []
  const receipts = new Map<string, number>()
  mockSync(t, async (command) => {
    if (offline) throw new TypeError('Offline')
    sent.push(command.id)
    if (!receipts.has(command.id)) {
      library = applyMobileWrite(library, command)
      receipts.set(command.id, receipts.size + 1)
    }
    if (command.id === reflection.id && loseReceipt) {
      loseReceipt = false
      throw new TypeError('Lost receipt')
    }
    return Response.json({ id: command.id, revision: receipts.get(command.id) })
  }, () => Response.json({ library, revision: receipts.size }))
  await assert.rejects(syncMobile(session), /Offline/)
  assert.deepEqual(await readMobileState(), pending)
  offline = false
  await assert.rejects(syncMobile(session), /Lost receipt/)
  const partial = await readMobileState()
  assert.deepEqual(partial.queue, [reflection, idea])
  assert.deepEqual(visibleMobileLibrary(partial), expected)
  const synced = await syncMobile(session)
  assert.deepEqual(sent, [link.id, reflection.id, reflection.id, idea.id])
  assert.deepEqual(synced.queue, [])
  assert.deepEqual(synced.snapshot, { revision: 3, library: expected })
})

test('a second save during upload drains in order without waiting for the periodic refresh', async (t) => {
  const { session } = await startMobileSession()
  assert.ok(session)
  await queueMobile(link, session)
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let library: Library = emptyLibrary
  const sent: string[] = []
  mockSync(t, async (command) => {
    sent.push(command.id)
    started.resolve()
    await release.promise
    library = applyMobileWrite(library, command)
    return Response.json({ id: command.id, revision: sent.length })
  }, () => Response.json({ library, revision: sent.length }))
  const first = syncMobile(session)
  await started.promise
  await queueMobile(idea, session)
  const second = syncMobile(session)
  release.resolve()
  await Promise.all([first, second])
  assert.deepEqual(sent, [link.id, idea.id])
  assert.deepEqual((await readMobileState()).queue, [])
  assert.deepEqual(library.references, [{ ideaId: idea.id, resourceId: link.id }])
})

test('queued UUIDs are idempotent and a conflicting payload cannot displace a pending record', async () => {
  const { session } = await startMobileSession()
  assert.ok(session)
  await queueMobile(link, session)
  await queueMobile(link, session)
  await assert.rejects(queueMobile({ ...link, input: { ...link.input, title: 'Changed' } }, session))
  assert.deepEqual((await readMobileState()).queue, [link])
})

test('the queue requires the matching receipt and a sufficiently recent snapshot before dropping a write', async (t) => {
  const { session } = await startMobileSession()
  assert.ok(session)
  await queueMobile(link, session)
  let receiptId = 'unexpected'
  let snapshot = new Response(null, { status: 204 })
  mockSync(t, async () => Response.json({ id: receiptId, revision: 2 }), () => snapshot)
  await assert.rejects(syncMobile(session))
  receiptId = link.id
  await assert.rejects(syncMobile(session))
  snapshot = Response.json({ library: emptyLibrary, revision: 1 })
  await assert.rejects(syncMobile(session))
  assert.deepEqual((await readMobileState()).queue, [link])
  snapshot = Response.json({ library: applyMobileWrite(emptyLibrary, link), revision: 2 })
  assert.deepEqual((await syncMobile(session)).queue, [])
})

test('a current revision alone cannot clear a capture or reflection missing from the snapshot', async (t) => {
  const { session } = await startMobileSession()
  assert.ok(session)
  await queueMobile(link, session)
  await queueMobile(reflection, session)
  const pending = await readMobileState()
  const expected = visibleMobileLibrary(pending)
  let library: Library | undefined
  mockSync(t, async ({ id }) => Response.json({ id, revision: id === link.id ? 1 : 2 }),
    () => Response.json({ revision: 2, library }))
  for (library of [undefined, emptyLibrary, applyMobileWrite(emptyLibrary, link)]) {
    await assert.rejects(syncMobile(session), /同步结果/)
    assert.deepEqual(await readMobileState(), pending)
  }
  library = expected
  const synced = await syncMobile(session)
  assert.deepEqual(synced.queue, [])
  assert.deepEqual(synced.snapshot?.library, expected)
})

test('an incomplete refresh cannot replace a usable offline snapshot', async (t) => {
  const { session } = await startMobileSession()
  assert.ok(session)
  const library = applyMobileWrite(emptyLibrary, link)
  let response = Response.json({ revision: 1, library })
  mockSync(t, async () => { throw new Error('Unexpected write') }, () => response)
  const first = await syncMobile(session)
  response = Response.json({ revision: 2, library: { entries: [] } })
  await assert.rejects(syncMobile(session), /同步结果/)
  assert.deepEqual(await readMobileState(), first)
  response = new Response(null, { status: 204 })
  assert.deepEqual(await syncMobile(session), first)
})

test('late sync responses cannot restore an old session or overwrite the next session', async (t) => {
  const { session } = await startMobileSession()
  assert.ok(session)
  const started = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  t.mock.method(globalThis, 'fetch', () => { started.resolve(); return response.promise })
  const sync = syncMobile(session)
  await started.promise
  await clearMobileSession()
  const next = await startMobileSession()
  assert.notEqual(next.session, session)
  response.resolve(Response.json({ library: applyMobileWrite(emptyLibrary, link), revision: 5 }))
  await sync
  await assert.rejects(queueMobile(link, session), /登录/)
  assert.deepEqual(await readMobileState(), next)
})
