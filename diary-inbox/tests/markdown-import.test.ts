import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { append, createVault, markdown, MAX_BYTES, MAX_REVISIONS, revisionJsonBytes, vaultBytes, type Bundle } from '../src/core.ts';
import { fitMarkdownImport, markdownImportUsage, matchMarkdownImport, parseMarkdownEntries } from '../src/markdown-import.ts';
import { planMarkdownWrite } from '../src/sqlite-vault.ts';

test('Markdown selection counts exact UTF-8 bytes and fits selected sections in file order', () => {
  const blank = createVault('fictional-lock', randomBytes);
  const content = { date: '2026-02-04', text: '树🌲\n"测试"', updatedAt: '2026-02-04T12:00:00Z', deleted: false };
  const incoming = append(append(blank, randomBytes, content), randomBytes, { ...content, text: '短' });
  const rows = incoming.revisions.map(revision => ({ revision, bytes: revisionJsonBytes(revision) }));
  const empty = { bytes: vaultBytes(blank), revisions: 0 };
  assert.deepEqual(markdownImportUsage(rows, empty), { bytes: vaultBytes(incoming), revisions: 2 });
  const once = markdownImportUsage(rows.slice(0, 1), empty);
  assert.equal(markdownImportUsage(rows.slice(1), once).bytes, vaultBytes(incoming));
  assert.deepEqual(fitMarkdownImport(rows, { bytes: MAX_BYTES - rows[1].bytes - 1, revisions: 1 }), [rows[1]]);
  assert.deepEqual(fitMarkdownImport(rows, { bytes: empty.bytes, revisions: MAX_REVISIONS - 1 }), [rows[0]]);
});

test('Markdown import preserves body formatting, same-day entries, and fenced date headings', () => {
  const source = [
    '\uFEFF# 2024-02-29', '', '## Fictional heading', '', '```text', '# 2024-03-01', '```',
    '', '---', '', '# 2024-02-29 (conflict 1)', '', 'Fictional second entry.', ''
  ].join('\r\n');
  assert.deepEqual(parseMarkdownEntries(source), [
    { date: '2024-02-29', text: '## Fictional heading\n\n```text\n# 2024-03-01\n```' },
    { date: '2024-02-29', text: 'Fictional second entry.' }
  ]);
});

test('Markdown import rejects content that cannot be assigned to a valid dated diary', () => {
  assert.throws(() => parseMarkdownEntries('Fictional preface\n# 2024-02-29\nBody'), /日期标题开始/);
  assert.throws(() => parseMarkdownEntries('# 2025-02-29\nBody'), /日记日期无效/);
  assert.throws(() => parseMarkdownEntries('# 2024-02-29\n\n'), /正文为空/);
  assert.throws(() => parseMarkdownEntries('# 2024-02-29\n~~~\nBody'), /代码块尚未关闭/);
});

test('Markdown exports round-trip date-like headings, open code fences, and literal wrapper text', () => {
  const examples = [
    { date: '2026-02-04', text: '合成正文\n# 2026-02-01\n同一条日记\n\n' },
    { date: '2026-02-03', text: '```text\n# 2026-02-01\n未闭合' },
    { date: '2026-02-02', text: '~~~~diary-inbox-text\n合成围栏\n~~~~' },
    { date: '2026-02-01', text: '普通正文\n\n```text\n# 2026-01-01\n```' },
  ];
  let bundle = createVault(null, randomBytes);
  for (const example of examples) {
    bundle = append(bundle, randomBytes, { ...example, deleted: false, updatedAt: '2026-02-04T12:00:00Z' });
  }
  const exported = markdown(bundle);
  assert.match(exported, /# 2026-02-01\n\n普通正文/);
  assert.deepEqual(parseMarkdownEntries(exported), examples);
  assert.deepEqual(parseMarkdownEntries(exported.replace(/\n/g, '\r\n')), examples);
});

test('Markdown exports preserve edge blank lines around ordinary text and separator rules', () => {
  const examples = [
    { date: '2026-02-03', text: '\n \t\nFictional opening\n\n---\n\t\n' },
    { date: '2026-02-02', text: 'Fictional divider\n\n---' },
    { date: '2026-02-01', text: 'Fictional ending\n\n' }
  ];
  const bundle = examples.reduce((vault, entry) => append(vault, randomBytes, {
    ...entry, deleted: false, updatedAt: '2026-02-04T12:00:00Z'
  }), createVault(null, randomBytes));
  const exported = markdown(bundle);
  assert.deepEqual(parseMarkdownEntries(exported), examples);
  assert.deepEqual(parseMarkdownEntries(exported.replace(/\n/g, '\r\n')), examples);
});

test('Markdown round-trips organization fields while preserving unmarked text and matching local entries', () => {
  const entry = {
    date: '2026-02-04', text: '合成正文\n# 2026-02-01\n仍是同一条日记',
    tags: ['阅读', '示例 --> 笔记', '虚构\u2028主题'], favorite: true, mood: 'calm' as const
  };
  const before = append(createVault(null, randomBytes), randomBytes, {
    ...entry, deleted: false, updatedAt: '2026-02-04T12:00:00Z'
  });
  const exported = markdown(before);
  const [parsed] = parseMarkdownEntries(exported.replace(/\n/g, '\r\n'));
  assert.deepEqual(parsed, entry);
  const incoming = append(createVault(null, randomBytes), randomBytes, {
    ...parsed, deleted: false, updatedAt: '2026-02-05T12:00:00Z'
  });
  assert.equal(matchMarkdownImport(before, incoming.revisions)[0].exists, true);
  const legacyText = '标签：阅读 · 已收藏 · 心情：平静\n\n合成正文';
  assert.deepEqual(parseMarkdownEntries(`# 2026-02-04\n\n${legacyText}`), [{ date: entry.date, text: legacyText }]);
  const literal = '<!-- diary-inbox-meta-v1 {"favorite":true} -->\n\n已收藏\n\n合成正文';
  const literalBundle = append(createVault(null, randomBytes), randomBytes, {
    date: entry.date, text: literal, deleted: false, updatedAt: '2026-02-04T12:00:00Z'
  });
  assert.deepEqual(parseMarkdownEntries(markdown(literalBundle)), [{ date: entry.date, text: literal }]);
  assert.throws(() => parseMarkdownEntries(exported.replace('"mood":"calm"', '"mood":"invalid"')), /Markdown 标签、收藏或心情格式无效/);
});

test('Markdown import keeps distinct tags, mood and favorite status and skips each on retry', () => {
  const content = {
    date: '2026-02-04', text: 'Fictional common body', tags: ['Notes', 'Reading'],
    deleted: false, updatedAt: '2026-02-04T12:00:00Z'
  };
  const local = append(createVault(null, randomBytes), randomBytes, content);
  const first = local.revisions[0];
  const trashed = append(local, randomBytes, { ...content, deleted: true, text: '' }, first.entryId, [first.id]);
  const rows = [
    { ...content, tags: ['reading', 'notes'], favorite: false },
    { ...content, tags: ['Travel'] },
    { ...content, mood: 'calm' as const },
    { ...content, favorite: true }
  ];
  const makeImport = () => rows.reduce<Bundle>((bundle, row) => append(bundle, randomBytes, row), { ...local, revisions: [] });

  const incoming = makeImport();
  assert.deepEqual(matchMarkdownImport(trashed, incoming.revisions).map(row => row.exists), [true, false, false, false]);
  const result = planMarkdownWrite(trashed, incoming, undefined, trashed.gate?.salt ?? null);
  assert.equal(result.additions.length, 3);
  assert.equal(result.skipped, 1);
  assert.equal(planMarkdownWrite(result.bundle, makeImport(), undefined, result.bundle.gate?.salt ?? null).additions.length, 0);
});
