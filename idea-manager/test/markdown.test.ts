import assert from 'node:assert/strict'
import test from 'node:test'
import { markdownInline, markdownPreview, parseMarkdown } from '../src/markdown.ts'

const table = '| 地点 | 观察 |\n| --- | :--- |\n| 河边 | 有树荫 |\n| 小路 | 路口安静 |'

test('multiline tables and copied single-line tables read the same way', () => {
  const blocks = [{
    kind: 'table', headers: ['地点', '观察'], rows: [['河边', '有树荫'], ['小路', '路口安静']],
  }]
  assert.deepEqual(parseMarkdown(table), blocks)
  assert.deepEqual(parseMarkdown(table.replaceAll('\n', ' ')), blocks)
  assert.equal(markdownPreview(table), '地点 · 观察')
  assert.equal(markdownPreview(table, true), '河边 · 有树荫')
  assert.deepEqual(parseMarkdown('| A | B |\n| --- | --- |\n| `x|y` | a\\|b |'), [{
    kind: 'table', headers: ['A', 'B'], rows: [['`x|y`', 'a|b']],
  }])
})

test('tables accept short separators and normalize rows with missing or surplus cells', () => {
  const headers = '| Place | Feature | Note |'
  const separator = '| - | :--: | -- |'
  const rows = ['| Brook | Shade', '| Bench | Quiet | Check again | Extra |', '| Bridge |']
  assert.deepEqual(parseMarkdown([headers, separator, ...rows, '', 'Outside the table'].join('\n')), [
    { kind: 'table', headers: ['Place', 'Feature', 'Note'],
      rows: [['Brook', 'Shade', ''], ['Bench', 'Quiet', 'Check again'], ['Bridge', '', '']] },
    { kind: 'text', text: '\nOutside the table' },
  ])
  assert.deepEqual(parseMarkdown([headers, separator, rows[1], rows[0]].join(' ')), [{
    kind: 'table', headers: ['Place', 'Feature', 'Note'],
    rows: [['Bench', 'Quiet', 'Check again'], ['Brook', 'Shade', '']],
  }])
})
test('headings, lists, quotes, fenced code and ordinary line breaks retain their text', () => {
  const markdown = [
    '## 观察', '- 阴凉', '- 安静', '3. 画草图', '4. 比对记录', '> 一句提醒', '> 第二句',
    '```txt', '| 地点 | 观察 | | --- | --- | | 河边 | 树荫 |', '<script>示例</script>', '```',
    '普通第一行', '', '普通第二行',
  ].join('\n')
  assert.deepEqual(parseMarkdown(markdown), [
    { kind: 'heading', level: 2, text: '观察' },
    { kind: 'list', items: ['阴凉', '安静'], start: undefined },
    { kind: 'list', items: ['画草图', '比对记录'], start: 3 },
    { kind: 'quote', text: '一句提醒\n第二句' },
    { kind: 'code', text: '| 地点 | 观察 | | --- | --- | | 河边 | 树荫 |\n<script>示例</script>' },
    { kind: 'text', text: '普通第一行\n\n普通第二行' },
  ])
})

test('inline formatting treats raw HTML as text', () => {
  const raw = '<script>示例</script> **重点** `sample`'
  assert.deepEqual(parseMarkdown(raw), [{ kind: 'text', text: raw }])
  assert.deepEqual(markdownInline(raw), [
    { kind: 'text', text: '<script>示例</script> ' }, { kind: 'strong', text: '重点' },
    { kind: 'text', text: ' ' }, { kind: 'code', text: 'sample' },
  ])
})
