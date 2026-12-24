import assert from 'node:assert/strict'
import test, { before } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { emptyDraft } from '../src/mobileDraft.ts'
import { appendReflection, createEntry, emptyLibrary, setReference } from '../src/model.ts'

let mobile: typeof import('../src/MobileWorkspace.tsx')
let desktop: typeof import('../src/Details.tsx')
let duplicates: typeof import('../src/DuplicateLinkDialog.tsx')

before(async () => {
  const vite = await createServer({
    root: import.meta.dirname + '/..', configFile: false, envFile: false, logLevel: 'silent',
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  })
  try {
    mobile = await vite.ssrLoadModule('/src/MobileWorkspace.tsx') as typeof mobile
    desktop = await vite.ssrLoadModule('/src/Details.tsx') as typeof desktop
    duplicates = await vite.ssrLoadModule('/src/DuplicateLinkDialog.tsx') as typeof duplicates
  } finally { await vite.close() }
})

const noop = () => {}
const done = async () => {}
const source = createEntry({ type: 'link', content: 'https://example.com/trail', title: 'Sample path' })
const idea = createEntry({ type: 'idea', content: 'Draw a trail' })
const library = appendReflection(setReference({ ...emptyLibrary, entries: [source, idea] }, idea.id, source.id, true),
  source.id, 'Pick a route')

test('a pasted title is a preview while the editable title stays empty', (t) => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => JSON.stringify({ ...emptyDraft, text: 'Sample title\nhttps://example.com/article' }),
  } })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })
  const output = renderToStaticMarkup(createElement(mobile.MobileWorkspace, {
    state: { queue: [] }, status: '', save: done, signOut: done, onShareUsed: noop,
  }))
  assert.match(output, /保存链接/)
  assert.match(output, /<input[^>]*placeholder="Sample title"[^>]*value=""/)
})

test('filtering by source alone shows an empty search result and clearing it shows the library', () => {
  const results = (source: string, query = '', data = library) => renderToStaticMarkup(createElement(mobile.MobileLibrary,
    { library: data, filter: { query, source }, onOpen: noop, onChange: noop }))
  assert.match(results('wechat'), /没有符合条件的资料。/)
  assert.match(results('all', '', emptyLibrary), /还没有资料。/)
  assert.match(results('web', 'route'), /感想 · Pick a route/)
  assert.match(results('all'), /Sample path/)
})

test('phone and desktop show linked creation for all three resources and reflections on links', () => {
  for (const entry of [source, createEntry({ type: 'note', content: 'A chapter' }), createEntry({ type: 'memo', content: 'A memo' })]) {
    const phone = renderToStaticMarkup(createElement(mobile.MobileEntry, { entry, library, save: done, onOpen: noop, backLabel: '资料' }))
    const sheet = renderToStaticMarkup(createElement(desktop.EntryDetails, {
      entry, library, mutate: async () => ({}), onOpen: noop, onClose: noop,
    }))
    for (const output of [phone, sheet]) {
      assert.match(output, /由此新建想法/)
      if (entry.type === 'link') {
        assert.match(output, /Pick a route/)
        assert.match(output, /Draw a trail/)
        assert.doesNotMatch(output, /标记已回顾/)
      }
    }
  }
  const child = renderToStaticMarkup(createElement(mobile.MobileEntry, {
    entry: idea, library, save: done, onOpen: noop, backLabel: '资料',
  }))
  assert.match(child, /关联资料/)
  assert.match(child, /Sample path/)
  assert.doesNotMatch(child, /由此新建想法/)
})

test('duplicate dialog names the existing record and offers a reflection or an explicit copy', () => {
  assert.equal(source.type, 'link')
  const output = renderToStaticMarkup(createElement(duplicates.DuplicateLinkDialog, {
    entry: source, reason: 'Draft observation', onOpen: noop, onClose: noop, onCopy: noop, onReflect: noop,
    action: { busy: false, feedback: { error: false, text: '' }, clearFeedback: noop, run: done },
  }))
  for (const text of ['Sample path', '查看原记录', 'Draft observation', '保存感想', '另存一份']) assert.ok(output.includes(text))
})

test('only URL fallback headings are clamped and the original link remains intact on both screens', () => {
  const url = 'https://example.com/article?ref=' + 'a'.repeat(400)
  for (const title of ['', 'A title from the reader']) {
    const entry = createEntry({ type: 'link', content: url, title })
    const phone = renderToStaticMarkup(createElement(mobile.MobileEntry, { entry, library, save: done, onOpen: noop, backLabel: '资料' }))
    const sheet = renderToStaticMarkup(createElement(desktop.EntryDetails, {
      entry, library, mutate: async () => ({}), onOpen: noop, onClose: noop,
    }))
    for (const output of [phone, sheet]) {
      assert.equal(output.includes('link-url-title'), !title)
      assert.ok(output.includes('href="' + url + '"'))
    }
  }
})
