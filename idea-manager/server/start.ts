import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDesktopServer, createMobileServer } from './http.ts'
import { openRepository } from './repository.ts'

process.umask(0o077)
const appRoot = fileURLToPath(new URL('../', import.meta.url))
const dev = process.argv.includes('--dev')
const dataDirectory = process.env.IDEA_DATA_DIR || (() => {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Shinian')
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || homedir(), 'Shinian')
  return join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'shinian')
})()
const port = Number(process.env.IDEA_PORT ?? 5177)
const mobileHost = process.env.IDEA_MOBILE_HOST
let mobileOrigin: string | undefined
let tls

if (mobileHost) {
  const cert = process.env.IDEA_MOBILE_CERT
  const key = process.env.IDEA_MOBILE_KEY
  if (!cert || !key || !/^[a-z0-9.-]+(?::[0-9]{1,5})?$/i.test(mobileHost)) {
    throw new Error('手机入口需要有效的 IDEA_MOBILE_HOST、IDEA_MOBILE_CERT 和 IDEA_MOBILE_KEY。')
  }
  mobileOrigin = new URL('https://' + mobileHost).origin
  tls = { cert: readFileSync(cert), key: readFileSync(key) }
}
const repository = openRepository(join(dataDirectory, 'library.sqlite'))
const root = join(appRoot, dev ? 'public' : 'dist')
const vite = dev ? await (await import('vite')).createServer({
  root: appRoot, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'spa',
}) : undefined
const desktop = createDesktopServer(repository, { root, fallback: vite?.middlewares, mobileOrigin })
desktop.listen(port, '127.0.0.1', () => console.log('拾念 · http://127.0.0.1:' + port + '/'))

const mobile = mobileOrigin && tls ? createMobileServer(repository, { root, host: new URL(mobileOrigin).host, tls }) : undefined
mobile?.listen(Number(new URL(mobileOrigin!).port || 443), '0.0.0.0', () => console.log('手机随记入口已启动。'))

function stop() {
  const connections = [desktop, ...(mobile ? [mobile] : [])]
  void Promise.all(connections.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
    .then(async () => { await vite?.close(); repository.close() })
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
