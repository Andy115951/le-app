import { platformFor, type Entry, type SavedLink } from './model.ts'

const markdownBlock = /^(?:\||>|#{1,6}\s|[-+*]\s|\d+[.)]\s|~{3,}|:?-+:?\s*\|)/u
const titleLimit = 160
const wechatShareParams = new Set(['chksm', 'scene', 'subscene', 'from', 'clicktime', 'enterid'])
const xShareParams = new Set(['s', 't', 'si'])
const xHosts = new Set(['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'])

// Comparison only. Keep the complete original URL for opening, editing and export.
function linkKey(value: string) {
  let url: URL
  try { url = new URL(value) } catch { return }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return
  const wechat = url.hostname === 'mp.weixin.qq.com'
  const x = xHosts.has(url.hostname)
  if (x) url.hostname = 'x.com'
  if (wechat && url.hash === '#wechat_redirect') url.hash = ''
  for (const name of [...url.searchParams.keys()]) {
    const key = name.toLowerCase()
    if (key.startsWith('utm_') || (wechat && wechatShareParams.has(key)) || (x && xShareParams.has(key))) {
      url.searchParams.delete(name)
    }
  }
  url.searchParams.sort()
  return url.href
}

export function findDuplicateLink(entries: Entry[], value: string): SavedLink | undefined {
  const key = linkKey(value)
  if (!key) return
  let latest: SavedLink | undefined
  for (const entry of entries) {
    if (entry.type !== 'link' || entry.archivedAt || (latest && latest.capturedAt >= entry.capturedAt)) continue
    if (linkKey(entry.url) === key) latest = entry
  }
  return latest
}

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
