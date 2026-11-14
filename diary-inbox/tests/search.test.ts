import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { append, createVault, entries, entryRevisions } from '../src/core.ts';
import { diarySearch, diarySearchContext, diarySearchContextParts, diarySearchExcerpt, diarySearchHits, filterDiaryHistory,
  historyFilterSuggestions, matchingDiaryMetadata, searchDiaryHistory, searchLiveVersions } from '../src/search.ts';

test('search matches literal punctuation and preserves the original spelling in highlights', () => {
  const { highlight: pattern } = diarySearch('  a.b[1]  ')!;
  assert.deepEqual('A.B[1] then a.b[1]'.split(pattern), ['', 'A.B[1]', ' then ', 'a.b[1]', '']);
  assert.equal(pattern.test('axb1'), false);
  assert.equal(diarySearch('   '), undefined);
});

test('all literal terms must match within one version, including across fields', () => {
  const search = diarySearch('雨天\u3000a.b[1]\t咖啡 咖啡')!;
  assert.equal(search.matches('2026-01-15', '咖啡和 A.B[1]', '雨天'), true);
  assert.equal(search.matches('雨天喝咖啡', 'axb1'), false);
  assert.equal(search.matches('A.B[1] 咖啡'), false);
  assert.deepEqual('雨天和 A.B[1]，咖啡'.split(search.highlight), ['', '雨天', '和 ', 'A.B[1]', '，', '咖啡', '']);
});

test('search matches fullwidth phrases, dates and tags while highlighting the original characters', () => {
  const search = diarySearch('＂咖啡 Ａ．Ｂ［１］＂　２０２６－０２－０１ ＃旅行')!;
  const text = '😀窗边的咖啡\na．B［1]，又喝了咖啡 a.b[1]。';
  const content = { text, date: '2026-02-01', updatedAt: '2026-02-01T12:00:00Z', deleted: false, tags: ['#旅行'] };
  assert.equal(search.matches(content.text, content.date, content.tags[0]), true);
  assert.equal(search.matches('咖啡', 'a.b[1]', content.date, content.tags[0]), false);
  assert.deepEqual(matchingDiaryMetadata(content, search.highlight), ['日期', '标签']);
  const hits = diarySearchHits(text, search.highlight);
  assert.deepEqual(hits.map(({ start, end }) => text.slice(start, end)), ['咖啡\na．B［1]', '咖啡 a.b[1]']);
  assert.equal(diarySearchContextParts(text, hits[0]).match, '咖啡\na．B［1]');
  assert.equal(diarySearch('A.B[1]')!.matches('ａ．ｂ［１］'), true);
  assert.equal(diarySearch('％［Ａ－Ｂ］＼')!.matches('%[a-b]\\'), true);
  assert.equal(diarySearch('A.B[1]')!.matches('ａ，ｂ［１］'), false);
  assert.equal(diarySearch('"记下 ＂雨天＂"')!.matches('今天记下 "雨天"'), true);
  assert.equal(diarySearch('"记下 ＂雨天＂"')!.matches('记下了 "雨天"'), false);
  assert.equal(diarySearch('＂　＂'), undefined);
});

test('quoted phrases stay together and can be combined with keywords in other fields', () => {
  for (const query of ['"rain [today]" 旅行', '“rain [today]” 旅行']) {
    const search = diarySearch(query)!;
    const phrase = 'RAIN\n[today]';
    assert.equal(search.matches('The forecast said ' + phrase, '旅行'), true);
    assert.equal(search.matches('RAIN', '[today]', '旅行'), false);
    assert.equal(search.matches('[today] then RAIN', '旅行'), false);
    assert.equal(search.matches('RAIN arrived [today]', '旅行'), false);
    const body = 'Forecast ' + phrase + ' confirmed';
    assert.deepEqual(diarySearchHits(body, search.highlight).map(({ start, end }) => body.slice(start, end)), [phrase]);
  }
  assert.equal(diarySearch('“ ” ""'), undefined);
  assert.equal(diarySearch('"incomplete quote')!.matches('An "incomplete quote'), true);
  assert.equal(diarySearch('12" board')!.matches('A 12" board'), true);
});

test('a late body match gets a compact excerpt without splitting emoji', () => {
  const { highlight: pattern } = diarySearch('窗边🪴')!;
  const text = `开头${'\n'.repeat(15)}😀${'甲'.repeat(11)}窗边🪴${'乙'.repeat(71)}🌿结尾`;
  const excerpt = diarySearchExcerpt(text, pattern);
  assert.equal(excerpt, `…${'甲'.repeat(11)}窗边🪴${'乙'.repeat(71)}…`);
  assert.equal(diarySearchExcerpt('只在标签中命中', pattern), '只在标签中命中');
});

test('reading contexts locate each match in body order, including repeated and adjacent terms', () => {
  const { highlight } = diarySearch('咖啡 雨天')!;
  const text = `😀雨天${'甲'.repeat(100)}咖啡雨天`;
  const hits = diarySearchHits(text, highlight);
  assert.deepEqual(hits.map(({ start, end }) => text.slice(start, end)), ['雨天', '咖啡', '雨天']);
  assert.equal(diarySearchContext(text, hits[1]), `…${'甲'.repeat(12)}咖啡雨天`);
  assert.equal(diarySearchContext(text, hits[0]), diarySearchExcerpt(text, highlight));
  assert.deepEqual(diarySearchContextParts(text, hits[2]), { before: `…${'甲'.repeat(10)}咖啡`, match: '雨天', after: '' });
});

test('relaxing one filter counts entries with matching versions and keeps the keywords', () => {
  const content = { date: '2026-03-05', text: 'Fictional coffee', updatedAt: '2026-03-05T12:00:00Z', deleted: false };
  const first = append(createVault(null, randomBytes), randomBytes, content);
  const root = first.revisions[0];
  const older = { ...content, date: '2026-02-03', tags: ['旅行'], favorite: true };
  const branch = append(first, randomBytes, older, root.entryId, [root.id]);
  const conflict = append(branch, randomBytes, { ...older, text: 'Fictional coffee on another branch' }, root.entryId, [root.id]);
  const plain = append(conflict, randomBytes, { ...content, tags: ['旅行'] });
  const unrelated = append(plain, randomBytes, { ...content, text: 'Fictional library', tags: ['旅行'], favorite: true });
  const rows = searchDiaryHistory(entries(unrelated), diarySearch('coffee'));
  const filters = { dates: { start: '2026-03-01', end: '2026-03-31' }, tag: '旅行', favorites: true, conflicts: false };
  assert.deepEqual(filterDiaryHistory(rows, filters), []);
  assert.deepEqual(historyFilterSuggestions(rows, filters), [
    { key: 'dates', count: 1 }, { key: 'favorites', count: 1 }
  ]);
  const relaxed = filterDiaryHistory(rows, { ...filters, dates: undefined });
  assert.equal(relaxed[0].entry.id, root.entryId);
  assert.equal(relaxed[0].matching.length, 2);
  assert.deepEqual(historyFilterSuggestions(rows, { ...filters, tag: '不存在' }), []);
});

test('untagged filtering matches live versions with no tags and can be relaxed', () => {
  const content = { date: '2026-03-05', text: 'Fictional coffee', updatedAt: '2026-03-05T12:00:00Z', deleted: false };
  const base = append(createVault(null, randomBytes), randomBytes, content);
  const root = base.revisions[0];
  const untagged = append(base, randomBytes, { ...content, tags: [] }, root.entryId, [root.id]).revisions.at(-1)!;
  const tagged = append(base, randomBytes, { ...content, tags: ['Fictional'] }, root.entryId, [root.id]).revisions.at(-1)!;
  const deleted = append(base, randomBytes, { ...content, deleted: true }, root.entryId, [root.id]).revisions.at(-1)!;
  const rows = searchDiaryHistory([{ id: root.entryId, heads: [untagged, tagged, deleted] }], diarySearch('coffee'));
  assert.deepEqual(filterDiaryHistory(rows, { tag: null, favorites: false, conflicts: true })[0].matching, [untagged]);
  const taggedOnly = searchDiaryHistory([{ id: root.entryId, heads: [tagged, deleted] }], diarySearch('coffee'));
  assert.deepEqual(filterDiaryHistory(taggedOnly, { tag: null, favorites: false, conflicts: false }), []);
  assert.deepEqual(historyFilterSuggestions(taggedOnly, { tag: null, favorites: false, conflicts: false }), [{ key: 'tag', count: 1 }]);
});

test('including history searches live entries one version at a time and skips deletion markers', () => {
  const content = { date: '2026-02-03', text: 'Fictional cedar', tags: ['旧标签'],
    updatedAt: '2026-03-05T12:00:00Z', deleted: false, favorite: true };
  const base = append(createVault(null, randomBytes), randomBytes, content);
  const root = base.revisions[0];
  const updated = append(base, randomBytes, { ...content, date: '2026-03-05', text: 'Fictional garden', tags: ['新标签'],
    favorite: false }, root.entryId, [root.id]);
  const conflict = append(updated, randomBytes, { ...content, text: 'Synthetic tombstone', deleted: true }, root.entryId, [root.id]);
  const other = append(conflict, randomBytes, content);
  const deletedEntry = other.revisions.find(version => !conflict.revisions.some(previous => previous.id === version.id))!;
  const bundle = append(other, randomBytes, { ...content, text: '', deleted: true }, deletedEntry.entryId, [deletedEntry.id]);
  const list = entries(bundle);
  const keyword = diarySearch('cedar 旧标签');
  assert.deepEqual(searchDiaryHistory(list, keyword), []);
  const matches = searchDiaryHistory(list, keyword, bundle);
  assert.deepEqual(matches.map(({ entry, matching }) => [entry.id, matching]), [[root.entryId, [root]]]);
  assert.deepEqual(searchDiaryHistory(list, diarySearch('cedar 新标签'), bundle), []);
  assert.deepEqual(searchDiaryHistory(list, diarySearch('tombstone'), bundle), []);
  assert.deepEqual(searchDiaryHistory(list, undefined, bundle), searchDiaryHistory(list, undefined));
  const filters = { dates: { start: '2026-02-01', end: '2026-02-28' }, tag: '旧标签', favorites: true, conflicts: true };
  assert.deepEqual(filterDiaryHistory(matches, filters), matches);
  assert.deepEqual(filterDiaryHistory(matches, { ...filters, tag: '新标签' }), []);
  const revisions = entryRevisions(bundle, root.entryId);
  const broadQuery = diarySearch('Fictional');
  const filtered = filterDiaryHistory(searchDiaryHistory(list, broadQuery, bundle), filters);
  assert.deepEqual(searchLiveVersions(revisions, broadQuery, filters), filtered[0].matching);
  assert.deepEqual(searchLiveVersions(revisions, undefined, filters), [root]);
  assert.equal(searchLiveVersions(revisions, broadQuery).length, 2);
  assert.deepEqual(searchLiveVersions(revisions, undefined, { favorites: false, tag: null }), []);
});

test('photo filters match the same version as keywords and metadata', () => {
  const photo = { id: 'a'.repeat(64), mime: 'image/png', size: 69 } as const;
  const content = { date: '2026-02-03', text: 'Fictional trail', tags: ['Trail'],
    updatedAt: '2026-02-03T12:00:00Z', deleted: false };
  const base = append(createVault(null, randomBytes), randomBytes, { ...content, photo });
  const old = base.revisions[0];
  const edited = append(base, randomBytes, { ...content, favorite: true }, old.entryId, [old.id]);
  const list = entries(edited);
  const query = diarySearch('trail');
  const filters = { photos: true, favorites: false, conflicts: false, tag: 'Trail' } as const;
  const current = searchDiaryHistory(list, query);
  assert.deepEqual(filterDiaryHistory(current, filters), []);
  assert.deepEqual(historyFilterSuggestions(current, filters), [{ key: 'photos', count: 1 }]);
  const history = searchDiaryHistory(list, query, edited);
  assert.deepEqual(filterDiaryHistory(history, filters)[0].matching, [old]);
  assert.deepEqual(searchLiveVersions(entryRevisions(edited, old.entryId), query, filters), [old]);
  assert.deepEqual(filterDiaryHistory(history, { ...filters, favorites: true }), []);
});
