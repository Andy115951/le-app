import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { gcm } from '@noble/ciphers/aes.js';
import { protectMarkdownBody } from './markdown-format.ts';
import { decodePhoto, encodePhoto, referencedPhotos, samePhoto, validPhotoReference, type DiaryPhoto, type PhotoReference } from './photo-storage.ts';
import type { BackupPhoto } from './diary-backup.ts';
export const MAX_BYTES = 16 * 1024 * 1024;
export const MAX_REVISIONS = 20000;
export const MAX_SYNC_MESSAGE = MAX_BYTES * 2 + MAX_REVISIONS * 64 + 4096;
export const MAX_DIARY_TEXT = 50000;
export type VaultLimit = 'bytes' | 'revisions';
export class VaultCapacityError extends Error {
  constructor(readonly limit: VaultLimit) {
    super(limit === 'bytes' ? '日记库超过 16 MiB 容量上限' : '日记库超过 20,000 个版本的上限');
    this.name = 'VaultCapacityError';
  }
}
export class VaultMismatchError extends Error {
  constructor() {
    super('这是另一个日记本。请在空白设备导入同一本日记，不要分别创建。');
    this.name = 'VaultMismatchError';
  }
}
export class RevisionCollisionError extends Error {
  constructor(message = '版本编号冲突，已停止导入') {
    super(message);
    this.name = 'RevisionCollisionError';
  }
}
export class SyncPairingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SyncPairingError';
  }
}
export type Random = (length: number) => Uint8Array;
export const MOOD_LABELS = { happy: '开心', calm: '平静', tired: '疲惫', tense: '紧张', low: '低落' } as const;
export type Mood = keyof typeof MOOD_LABELS;
export const isMood = (value: unknown): value is Mood => typeof value === 'string' && Object.hasOwn(MOOD_LABELS, value);
export type Content = { date: string; text: string; updatedAt: string; deleted: boolean; tags?: string[]; favorite?: boolean; mood?: Mood; photo?: PhotoReference };
export const MAX_TAGS = 8;
export const MAX_TAG_LENGTH = 24;
export const MAX_TAG_INPUT = 256;
export type Pairing = { url: string; token: string; incremental?: true; digestVersion?: 2; photoSync?: true; expires?: number };
type Sealed = { nonce: string; ciphertext: string };

export type Gate = { salt: string; verifier: string; recoveryId?: string };
export class AppLockChangedError extends Error {
  constructor(readonly gate: Gate) {
    super('应用锁已更新，请重新解锁后重试');
    this.name = 'AppLockChangedError';
  }
}
export const MAX_REVISION_PARENTS = 64;
export type GateChange = { vaultId: string; expected: Gate | null; next: Gate | null };
export type Revision = { id: string; entryId: string; parents: string[]; content: Content };
export type Bundle = { format: 'diary-inbox'; header: { version: 2; vaultId: string }; revisions: Revision[]; gate?: Gate };
export type Entry = { id: string; heads: Revision[] };
export type TransferChanges = { added: number; updated: number; deleted: number; conflicts: number; revisions: number };
export type TransferReceipt = { vaultId: string; at: string; changes: TransferChanges; entryIds?: string[] };
export type DesktopSyncStatus = {
  vaultId: string; revisionCount: number; gateSalt: string | null; receipt: TransferReceipt | null; lastReceived?: TransferReceipt
};
export type KnownVault = { vaultId: string; revisionCount: number; gate: Gate | null };
export type VaultRefreshDelta = { additions: Revision[]; gate: Gate | null };
export type VaultRefreshReply = Bundle | VaultRefreshDelta | { missing: true } | null;
export type RevisionCommit = { vaultId: string; revision: Revision; reuseDraft: boolean; expectedGateSalt?: string | null };
export type RevisionCommitResult = { bundle: Bundle; revision: Revision };
export type RevisionCommitReply = RevisionCommitResult | { revision: Revision; gate: Gate | null };
export type MarkdownImportResult = { bundle: Bundle; added: number; skipped: number };
export type BackupImportResult = { bundle: Bundle; receipt: TransferReceipt | null };
export type TagRenameCommit = { vaultId: string; source: string; destination: string; parents: string[]; conflicts: number };
export type TagRenameResult = { bundle: Bundle; applied: boolean };
export interface Store {
  load(): Promise<Bundle | null>;
  loadChanged?(known: Bundle): Promise<VaultRefreshReply>;
  merge(bundle: Bundle, known?: Bundle, photos?: BackupPhoto[]): Promise<Bundle>;
  mergeSyncedRevisions?(known: Bundle, revisions: readonly Revision[], expectedGateSalt: string | null, photos?: BackupPhoto[]): Promise<Bundle>;
  commitRevision?(commit: RevisionCommit, known: Bundle, photoBytes?: Uint8Array): Promise<RevisionCommitResult>;
  importBackup(incoming: Bundle, expectedHistory: string, expectedGateSalt: string | null, photos?: BackupPhoto[]): Promise<BackupImportResult>;
  importMarkdown(incoming: Bundle, selectedIds: readonly string[] | undefined, expectedGateSalt: string | null): Promise<MarkdownImportResult>;
  renameTag(commit: TagRenameCommit, expectedGateSalt: string | null): Promise<TagRenameResult>;
  updateGate(change: GateChange, password: string): Promise<Bundle>;
}
const enc = new TextEncoder();
const hex = (s: unknown, length: number): s is string => typeof s === 'string' && s.length === length * 2 && /^[0-9a-f]+$/.test(s);
function assert(ok: unknown, message: string): asserts ok { if (!ok) throw new Error(message); }
function verifier(password: string, salt: string) { return bytesToHex(sha256(enc.encode(JSON.stringify(['diary-app-lock-v1', salt, password])))); }
export function createGate(password: string, random: Random): Gate {
  assert(password.length > 0, '请输入应用锁口令');
  const salt = bytesToHex(random(32));
  return { salt, verifier: verifier(password, salt) };
}
function validGate(gate: Gate) {
  return hex(gate?.salt, 32) && hex(gate.verifier, 32) && (gate.recoveryId === undefined || hex(gate.recoveryId, 16));
}

export function requireCurrentAppLock(gate: Gate | undefined, expectedSalt: unknown): void {
  assert(expectedSalt === null || hex(expectedSalt, 32), '应用锁校验无效');
  if (gate && gate.salt !== expectedSalt) throw new AppLockChangedError(gate);
}

export function applyGateChange(bundle: Bundle | null, change: GateChange): Bundle {
  assert(bundle && bundle.header.vaultId === change.vaultId, '本机日记本已变化，请重新打开应用');
  assert(change.expected === null || validGate(change.expected), '原应用锁设置无效');
  assert(change.next === null || validGate(change.next), '新应用锁设置无效');
  const current = bundle.gate;
  const expected = change.expected;
  assert(current?.salt === expected?.salt && current?.verifier === expected?.verifier &&
    current?.recoveryId === expected?.recoveryId, '应用锁设置已变化，请重新打开应用');
  const updated = sharedBundle(bundle);
  if (change.next) updated.gate = change.next;
  return validateBundle(updated);
}
export const tagKey = (tag: string) => tag.trim().normalize('NFC').toLowerCase();
const tagSeparator = /[,，、]/;

export function splitTags(input: string): string[] {
  const labels = new Map<string, string>();
  for (const raw of input.split(tagSeparator)) {
    const label = raw.trim().normalize('NFC');
    if (label && !labels.has(tagKey(label))) labels.set(tagKey(label), label);
  }
  return [...labels.values()];
}

export function validateTags(tags: unknown): asserts tags is string[] {
  assert(Array.isArray(tags) && tags.length <= MAX_TAGS, `最多可添加 ${MAX_TAGS} 个标签`);
  const keys = new Set<string>();
  for (const tag of tags) {
    assert(typeof tag === 'string' && tag.length > 0 && tag.length <= MAX_TAG_LENGTH &&
      tag === tag.trim() && !tagSeparator.test(tag) && !/[\u0000-\u001f\u007f]/.test(tag),
    `每个标签最多 ${MAX_TAG_LENGTH} 个字符，且须为单行文字`);
    const key = tagKey(tag);
    assert(!keys.has(key), '标签重复');
    keys.add(key);
  }
}

function validateContent(c: Content) {
  assert(c && validDate(c.date) && typeof c.text === 'string' && c.text.length <= MAX_DIARY_TEXT && typeof c.deleted === 'boolean' && typeof c.updatedAt === 'string' && !Number.isNaN(Date.parse(c.updatedAt)), '日记内容格式错误');
  if (c.tags !== undefined) validateTags(c.tags);
  assert(c.favorite === undefined || typeof c.favorite === 'boolean', '收藏状态格式错误');
  assert(c.mood === undefined || isMood(c.mood), '心情格式错误');
  assert(c.photo === undefined || (!c.deleted && validPhotoReference(c.photo)), '照片引用格式错误');
}
function validateRevision(r: Revision) {
  assert(r && hex(r.id, 16) && hex(r.entryId, 16), '记录编号错误');
  assert(Array.isArray(r.parents) && r.parents.length <= MAX_REVISION_PARENTS && r.parents.every(p => hex(p, 16)), '记录版本错误');
  assert(!r.parents.includes(r.id) && new Set(r.parents).size === r.parents.length, '记录版本重复或循环');
  validateContent(r.content);
}

export function validateBundle(value: unknown): Bundle {
  const b = value as Bundle;
  assert(b?.format === 'diary-inbox' && b.header?.version === 2 && hex(b.header.vaultId, 16), '不是受支持的日记备份');
  assert(Array.isArray(b.revisions), '记录版本格式错误');
  if (b.revisions.length > MAX_REVISIONS) throw new VaultCapacityError('revisions');
  const ids = new Map<string, Revision>();
  for (const r of b.revisions) {
    validateRevision(r);
    assert(!ids.has(r.id), '记录版本重复或循环');
    ids.set(r.id, r);
  }
  validateRevisionParents(b.revisions, id => ids.get(id));
  if (b.gate !== undefined) assert(validGate(b.gate), '应用锁设置无效');
  if (vaultBytes(b) > MAX_BYTES) throw new VaultCapacityError('bytes');
  return b;
}

function validateRevisionParents(revisions: readonly Revision[], findParent: (id: string) => Revision | undefined,
  isExisting?: (id: string) => boolean): void {
  const state = new Map<string, number>();
  for (const start of revisions) {
    const stack: [Revision, boolean][] = [[start, false]];
    while (stack.length) {
      const [r, leaving] = stack.pop()!;
      if (leaving) { state.set(r.id, 2); continue; }
      assert(state.get(r.id) !== 1, '记录版本存在循环');
      if (state.get(r.id) === 2) continue;
      state.set(r.id, 1); stack.push([r, true]);
      for (const p of r.parents) {
        const parent = findParent(p);
        assert(parent && parent.entryId === r.entryId, '缺少前序版本');
        if (!isExisting?.(p)) stack.push([parent, false]);
      }
    }
  }
}
export function vaultBytes(bundle: Bundle) { return enc.encode(JSON.stringify(bundle)).byteLength; }
export const revisionJsonBytes = (revision: Revision) => enc.encode(JSON.stringify(revision)).byteLength;

const snapshotSizes = new WeakMap<Bundle, number>();

// Callers keep loaded snapshots immutable and replace them when saving.
export function vaultSnapshotBytes(bundle: Bundle): number {
  const measured = snapshotSizes.get(bundle);
  if (measured !== undefined) return measured;
  const bytes = vaultBytes(bundle);
  snapshotSizes.set(bundle, bytes);
  return bytes;
}

export function parseBundle(text: string): Bundle {
  if (text.length > MAX_BYTES) throw new VaultCapacityError('bytes');
  return validateBundle(JSON.parse(text));
}
// App-lock settings stay on their device and are never exported or synced.
export function sharedBundle(bundle: Bundle): Bundle {
  return { format: bundle.format, header: bundle.header, revisions: bundle.revisions };
}

const historyFingerprints = new WeakMap<Bundle['revisions'], string>();

export const hashSortedRevisionIds = (ids: string) => bytesToHex(sha256(enc.encode(ids)));

export function revisionHistoryFingerprint(bundle: Bundle): string {
  // Revision IDs identify immutable records. The same set can arrive in a different order.
  const cached = historyFingerprints.get(bundle.revisions);
  if (cached !== undefined) return cached;
  const ids = bundle.revisions.map(revision => revision.id).sort();
  const fingerprint = hashSortedRevisionIds(ids.join(''));
  historyFingerprints.set(bundle.revisions, fingerprint);
  return fingerprint;
}

const sharedRevisionDigests = new WeakMap<readonly Revision[], string>();
const sharedRevisionDigestsV2 = new WeakMap<readonly Revision[], string>();
const revisionContentDigests = new WeakMap<Revision, Uint8Array>();
const revisionsInIdOrder = (revisions: readonly Revision[]) =>
  revisions.every((revision, index) => index === 0 || revisions[index - 1].id < revision.id);

function sharedRevisionBytes({ id, entryId, parents, content }: Revision): Uint8Array {
  const { date, text, updatedAt, deleted, favorite, mood, tags, photo } = content;
  const fields = [id, entryId, parents, date, text, updatedAt, deleted, favorite ?? false, mood, tags ?? []];
  return enc.encode(JSON.stringify(photo ? [...fields, [photo.id, photo.mime, photo.size]] : fields));
}

export function sharedRevisionDigest(revisions: readonly Revision[], version?: 2): string {
  // Snapshots are immutable. Keep the content digest separate from the ID-only fingerprint.
  const cache = version === 2 ? sharedRevisionDigestsV2 : sharedRevisionDigests;
  const cached = cache.get(revisions);
  if (cached !== undefined) return cached;
  const hash = sha256.create();
  const ordered = revisionsInIdOrder(revisions);
  if (version === 2) hash.update(enc.encode('diary-inbox-revision-digests-v2:'));
  for (const revision of ordered ? revisions : [...revisions].sort((a, b) => a.id.localeCompare(b.id))) {
    if (version === 2) {
      let digest = revisionContentDigests.get(revision);
      if (!digest) {
        digest = sha256(sharedRevisionBytes(revision));
        revisionContentDigests.set(revision, digest);
      }
      hash.update(digest);
    } else {
      hash.update(sharedRevisionBytes(revision));
    }
  }
  const digest = bytesToHex(hash.digest());
  cache.set(revisions, digest);
  return digest;
}

export function parseRevisionIds(value: unknown): Set<string> {
  assert(typeof value === 'string' && value.length % 32 === 0 && value.length <= MAX_REVISIONS * 32 &&
    /^[a-f0-9]*$/.test(value), '同步版本清单无效');
  const ids = value.match(/.{32}/g) ?? [];
  const unique = new Set(ids);
  assert(unique.size === ids.length, '同步版本清单包含重复编号');
  return unique;
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameRevision(left: Revision, right: Revision): boolean {
  if (left === right) return true;
  const a = left.content;
  const b = right.content;
  return left.entryId === right.entryId && sameStrings(left.parents, right.parents) &&
    a.date === b.date && a.text === b.text && a.updatedAt === b.updatedAt && a.deleted === b.deleted &&
    (a.favorite ?? false) === (b.favorite ?? false) && a.mood === b.mood &&
    sameStrings(a.tags ?? [], b.tags ?? []) && samePhoto(a.photo, b.photo);
}

export function mergeBundles(local: Bundle | null, incoming: Bundle): Bundle {
  validateBundle(incoming);
  if (!local) return incoming;
  validateBundle(local);
  if (local.header.vaultId !== incoming.header.vaultId) throw new VaultMismatchError();
  const revisions = new Map(local.revisions.map(r => [r.id, r]));
  for (const r of incoming.revisions) {
    const prior = revisions.get(r.id);
    if (prior && !sameRevision(prior, r)) throw new RevisionCollisionError();
    if (!prior) revisions.set(r.id, r);
  }
  const merged = { ...local, revisions: [...revisions.values()].sort((a, b) => a.id.localeCompare(b.id)) };
  // A merge with no new revisions only reorders an already validated local history.
  return revisions.size === local.revisions.length ? merged : validateBundle(merged);
}
export function createVault(password: string | null, random: Random): Bundle {
  const bundle: Bundle = { format: 'diary-inbox', header: { version: 2, vaultId: bytesToHex(random(16)) }, revisions: [] };
  if (password !== null) bundle.gate = createGate(password, random);
  return bundle;
}
export function unlock(bundle: Bundle, password: string | null): void {
  validateBundle(bundle);
  verifyGate(bundle.gate, password);
}
export function verifyGate(gate: Gate | undefined, password: string | null): void {
  if (!gate) return;
  assert(password, '请输入应用锁口令');
  assert(verifier(password, gate.salt) === gate.verifier, '应用锁口令不正确');
}
export function entries(bundle: Bundle): Entry[] {
  const parents = new Set<string>();
  for (const revision of bundle.revisions) {
    for (const parent of revision.parents) parents.add(parent);
  }
  const groups = new Map<string, Revision[]>();
  for (const revision of bundle.revisions) {
    if (parents.has(revision.id)) continue;
    const heads = groups.get(revision.entryId);
    if (heads) heads.push(revision);
    else groups.set(revision.entryId, [revision]);
  }
  return [...groups].map(([id, heads]) => ({ id, heads: heads.sort((a, b) => a.id.localeCompare(b.id)) }))
    .sort((a, b) => b.heads[0].content.date.localeCompare(a.heads[0].content.date) || a.id.localeCompare(b.id));
}

type RevisionIndex = { byId: Map<string, Revision>; byEntry: Map<string, Revision[]> };
// A new snapshot replaces its revision array. Indexes share the array's lifetime.
const revisionIndexes = new WeakMap<Bundle['revisions'], RevisionIndex>();

function revisionIndex(revisions: Bundle['revisions']): RevisionIndex {
  const cached = revisionIndexes.get(revisions);
  if (cached) return cached;
  const byId = new Map<string, Revision>();
  const byEntry = new Map<string, Revision[]>();
  for (const revision of revisions) {
    byId.set(revision.id, revision);
    const history = byEntry.get(revision.entryId);
    if (history) history.push(revision);
    else byEntry.set(revision.entryId, [revision]);
  }
  const index = { byId, byEntry };
  revisionIndexes.set(revisions, index);
  return index;
}

export function entryRevisions(bundle: Bundle, entryId: string): readonly Revision[] {
  return revisionIndex(bundle.revisions).byEntry.get(entryId) ?? [];
}

export function findRevision(bundle: Bundle, revisionId: string): Revision | undefined {
  return revisionIndex(bundle.revisions).byId.get(revisionId);
}

export function diaryTagUsage(list: readonly Pick<Entry, 'heads'>[]) {
  const usage = new Map<string, { key: string; label: string; count: number }>();
  for (const { heads } of list) {
    const counted = new Set<string>();
    for (const { content } of heads) {
      if (content.deleted) continue;
      for (const label of content.tags ?? []) {
        const key = tagKey(label);
        if (counted.has(key)) continue;
        counted.add(key);
        const known = usage.get(key);
        if (known) known.count++;
        else usage.set(key, { key, label, count: 1 });
      }
    }
  }
  return [...usage.values()].sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
}

export function planTagRename(list: readonly Entry[], source: string, destination: string) {
  const target = destination.trim().normalize('NFC');
  validateTags([target]);
  const sourceKey = tagKey(source);
  const targetKey = tagKey(target);
  const targets: { parent: Revision; tags: string[] }[] = [];
  let conflicts = 0;
  for (const { heads } of list) {
    const matching = heads.find(head => !head.content.deleted &&
      head.content.tags?.some(tag => tagKey(tag) === sourceKey));
    if (!matching) continue;
    if (heads.length > 1) { conflicts++; continue; }
    const original = matching.content.tags!;
    const alreadyTagged = sourceKey !== targetKey && original.some(tag => tagKey(tag) === targetKey);
    const tags = original.flatMap(tag => tagKey(tag) !== sourceKey ? [tag] : alreadyTagged ? [] : [target]);
    if (!sameStrings(original, tags)) targets.push({ parent: matching, tags });
  }
  return { target, targets, conflicts };
}

export function backupContents(bundle: Bundle) {
  let active = 0;
  let trashed = 0;
  let conflicts = 0;
  let firstDate: string | undefined;
  let lastDate: string | undefined;
  for (const { heads } of entries(bundle)) {
    const live = heads.filter(head => !head.content.deleted);
    if (heads.length > 1) conflicts++;
    if (!live.length) { trashed++; continue; }
    active++;
    for (const { content: { date } } of live) {
      if (!firstDate || date < firstDate) firstDate = date;
      if (!lastDate || date > lastDate) lastDate = date;
    }
  }
  return { active, trashed, conflicts, revisions: bundle.revisions.length, firstDate, lastDate };
}

export function compareBackupHistory(local: Bundle, backup: Bundle) {
  if (local.header.vaultId !== backup.header.vaultId) return null;
  const localRevisions = new Map(local.revisions.map(revision => [revision.id, revision]));
  const missing = new Map<string, { version: Revision; saved: number; deleted: number }>();
  let backupOnly = 0;
  let mismatched = 0;
  for (const revision of backup.revisions) {
    const current = localRevisions.get(revision.id);
    if (!current) {
      backupOnly++;
      continue;
    }
    if (!sameRevision(current, revision)) mismatched++;
    localRevisions.delete(revision.id);
  }
  for (const revision of localRevisions.values()) {
    const item = missing.get(revision.entryId) ?? { version: revision, saved: 0, deleted: 0 };
    if (revision.content.deleted) item.deleted++;
    else item.saved++;
    if (Date.parse(revision.content.updatedAt) > Date.parse(item.version.content.updatedAt)) item.version = revision;
    missing.set(revision.entryId, item);
  }
  const missingEntries = [...missing.values()].sort((a, b) =>
    b.version.content.date.localeCompare(a.version.content.date) || a.version.entryId.localeCompare(b.version.entryId));
  return { localOnly: localRevisions.size, backupOnly, mismatched, missingEntries };
}

export type TransferEntryChange = {
  kind: 'added' | 'updated' | 'deleted' | 'history';
  heads: Revision[];
  prior: Revision[];
};

export function transferChanges(before: Bundle | null, after: Bundle, onEntry?: (change: TransferEntryChange) => void,
  receivedEntries?: Set<string>): TransferChanges {
  const changes: TransferChanges = { added: 0, updated: 0, deleted: 0, conflicts: 0, revisions: 0 };
  if (before === after) return changes;
  const previous = new Map(before ? entries(before).map(entry => [entry.id, entry.heads]) : []);
  const oldRevisions = new Set(before?.revisions.map(revision => revision.id));
  for (const revision of after.revisions) {
    if (!oldRevisions.has(revision.id)) {
      changes.revisions++;
      receivedEntries?.add(revision.entryId);
    }
  }
  for (const { id, heads } of entries(after)) {
    const prior = previous.get(id) ?? [];
    if (heads.length === prior.length && heads.every((head, index) => head.id === prior[index].id)) continue;
    const wasVisible = prior.some(head => !head.content.deleted);
    const visible = heads.some(head => !head.content.deleted);
    const kind = visible ? wasVisible ? 'updated' : 'added' : wasVisible ? 'deleted' : 'history';
    if (kind !== 'history') changes[kind]++;
    if (heads.length > 1) changes.conflicts++;
    onEntry?.({ kind, heads, prior });
  }
  return changes;
}

export function transferReceipt(before: Bundle | null, after: Bundle, includeEntryIds = false): TransferReceipt {
  const receivedEntries = includeEntryIds ? new Set<string>() : undefined;
  const changes = transferChanges(before, after, undefined, receivedEntries);
  return { vaultId: after.header.vaultId, at: new Date().toISOString(), changes,
    ...(receivedEntries?.size ? { entryIds: [...receivedEntries] } : {}) };
}

export function findSavedDraftRevision(
  bundle: Bundle, entryId: string, parents: readonly string[], content: Omit<Content, 'updatedAt' | 'deleted'>
): Revision | undefined {
  return matchingSavedDraft(entryRevisions(bundle, entryId), entryId, parents, content);
}

function matchingSavedDraft(
  candidates: readonly Revision[], entryId: string, parents: readonly string[], content: Omit<Content, 'updatedAt' | 'deleted'>
): Revision | undefined {
  const parentKey = [...parents].sort().join(',');
  const tags = JSON.stringify(content.tags ?? []);
  return candidates.find(revision =>
    revision.entryId === entryId && !revision.content.deleted &&
    revision.content.date === content.date && revision.content.text === content.text &&
    (revision.content.favorite ?? false) === (content.favorite ?? false) && revision.content.mood === content.mood &&
    JSON.stringify(revision.content.tags ?? []) === tags && samePhoto(revision.content.photo, content.photo) &&
    [...revision.parents].sort().join(',') === parentKey);
}

export function createRevision(random: Random, content: Content, entryId?: string, parents: string[] = []): Revision {
  validateContent(content);
  return {
    id: bytesToHex(random(16)), entryId: entryId ?? bytesToHex(random(16)), parents: [...parents].sort(),
    content: { ...content, ...(content.tags ? { tags: [...content.tags] } : {}), ...(content.photo ? { photo: { ...content.photo } } : {}) }
  };
}

export function append(bundle: Bundle, random: Random, content: Content, entryId?: string, parents: string[] = []): Bundle {
  return validateBundle({ ...bundle, revisions: [...bundle.revisions, createRevision(random, content, entryId, parents)] });
}

export function insertRevision(revisions: Revision[], revision: Revision): Revision[] {
  // Stored snapshots are ordered by hexadecimal ID. An imported array may arrive in any order.
  const ordered = revisionsInIdOrder(revisions);
  const next = [...revisions];
  if (!ordered) next.sort((a, b) => a.id.localeCompare(b.id));
  let low = 0;
  let high = next.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (next[mid].id < revision.id) low = mid + 1;
    else high = mid;
  }
  if (next[low]?.id === revision.id) return revisions;
  next.splice(low, 0, revision);
  return next;
}

function applyStoredAdditions(known: Bundle, gate: Gate | null, revisions: Revision[], additions: Revision[]): Bundle {
  const bundle = { ...sharedBundle(known), revisions };
  if (gate) bundle.gate = gate;
  const previousBytes = snapshotSizes.get(known);
  if (previousBytes !== undefined) {
    const headerChange = vaultBytes({ ...bundle, revisions: [] }) - vaultBytes({ ...known, revisions: [] });
    const separators = additions.length - (!known.revisions.length && additions.length ? 1 : 0);
    const revisionChange = additions.reduce((bytes, revision) => bytes + revisionJsonBytes(revision), separators);
    snapshotSizes.set(bundle, previousBytes + headerChange + revisionChange);
  }
  return bundle;
}

// The local store has already validated additions and verified the client's base history.
export function applyVaultRefresh(known: Bundle, { additions, gate }: VaultRefreshDelta): Bundle {
  const revisions = additions.length
    ? [...known.revisions, ...additions].sort((a, b) => a.id.localeCompare(b.id))
    : known.revisions;
  return applyStoredAdditions(known, gate, revisions, additions);
}

// Only the existing snapshot is trusted. A delta can contain children before their parents.
export function mergeRevisionDelta(known: Bundle, incoming: readonly Revision[],
  { sharedIds, rejectExisting = false }: { sharedIds?: ReadonlySet<string>; rejectExisting?: boolean } = {}) {
  const existing = revisionIndex(known.revisions).byId;
  const received = new Map<string, Revision>();
  const additions: Revision[] = [];
  for (const revision of incoming) {
    validateRevision(revision);
    assert(!received.has(revision.id), '记录版本重复或循环');
    received.set(revision.id, revision);
    const prior = existing.get(revision.id);
    if (prior && rejectExisting) throw new Error('记录版本重复或循环');
    if (prior && !sameRevision(prior, revision)) throw new RevisionCollisionError();
    if (!prior) additions.push(revision);
  }
  if (known.revisions.length + additions.length > MAX_REVISIONS) throw new VaultCapacityError('revisions');
  validateRevisionParents(incoming, id => received.get(id) ?? (!sharedIds || sharedIds.has(id) ? existing.get(id) : undefined),
    id => !received.has(id));
  if (!additions.length) return { bundle: known, additions };
  vaultSnapshotBytes(known);
  const bundle = applyVaultRefresh(known, { additions, gate: known.gate ?? null });
  if (vaultSnapshotBytes(bundle) > MAX_BYTES) throw new VaultCapacityError('bytes');
  return { bundle, additions };
}

export function applyRevisionReply(known: Bundle, reply: RevisionCommitReply): RevisionCommitResult {
  if ('bundle' in reply) return reply;
  const { revision, gate } = reply;
  const revisions = insertRevision(known.revisions, revision);
  const bundle = applyStoredAdditions(known, gate, revisions, revisions === known.revisions ? [] : [revision]);
  return { bundle, revision };
}

// The store supplies a validated snapshot. A new revision can only reference existing revisions.
export function applyRevisionCommit(bundle: Bundle | null, commit: RevisionCommit): RevisionCommitResult {
  assert(bundle && commit && bundle.header.vaultId === commit.vaultId, '本机日记本已变化，请重新打开应用');
  if (commit.expectedGateSalt !== undefined) requireCurrentAppLock(bundle.gate, commit.expectedGateSalt);
  assert(typeof commit.reuseDraft === 'boolean', '记录版本格式错误');
  const { revision } = commit;
  validateRevision(revision);
  // A cold single-entry save can scan directly without building a whole index.
  const index = revisionIndexes.get(bundle.revisions);
  const prior = index ? index.byId.get(revision.id) : bundle.revisions.find(existing => existing.id === revision.id);
  if (prior) {
    assert(sameRevision(prior, revision), '版本编号冲突，已停止保存');
    return { bundle, revision: prior };
  }
  if (commit.reuseDraft && !revision.content.deleted) {
    const candidates = index ? index.byEntry.get(revision.entryId) ?? [] : bundle.revisions;
    const saved = matchingSavedDraft(candidates, revision.entryId, revision.parents, revision.content);
    if (saved) return { bundle, revision: saved };
  }
  if (bundle.revisions.length >= MAX_REVISIONS) throw new VaultCapacityError('revisions');
  if (revision.parents.length) {
    if (index) {
      assert(revision.parents.every(id => index.byId.get(id)?.entryId === revision.entryId), '缺少前序版本');
    } else {
      const missing = new Set(revision.parents);
      for (const parent of bundle.revisions) {
        if (parent.entryId === revision.entryId && missing.delete(parent.id) && missing.size === 0) break;
      }
      assert(missing.size === 0, '缺少前序版本');
    }
  }
  const bytes = vaultSnapshotBytes(bundle) + revisionJsonBytes(revision) + (bundle.revisions.length ? 1 : 0);
  if (bytes > MAX_BYTES) throw new VaultCapacityError('bytes');
  const revisions = insertRevision(bundle.revisions, revision);
  const updated = { ...bundle, revisions };
  snapshotSizes.set(updated, bytes);
  return { bundle: updated, revision };
}
export function markdown(bundle: Bundle) {
  return markdownEntries(entries(bundle).map(entry => ({ entry, revisions: entry.heads })));
}

export function markdownMetadataLabel({ tags, favorite, mood }: Pick<Content, 'tags' | 'favorite' | 'mood'>) {
  const labels = [];
  if (tags?.length) labels.push(`标签：${tags.join('、')}`);
  if (favorite) labels.push('已收藏');
  if (mood) labels.push(`心情：${MOOD_LABELS[mood]}`);
  return labels.join(' · ');
}

export function markdownRevision(content: Content, conflictNumber?: number) {
  const heading = `# ${content.date}${conflictNumber ? ` (conflict ${conflictNumber})` : ''}`;
  const { tags, favorite, mood } = content;
  const label = markdownMetadataLabel(content);
  // Escape characters that could end or otherwise invalidate the HTML comment.
  const metadata = label ? `<!-- diary-inbox-meta-v1 ${JSON.stringify({ tags, favorite, mood })
    .replace(/[<>-]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`)} -->\n\n${label}\n\n` : '';
  const body = content.photo && !content.text.trim() ? '［照片日记，原图见 .diary 备份］' : content.text;
  return `${heading}\n\n${metadata}${protectMarkdownBody(body)}\n`;
}

export function markdownEntries(rows: readonly { entry: Entry; revisions: readonly Revision[] }[]) {
  return rows.flatMap(({ entry, revisions }) => revisions.filter(revision => !revision.content.deleted)
    .map(({ content }, index) => markdownRevision(content, entry.heads.length > 1 ? index + 1 : undefined)))
    .join('\n---\n\n');
}
export async function exchange(pairing: Pairing, bundle: Bundle | null, random: Random): Promise<Bundle | null> {
  return exchangeRevisions(pairing, bundle, random);
}

export async function exchangeWithPhotos(pairing: Pairing, bundle: Bundle | null, random: Random,
  loadPhoto: (id: string) => Promise<DiaryPhoto | null>): Promise<{ bundle: Bundle; photos?: BackupPhoto[] } | null> {
  const enabled = pairing.incremental && pairing.photoSync;
  if (!enabled && bundle?.revisions.some(revision => revision.content.photo)) {
    throw new Error('同步照片需要更新电脑端并重新生成配对码');
  }
  const result = await exchangeRevisions(pairing, bundle, random, enabled ? loadPhoto : undefined);
  if (!result) return null;
  if (result.revisions === bundle?.revisions) return { bundle: result };
  const previous = new Set(bundle?.revisions.map(revision => revision.id));
  const references = referencedPhotos(result.revisions.filter(revision => !previous.has(revision.id)));
  if (!references.size) return { bundle: result };
  if (!enabled) throw new Error('同步照片需要更新电脑端并重新生成配对码');
  const photos: BackupPhoto[] = [];
  for (const reference of references.values()) {
    const local = bundle && await loadPhoto(reference.id);
    if (local && samePhoto(local, reference)) {
      photos.push(encodePhoto(local));
      continue;
    }
    const { data } = await syncRequest(pairing, { kind: 'photo-get', vaultId: result.header.vaultId, id: reference.id }, random);
    if (typeof data !== 'string') throw new Error('同步响应缺少照片数据');
    decodePhoto(data, reference);
    photos.push({ id: reference.id, data });
  }
  return { bundle: result, photos };
}

async function exchangeRevisions(pairing: Pairing, bundle: Bundle | null, random: Random,
  loadPhoto?: (id: string) => Promise<DiaryPhoto | null>): Promise<Bundle | null> {
  const photoSync = loadPhoto ? true : undefined;
  if (bundle && pairing.incremental) {
    const vaultId = bundle.header.vaultId;
    const ids = bundle.revisions.map(revision => revision.id).join('');
    const { digestVersion } = pairing;
    const digest = sharedRevisionDigest(bundle.revisions, digestVersion);
    const manifest = await syncRequest(pairing, { kind: 'manifest', vaultId, ids, digest, digestVersion, photoSync }, random);
    if ('missing' in manifest) return mergeSyncResponse(bundle, manifest.missing);
    const missing = parseRevisionIds(manifest.needed);
    const additions = bundle.revisions.filter(revision => missing.has(revision.id));
    assert(additions.length === missing.size, '同步版本清单不匹配');
    const common = bundle.revisions.filter(revision => !missing.has(revision.id));
    const references = referencedPhotos(additions);
    if (references.size && !loadPhoto) throw new Error('同步照片需要更新电脑端并重新生成配对码');
    if (loadPhoto && references.size) {
      const sharedPhotos = referencedPhotos(common);
      for (const reference of references.values()) {
        if (samePhoto(reference, sharedPhotos.get(reference.id))) continue;
        const photo = await loadPhoto(reference.id);
        if (!photo || !samePhoto(photo, reference)) throw new Error('缺少日记照片，无法完成同步');
        await syncRequest(pairing, { kind: 'photo-put', vaultId, reference, data: encodePhoto(photo).data }, random);
      }
    }
    const result = await syncRequest(pairing, { kind: 'delta', vaultId, ids, revisions: additions, digestVersion, photoSync,
      digest: additions.length ? sharedRevisionDigest(common, digestVersion) : digest }, random);
    return mergeSyncResponse(bundle, result.missing);
  }
  const result = await syncRequest(pairing, {
    bundle: bundle ? sharedBundle(bundle) : null, photoSync, ...(bundle ? { reply: 'missing' } : {})
  }, random);
  if ('missing' in result) {
    assert(bundle, '同步响应格式错误');
    return mergeSyncResponse(bundle, result.missing);
  }
  return result.bundle === null ? null : sharedBundle(validateBundle(result.bundle));
}

function mergeSyncResponse(bundle: Bundle, missing: unknown): Bundle {
  assert(Array.isArray(missing), '同步响应格式错误');
  if (missing.length === 0) return revisionsInIdOrder(bundle.revisions) ? sharedBundle(bundle)
    : { ...sharedBundle(bundle), revisions: [...bundle.revisions].sort((a, b) => a.id.localeCompare(b.id)) };
  const shared = sharedBundle(bundle);
  const size = vaultSnapshotBytes(bundle) - (vaultBytes({ ...bundle, revisions: [] }) - vaultBytes({ ...shared, revisions: [] }));
  snapshotSizes.set(shared, size);
  return mergeRevisionDelta(shared, missing, { rejectExisting: true }).bundle;
}

async function syncRequest(pairing: Pairing, payload: object, random: Random) {
  const requestId = bytesToHex(random(16));
  const body = JSON.stringify(packTransport(pairing.token, { requestId, ...payload }, random, 'request'));
  // React Native provides AbortController, but its AbortSignal has no timeout method.
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 15000);
  let receiving = false;
  let status: number;
  let text: string;
  try {
    const response = await fetch(pairing.url + '/sync', {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body
    });
    status = response.status;
    receiving = true;
    if (!response.ok && status !== 413) {
      // Avoid holding a network connection open for an error body that we do not use.
      controller.abort();
      text = '';
    } else {
      text = await response.text();
    }
  } catch {
    if (controller.signal.aborted) throw new Error('同步超时，请检查连接后重试');
    if (receiving) throw new Error('同步响应没有收完整，请检查连接后重试');
    throw new Error('连接不到电脑，请检查同一 Wi-Fi、电脑服务和防火墙后重试');
  } finally {
    clearTimeout(deadline);
  }
  if (status === 401) throw new SyncPairingError('配对码已失效。请在电脑生成新配对码，再扫码或粘贴新的配对信息。');
  if (status === 425) throw new Error('上次同步的响应未收到，请重试同步');
  if (status === 429) throw new Error('配对尝试过多，请稍后再试');
  if (status === 409) throw new VaultMismatchError();
  if (status === 412) throw new Error('同步照片需要更新两端并重新生成配对码');
  if (status === 422) {
    throw new RevisionCollisionError('两端有相同编号的日记版本，但内容不一致。同步已停止，两端的记录均保留。');
  }
  if (status === 413) {
    let capacity: unknown;
    try { capacity = JSON.parse(text)?.capacity; } catch { /* The server may have returned a generic HTTP error. */ }
    if (capacity === 'bytes' || capacity === 'revisions') throw new VaultCapacityError(capacity);
  }
  if (status < 200 || status >= 300) throw new Error('电脑未接受同步，请核对日记本和容量后重试');
  assert(text.length <= MAX_SYNC_MESSAGE, '同步响应过大');
  let result: Record<string, unknown>;
  try {
    result = unpackTransport(pairing.token, JSON.parse(text), 'response') as Record<string, unknown>;
  } catch {
    throw new SyncPairingError('无法验证电脑的同步响应。请在电脑生成新配对码，再扫码或粘贴新的配对信息。');
  }
  assert(result?.requestId === requestId, '同步响应不匹配');
  return result;
}

export function validDate(date: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}
export function localDate(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
function isHex(value: unknown, bytes?: number): value is string {
  return typeof value === 'string' && /^(?:[0-9a-f]{2})+$/.test(value) && (!bytes || value.length === bytes * 2);
}
const dec = new TextDecoder('utf-8', { fatal: true });
function seal(key: Uint8Array, bytes: Uint8Array, associated: Uint8Array, random: Random): Sealed {
  const nonce = random(12);
  return { nonce: bytesToHex(nonce), ciphertext: bytesToHex(gcm(key, nonce, associated).encrypt(bytes)) };
}
function open(key: Uint8Array, s: Sealed, associated: Uint8Array): Uint8Array {
  return gcm(key, hexToBytes(s.nonce), associated).decrypt(hexToBytes(s.ciphertext));
}
export function parsePairing(text: string): Pairing {
  const p = JSON.parse(text) as Pairing;
  const url = new URL(p.url);
  const octets = url.hostname.split('.').map(Number);
  assert(octets.length === 4 && octets.every(n => Number.isInteger(n) && n >= 0 && n <= 255) &&
    (octets[0] === 10 || octets[0] === 192 && octets[1] === 168 || octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31 || url.hostname === '127.0.0.1'), '只允许局域网 IPv4 地址');
  assert(url.protocol === 'http:' && url.pathname === '/' && !url.username && !url.password && !url.search && !url.hash && isHex(p.token, 32), '配对信息无效');
  assert(p.expires === undefined || (Number.isSafeInteger(p.expires) && p.expires > 0), '配对有效期无效');
  return { url: url.origin, token: p.token, ...(p.incremental === true ? { incremental: true } : {}),
    ...(p.incremental === true && p.digestVersion === 2 ? { digestVersion: 2 } : {}),
    ...(p.incremental === true && p.photoSync === true ? { photoSync: true } : {}),
    ...(p.expires !== undefined ? { expires: p.expires } : {}) };
}
export function packTransport(token: string, payload: unknown, random: Random, direction: 'request' | 'response'): Sealed {
  return seal(hexToBytes(token), enc.encode(JSON.stringify(payload)), enc.encode(`diary-pair-v1-${direction}`), random);
}
export function unpackTransport(token: string, payload: unknown, direction: 'request' | 'response'): unknown {
  const s = payload as Sealed;
  assert(s && isHex(s.nonce, 12) && isHex(s.ciphertext) && s.ciphertext.length >= 32 && s.ciphertext.length <= MAX_SYNC_MESSAGE, '同步消息格式错误');
  return JSON.parse(dec.decode(open(hexToBytes(token), s, enc.encode(`diary-pair-v1-${direction}`))));
}
