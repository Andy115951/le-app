import { emptyLibrary, type Library } from './model'
import { applyMobileWrite, mobileWriteSchema, type MobileWrite } from './operations'
import { readLibrary, sendMobile, type Snapshot } from './storage'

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
    applyMobileWrite(visibleMobileLibrary(state), checked)
    return { ...state, queue: [...state.queue, checked] }
  })
}

let syncing: Promise<MobileState> | undefined

export function syncMobile(session: string) {
  syncing ??= sync().finally(() => { syncing = undefined })
  return syncing

  async function sync() {
    const current = await readMobileState()
    if (current.session !== session) return current
    const sent = new Set<string>()
    let minimumRevision = 0
    let failed: unknown
    for (const command of current.queue) {
      try {
        const receipt = await sendMobile(command)
        sent.add(receipt.id)
        minimumRevision = Math.max(minimumRevision, receipt.revision)
      } catch (error) {
        failed = error
        break
      }
    }
    if (failed && !sent.size) throw failed
    const snapshot = await readLibrary(sent.size ? undefined : current.snapshot?.revision)
    if (snapshot && snapshot.revision < minimumRevision) throw new Error('同步结果还未可见，请稍后重试。')
    const next = await stateTransaction((latest) => {
      if (latest.session !== session) return latest
      const cached = snapshot && snapshot.revision >= (latest.snapshot?.revision ?? -1) ? snapshot : latest.snapshot
      return { ...latest, snapshot: cached, queue: latest.queue.filter((command) => !sent.has(command.id)) }
    })
    if (failed) throw failed
    return next
  }
}
