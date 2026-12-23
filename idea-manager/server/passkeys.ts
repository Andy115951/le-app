import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import { z } from 'zod'
import { json, readBody } from './http.ts'
import { digest, ServiceError } from './repository-contract.ts'
import type { openSupabaseRepository } from './supabase-repository.ts'

const lifetime = 300
const flowCookie = '__Host-idea-passkey'
const credentialId = z.string().min(1).max(2048).regex(/^[a-zA-Z0-9_-]+$/)
const label = z.string().trim().min(1).max(64)
const ticketSchema = z.strictObject({
  kind: z.enum(['register', 'login']), challenge: z.string().regex(/^[a-zA-Z0-9_-]+$/),
  expiry: z.number().int(), owner: z.string(),
})
const registration = z.strictObject({ label, response: z.custom<RegistrationResponseJSON>((value) => value && typeof value === 'object') })
const authentication = z.strictObject({ response: z.custom<AuthenticationResponseJSON>((value) => value && typeof value === 'object') })
const ownerId = new TextEncoder().encode('shinian-owner')

export function cookieValue(req: IncomingMessage, name: string) {
  return (req.headers.cookie ?? '').split(';').map((item) => item.trim())
    .find((item) => item.startsWith(name + '='))?.slice(name.length + 1) ?? ''
}

export function privateCookie(name: string, value: string, maxAge: number) {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Strict`
}

export function passkeyHandler({ origin, store, sign, equal }: {
  origin: URL; store: ReturnType<typeof openSupabaseRepository>['passkeys'];
  sign: (value: string) => string; equal: (left: string, right: string) => boolean;
}) {
  const rpID = origin.hostname
  const signature = (body: string) => sign('passkey:' + body)

  function start(res: ServerResponse, kind: 'register' | 'login', challenge: string, owner: string) {
    const body = Buffer.from(JSON.stringify({ kind, challenge, owner, expiry: Date.now() + lifetime * 1000 })).toString('base64url')
    res.setHeader('Set-Cookie', privateCookie(flowCookie, body + '.' + signature(body), lifetime))
  }

  function challengeFor(req: IncomingMessage, kind: 'register' | 'login', owner: string) {
    const value = cookieValue(req, flowCookie)
    const match = /^([a-zA-Z0-9_-]{1,1024})\.([a-zA-Z0-9_-]{43})$/.exec(value)
    if (match && equal(match[2], signature(match[1]))) {
      const parsed = ticketSchema.safeParse(JSON.parse(Buffer.from(match[1], 'base64url').toString('utf8')))
      if (parsed.success && parsed.data.kind === kind && parsed.data.owner === owner && parsed.data.expiry > Date.now()) return parsed.data
    }
    throw new ServiceError(403, '通行密钥请求已过期，请重试。')
  }

  async function consume(ticket: z.infer<typeof ticketSchema>) {
    if (!(await store.consume(digest(ticket.challenge), new Date(ticket.expiry)))) {
      throw new ServiceError(403, '通行密钥请求已使用或过期，请重试。')
    }
  }

  return async function handlePasskey(req: IncomingMessage, res: ServerResponse, path: string, session: string, login: () => void) {
    if (req.headers['x-idea-local'] !== '1' || req.headers.authorization) throw new ServiceError(403, '请求来源不受信任。')
    const ownerRoute = !path.startsWith('/login/')
    if (ownerRoute && !session) throw new ServiceError(401, '请先登录拾念。')

    if (path === '' && req.method === 'GET') return json(res, 200, { keys: await store.list() })
    if (req.method !== 'POST') throw new ServiceError(405, '不支持该请求方法。')

    if (path === '/register/options') {
      const excludeCredentials = (await store.list()).map(({ id }) => ({ id }))
      const options = await generateRegistrationOptions({ rpName: '拾念', rpID, userName: 'shinian-owner', userID: ownerId,
        userDisplayName: '拾念', attestationType: 'none', timeout: 120_000, excludeCredentials,
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      })
      start(res, 'register', options.challenge, digest(session))
      return json(res, 200, options)
    }
    if (path === '/register/verify') {
      const ticket = challengeFor(req, 'register', digest(session))
      const input = registration.parse(await readBody(req, 64_000))
      const verification = await verifyRegistrationResponse({ response: input.response, expectedChallenge: ticket.challenge,
        expectedOrigin: origin.origin, expectedRPID: rpID, requireUserVerification: true,
      }).catch(() => null)
      if (!verification?.verified) throw new ServiceError(403, '无法添加此通行密钥，请重试。')
      const { id, publicKey, counter } = verification.registrationInfo.credential
      await consume(ticket)
      await store.add({ id, label: input.label, public_key: Buffer.from(publicKey).toString('base64url'), counter })
      res.setHeader('Set-Cookie', privateCookie(flowCookie, '', 0))
      return json(res, 200, { keys: await store.list() })
    }
    if (path === '/login/options') {
      const options = await generateAuthenticationOptions({ rpID, userVerification: 'required', timeout: 120_000 })
      start(res, 'login', options.challenge, '')
      return json(res, 200, options)
    }
    if (path === '/login/verify') {
      const ticket = challengeFor(req, 'login', '')
      const { response } = authentication.parse(await readBody(req, 64_000))
      const key = await store.find(credentialId.parse(response.id))
      if (!key) throw new ServiceError(403, '这个通行密钥无法登录拾念。')
      const verification = await verifyAuthenticationResponse({ response, expectedChallenge: ticket.challenge,
        expectedOrigin: origin.origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: key.id, publicKey: new Uint8Array(Buffer.from(key.public_key, 'base64url')), counter: key.counter },
      }).catch(() => null)
      if (!verification?.verified) throw new ServiceError(403, '这个通行密钥无法登录拾念。')
      await consume(ticket)
      if (!(await store.updateCounter(key.id, key.counter, verification.authenticationInfo.newCounter))) {
        throw new ServiceError(403, '此通行密钥已变更，请重新登录。')
      }
      res.setHeader('Set-Cookie', privateCookie(flowCookie, '', 0))
      login()
      return json(res, 200, { signedIn: true })
    }
    if (path === '/remove') {
      const { id } = z.strictObject({ id: credentialId }).parse(await readBody(req, 4096))
      await store.remove(id)
      return json(res, 200, { keys: await store.list() })
    }
    throw new ServiceError(404, '接口不存在。')
  }
}
