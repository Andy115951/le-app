import { createHash } from 'node:crypto'
import { readFile, readdir, rm, writeFile } from 'node:fs/promises'

const dist = new URL('../dist-cloud/', import.meta.url)
const source = new URL('../pwa/', import.meta.url)
const manifest = await readFile(new URL('manifest.webmanifest', source), 'utf8')
const worker = await readFile(new URL('sw.js', source), 'utf8')
const indexPath = new URL('index.html', dist)
const index = (await readFile(indexPath, 'utf8')).replace('</head>', `  <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="apple-touch-icon" href="/pwa/icon-180.png" />
  </head>`)
const assets = (await readdir(new URL('assets/', dist))).sort().map((file) => '/assets/' + file)
const version = createHash('sha256').update(index).update(manifest).update(worker).update(assets.join('\n')).digest('hex').slice(0, 16)
const files = ['/', '/icon.svg', '/manifest.webmanifest', '/pwa/icon-180.png', '/pwa/icon-192.png', '/pwa/icon-512.png', ...assets]
await Promise.all([
  writeFile(indexPath, index),
  writeFile(new URL('manifest.webmanifest', dist), manifest),
  writeFile(new URL('sw.js', dist), worker.replace('__IDEA_PRECACHE__', JSON.stringify({ version, files }))),
  rm(new URL('mobile/', dist), { recursive: true, force: true }),
])
