import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { queryCanvas } from '../src/canvas.ts'
import { emptyLibrary, exportBackup, isEmptyLibrary, parseBackup, type Library, type Memo } from '../src/model.ts'
import { applyCommand, batchSchema, entryDetails, listEntries, mobileMemoSchema, type Command } from '../src/operations.ts'

export class ServiceError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type Snapshot = { library: Library; revision: number }
export type Permission = 'read' | 'write' | 'mobile'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

export function openRepository(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA busy_timeout = 3000;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS library (
      id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, body TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS access (
      id INTEGER PRIMARY KEY CHECK (id = 1), ai_read INTEGER NOT NULL DEFAULT 0,
      ai_write INTEGER NOT NULL DEFAULT 0, ai_token TEXT, mobile_token TEXT
    );
    INSERT OR IGNORE INTO access (id) VALUES (1);
  `)
  db.prepare('INSERT OR IGNORE INTO library (id, revision, body) VALUES (1, 0, ?)').run(JSON.stringify(emptyLibrary))
  const approvals = new Map<string, { digest: string; revision: number; expires: number }>()
  const removals = new Map<string, { id: string; revision: number; expires: number }>()

  function snapshot(): Snapshot {
    const row = db.prepare('SELECT revision, body FROM library WHERE id = 1').get() as { revision: number; body: string }
    return { library: JSON.parse(row.body) as Library, revision: row.revision }
  }

  function revision() {
    return (db.prepare('SELECT revision FROM library WHERE id = 1').get() as { revision: number }).revision
  }

  function transaction<T>(run: () => T): T {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = run()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function save(next: Library, revision: number): Snapshot {
    const body = JSON.stringify(next)
    if (Buffer.byteLength(body) > 48 * 1024 * 1024) throw new ServiceError(413, '资料库超过当前容量限制。')
    db.prepare('UPDATE library SET body = ?, revision = ? WHERE id = 1').run(body, revision)
    return { library: next, revision }
  }

  function assertRevision(expected: number, actual: number) {
    if (expected !== actual) throw new ServiceError(409, '资料库已有更新。请重新读取后再保存。')
  }

  function write(command: Command, expected: number): Snapshot & { id?: string; ids?: (string | null)[] } {
    return transaction(() => {
      const previous = snapshot()
      assertRevision(expected, previous.revision)
      if (command.op === 'batch') {
        let next = previous.library
        const now = new Date().toISOString()
        const ids = batchSchema.parse(command).commands.map((item) => {
          const result = applyCommand(next, item, now)
          next = result.next
          return result.id ?? null
        })
        return { ...save(next, previous.revision + 1), ids }
      }
      const { next, id } = applyCommand(previous.library, command)
      return { ...save(next, previous.revision + 1), id }
    })
  }

  function acceptMemo(input: unknown) {
    const { id, text, writtenAt } = mobileMemoSchema.parse(input)
    return transaction(() => {
      const previous = snapshot()
      const existing = previous.library.entries.find((entry) => entry.id === id)
      if (existing) {
        if (existing.type !== 'memo' || !existing.receivedAt) throw new ServiceError(409, '这条随记的 ID 已被占用。')
        return { id, receivedAt: existing.receivedAt }
      }
      const now = new Date().toISOString()
      const memo: Memo = { id, type: 'memo', text, writtenAt, receivedAt: now, capturedAt: now, updatedAt: now }
      save({ ...previous.library, entries: [memo, ...previous.library.entries] }, previous.revision + 1)
      return { id, receivedAt: now }
    })
  }

  function previewBackup(backup: string) {
    const parsed = parseBackup(backup)
    return {
      entries: parsed.entries.length, references: parsed.references.length,
      ideaRelations: parsed.ideaRelations?.length ?? 0, reflections: parsed.reflections.length,
      resourceRelations: parsed.resourceRelations?.length ?? 0, canvasGroups: parsed.canvasGroups?.length ?? 0,
    }
  }

  function approveRestore(backup: string, expected: number) {
    const counts = previewBackup(backup)
    const current = snapshot()
    assertRevision(expected, current.revision)
    if (!isEmptyLibrary(current.library)) throw new ServiceError(409, '恢复需要一个空资料库。')
    approvals.clear()
    const approval = randomBytes(24).toString('base64url')
    approvals.set(approval, { digest: digest(backup), revision: expected, expires: Date.now() + 5 * 60_000 })
    return { approval, counts }
  }

  function restore(backup: string, expected: number, approval: string) {
    const pending = approvals.get(approval)
    if (!pending || pending.expires <= Date.now() || pending.revision !== expected || pending.digest !== digest(backup)) {
      throw new ServiceError(403, '请在拾念确认本次恢复。')
    }
    const next = parseBackup(backup)
    const result = transaction(() => {
      const current = snapshot()
      assertRevision(expected, current.revision)
      if (!isEmptyLibrary(current.library)) throw new ServiceError(409, '恢复需要一个空资料库。')
      save(next, expected + 1)
      const restored = snapshot()
      if (exportBackup(restored.library) !== exportBackup(next)) throw new ServiceError(500, '恢复校验失败。')
      return restored
    })
    approvals.delete(approval)
    return result
  }

  function approveRemove(id: string, expected: number) {
    const current = snapshot()
    assertRevision(expected, current.revision)
    const entry = current.library.entries.find((item) => item.id === id)
    if (!entry || (entry.type !== 'tool' && entry.type !== 'clip')) throw new ServiceError(400, '请选择工具链接或视频片段。')
    removals.clear()
    const approval = randomBytes(24).toString('base64url')
    removals.set(approval, { id, revision: expected, expires: Date.now() + 5 * 60_000 })
    return { approval }
  }

  function removeApproved(command: Extract<Command, { op: 'removeResource' }>, expected: number, approval: string) {
    const pending = removals.get(approval)
    if (!pending || pending.expires <= Date.now() || pending.id !== command.id || pending.revision !== expected) {
      throw new ServiceError(403, '请在拾念确认本次移除。')
    }
    const result = write(command, expected)
    removals.delete(approval)
    return result
  }

  function access() {
    return db.prepare('SELECT * FROM access WHERE id = 1').get() as {
      ai_read: number; ai_write: number; ai_token: string | null; mobile_token: string | null
    }
  }

  function settings() {
    const current = access()
    return { read: Boolean(current.ai_read), write: Boolean(current.ai_write),
      aiPaired: Boolean(current.ai_token), mobilePaired: Boolean(current.mobile_token) }
  }

  function setAI(read: boolean, write: boolean, rotate: boolean) {
    const current = access()
    const enabled = read || write
    const token = enabled && (rotate || !current.ai_token) ? randomBytes(32).toString('base64url') : undefined
    const stored = enabled ? (token ? digest(token) : current.ai_token) : null
    db.prepare('UPDATE access SET ai_read = ?, ai_write = ?, ai_token = ? WHERE id = 1')
      .run(Number(read), Number(write), stored)
    return { ...settings(), token }
  }

  function setMobile(enabled: boolean) {
    const token = enabled ? randomBytes(32).toString('base64url') : undefined
    db.prepare('UPDATE access SET mobile_token = ? WHERE id = 1').run(token ? digest(token) : null)
    return { ...settings(), token }
  }

  function permits(token: string, permission: Permission) {
    const current = access()
    if (permission === 'read' && !current.ai_read || permission === 'write' && !current.ai_write) return false
    const stored = permission === 'mobile' ? current.mobile_token : current.ai_token
    return Boolean(stored && /^[a-zA-Z0-9_-]{43}$/.test(token) &&
      timingSafeEqual(Buffer.from(stored), Buffer.from(digest(token))))
  }

  return {
    close: () => db.close(), snapshot, revision, write, acceptMemo, previewBackup, approveRestore, restore,
    approveRemove, removeApproved, settings, setAI, setMobile, permits,
    canvas: (input: Parameters<typeof queryCanvas>[1]) => {
      const current = snapshot()
      return { ...queryCanvas(current.library, input), revision: current.revision }
    },
    entries: (input: Parameters<typeof listEntries>[1]) => {
      const current = snapshot()
      return { ...listEntries(current.library, input), revision: current.revision }
    },
    detail: (id: string) => {
      const current = snapshot()
      return { ...entryDetails(current.library, id), revision: current.revision }
    },
    backup: () => {
      const current = snapshot()
      return { text: exportBackup(current.library), revision: current.revision }
    },
  }
}

export type Repository = ReturnType<typeof openRepository>
