import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { createServer as createHttpsServer, type ServerOptions } from 'node:https'
import { extname, resolve, sep } from 'node:path'
import { z } from 'zod'
import { reviewEntries } from '../src/model.ts'
import { commandSchema, listSchema, paginationSchema, recordId, revisionSchema } from '../src/operations.ts'
import { backupInput, handleMcp, restoreInput } from './mcp.ts'
import { ServiceError, type Repository } from './repository-contract.ts'
import type { Repository as SQLiteRepository } from './repository.ts'

type Fallback = (req: IncomingMessage, res: ServerResponse) => void
const api = '/api/v1'
const allowedMobileAssets = new Set(['/mobile/', '/mobile/capture.js', '/mobile/capture.css', '/mobile/sw.js'])
const approval = z.string().min(1).max(100)
const operationInput = z.strictObject({ command: commandSchema, revision: revisionSchema, approval: approval.optional() })
const restoreApprovalInput = backupInput.extend({ revision: revisionSchema, confirm: z.literal(true) })
const removalApprovalInput = z.strictObject({ id: recordId, revision: revisionSchema, confirm: z.literal(true) })
const apiSettings = z.strictObject({ read: z.boolean(), write: z.boolean(), rotate: z.boolean() })
const mobileSettings = z.strictObject({ enabled: z.boolean() })

export function json(res: ServerResponse, code: number, data: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
  res.end(JSON.stringify(data))
}

export function fail(res: ServerResponse, error: unknown) {
  if (res.headersSent) { res.end(); return }
  if (error instanceof z.ZodError) {
    const field = error.issues[0]?.path.join('.')
    return json(res, 400, { error: field ? '请求参数无效：' + field : '请求参数无效。' })
  }
  // Domain validation errors use fixed messages. Errors with local SQLite paths/codes are not exposed.
  const status = error instanceof ServiceError ? error.status : error instanceof Error && !('code' in error) ? 400 : 500
  return json(res, status, { error: status === 500 ? '资料库暂时不可用。' :
    error instanceof Error ? error.message : '请求失败。' })
}

export async function readBody(req: IncomingMessage, limit = 64 * 1024 * 1024): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) throw new ServiceError(415, '请发送 JSON 请求。')
  if (Number(req.headers['content-length']) > limit) throw new ServiceError(413, '请求超出容量限制。')
  const parsed = (req as IncomingMessage & { body?: unknown }).body
  if (parsed !== undefined) {
    if (Buffer.byteLength(JSON.stringify(parsed)) > limit) throw new ServiceError(413, '请求超出容量限制。')
    return parsed
  }
  const chunks: Buffer[] = []
  let bytes = 0
  // Keep the connection available long enough to return a structured size error.
  for await (const buffer of req.iterator({ destroyOnReturn: false })) {
    bytes += buffer.length
    if (bytes > limit) { req.resume(); throw new ServiceError(413, '请求超出容量限制。') }
    chunks.push(buffer)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new ServiceError(400, '请求不是有效的 JSON。') }
}

export function bearer(req: IncomingMessage) {
  return /^Bearer ([a-zA-Z0-9_-]{43})$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
}

export function checkOrigin(req: IncomingMessage, host: string, scheme: string) {
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== scheme + '://' + host) ||
      req.headers['sec-fetch-site'] === 'cross-site') throw new ServiceError(403, '请求来源不受信任。')
}

const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml',
}

export async function staticPage(root: string, pathname: string, req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new ServiceError(405, '不支持该请求方法。')
  const fullRoot = resolve(root)
  const path = resolve(root, '.' + decodeURIComponent(pathname.endsWith('/') ? pathname + 'index.html' : pathname))
  if (!path.startsWith(fullRoot + sep)) throw new ServiceError(404, '页面不存在。')
  const file = await stat(path).catch(() => undefined)
  if (!file?.isFile()) throw new ServiceError(404, '页面不存在。')
  res.writeHead(200, {
    'Content-Type': contentTypes[extname(path)] ?? 'application/octet-stream',
    'Content-Length': file.size, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  if (req.method === 'HEAD') { res.end(); return }
  createReadStream(path).on('error', () => res.destroy()).pipe(res)
}

export async function workspaceRequest(req: IncomingMessage, res: ServerResponse, repository: Repository,
  url: URL, options: { owner: boolean; mobileOrigin?: string; shortcuts?: boolean; bodyLimit?: number }) {
  const path = url.pathname
  const method = req.method
  const token = bearer(req)
  const owner = options.owner
  const body = (limit?: number) => readBody(req, Math.min(limit ?? Infinity, options.bodyLimit ?? 64 * 1024 * 1024))

  if (path === '/mcp') {
    if (!(await repository.permits(token, 'read')) && !(await repository.permits(token, 'write'))) {
      throw new ServiceError(401, '请在拾念授权 AI 接入。')
    }
    if (method !== 'POST') throw new ServiceError(405, '此 MCP 接口接受 POST 请求。')
    return handleMcp(req, res, await body(), repository, token)
  }

  async function permit(scope: 'read' | 'write' | 'desktop') {
    if (owner) return
    if (scope !== 'desktop' && await repository.permits(token, scope)) return
    throw new ServiceError(options.shortcuts ? 401 : 403, '当前连接没有此权限。')
  }

  if (path === api + '/snapshot' && method === 'GET') {
    await permit('desktop')
    if (url.searchParams.get('after') === String(await repository.revision())) {
      res.writeHead(204, { 'Cache-Control': 'no-store' }).end()
      return
    }
    return json(res, 200, await repository.snapshot())
  }
  if ((path === api + '/entries' || path === api + '/canvas') && method === 'GET') {
    await permit('read')
    const input = Object.fromEntries(url.searchParams) as Record<string, unknown>
    for (const key of ['offset', 'limit']) if (typeof input[key] === 'string') input[key] = Number(input[key])
    return json(res, 200, path === api + '/canvas' ? await repository.canvas(paginationSchema.parse(input)) :
      await repository.entries(listSchema.parse(input)))
  }
  if (path.startsWith(api + '/entries/') && method === 'GET') {
    await permit('read')
    return json(res, 200, await repository.detail(recordId.parse(decodeURIComponent(path.slice((api + '/entries/').length)))))
  }
  if (path === api + '/review' && method === 'GET') {
    await permit('read')
    const current = await repository.snapshot()
    return json(res, 200, { ...reviewEntries(current.library.entries), revision: current.revision })
  }
  if (path === api + '/commands' && method === 'POST') {
    await permit('write')
    const { command, revision, approval: approved } = operationInput.parse(await body(3 * 1024 * 1024))
    await permit('write')
    const result = command.op === 'removeResource' && !owner
      ? await repository.removeApproved(command, revision, approved ?? '')
      : await repository.write(command, revision)
    return json(res, 200, owner ? result : { id: result.id, ids: 'ids' in result ? result.ids : undefined, revision: result.revision })
  }
  if (path === api + '/removal/approve' && method === 'POST') {
    await permit('desktop')
    const input = removalApprovalInput.parse(await body(4096))
    return json(res, 200, await repository.approveRemove(input.id, input.revision))
  }
  if (path === api + '/backup' && method === 'GET') {
    await permit('read')
    return json(res, 200, await repository.backup())
  }
  if (path === api + '/backup/check' && method === 'POST') {
    await permit('write')
    const { text } = backupInput.parse(await body())
    await permit('write')
    return json(res, 200, await repository.previewBackup(text))
  }
  if (path === api + '/backup/approve' && method === 'POST') {
    await permit('desktop')
    const { text, revision } = restoreApprovalInput.parse(await body())
    return json(res, 200, await repository.approveRestore(text, revision))
  }
  if (path === api + '/backup/restore' && method === 'POST') {
    await permit('write')
    const { text, revision, approval: approved } = restoreInput.parse(await body())
    await permit('write')
    const result = await repository.restore(text, revision, approved)
    return json(res, 200, owner ? result : { revision: result.revision })
  }
  if (path === api + '/settings' && method === 'GET') {
    await permit('desktop')
    return json(res, 200, { ...await repository.settings(), mobileOrigin: options.mobileOrigin, shortcuts: options.shortcuts })
  }
  if (path === api + '/settings/ai' && method === 'POST') {
    await permit('desktop')
    const { read, write, rotate } = apiSettings.parse(await body(4096))
    return json(res, 200, await repository.setAI(read, write, rotate))
  }
  if (path === api + '/settings/mobile' && method === 'POST') {
    await permit('desktop')
    if (!options.mobileOrigin && !options.shortcuts) throw new ServiceError(400, '请先配置手机 HTTPS 录入入口。')
    return json(res, 200, await repository.setMobile(mobileSettings.parse(await body(4096)).enabled))
  }
  return json(res, 404, { error: '接口不存在。' })
}

export function createDesktopServer(repository: SQLiteRepository, options: { root: string; fallback?: Fallback; mobileOrigin?: string }) {
  const server = createServer(async (req, res) => {
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new ServiceError(503, '本机服务未就绪。')
      const host = '127.0.0.1:' + address.port
      checkOrigin(req, host, 'http')
      const url = new URL(req.url ?? '/', 'http://' + host)
      if (url.pathname === '/mcp' || url.pathname.startsWith(api + '/')) {
        const owner = req.headers['x-idea-local'] === '1' && !req.headers.authorization
        await workspaceRequest(req, res, repository, url, { owner, mobileOrigin: options.mobileOrigin })
      } else if (options.fallback) {
        options.fallback(req, res)
      } else {
        await staticPage(options.root, url.pathname, req, res)
      }
    } catch (error) { fail(res, error) }
  })
  return server
}

export function createMobileServer(repository: SQLiteRepository, options: { host: string; root: string; tls?: ServerOptions }) {
  async function handler(req: IncomingMessage, res: ServerResponse) {
    try {
      const scheme = options.tls ? 'https' : 'http'
      const address = server.address()
      const host = options.host || (address && typeof address !== 'string' ? '127.0.0.1:' + address.port : '')
      checkOrigin(req, host, scheme)
      const path = new URL(req.url ?? '/', scheme + '://' + host).pathname
      if (path === '/mobile/api/v1/notes' && req.method === 'POST') {
        if (!repository.permits(bearer(req), 'mobile')) throw new ServiceError(401, '请在电脑重新授权此录入入口。')
        const body = await readBody(req, 512 * 1024)
        if (!repository.permits(bearer(req), 'mobile')) throw new ServiceError(401, '录入连接已撤销。')
        return json(res, 200, repository.acceptMemo(body))
      }
      if (allowedMobileAssets.has(path)) {
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'")
        return await staticPage(options.root, path, req, res)
      }
      return json(res, 404, { error: '接口不存在。' })
    } catch (error) { fail(res, error) }
  }
  const server = options.tls ? createHttpsServer(options.tls, handler) : createServer(handler)
  return server
}
