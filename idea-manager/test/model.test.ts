import assert from 'node:assert/strict'
import test from 'node:test'
import { parseSharedLink } from '../src/sharedLink.ts'
import { canvasCardWidth, canvasLinkControl } from '../src/canvas.ts'
import {
  appendReflection, createEntry, editIdea, emptyLibrary, entryTitle, exportBackup, findLibraryEntries, markReviewed,
  ideaReviewWeight, parseBackup, platformFor, recentEntries, recordProgress, reviewEntries, setReference, type Idea, type Library,
} from '../src/model.ts'

const day = (value: number) => '2025-02-0' + value + 'T10:00:00.000Z'
const fields = { why: '', question: '', nextStep: '', parkingReason: '' }
const first = createEntry({ type: 'idea', content: 'Build a paper catalog' }, 'idea-a', day(1))
const second = createEntry({ type: 'idea', content: 'Index a fictional atlas' }, 'idea-b', day(2))
const link = createEntry({ type: 'link', content: 'https://example.com/reference', reason: 'Seed catalog' }, 'link-a', day(3))
const note = createEntry({ type: 'note', content: 'Collect seeds before winter.', title: 'Fictional handbooks', originalDate: '2021-01-12' }, 'note-a', day(4))
const library: Library = { ...emptyLibrary, entries: [first, second, link, note] }

test('the line control avoids a card that covers its midpoint', () => {
  const blocking = { x: 380, y: 70 }
  const { point, overlaps } = canvasLinkControl({ x: 100, y: 130 }, { x: 900, y: 130 }, [blocking])
  assert.equal(overlaps, false)
  assert.equal(point.y, 130)
  assert.ok(point.x < blocking.x || point.x > blocking.x + canvasCardWidth)
})

test('capture keeps timestamps and independent entries, and recognizes exact platform hosts', () => {
  assert.deepEqual(recentEntries(library.entries).map(({ id }) => id), ['note-a', 'link-a', 'idea-b', 'idea-a'])
  assert.equal(first.type === 'idea' && first.status, 'clarify')
  assert.equal(note.type === 'note' && note.originalDate, '2021-01-12')
  assert.equal(platformFor('https://mp.weixin.qq.com/s/fictional'), 'wechat')
  assert.equal(platformFor('https://mobile.twitter.com/example/status/1'), 'x')
  assert.equal(platformFor('https://x.com.example.com/'), 'web')
  assert.throws(() => platformFor('javascript:void(0)'))
  assert.throws(() => createEntry({ type: 'note', content: 'Sample reading note', originalDate: '2021-02-29' }))
  assert.deepEqual(findLibraryEntries(library, { query: 'catalog reference', type: 'link', source: 'web' }).map(({ entry }) => entry), [link])
  assert.deepEqual(findLibraryEntries(library, { query: 'winter', type: 'note', source: 'book:Fictional handbooks' }).map(({ entry }) => entry), [note])
})

test('an untitled reading excerpt has a readable card title', () => {
  const content = '| Place | Observation |\n|--|--|\n| Brook | Shade |'
  const excerpt = createEntry({ type: 'note', content }, 'excerpt', day(3))
  assert.equal(entryTitle(excerpt), 'Place · Observation')
  assert.equal(excerpt.type === 'note' && excerpt.excerpt, content)
})

test('changing the weekly focus validates the previous choice and moves it atomically', () => {
  const withFocus = editIdea(library, first.id, { ...fields, nextStep: 'Draft one section' }, 'focus')
  assert.throws(() => editIdea(withFocus, second.id, fields, 'focus'))
  assert.throws(() => editIdea(withFocus, second.id, fields, 'focus', { previousId: 'stale', destination: 'clarify' }))
  const moved = editIdea(withFocus, second.id, fields, 'focus', { previousId: first.id, destination: 'parked' })
  assert.equal(moved.entries[0].type === 'idea' && moved.entries[0].status, 'parked')
  assert.equal(moved.entries[0].type === 'idea' && moved.entries[0].nextStep, 'Draft one section')
  assert.equal(moved.entries[1].type === 'idea' && moved.entries[1].status, 'focus')
})

test('unlinking one idea preserves the other reference and original resource', () => {
  let state = setReference(library, first.id, link.id, true)
  state = setReference(state, first.id, link.id, true)
  state = setReference(state, second.id, link.id, true)
  assert.equal(state.references.length, 2)
  state = setReference(state, first.id, link.id, false)
  assert.deepEqual(state.references, [{ ideaId: second.id, resourceId: link.id }])
  assert.deepEqual(state.entries, library.entries)
  assert.throws(() => setReference(state, first.id, second.id, true))
})

test('review includes unlinked notes and promotes records never reviewed', () => {
  const extra = createEntry({ type: 'note', content: 'Fictional excerpt' }, 'note-b', day(5))
  const more = createEntry({ type: 'note', content: 'Another fictional excerpt' }, 'note-c', day(6))
  let state = { ...library, entries: [...library.entries, extra, more] }
  assert.deepEqual(reviewEntries(state.entries).notes.map(({ id }) => id), ['note-a', 'note-b'])
  state = appendReflection(state, note.id, 'A later thought', 'reflection-a', day(7))
  assert.deepEqual(state.entries[3], note)
  state = markReviewed(state, note.id, day(8))
  assert.deepEqual(reviewEntries(state.entries).notes.map(({ id }) => id), ['note-b', 'note-c'])
})

test('backup round trip preserves references, focus, and reflections and rejects invalid data', () => {
  let state = setReference(library, first.id, note.id, true)
  state = editIdea(state, first.id, fields, 'focus')
  state = appendReflection(state, note.id, 'Use this idea next year', 'reflection-a', day(5))
  state = markReviewed(state, note.id, day(6))
  const encoded = exportBackup(state)
  assert.deepEqual(parseBackup(encoded), state)
  assert.throws(() => parseBackup('null'))
  assert.throws(() => parseBackup(exportBackup({ ...state, references: [{ ideaId: first.id, resourceId: 'missing' }] })))
  assert.throws(() => parseBackup(exportBackup({ ...state, reflections: [...state.reflections, ...state.reflections] })))
  const invalid = JSON.parse(encoded)
  invalid.entries[1].status = 'focus'
  assert.throws(() => parseBackup(JSON.stringify(invalid)))
})

test('idea review adds stage points and caps inactivity points at 30 days', () => {
  const now = Date.parse('2025-04-15T10:00:00.000Z')
  const at = (daysAgo: number) => new Date(now - daysAgo * 86_400_000).toISOString()
  const idea = { ...first, capturedAt: at(60) } as Idea
  assert.equal(ideaReviewWeight(idea, now).total, 3)
  const scored = (daysAgo: number) => ideaReviewWeight({
    ...idea, progress: { stage: 'usable', advancedAt: at(daysAgo), note: '' },
  }, now)
  assert.deepEqual([0, 6, 7, 13, 14, 29, 30, 90].map((days) => scored(days).idlePoints), [0, 0, 1, 1, 2, 2, 3, 3])
  assert.deepEqual(scored(20), { days: 20, progressPoints: 2, idlePoints: 2, total: 4 })
})

test('weighted review orders eligible ideas and keeps review separate from progress', () => {
  const now = Date.parse('2025-04-15T10:00:00.000Z')
  let state = recordProgress(library, first.id, 'usable', '  A printable preview  ', '2025-03-26T10:00:00.000Z')
  state = recordProgress(state, second.id, 'finishing', '', '2025-04-14T10:00:00.000Z')
  const ranked = (at = now) => reviewEntries(state.entries, at).ideas.map(({ entry }) => entry.id)
  assert.deepEqual(ranked(), ['idea-a', 'idea-b'])
  state = markReviewed(state, first.id, new Date(now).toISOString())
  state = editIdea(state, first.id, fields, 'parked', undefined, new Date(now).toISOString())
  state = setReference(state, first.id, link.id, true)
  assert.deepEqual((state.entries[0] as Idea).progress, {
    stage: 'usable', note: 'A printable preview', advancedAt: '2025-03-26T10:00:00.000Z',
  })
  assert.deepEqual(ranked(now + 7 * 86_400_000 - 1), ['idea-b'])
  assert.deepEqual(ranked(now + 7 * 86_400_000), ['idea-b', 'idea-a'])
  state = editIdea(state, first.id, fields, 'focus')
  assert.deepEqual(ranked(now + 7 * 86_400_000), ['idea-b'])
  state = recordProgress(state, second.id, 'finishing', '', new Date(now).toISOString())
  assert.deepEqual(ideaReviewWeight(state.entries[1] as Idea, now), { days: 0, progressPoints: 3, idlePoints: 0, total: 3 })
})

test('version 1 backups accept old ideas and validate new progress', () => {
  assert.deepEqual(parseBackup(exportBackup(library)), library)
  const state = recordProgress(library, first.id, 'started', 'Prototyped a page', day(5))
  assert.deepEqual(parseBackup(exportBackup(state)), state)
  const invalid = JSON.parse(exportBackup(state))
  invalid.entries[0].progress.advancedAt = 'not a date'
  assert.throws(() => parseBackup(JSON.stringify(invalid)))
})
test('shared text extracts one HTTP link and its title without guessing among multiple links', () => {
  assert.deepEqual(parseSharedLink('【周末散步指南】\nhttps://mp.weixin.qq.com/s/example'), {
    url: 'https://mp.weixin.qq.com/s/example', title: '周末散步指南',
  })
  assert.deepEqual(parseSharedLink('https://x.com/example/status/123 城市观察'), {
    url: 'https://x.com/example/status/123', title: '城市观察',
  })
  assert.deepEqual(parseSharedLink('https://example.org/article?part=2'), {
    url: 'https://example.org/article?part=2', title: '',
  })
  assert.equal(parseSharedLink('https://example.org/a https://example.org/b'), undefined)
  assert.equal(parseSharedLink('https://'), undefined)
})

test('pasting structured or long notes with one URL does not turn them into a shared link', () => {
  assert.deepEqual(parseSharedLink('路线笔记\n\nhttps://example.org/article'), {
    url: 'https://example.org/article', title: '路线笔记',
  })
  for (const content of [
    '路线观察\n| 地点 | 链接 |\n|--|--|\n| 河边 | https://example.org/article |',
    '地点 | 链接 | |--|--| | 河边 | https://example.org/article',
    '几个观察\n- 傍晚有树荫\n- https://example.org/article',
    '```text\nhttps://example.org/article\n```',
    '第一条观察\n第二条观察\nhttps://example.org/article',
    '可查 https://example.org/article 补充来由',
    '随记'.repeat(81) + '\nhttps://example.org/article',
  ]) assert.equal(parseSharedLink(content), undefined, content)
})
