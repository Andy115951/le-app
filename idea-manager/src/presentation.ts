import type { Entry, EntryType, Horizon, Idea, IdeaStatus, Platform, ProgressStage } from './model'

export const typeNames: Record<EntryType, string> = { idea: '想法', link: '链接', note: '读书笔记', memo: '随记', tool: '工具链接', clip: '视频片段' }
export const statusNames: Record<IdeaStatus, string> = { clarify: '待厘清', focus: '这周试', parked: '先放着' }
export const platformNames: Record<Platform, string> = { wechat: '微信公众号', x: 'X', web: '普通网页' }
export const horizonNames: Record<Horizon, string> = { near: '近期', long: '长期' }
export const progressNames: Record<ProgressStage | 'unstarted', string> = {
  unstarted: '还没开始', started: '开始动手', usable: '已有可用成果', finishing: '快收尾',
}

export function idleLabel(idea: Idea, days: number) {
  if (!idea.progress) return days === 0 ? '录入未满 1 天' : '录入后 ' + days + ' 天未推进'
  return days === 0 ? '不到 1 天前有推进' : days + ' 天没推进'
}

const date = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric' })
const fullDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })

export function formatDate(timestamp: string) {
  const when = new Date(timestamp)
  return (when.getFullYear() === new Date().getFullYear() ? date : fullDate).format(when)
}

export function entryMeta(entry: Entry) {
  if (entry.archivedAt) return '已归档'
  if (entry.type === 'link') return platformNames[entry.platform]
  if (entry.type === 'idea') return statusNames[entry.status]
  if (entry.type === 'note') return entry.originalDate || typeNames.note
  if (entry.type === 'memo') return '随记 · 写于 ' + formatDate(entry.writtenAt)
  return typeNames[entry.type]
}
