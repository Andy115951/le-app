import { platformFor } from './model.ts'

const markdownBlock = /^(?:\||>|#{1,6}\s|[-+*]\s|\d+[.)]\s|~{3,}|:?-+:?\s*\|)/u
const titleLimit = 160

export function parseSharedLink(text: string): { url: string; title: string } | undefined {
  const source = text.trim()
  const lines = source.split(/\r\n?|\n/u)
  if (lines.length > 3 || source.includes('`') || /\|\s*:?-+:?\s*\|/u.test(source) ||
      lines.some((line) => markdownBlock.test(line.trimStart()))) return
  const matches = [...source.matchAll(/https?:\/\/[^\s<>"'“”「」【】《》]+/giu)]
  if (matches.length !== 1) return
  const value = matches[0]
  let url = value[0].replace(/[。！？、，；）]+$/u, '')
  const before = source.slice(0, value.index)
  const after = source.slice(value.index + value[0].length)
  if (before.endsWith('(') && url.endsWith(')')) url = url.slice(0, -1)
  try { platformFor(url) } catch { return }
  const titleParts = [before, after]
    .map((part) => part.trim().replace(/^[\[\]【】<>《》「」“”()（）]+|[\[\]【】<>《》「」“”()（）]+$/gu, '').trim())
    .filter(Boolean)
  const [title = ''] = titleParts
  if (titleParts.length > 1 || /[\r\n]/u.test(title) || Array.from(title).length > titleLimit) return
  return { url, title: title.replace(/\s+/gu, ' ') }
}
