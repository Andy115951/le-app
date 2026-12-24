import { emptyLibrary, type Library } from './model.ts'
import { applyMobileWrite, mobileWriteSchema, type MobileWrite } from './operations.ts'
import { readLibrary, sendMobile, type Snapshot } from './storage.ts'

export type MobileState = { session?: string; snapshot?: Snapshot; queue: MobileWrite[] }
let database: Promise<IDBDatabase> | undefined

function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('idea-manager-cloud', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('workspace')
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); database = undefined }
      resolve(request.result)
    }
    request.onerror = () => { database = undefined; reject(request.error) }
  })
  return database
}

async function stateTransaction(change?: (state: MobileState) => MobileState) {
  const db = await open()
  return new Promise<MobileState>((resolve, reject) => {
    const transaction = db.transaction('workspace', change ? 'readwrite' : 'readonly')
    const store = transaction.objectStore('workspace')
    const read = store.get('current')
    let result: MobileState
    let failure: unknown
    read.onsuccess = () => {
      const current = (read.result as MobileState | undefined) ?? { queue: [] }
      try {
        result = change ? change(current) : current
        if (change && result !== current) store.put(result, 'current')
      } catch (error) { failure = error; transaction.abort() }
    }
    transaction.oncomplete = () => resolve(result)
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('无法写入手机上的资料库。'))
  })
}

export const readMobileState = () => stateTransaction()
export const startMobileSession = () => stateTransaction((state) => state.session ? state : { ...state, session: crypto.randomUUID() })
export const clearMobileSession = () => stateTransaction((state) => ({ queue: state.queue }))

export function visibleMobileLibrary(state: MobileState): Library {
  return state.queue.reduce(applyMobileWrite, state.snapshot?.library ?? emptyLibrary)
}

export function queueMobile(command: MobileWrite, session: string) {
  const checked = mobileWriteSchema.parse(command)
  return stateTransaction((state) => {
    if (state.session !== session) throw new Error('请先登录拾念。')
    const pending = state.queue.find((item) => item.id === checked.id)
    if (pending) {
      if (JSON.stringify(pending) !== JSON.stringify(checked)) throw new Error('这条手机记录的编号已用于另一份内容。')
      return state
    }
    applyMobileWrite(visibleMobileLibrary(state), checked)
    return { ...state, queue: [...state.queue, checked] }
  })
}

function validSyncResult(snapshot: Snapshot | undefined, sent: Map<string, MobileWrite>, minimumRevision: number) {
  if (snapshot === undefined) return sent.size === 0
  if (!Number.isSafeInteger(snapshot?.revision) || snapshot.revision < minimumRevision) return false
  const { library } = snapshot
  if (!Array.isArray(library?.entries) || !Array.isArray(library.references) || !Array.isArray(library.reflections)) return false
  if (!sent.size) return true
  // Desktop edits can change text or unlink a source between acknowledgement and refresh.
  const entries = new Map(library.entries.map((item) => [item.id, item.type]))
  const reflections = new Map(library.reflections.map((item) => [item.id, item.entryId]))
  for (const command of sent.values()) {
    if (command.op === 'capture' ? entries.get(command.id) !== command.input.type
      : reflections.get(command.id) !== command.entryId) return false
  }
  return true
}

let syncing: Promise<MobileState> | undefined

export function syncMobile(session: string) {
  syncing ??= sync().finally(() => { syncing = undefined })
  return syncing

  async function sync() {
    let current = await readMobileState()
    if (current.session !== session) return current
    // A new idea can depend on a source that was still uploading when the idea was saved.
    do {
      current = await syncBatch(current)
    } while (current.session === session && current.queue.length)
    return current
  }

  async function syncBatch(current: MobileState) {
    const sent = new Map<string, MobileWrite>()
    let minimumRevision = 0
    let failed: unknown
    for (const command of current.queue) {
      try {
        const receipt = await sendMobile(command)
        if (receipt?.id !== command.id || !Number.isSafeInteger(receipt.revision) || receipt.revision < 1) {
          throw new Error('未收到这条记录的同步回执，请稍后重试。')
        }
        sent.set(receipt.id, command)
        minimumRevision = Math.max(minimumRevision, receipt.revision)
      } catch (error) {
        failed = error
        break
      }
    }
    if (failed && !sent.size) throw failed
    const snapshot = await readLibrary(sent.size ? undefined : current.snapshot?.revision)
    if (!validSyncResult(snapshot, sent, minimumRevision)) {
      throw new Error('同步结果还未可见，请稍后重试。')
    }
    const next = await stateTransaction((latest) => {
      if (latest.session !== session) return latest
      const cached = snapshot && snapshot.revision >= (latest.snapshot?.revision ?? -1) ? snapshot : latest.snapshot
      return { ...latest, snapshot: cached, queue: latest.queue.filter((command) => !sent.has(command.id)) }
    })
    if (failed) throw failed
    return next
  }
}
