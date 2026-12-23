import { randomBytes, timingSafeEqual } from 'node:crypto'
import { queryCanvas } from '../src/canvas.ts'
import { exportBackup, isEmptyLibrary, parseBackup, type Library } from '../src/model.ts'
import { applyMobileWrite, entryDetails, listEntries, type Command, type MobileWrite } from '../src/operations.ts'
import { applyWrite, assertRevision, digest, ServiceError, type Permission, type Repository, type WriteResult } from './repository-contract.ts'

export const cloudBodyLimit = 4_000_000
const unavailable = () => new ServiceError(503, '云端资料库暂时不可用，请稍后再试。')
type Access = { ai_revision: number; ai_read: boolean; ai_write: boolean; ai_token: string | null; mobile_token: string | null }
type Passkey = { id: string; label: string; created_at: string; public_key: string; counter: number }
type ApprovalKind = 'remove' | 'restore'
type Receipt = { id: string; revision: number }
type CommitResult = 'committed' | 'conflict' | 'approval' | 'duplicate' | 'collision'

function summarizeBackup(library: Library) {
  return {
    entries: library.entries.length, references: library.references.length, reflections: library.reflections.length,
    ideaRelations: library.ideaRelations?.length ?? 0, resourceRelations: library.resourceRelations?.length ?? 0,
    canvasGroups: library.canvasGroups?.length ?? 0,
  }
}

function settingsFor(row: Access) {
  return { read: row.ai_read, write: row.ai_write, aiPaired: Boolean(row.ai_token), mobilePaired: Boolean(row.mobile_token) }
}

function prepareLibrary(library: Library, revision: number) {
  if (library.entries.some((entry) => entry.type === 'clip' && entry.screenshot)) {
    throw new ServiceError(413, '云端暂不支持内嵌截图。请保留原备份，再使用移除截图的副本。')
  }
  const backup = { text: exportBackup(library), revision }
  // MCP sends both text and structured content. Leave room for the JSON-RPC envelope.
  const exported = { content: [{ type: 'text', text: JSON.stringify(backup) }], structuredContent: { data: backup } }
  const body = JSON.stringify(library)
  if (Buffer.byteLength(JSON.stringify(exported)) > cloudBodyLimit || Buffer.byteLength(body) > cloudBodyLimit) {
    throw new ServiceError(413, '云端资料库已超过当前容量限制。')
  }
  return body
}

export function openSupabaseRepository(origin: string, key: string) {
  async function request<T>(path: string, options: { method?: string; body?: unknown; prefer?: string } = {}): Promise<T> {
    try {
      const res = await fetch(new URL('/rest/v1/' + path, origin), {
        method: options.method,
        headers: {
          apikey: key, ...(key.startsWith('eyJ') && { Authorization: 'Bearer ' + key }),
          'Content-Type': 'application/json', ...(options.prefer && { Prefer: options.prefer }),
        },
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(12_000),
      })
      if (!res.ok) throw unavailable()
      return (res.status === 204 || options.prefer?.includes('return=minimal') ? undefined : await res.json()) as T
    } catch { throw unavailable() }
  }

  async function snapshot() {
    const [row] = await request<{ revision: number; body: string }[]>('idea_library?id=eq.1&select=body,revision')
    if (!row) throw unavailable()
    return { library: JSON.parse(row.body) as Library, revision: row.revision }
  }

  async function revision() {
    const [row] = await request<{ revision: number }[]>('idea_library?id=eq.1&select=revision')
    if (!row) throw unavailable()
    return row.revision
  }

  function commit(expected: number, library: Library, extra = {}) {
    return request<CommitResult>('rpc/idea_commit', {
      method: 'POST', body: { expected_revision: expected, next_body: prepareLibrary(library, expected + 1), ...extra },
    })
  }

  function checkCommit(result: CommitResult) {
    if (result === 'conflict') throw new ServiceError(409, '资料库已有更新。请重新读取后再保存。')
    if (result === 'approval') throw new ServiceError(403, '请在拾念确认本次操作。')
    if (result !== 'committed') throw unavailable()
  }

  async function write(command: Command, expected: number, approved?: string): Promise<WriteResult> {
    const current = await snapshot()
    assertRevision(expected, current.revision)
    const { next, ...output } = applyWrite(current.library, command)
    checkCommit(await commit(expected, next, approved !== undefined && command.op === 'removeResource'
      ? { approval_kind: 'remove', approval_hash: digest(approved), approval_subject: command.id } : {}))
    return { library: next, revision: expected + 1, ...output }
  }

  async function findReceipt(id: string, hash: string): Promise<Receipt | undefined> {
    const [receipt] = await request<(Receipt & { payload_hash: string })[]>(`idea_receipts?id=eq.${id}&select=id,payload_hash,revision`)
    if (!receipt) return
    if (receipt.payload_hash !== hash) throw new ServiceError(409, '这条手机记录的编号已用于另一份内容。')
    return { id, revision: receipt.revision }
  }

  async function acceptMobile(command: MobileWrite, shortcut = false): Promise<Receipt> {
    const hash = digest(JSON.stringify(shortcut ? { ...command, createdAt: null } : command))
    const existing = await findReceipt(command.id, hash)
    if (existing) return existing
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const current = await snapshot()
      // A concurrent retry can have committed between the receipt read and the snapshot.
      const next = applyMobileWrite(current.library, command)
      if (next === current.library) {
        const repeated = await findReceipt(command.id, hash)
        if (repeated) return repeated
        throw new ServiceError(409, '这条手机记录的编号已被占用。')
      }
      const result = await commit(current.revision, next, { receipt_id: command.id, receipt_hash: hash })
      if (result === 'committed') return { id: command.id, revision: current.revision + 1 }
      if (result === 'duplicate' || result === 'collision') {
        const repeated = await findReceipt(command.id, hash)
        if (repeated) return repeated
      }
      if (result !== 'conflict') throw unavailable()
    }
    throw new ServiceError(503, '资料库正在更新，手机记录稍后会重试。')
  }

  async function authorize(kind: ApprovalKind, subject: string, expected: number) {
    const approval = randomBytes(24).toString('base64url')
    await request('idea_approvals?on_conflict=kind', {
      method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
      body: { kind, secret_hash: digest(approval), subject, revision: expected, expires_at: new Date(Date.now() + 300_000).toISOString() },
    })
    return approval
  }

  function checkedBackup(text: string, revision: number) {
    const next = parseBackup(text)
    prepareLibrary(next, revision)
    return next
  }

  async function access() {
    const [row] = await request<Access[]>('idea_access?id=eq.1')
    if (!row) throw unavailable()
    return row
  }

  return {
    passkeys: {
      list: () => request<Pick<Passkey, 'id' | 'label' | 'created_at'>[]>('idea_passkeys?select=id,label,created_at&order=created_at.desc'),
      async find(id: string) {
        const [passkey] = await request<Passkey[]>(`idea_passkeys?id=eq.${id}`)
        return passkey
      },
      add: (record: Omit<Passkey, 'created_at'>) => request<void>('idea_passkeys', {
        method: 'POST', prefer: 'return=minimal', body: record,
      }),
      async updateCounter(id: string, previous: number, counter: number) {
        const rows = await request<{ id: string }[]>(`idea_passkeys?id=eq.${id}&counter=eq.${previous}&select=id`, {
          method: 'PATCH', prefer: 'return=representation', body: { counter },
        })
        return rows.length === 1
      },
      remove: (id: string) => request<void>(`idea_passkeys?id=eq.${id}`, { method: 'DELETE', prefer: 'return=minimal' }),
      consume: (hash: string, expires: Date) => request<boolean>('rpc/idea_consume_passkey_challenge', {
        method: 'POST', body: { challenge_hash: hash, deadline: expires.toISOString() },
      }),
    },
    snapshot, revision, write, acceptMobile,
    async canvas(input) {
      const current = await snapshot()
      return { ...queryCanvas(current.library, input), revision: current.revision }
    },
    async entries(input) {
      const current = await snapshot()
      return { ...listEntries(current.library, input), revision: current.revision }
    },
    async detail(id) {
      const current = await snapshot()
      return { ...entryDetails(current.library, id), revision: current.revision }
    },
    async backup() {
      const current = await snapshot()
      return { text: exportBackup(current.library), revision: current.revision }
    },
    previewBackup: (text) => summarizeBackup(checkedBackup(text, 0)),
    async approveRestore(text, expected) {
      const counts = summarizeBackup(checkedBackup(text, expected + 1))
      const current = await snapshot()
      assertRevision(expected, current.revision)
      if (!isEmptyLibrary(current.library)) throw new ServiceError(409, '恢复需要一个空资料库。')
      return { counts, approval: await authorize('restore', digest(text), expected) }
    },
    async restore(text, expected, approval) {
      const next = checkedBackup(text, expected + 1)
      const current = await snapshot()
      assertRevision(expected, current.revision)
      if (!isEmptyLibrary(current.library)) throw new ServiceError(409, '恢复需要一个空资料库。')
      checkCommit(await commit(expected, next, { approval_kind: 'restore', approval_hash: digest(approval), approval_subject: digest(text) }))
      return { library: next, revision: expected + 1 }
    },
    async approveRemove(id, expected) {
      const current = await snapshot()
      assertRevision(expected, current.revision)
      const entry = current.library.entries.find((item) => item.id === id)
      if (entry?.type !== 'tool' && entry?.type !== 'clip') throw new ServiceError(400, '请选择工具链接或视频片段。')
      return { approval: await authorize('remove', id, expected) }
    },
    removeApproved: (command, expected, approval) => write(command, expected, approval),
    async settings() { return settingsFor(await access()) },
    async setAI(read, write, rotate) {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const row = await access()
        const enabled = read || write
        const token = enabled && (rotate || !row.ai_token) ? randomBytes(32).toString('base64url') : undefined
        const [next] = await request<Access[]>(`idea_access?id=eq.1&ai_revision=eq.${row.ai_revision}`, {
          method: 'PATCH', prefer: 'return=representation',
          body: { ai_read: read, ai_write: write, ai_revision: row.ai_revision + 1,
            ai_token: enabled ? (token ? digest(token) : row.ai_token) : null },
        })
        if (next) return { ...settingsFor(next), token }
      }
      throw unavailable()
    },
    async setMobile(enabled) {
      const token = enabled ? randomBytes(32).toString('base64url') : undefined
      const [next] = await request<Access[]>('idea_access?id=eq.1', {
        method: 'PATCH', prefer: 'return=representation', body: { mobile_token: token ? digest(token) : null },
      })
      if (!next) throw unavailable()
      return { ...settingsFor(next), token }
    },
    async permits(token, permission: Permission) {
      if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return false
      const row = await access()
      if (permission === 'read' && !row.ai_read || permission === 'write' && !row.ai_write) return false
      const stored = permission === 'mobile' ? row.mobile_token : row.ai_token
      return Boolean(stored && timingSafeEqual(Buffer.from(stored), Buffer.from(digest(token))))
    },
  } satisfies Repository & { acceptMobile(command: MobileWrite): Promise<Receipt>; passkeys: unknown }
}
