import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { Server } from 'node:http'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { createDesktopServer, createMobileServer } from '../server/http.ts'
import { openRepository } from '../server/repository.ts'
import type { Command } from '../src/operations.ts'

function url(server: Server) {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Server did not start')
  return 'http://127.0.0.1:' + address.port
}
const root = fileURLToPath(new URL('../public', import.meta.url))
const repository = openRepository(':memory:')
const desktop = createDesktopServer(repository, { root, mobileOrigin: 'https://example.com' })
const mobile = createMobileServer(repository, { host: '', root })
desktop.listen(0, '127.0.0.1')
mobile.listen(0, '127.0.0.1')
await Promise.all([once(desktop, 'listening'), once(mobile, 'listening')])
const endpoint = url(desktop)
const local = { 'X-Idea-Local': '1', 'Content-Type': 'application/json' }
const headers = (token: string) => ({ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' })
function post(path: string, body: unknown, custom: HeadersInit = local, base = endpoint) {
  return fetch(base + path, { method: 'POST', headers: custom, body: JSON.stringify(body) })
}
async function command(revision: number, command: Command) {
  const response = await post('/api/v1/commands', { revision, command })
  const result = await response.json()
  assert.equal(response.status, 200, JSON.stringify(result))
  return result as { id: string; revision: number }
}
const client = new Client({ name: 'shinian-acceptance', version: '1.0.0' })
function toolData(result: Awaited<ReturnType<Client['callTool']>>) {
  const content = result.structuredContent
  assert.ok(content && typeof content === 'object' && 'data' in content, 'Expected structured MCP data')
  return content.data
}

let transport: StreamableHTTPClientTransport | undefined
try {
  assert.equal((await fetch(endpoint + '/api/v1/snapshot')).status, 403)
  assert.equal((await fetch(endpoint + '/api/v1/canvas')).status, 403)
  assert.equal((await fetch(endpoint + '/api/v1/snapshot', { headers: { ...local, Origin: 'https://example.com' } })).status, 403)
  assert.equal((await fetch(url(mobile) + '/api/v1/snapshot', { headers: local })).status, 404)
  const parent = await command(0, { op: 'capture', input: { type: 'idea', content: 'Build a fictional model rail map' } })
  const planned = await command(parent.revision, { op: 'editIdea', id: parent.id, horizon: 'long' })
  const book = await command(planned.revision, { op: 'capture', input: { type: 'note', content: 'A sample chapter extract', title: 'Fictional Manual' } })
  const video = await command(book.revision, { op: 'capture', input: { type: 'link', content: 'https://example.com/video' } })
  const clip = await command(video.revision, { op: 'saveClip', linkId: video.id, fields: { second: 83, note: 'Example layout', subtitle: 'Start with a line.' } })
  const bookRef = await command(clip.revision, { op: 'reference', ideaId: parent.id, resourceId: book.id, linked: true })
  const { revision } = await command(bookRef.revision, { op: 'reference', ideaId: parent.id, resourceId: clip.id, linked: true })

  const access = await (await post('/api/v1/settings/ai', { read: true, write: true, rotate: false })).json()
  const token = access.token as string
  transport = new StreamableHTTPClientTransport(new URL(endpoint + '/mcp'), { requestInit: { headers: headers(token) } })
  await client.connect(transport)
  const available = await client.listTools()
  assert.ok(available.tools.some(({ name }) => name === 'ideas_write'))
  const search = await client.callTool({ name: 'ideas_list', arguments: { horizon: 'long', query: 'fictional' } })
  assert.equal(search.isError, undefined)
  const found = toolData(search) as { items: Array<{ id: string }>; revision: number }
  assert.equal(found.items[0].id, parent.id)
  const detail = await client.callTool({ name: 'ideas_read', arguments: { id: parent.id } })
  assert.equal((toolData(detail) as { references: unknown[] }).references.length, 2)
  await client.callTool({ name: 'ideas_read', arguments: { id: book.id } }).then((result) =>
    assert.equal((toolData(result) as { entry: { excerpt: string } }).entry.excerpt, 'A sample chapter extract'))
  await client.callTool({ name: 'ideas_read', arguments: { id: clip.id } }).then((result) =>
    assert.equal((toolData(result) as { entry: { second: number; subtitle: string } }).entry.second, 83))
  const experiment = await client.callTool({ name: 'ideas_write', arguments: {
    revision: found.revision, command: {
      op: 'capture', input: { type: 'idea', content: 'Draw a test route' }, parentId: parent.id, position: { x: 420, y: 76 },
    },
  } })
  const saved = toolData(experiment) as { id: string; revision: number }
  const canvas = await client.callTool({ name: 'ideas_canvas', arguments: { offset: 1, limit: 1 } })
  const canvasPage = toolData(canvas) as { items: { id: string; title: string; position: unknown }[]; total: number; revision: number }
  assert.equal(canvasPage.total, 2)
  assert.deepEqual(canvasPage.items[0].position, { x: 420, y: 76 })
  assert.equal(canvasPage.items[0].id, saved.id)
  assert.equal(canvasPage.items[0].title, 'Draw a test route')
  const move = { op: 'setCanvas', id: saved.id, position: { x: 670, y: 210 } }
  const batch = (commands: unknown[]) => client.callTool({ name: 'ideas_write', arguments: {
    revision: canvasPage.revision, command: { op: 'batch', commands },
  } })
  const failed = await batch([move, { ...move, id: 'missing' }])
  assert.equal(failed.isError, true)
  const unchanged = await client.callTool({ name: 'ideas_canvas', arguments: { offset: 1, limit: 1 } })
  assert.deepEqual(toolData(unchanged), canvasPage)
  const moved = await batch([move, {
    op: 'editResource', id: video.id, patch: { type: 'link', title: 'A sample video', reason: 'Shows one route' },
  }, {
    op: 'setCanvas', id: book.id, position: { x: 420, y: 300 },
  }, {
    op: 'setCanvas', id: video.id, position: { x: 690, y: 355 },
  }, {
    op: 'saveCanvasGroup', title: 'Route sources', bounds: { x: 390, y: 165, width: 550, height: 350 },
  }, {
    op: 'canvasRelation', from: book.id, to: video.id, linked: true, reason: 'Both illustrate a route',
  }])
  assert.equal(moved.isError, undefined)
  assert.equal((toolData(moved) as { revision: number }).revision, canvasPage.revision + 1)
  const board = await (await fetch(endpoint + '/api/v1/canvas', { headers: headers(token) })).json()
  assert.equal(board.connections.length, 3)
  assert.equal(board.groups[0].title, 'Route sources')
  assert.ok(board.groups[0].cardIds.includes(book.id))
  assert.ok(board.groups[0].cardIds.includes(video.id))
  const grouped = await client.callTool({ name: 'ideas_canvas' })
  assert.deepEqual((toolData(grouped) as { groups: unknown }).groups, board.groups)
  const paired = await client.callTool({ name: 'ideas_read', arguments: { id: book.id } })
  assert.equal((toolData(paired) as { resourceRelations: { reason: string }[] }).resourceRelations[0].reason,
    'Both illustrate a route')
  assert.deepEqual(board.items.find(({ id }: { id: string }) => id === saved.id).position, { x: 670, y: 210 })
  const stale = await client.callTool({ name: 'ideas_write', arguments: {
    revision, command: { op: 'editIdea', id: parent.id, text: 'Stale change' },
  } })
  assert.equal(stale.isError, true)
  assert.match(JSON.stringify(stale), /409/)
  const snapshot = await (await fetch(endpoint + '/api/v1/snapshot', { headers: local })).json()
  assert.equal(snapshot.library.ideaRelations.length, 1)
  assert.ok(snapshot.library.entries.some(({ id }: { id: string }) => id === saved.id))
  assert.equal(snapshot.library.entries.find(({ id }: { id: string }) => id === parent.id).text, 'Build a fictional model rail map')
  assert.equal((await fetch(endpoint + '/api/v1/snapshot?after=' + snapshot.revision, { headers: local })).status, 204)

  const backup = await client.callTool({ name: 'ideas_export' })
  const backupText = (toolData(backup) as { text: string }).text
  const restored = openRepository(':memory:')
  try {
    assert.throws(() => restored.restore(backupText, 0, 'no-approval'))
    const { approval } = restored.approveRestore(backupText, 0)
    assert.deepEqual(restored.restore(backupText, 0, approval).library, snapshot.library)
    assert.deepEqual(restored.detail(parent.id).ideaRelations, restored.detail(saved.id).ideaRelations)
    assert.equal(restored.detail(parent.id).references.length, 2)
  } finally { restored.close() }

  const mobileAccess = await (await post('/api/v1/settings/mobile', { enabled: true })).json()
  const capture = { id: 'a103f633-aeed-485e-ac92-a28df8814b07', text: 'A fictional mobile memo', writtenAt: '2026-01-12T01:10:00.000Z' }
  assert.equal((await post('/mobile/api/v1/notes', capture, headers(token), url(mobile))).status, 401)
  const send = () => post('/mobile/api/v1/notes', capture, headers(mobileAccess.token), url(mobile))
  const first = await (await send()).json()
  const second = await (await send()).json()
  assert.deepEqual(second, first)
  const afterEdit = await command(snapshot.revision + 1, { op: 'editResource', id: capture.id, patch: { type: 'memo', text: 'Changed on computer' } })
  assert.deepEqual(await (await send()).json(), first)
  const displayed = await (await fetch(endpoint + '/api/v1/entries/' + capture.id, { headers: local })).json()
  assert.equal(displayed.entry.text, 'Changed on computer')
  assert.equal(displayed.revision, afterEdit.revision)

  const memoText = '| Place | Observation |\n| --- | --- |\n| A fictional path | Afternoon shade |'
  const memoBatch = await client.callTool({ name: 'ideas_write', arguments: {
    revision: afterEdit.revision, command: { op: 'batch', commands: [
      { op: 'editResource', id: capture.id, patch: { type: 'memo', title: 'Sample path notes', text: memoText } },
      { op: 'reflection', id: capture.id, text: 'A new fictional observation' },
    ] },
  } })
  assert.equal(memoBatch.isError, undefined)
  const memoRevision = (toolData(memoBatch) as { revision: number }).revision
  const memoRead = await client.callTool({ name: 'ideas_read', arguments: { id: capture.id } })
  const memoDetail = toolData(memoRead) as {
    entry: { title: string; text: string; writtenAt: string }; reflections: { text: string }[]
  }
  assert.equal(memoDetail.entry.title, 'Sample path notes')
  assert.equal(memoDetail.entry.text, memoText)
  assert.equal(memoDetail.entry.writtenAt, capture.writtenAt)
  assert.equal(memoDetail.reflections[0].text, 'A new fictional observation')

  const fromLink = await client.callTool({ name: 'ideas_write', arguments: {
    revision: memoRevision, command: { op: 'batch', commands: [
      { op: 'reflection', id: video.id, text: 'A branching trail could work here.' },
      { op: 'capture', parentId: video.id, input: { type: 'idea', content: 'Sketch the intersection' } },
    ] },
  } })
  assert.equal(fromLink.isError, undefined)
  const linked = toolData(fromLink) as { revision: number; ids: [null, string] }
  const linkRead = await client.callTool({ name: 'ideas_read', arguments: { id: video.id } })
  const source = toolData(linkRead) as { reflections: { text: string }[]; references: { ideaId: string }[] }
  assert.equal(source.reflections[0].text, 'A branching trail could work here.')
  assert.equal(source.references[0].ideaId, linked.ids[1])
  const byReflection = await client.callTool({ name: 'ideas_list', arguments: { type: 'link', query: 'branching' } })
  assert.equal((toolData(byReflection) as { items: { id: string }[] }).items[0].id, video.id)
  const linkedIdea = await (await fetch(endpoint + '/api/v1/entries/' + linked.ids[1], { headers: local })).json()
  assert.deepEqual(linkedIdea.references, source.references)

  const tool = await command(linked.revision, { op: 'capture', input: { type: 'tool', content: 'https://example.com/tool' } })
  const removal = { op: 'removeResource', id: tool.id, confirm: true }
  const remove = (approval?: string) => client.callTool({ name: 'ideas_write', arguments: {
    command: removal, revision: tool.revision, ...(approval ? { approval } : {}),
  } })
  assert.equal((await remove()).isError, true)
  assert.equal((await post('/api/v1/removal/approve', { id: tool.id, revision: tool.revision, confirm: true }, headers(token))).status, 403)
  const approved = await (await post('/api/v1/removal/approve', { id: tool.id, revision: tool.revision, confirm: true })).json()
  assert.equal((await remove(approved.approval)).isError, undefined)
  assert.equal((await remove(approved.approval)).isError, true)

  await post('/api/v1/settings/ai', { read: true, write: false, rotate: false })
  const forbidden = await client.callTool({ name: 'ideas_write', arguments: {
    revision: afterEdit.revision, command: { op: 'editIdea', id: parent.id, text: 'Unauthorized update' },
  } })
  assert.equal(forbidden.isError, true)
  assert.match(JSON.stringify(forbidden), /403/)
  await post('/api/v1/settings/ai', { read: false, write: false, rotate: false })
  assert.equal((await fetch(endpoint + '/api/v1/entries', { headers: headers(token) })).status, 403)
  assert.equal((await fetch(endpoint + '/api/v1/canvas', { headers: headers(token) })).status, 403)
  await post('/api/v1/settings/mobile', { enabled: false })
  assert.equal((await send()).status, 401)
  console.log('Verified local access, HTTP/MCP canvas read and write, MCP search and revocation, version conflicts, backup and removal approval, and mobile replay.')
} finally {
  await client.close().catch(() => undefined)
  await transport?.close().catch(() => undefined)
  for (const server of [desktop, mobile]) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  repository.close()
}
