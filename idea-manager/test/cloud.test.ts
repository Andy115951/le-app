import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import test, { type TestContext } from 'node:test'
import { createCloudHandler } from '../server/cloud.ts'
import { openSupabaseRepository } from '../server/supabase-repository.ts'
import { emptyLibrary } from '../src/model.ts'
import type { MobileWrite } from '../src/operations.ts'

const origin = 'https://app.example.test'
const now = '2026-02-01T10:00:00.000Z'

function cloud(t: TestContext) {
  const password = randomBytes(24).toString('hex')
  const shortcut = randomBytes(32).toString('base64url')
  const repository = openSupabaseRepository('https://db.example.test', 'test-only')
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected network request') })
  t.after(() => assert.equal(network.mock.callCount(), 0))
  const accepted: { command: MobileWrite; shortcut: boolean }[] = []
  repository.permits = async (token, permission) => token === shortcut && permission === 'mobile'
  repository.acceptMobile = async (command, isShortcut = false) => {
    accepted.push({ command, shortcut: isShortcut })
    return { id: command.id, revision: 3 }
  }
  repository.snapshot = async () => ({ revision: 2, library: emptyLibrary })
  repository.revision = async () => 2
  repository.passkeys.list = async () => []
  const handler = createCloudHandler({ origin, password, secret: randomBytes(32).toString('hex'), repository })

  async function request(path: string, options: {
    body?: unknown; method?: string; cookie?: string; headers?: Record<string, string>
  } = {}) {
    const req = new IncomingMessage(new Socket())
    req.url = path.startsWith('/') ? path : '/api/v1/' + path
    req.method = options.method ?? (options.body === undefined ? 'GET' : 'POST')
    req.headers = { host: new URL(origin).host, 'content-type': 'application/json', 'x-idea-local': '1',
      cookie: options.cookie, ...options.headers }
    Object.assign(req, { body: options.body })
    const res = new ServerResponse(req)
    const end = t.mock.method(res, 'end')
    await handler(req, res)
    const body = end.mock.calls[0].arguments[0]
    const setCookie = String(res.getHeader('Set-Cookie') ?? '')
    return { status: res.statusCode, data: body && JSON.parse(String(body)), setCookie, cookie: setCookie.split(';')[0] }
  }
  const login = () => request('session', { body: { password } })
  return { request, login, accepted, shortcut, repository }
}

test('cloud owner routes check the origin, local header, signed session, expiry and sign-out cookie', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(now) })
  const { request, login } = cloud(t)
  for (const path of ['snapshot', 'entries', 'canvas', 'review', 'settings', 'backup', '/mcp']) {
    assert.equal((await request(path)).status, 401, path)
  }
  assert.equal((await request('session', { body: { password: 'incorrect' } })).status, 401)
  const { cookie, setCookie, data } = await login()
  assert.deepEqual(data, { signedIn: true })
  assert.match(setCookie, /^__Host-idea-session=.+; Max-Age=604800; Path=\/; HttpOnly; Secure; SameSite=Strict$/)
  assert.equal((await request('snapshot', { cookie })).status, 200)
  assert.equal((await request('/api/workspace?__idea_path=snapshot&after=2', { cookie })).status, 204)
  assert.equal((await request('snapshot', { cookie, headers: { 'x-idea-local': '' } })).status, 401)
  assert.equal((await request('snapshot', { cookie, headers: { origin: 'https://other.example.test' } })).status, 403)
  assert.equal((await request('snapshot', { cookie, headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await request('snapshot', { cookie: cookie + 'x' })).status, 401)
  const logout = await request('session', { cookie, method: 'DELETE' })
  assert.match(logout.setCookie, /Max-Age=0;/)
  assert.deepEqual(logout.data, { signedIn: false })
  t.mock.timers.tick(7 * 86_400_000)
  assert.equal((await request('snapshot', { cookie })).status, 401)
})

test('shortcuts can only append a link or memo and mobile writes accept an idea source or reflection', async (t) => {
  const { request, login, shortcut, accepted } = cloud(t)
  const { cookie } = await login()
  const headers = { authorization: 'Bearer ' + shortcut }
  const id = crypto.randomUUID()
  const share = { id, text: 'Sample route\nhttps://example.com/trail' }
  assert.equal((await request('shortcut', { body: share, cookie })).status, 401)
  assert.equal((await request('snapshot', { cookie, headers })).status, 401)
  assert.equal((await request('entries', { headers })).status, 401)
  assert.equal((await request('/api/mcp', { body: {}, headers })).status, 401)
  assert.deepEqual((await request('shortcut', { body: share, headers })).data, { id, revision: 3 })
  assert.ok(accepted[0].shortcut)
  assert.equal(accepted[0].command.op, 'capture')
  assert.equal(accepted[0].command.input.type, 'link')
  assert.equal(accepted[0].command.input.title, 'Sample route')
  assert.equal((await request('shortcut', { body: { text: 'Plain memo' }, headers })).status, 200)
  assert.equal(accepted[1].command.op, 'capture')
  assert.equal(accepted[1].command.input.type, 'memo')
  const idea = { op: 'capture', id: crypto.randomUUID(), createdAt: now, parentId: id, input: { type: 'idea', content: 'Map the trail' } }
  const reflection = { op: 'reflection', id: crypto.randomUUID(), createdAt: now, entryId: id, text: 'Find a bridge' }
  assert.equal((await request('mobile', { body: idea, headers })).status, 401)
  assert.equal((await request('mobile', { body: { ...idea, input: { type: 'memo', content: 'Invalid' } }, cookie })).status, 400)
  for (const command of [idea, reflection]) {
    assert.equal((await request('mobile', { cookie, body: command })).status, 200)
    assert.deepEqual(accepted.at(-1), { command, shortcut: false })
  }
  assert.equal(accepted.length, 4)
})

test('passkey registration requires the initiating owner session and a fresh registration challenge', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(now) })
  const { request, login } = cloud(t)
  const options = 'passkeys/register/options'
  const verify = 'passkeys/register/verify'
  assert.equal((await request('passkeys')).status, 401)
  assert.equal((await request(options, { body: {} })).status, 401)
  const first = await login()
  const second = await login()
  const ticket = await request(options, { cookie: first.cookie, body: {} })
  assert.equal(ticket.data.rp.id, 'app.example.test')
  assert.equal(ticket.data.authenticatorSelection.userVerification, 'required')
  assert.match(ticket.setCookie, /^__Host-idea-passkey=.+; Max-Age=300; Path=\/; HttpOnly; Secure; SameSite=Strict$/)
  const body = { label: 'Synthetic device', response: {} }
  const cookie = first.cookie + '; ' + ticket.cookie
  const mismatch = await request(verify, { cookie: second.cookie + '; ' + ticket.cookie, body })
  assert.equal(mismatch.status, 403)
  assert.match(mismatch.data.error, /过期/)
  const invalid = await request(verify, { cookie, body })
  assert.equal(invalid.status, 403)
  assert.match(invalid.data.error, /无法添加/)
  t.mock.timers.tick(300_000)
  const expired = await request(verify, { cookie, body })
  assert.equal(expired.status, 403)
  assert.match(expired.data.error, /过期/)
})

test('passkey login rejects a missing challenge or an unknown device before consuming a challenge', async (t) => {
  const { request, repository } = cloud(t)
  const find = t.mock.method(repository.passkeys, 'find', async () => undefined)
  const options = 'passkeys/login/options'
  const verify = 'passkeys/login/verify'
  const body = { response: { id: 'synthetic' } }
  assert.equal((await request(verify, { body })).status, 403)
  assert.equal((await request(options, { body: {}, headers: { 'x-idea-local': '' } })).status, 403)
  const ticket = await request(options, { body: {} })
  assert.equal(ticket.data.userVerification, 'required')
  assert.equal(ticket.data.rpId, 'app.example.test')
  assert.equal(find.mock.callCount(), 0)
  const unknown = await request(verify, { cookie: ticket.cookie, body })
  assert.equal(unknown.status, 403)
  assert.equal(unknown.setCookie, '')
  assert.equal(find.mock.callCount(), 1)
})
