import type { MobileWrite } from './operations.ts'
import { parseSharedLink } from './sharedLink.ts'

export type CaptureType = Extract<MobileWrite, { op: 'capture' }>['input']['type']
export type MobileDraft = { type: CaptureType | 'auto'; text: string; title: string; reason: string }
export const emptyDraft: MobileDraft = { type: 'auto', text: '', title: '', reason: '' }
const key = 'shinian-mobile-draft'

export function readMobileDraft(): MobileDraft {
  try {
    const draft = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (draft && ['auto', 'memo', 'idea', 'link', 'note'].includes(draft.type) &&
      [draft.text, draft.title, draft.reason].every((value) => typeof value === 'string')) return draft
  } catch { /* Capture is still available if local storage is disabled. */ }
  return emptyDraft
}

export function writeMobileDraft(draft: MobileDraft) {
  try {
    if (draft.text || draft.title || draft.reason || draft.type !== 'auto') localStorage.setItem(key, JSON.stringify(draft))
    else localStorage.removeItem(key)
  } catch { /* The open composer retains the draft in memory. */ }
}

export function captureInput({ type, text, title, reason }: MobileDraft): Extract<MobileWrite, { op: 'capture' }>['input'] {
  const link = parseSharedLink(text)
  const resolved = type === 'auto' ? link ? 'link' : 'memo' : type
  return {
    type: resolved,
    content: resolved === 'link' ? link?.url ?? text : text,
    ...(resolved !== 'idea' && { title: title.trim() || (resolved === 'link' ? link?.title : undefined) }),
    ...(resolved === 'link' && { reason }),
  }
}
