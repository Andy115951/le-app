import { emptyLibrary, type Library } from './model.ts'
import type { Command, MobileWrite } from './operations.ts'

export interface Snapshot { library: Library; revision: number }
export type Settings = { read: boolean; write: boolean; aiPaired: boolean; mobilePaired: boolean; mobileOrigin?: string; shortcuts?: boolean; token?: string }
export type BackupCounts = {
  entries: number; references: number; ideaRelations: number; reflections: number
  resourceRelations: number; canvasGroups: number
}

export class ApiError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function api<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
  const response = await fetch('/api/v1/' + path, {
    headers: { 'X-Idea-Local': '1', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  })
  if (response.status === 204) return undefined as T
  if (!response.headers.get('content-type')?.startsWith('application/json')) {
    throw new Error(import.meta.env.VITE_IDEA_CLOUD === '1'
      ? '暂时无法连接云端拾念，请稍后重试。'
      : '请启动拾念本机服务后再打开。')
  }
  const result = await response.json()
  if (!response.ok) {
    if (response.status === 401 && path !== 'session' && !path.startsWith('passkeys/login/')) window.dispatchEvent(new Event('idea-session-expired'))
    throw new ApiError(response.status, result.error || '操作失败，请重试。')
  }
  return result as T
}

export const readSession = () => api<{ signedIn: boolean }>('session')
export const signIn = (password: string) => api<{ signedIn: boolean }>('session', { password })
export const signOut = () => api<{ signedIn: boolean }>('session', undefined, 'DELETE')
export const sendMobile = (command: MobileWrite) => api<{ id: string; revision: number }>('mobile', command)

export const readLibrary = (knownRevision?: number) =>
  api<Snapshot | undefined>(knownRevision === undefined ? 'snapshot' : 'snapshot?after=' + knownRevision)
export const readBackup = () => api<{ text: string; revision: number }>('backup')
export const checkBackup = (text: string) => api<BackupCounts>('backup/check', { text })
export const readSettings = () => api<Settings>('settings')
export const saveAiSettings = (read: boolean, write: boolean, rotate: boolean) =>
  api<Settings>('settings/ai', { read, write, rotate })
export const saveMobileSettings = (enabled: boolean) => api<Settings>('settings/mobile', { enabled })

export function writeLibrary(command: Command, revision: number) {
  return api<Snapshot & { id?: string }>('commands', { command, revision })
}

export async function restoreBackup(text: string, revision: number): Promise<Snapshot> {
  const { approval } = await api<{ approval: string }>('backup/approve', { text, revision, confirm: true })
  return api<Snapshot>('backup/restore', { text, revision, approval })
}

export function readLegacyLibrary(): Promise<Library> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('personal-idea-manager', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('library')
    request.onerror = () => reject(new Error('无法读取浏览器版资料库。'))
    request.onsuccess = () => {
      const database = request.result
      const read = database.transaction('library').objectStore('library').get('current')
      read.onsuccess = () => { database.close(); resolve(read.result ?? emptyLibrary) }
      read.onerror = () => { database.close(); reject(new Error('无法读取浏览器版资料库。')) }
    }
  })
}
