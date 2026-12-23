import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { mobileWriteSchema } from '../src/operations.ts'
import { parseSharedLink } from '../src/sharedLink.ts'
import { bearer, checkOrigin, fail, json, readBody, workspaceRequest } from './http.ts'
import { cookieValue, passkeyHandler, privateCookie } from './passkeys.ts'
import { digest, ServiceError } from './repository-contract.ts'
import { cloudBodyLimit, openSupabaseRepository } from './supabase-repository.ts'

const cookieName = '__Host-idea-session'
const lifetime = 7 * 24 * 60 * 60
const mobileBodyLimit = 2_000_000
const loginInput = z.strictObject({ password: z.string().min(1).max(512) })
const shortcutInput = z.strictObject({ id: z.uuid().optional(), text: z.string().max(100_000).optional(),
  url: z.string().max(100_000).optional(), title: z.string().max(160).optional() })

function equal(left: string, right: string) {
  return timingSafeEqual(Buffer.from(digest(left), 'hex'), Buffer.from(digest(right), 'hex'))
}

export function createCloudHandler(options: {
  origin: string; password: string; secret: string; repository: ReturnType<typeof openSupabaseRepository>
}) {
  const origin = new URL(options.origin)
  const { repository } = options
  const sign = (payload: string) => createHmac('sha256', options.secret).update(payload).digest('base64url')
  const handlePasskey = passkeyHandler({ origin, store: repository.passkeys, sign, equal })
  const passkeyRoot = '/api/v1/passkeys'

  function ownerSession(req: IncomingMessage) {
    if (req.headers['x-idea-local'] !== '1' || req.headers.authorization) return ''
    const value = cookieValue(req, cookieName)
    const match = /^(\d{1,12}\.[a-zA-Z0-9_-]{22})\.([a-zA-Z0-9_-]{43})$/.exec(value)
    return match && Number(match[1].split('.')[0]) > Math.floor(Date.now() / 1000) && equal(match[2], sign(match[1])) ? value : ''
  }

  function grantSession(res: ServerResponse) {
    const payload = `${Math.floor(Date.now() / 1000) + lifetime}.${randomBytes(16).toString('base64url')}`
    res.appendHeader('Set-Cookie', privateCookie(cookieName, payload + '.' + sign(payload), lifetime))
  }

  return async function cloudRequest(req: IncomingMessage, res: ServerResponse) {
    try {
      checkOrigin(req, origin.host, origin.protocol.slice(0, -1))
      const url = new URL(req.url ?? '/', origin)
      if (url.pathname === '/api/mcp') url.pathname = '/mcp'
      if (url.pathname === '/api/workspace') {
        const path = url.searchParams.get('__idea_path')
        if (!path) throw new ServiceError(404, '接口不存在。')
        url.pathname = '/api/v1/' + path
      }
      url.searchParams.delete('__idea_path')
      const session = ownerSession(req)
      const owner = Boolean(session)
      if (url.pathname === passkeyRoot || url.pathname.startsWith(passkeyRoot + '/')) {
        return await handlePasskey(req, res, url.pathname.slice(passkeyRoot.length), session, () => grantSession(res))
      }
      if (url.pathname === '/api/v1/session') {
        if (req.headers['x-idea-local'] !== '1') throw new ServiceError(403, '请求来源不受信任。')
        if (req.method === 'GET') return json(res, 200, { signedIn: owner })
        if (req.method === 'POST') {
          const { password } = loginInput.parse(await readBody(req, 4096))
          if (!equal(password, options.password)) throw new ServiceError(401, '口令不正确。')
          grantSession(res)
          return json(res, 200, { signedIn: true })
        }
        if (req.method === 'DELETE') {
          res.setHeader('Set-Cookie', privateCookie(cookieName, '', 0))
          return json(res, 200, { signedIn: false })
        }
        throw new ServiceError(405, '不支持该请求方法。')
      }
      if (url.pathname === '/api/v1/mobile' && req.method === 'POST') {
        if (!owner) throw new ServiceError(401, '请先登录拾念。')
        return json(res, 200, await repository.acceptMobile(mobileWriteSchema.parse(await readBody(req, mobileBodyLimit))))
      }
      if (url.pathname === '/api/v1/shortcut' && req.method === 'POST') {
        const token = bearer(req)
        if (!(await repository.permits(token, 'mobile'))) throw new ServiceError(401, '请在拾念生成快捷指令令牌。')
        const { id, text, title, url } = shortcutInput.parse(await readBody(req, mobileBodyLimit))
        const content = [text, url].filter(Boolean).join('\n')
        const link = parseSharedLink(url || content)
        const input = link ? { type: 'link', content: link.url, title: title || link.title,
          reason: url && text && text.trim() !== link.url ? text : undefined }
          : { type: 'memo', content, title }
        // A supplied UUID supports retries without changing the saved record's original timestamp.
        const command = mobileWriteSchema.parse({ op: 'capture', id: id ?? crypto.randomUUID(), createdAt: new Date().toISOString(), input })
        return json(res, 200, await repository.acceptMobile(command, true))
      }
      return await workspaceRequest(req, res, repository, url, { owner, shortcuts: true, bodyLimit: cloudBodyLimit })
    } catch (error) { fail(res, error) }
  }
}

export async function handleCloud(req: IncomingMessage, res: ServerResponse) {
  const { IDEA_ORIGIN, IDEA_OWNER_PASSWORD, IDEA_SESSION_SECRET, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env
  if (!IDEA_ORIGIN?.startsWith('https://') || !IDEA_OWNER_PASSWORD || IDEA_OWNER_PASSWORD.length < 24 ||
      !IDEA_SESSION_SECRET || IDEA_SESSION_SECRET.length < 32 || !SUPABASE_URL?.startsWith('https://') || !SUPABASE_SERVICE_ROLE_KEY) {
    return json(res, 503, { error: '云端拾念尚未配置。' })
  }
  try {
    const repository = openSupabaseRepository(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
    return await createCloudHandler({ origin: IDEA_ORIGIN, password: IDEA_OWNER_PASSWORD, secret: IDEA_SESSION_SECRET, repository })(req, res)
  } catch { return json(res, 503, { error: '云端拾念配置无效。' }) }
}
