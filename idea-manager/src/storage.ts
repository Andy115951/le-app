import { emptyLibrary, parseBackup, type Library } from './model'

const storeName = 'library'
const recordKey = 'current'
let connection: Promise<IDBDatabase> | undefined

function openLibrary(): Promise<IDBDatabase> {
  if (connection) return connection

  connection = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('personal-idea-manager', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onerror = () => reject(new Error('无法打开本地资料库，请检查浏览器的存储设置。'))
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        connection = undefined
      }
      resolve(db)
    }
  }).catch((error: unknown) => {
    connection = undefined
    throw error
  })

  return connection
}

export async function readLibrary(): Promise<Library> {
  const db = await openLibrary()
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).get(recordKey)
    request.onsuccess = () => resolve(request.result ?? emptyLibrary)
    request.onerror = () => reject(new Error('无法读取本地资料库。'))
  })
}

export async function writeLibrary(update: (previous: Library) => Library): Promise<Library> {
  const db = await openLibrary()
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(storeName, 'readwrite')
    const store = transaction.objectStore(storeName)
    const request = store.get(recordKey)
    let updated: Library
    let failure: unknown

    request.onsuccess = () => {
      try {
        updated = update(request.result ?? emptyLibrary)
        store.put(updated, recordKey)
      } catch (error) {
        failure = error
        transaction.abort()
      }
    }
    transaction.oncomplete = () => resolve(updated)
    transaction.onabort = () => reject(failure ?? new Error('保存失败，请检查浏览器存储后重试。'))
  })
}

export function restoreBackup(text: string): Promise<Library> {
  const restored = parseBackup(text)
  return writeLibrary((existing) => {
    if (existing.entries.length || existing.references.length || existing.reflections.length) {
      throw new Error('恢复需要一个空资料库。请在新的浏览器配置中打开拾念再恢复。')
    }
    return restored
  })
}
