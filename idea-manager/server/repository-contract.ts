import { createHash } from 'node:crypto'
import type { Library } from '../src/model.ts'
import type { Repository as SQLiteRepository } from './repository.ts'
import { applyCommand, batchSchema, type Command } from '../src/operations.ts'

export class ServiceError extends Error {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export type Snapshot = { library: Library; revision: number }
export type WriteResult = Snapshot & { id?: string; ids?: (string | null)[] }
export type Permission = 'read' | 'write' | 'mobile'
export const digest = (value: string) => createHash('sha256').update(value).digest('hex')

export function assertRevision(expected: number, actual: number) {
  if (expected !== actual) throw new ServiceError(409, '资料库已有更新。请重新读取后再保存。')
}

export function applyWrite(library: Library, command: Command) {
  if (command.op !== 'batch') return applyCommand(library, command)
  let next = library
  const now = new Date().toISOString()
  const ids = batchSchema.parse(command).commands.map((item) => {
    const result = applyCommand(next, item, now)
    next = result.next
    return result.id ?? null
  })
  return { next, ids }
}

export type Repository = {
  [K in keyof Omit<SQLiteRepository, 'close' | 'acceptMemo'>]:
    (...args: Parameters<SQLiteRepository[K]>) => ReturnType<SQLiteRepository[K]> | Promise<ReturnType<SQLiteRepository[K]>>
}
