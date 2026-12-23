import assert from 'node:assert/strict'
import test from 'node:test'
import { canvasCards, canvasPointInView } from '../src/canvas.ts'
import { captureInput, emptyDraft } from '../src/mobileDraft.ts'
import { appendReflection, createEntry, emptyLibrary, findLibraryEntries, searchEntries } from '../src/model.ts'
import { applyMobileWrite, listEntries } from '../src/operations.ts'

const now = '2026-01-03T09:00:00.000Z'

test('mobile capture detects a shared link and preserves typed text and Markdown', () => {
  const share = '示例文章\nhttps://mp.weixin.qq.com/s/sample'
  const link = captureInput({ ...emptyDraft, text: share })
  assert.equal(link.type, 'link')
  assert.equal(link.title, '示例文章')
  assert.equal(link.content, 'https://mp.weixin.qq.com/s/sample')
  assert.equal(captureInput({ ...emptyDraft, type: 'idea', text: share }).content, share)
  assert.equal(captureInput({ ...emptyDraft, text: '记下普通文字' }).type, 'memo')
  const table = '| 内容 | 网址 |\n| --- | --- |\n| 示例 | https://example.com |'
  const memo = captureInput({ ...emptyDraft, text: table })
  assert.equal(memo.type, 'memo')
  assert.equal(memo.content, table)
})

test('search finds a record by its title and the text of its own reflection', () => {
  const memo = createEntry({ type: 'memo', content: '下午整理工作台', title: '工作台' }, 'a', now)
  const other = createEntry({ type: 'memo', content: '图书馆' }, 'b', now)
  const library = appendReflection({ ...emptyLibrary, entries: [memo, other] }, 'a', '下次带一盒蜡笔。', 'r1', now)
  const result = [{ entry: memo, reflection: '下次带一盒蜡笔。' }]
  assert.deepEqual(searchEntries(library.entries, library.reflections, '工作台 蜡笔'), result)
  assert.deepEqual(findLibraryEntries(library, { query: '蜡笔', type: 'all', source: 'all' }), result)
  assert.deepEqual(listEntries(library, { query: '蜡笔' }).items, [memo])
  assert.deepEqual(searchEntries(library.entries, library.reflections, '图书馆 蜡笔'), [])
})

test('new mobile entries stay outside the canvas until placed, without changing older cards', () => {
  const existing = { ...createEntry({ type: 'memo', content: '已有卡片' }, 'old', now), canvas: { x: 2100, y: 440 } }
  const command = { op: 'capture' as const, id: '6753b61b-1e92-45fe-bcc9-531a88457c88', createdAt: now,
    input: { type: 'memo' as const, content: '新记录' } }
  const library = applyMobileWrite({ ...emptyLibrary, entries: [existing] }, command)
  assert.equal(library.entries[0].canvas, null)
  assert.equal(applyMobileWrite(library, command), library)
  assert.deepEqual(canvasCards(library).map(({ entry }) => entry.id), ['old'])
  assert.deepEqual(existing.canvas, { x: 2100, y: 440 })
})

test('canvas placement finds an empty spot in the current view', () => {
  const position = canvasPointInView([{ x: 2112, y: 412 }], { x: 2100, y: 400, width: 770, height: 460 })
  assert.deepEqual(position, { x: 2340, y: 412 })
})
