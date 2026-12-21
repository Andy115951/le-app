export type MarkdownBlock =
  | { kind: 'text' | 'quote' | 'code'; text: string }
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'list'; items: string[]; start?: number }
  | { kind: 'table'; headers: string[]; rows: string[][] }

type InlinePart = { kind: 'text' | 'strong' | 'code'; text: string }

export function markdownInline(text: string): InlinePart[] {
  const parts: InlinePart[] = []
  let offset = 0
  for (const found of text.matchAll(/`([^`\n]+)`|\*\*([^*\n]+)\*\*/gu)) {
    if (offset < found.index) parts.push({ kind: 'text', text: text.slice(offset, found.index) })
    parts.push(found[1] === undefined ? { kind: 'strong', text: found[2] } : { kind: 'code', text: found[1] })
    offset = found.index + found[0].length
  }
  if (offset < text.length) parts.push({ kind: 'text', text: text.slice(offset) })
  return parts
}

function tableCells(line: string) {
  const cells: string[] = []
  const text = line.trim()
  if (!text.includes('|')) return cells
  const start = text.startsWith('|') ? 1 : 0
  let cell = ''
  let code = false
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\' && text[index + 1] === '|') {
      cell += '|'
      index += 1
    } else if (char === '|' && !code) {
      cells.push(cell.trim())
      cell = ''
      if (index === text.length - 1) return cells
    } else {
      if (char === '`') code = !code
      cell += char
    }
  }
  cells.push(cell.trim())
  return cells
}

function tableHeader(header: string, divider: string) {
  const cells = tableCells(header)
  const rules = tableCells(divider)
  if (cells.length && cells.length === rules.length && rules.every(isDivider)) return cells
}

function isDivider(cell: string) { return /^:?-+:?$/u.test(cell) }

function fitTableRow(cells: string[], columns: number) {
  return Array.from({ length: columns }, (_, column) => cells[column] ?? '')
}

function readTable(lines: string[], index: number) {
  const line = lines[index]
  const headers = tableHeader(line, lines[index + 1] ?? '')
  if (headers) {
    const rows: string[][] = []
    let next = index + 2
    while (next < lines.length) {
      const cells = tableCells(lines[next])
      if (!cells.length) break
      rows.push(fitTableRow(cells, headers.length))
      next += 1
    }
    return { headers, rows, next }
  }

  // Some chat clients replace the line breaks between table rows with spaces.
  if (!line.trimStart().startsWith('|')) return
  const packed = line.trim().split(/(?<=\|)[ \t]+(?=\|)/u)
  if (packed.length < 3) return
  const packedHeaders = tableHeader(packed[0], packed[1])
  if (!packedHeaders) return
  const rows = packed.slice(2).map((row) => fitTableRow(tableCells(row), packedHeaders.length))
  return { headers: packedHeaders, rows, next: index + 1 }
}

const fencePattern = /^ {0,3}(`{3,}|~{3,}).*$/u
const headingPattern = /^ {0,3}(#{1,3})[ \t]+(.+)$/u
const quotePattern = /^ {0,3}>[ \t]?(.*)$/u
const listPattern = /^ {0,3}(?:[-+*]|(\d{1,9})[.)])[ \t]+(.+)$/u

export function parseMarkdown(source: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = []
  const lines = source.split(/\r\n?|\n/u)
  let plain: string[] = []
  function flushText() {
    if (plain.some((line) => line.trim())) blocks.push({ kind: 'text', text: plain.join('\n') })
    plain = []
  }
  for (let index = 0; index < lines.length;) {
    const line = lines[index]
    const fence = fencePattern.exec(line)
    const heading = headingPattern.exec(line)
    const quote = quotePattern.exec(line)
    const list = listPattern.exec(line)
    const table = readTable(lines, index)

    if (fence) {
      flushText()
      const closing = new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}\\s*$')
      const start = ++index
      while (index < lines.length && !closing.test(lines[index])) index += 1
      blocks.push({ kind: 'code', text: lines.slice(start, index).join('\n') })
      index += 1
    } else if (heading) {
      flushText()
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] })
      index += 1
    } else if (quote) {
      flushText()
      const quoted: string[] = []
      while (index < lines.length) {
        const next = quotePattern.exec(lines[index])
        if (!next) break
        quoted.push(next[1])
        index += 1
      }
      blocks.push({ kind: 'quote', text: quoted.join('\n') })
    } else if (list) {
      flushText()
      const ordered = list[1] !== undefined
      const items: string[] = []
      while (index < lines.length) {
        const next = listPattern.exec(lines[index])
        if (!next || (next[1] !== undefined) !== ordered) break
        items.push(next[2])
        index += 1
      }
      blocks.push({ kind: 'list', items, start: ordered ? Number(list[1]) : undefined })
    } else if (table) {
      flushText()
      blocks.push({ kind: 'table', headers: table.headers, rows: table.rows })
      index = table.next
    } else {
      plain.push(line)
      index += 1
    }
  }
  flushText()
  return blocks
}

export function markdownPreview(text: string, preferTableRow = false) {
  const prefix = text.slice(0, 2048)
  const first = parseMarkdown(prefix)[0]
  if (!first) return ''
  const sample = first.kind === 'table' ? (preferTableRow ? first.rows[0] ?? first.headers : first.headers).join(' · ')
    : first.kind === 'list' ? first.items[0] : first.text
  const line = sample.split(/\r?\n/u).find((part) => {
    const cells = tableCells(part)
    return part.trim() && !(cells.length && cells.every(isDivider))
  }) ?? ''
  const clean = markdownInline(line).map((part) => part.text).join('')
    .replace(/^[\s#>*`-]+/u, '').replace(/\s*\|+\s*/gu, ' · ').replace(/^[\s·]+|[\s·]+$/gu, '')
  const characters = Array.from(clean)
  return characters.length > 100 ? characters.slice(0, 100).join('') + '…' : clean
}
