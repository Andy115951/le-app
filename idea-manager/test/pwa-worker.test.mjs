import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const source = await readFile(new URL('../pwa/sw.js', import.meta.url), 'utf8')

function installWorker(addAll, skipWaiting) {
  let install
  runInNewContext(source, {
    __IDEA_PRECACHE__: { version: 'test', files: ['/', '/assets/sample.js'] },
    Request, URL,
    caches: { open: async () => ({ addAll }) },
    self: {
      location: { origin: 'https://example.test' },
      addEventListener: (name, handler) => { if (name === 'install') install = handler },
      skipWaiting,
    },
  })
  let installed
  install({ waitUntil: (promise) => { installed = promise } })
  return installed
}

await test('a PWA update activates after all shell assets are cached', async () => {
  const ready = Promise.withResolvers()
  let activated = false
  const installed = installWorker((requests) => {
    assert.deepEqual(Array.from(requests, ({ url, cache }) => [url, cache]), [
      ['https://example.test/', 'reload'], ['https://example.test/assets/sample.js', 'reload'],
    ])
    return ready.promise
  }, () => { activated = true })
  await Promise.resolve()
  assert.equal(activated, false)
  ready.resolve()
  await installed
  assert.equal(activated, true)
})

await test('a PWA update with a missing asset leaves the active worker in place', async () => {
  let activated = false
  await assert.rejects(installWorker(async () => {
    throw new Error('Failed to cache an asset')
  }, () => { activated = true }), /Failed to cache/)
  assert.equal(activated, false)
})
