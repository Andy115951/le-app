import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { applyGateChange, applyRevisionCommit, hashSortedRevisionIds, MAX_REVISIONS, mergeRevisionDelta, parseRevisionIds, revisionHistoryFingerprint, sharedBundle,
  sharedRevisionDigest, transferReceipt, unlock, validateBundle, requireCurrentAppLock, RevisionCollisionError, VaultMismatchError,
  type Bundle, type DesktopSyncStatus, type Gate, type GateChange, type KnownVault, type Revision, type RevisionCommit, type Store, type TagRenameCommit,
  type TransferReceipt, type VaultRefreshReply } from '../src/core.ts';
import { decodeChangedVault, decodeLegacyVault, decodeVault, encodeGate, hasLegacyVault, insertVault, planBackupWrite, planMarkdownWrite, planTagRenameWrite, planVaultWrite,
  readChangedVault, readLegacyVault, readVault, revisionInserts, updateVaultGate, vaultSchema, type ChangedVaultRow, type VaultRow } from '../src/sqlite-vault.ts';
import { photoInsert, readPhotoReference, referencedPhotos, samePhoto, sqlitePhotos, type DiaryPhoto, type PhotoReference } from '../src/photo-storage.ts';
import { backupPhotoInserts, type BackupPhoto } from '../src/diary-backup.ts';

export class DesktopStore implements Store {
  private db: DatabaseSync;
  private closed = false;
  private snapshotCache?: { dataVersion: number; bundle: Bundle };
  readonly photos = sqlitePhotos({
    insert: async (sql, args) => Number(this.db.prepare(sql).run(...args).changes),
    get: async (sql, id) => this.db.prepare(sql).get(id) as DiaryPhoto | undefined
  });
  constructor(filename: string) {
    this.db = new DatabaseSync(filename);
    try {
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
      this.transaction(() => {
        this.db.exec(vaultSchema);
        this.db.exec('CREATE TABLE IF NOT EXISTS sync_receipt (id INTEGER PRIMARY KEY CHECK(id=1), receipt TEXT NOT NULL)');
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS sync_received (id INTEGER PRIMARY KEY CHECK(id=1), receipt TEXT NOT NULL);
          INSERT OR IGNORE INTO sync_received(id, receipt)
            SELECT id, receipt FROM sync_receipt
            WHERE CASE WHEN json_valid(receipt) THEN json_extract(receipt, '$.changes.revisions') > 0 ELSE 0 END;
        `);
        if (!this.db.prepare(hasLegacyVault).get()) return;
        const legacy = this.db.prepare(readLegacyVault).get() as { bundle: string } | undefined;
        if (legacy) this.writeMerge(this.snapshot(), decodeLegacyVault(legacy.bundle));
        this.db.exec('DROP TABLE vault');
      });
    } catch (error) {
      this.close();
      throw error;
    }
  }
  private transaction<T>(job: () => T): T {
    // Any local write can change the snapshot. A snapshot-aware write installs its successor after commit.
    const previous = this.snapshotCache;
    this.snapshotCache = undefined;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = job();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      this.snapshotCache = previous;
      throw error;
    }
  }
  private snapshot(): Bundle | null {
    return decodeVault(this.db.prepare(readVault).get() as VaultRow | undefined);
  }
  private writeSnapshot<T>(job: (before: Bundle | null) => { bundle: Bundle; result: T }): T {
    const previous = this.snapshotCache;
    const saved = this.transaction(() => {
      const dataVersion = this.dataVersion();
      const before = previous?.dataVersion === dataVersion ? previous.bundle : this.snapshot();
      return { ...job(before), dataVersion };
    });
    this.snapshotCache = { dataVersion: saved.dataVersion, bundle: saved.bundle };
    return saved.result;
  }
  private dataVersion() {
    // Only commits by other connections change this value. Our write transactions invalidate the cache.
    const row = this.db.prepare('PRAGMA data_version').get() as { data_version: number };
    return row.data_version;
  }
  private writeMerge(before: Bundle | null, incoming: Bundle): Bundle {
    const { bundle, additions } = planVaultWrite(before, incoming);
    if (!before) this.db.prepare(insertVault).run(JSON.stringify(bundle.header), encodeGate(bundle));
    for (const { sql, params } of revisionInserts(additions)) this.db.prepare(sql).run(...params);
    return bundle;
  }
  async load(): Promise<Bundle | null> {
    const dataVersion = this.dataVersion();
    if (this.snapshotCache?.dataVersion === dataVersion) return this.snapshotCache.bundle;
    const bundle = this.snapshot();
    this.snapshotCache = bundle ? { dataVersion, bundle } : undefined;
    return bundle;
  }
  loadForClient(known: KnownVault & { knownHistory?: unknown }): VaultRefreshReply {
    if (!known || typeof known.vaultId !== 'string' || !/^[a-f0-9]{32}$/.test(known.vaultId) ||
      !Number.isSafeInteger(known.revisionCount) || known.revisionCount < 0 || known.revisionCount > MAX_REVISIONS ||
      (known.gate !== null && (!known.gate || typeof known.gate.salt !== 'string' || typeof known.gate.verifier !== 'string'))) {
      throw new Error('无效的日记刷新请求');
    }
    const gate = known.gate === null ? null : JSON.stringify(known.gate);
    if (known.knownHistory !== undefined) {
      if (typeof known.knownHistory !== 'string' || !/^[a-f0-9]{64}$/.test(known.knownHistory)) {
        throw new Error('无效的日记刷新请求');
      }
      return this.loadDelta(known, gate, known.knownHistory);
    }
    const row = this.db.prepare(readChangedVault).get(known.vaultId, gate, known.revisionCount) as ChangedVaultRow | undefined;
    return decodeChangedVault(row);
  }
  private loadDelta(known: KnownVault, gate: string | null, fingerprint: string): VaultRefreshReply {
    this.db.exec('BEGIN');
    try {
      const current = this.db.prepare("SELECT json_extract(header, '$.vaultId') AS vaultId, gate FROM diary_vault WHERE id=1")
        .get() as { vaultId: string; gate: string | null } | undefined;
      if (!current) return { missing: true };
      if (current.vaultId !== known.vaultId) return this.snapshot();

      // Rows are appended even when a revision sorts earlier by ID. Verify the whole prefix
      // before using its boundary, including after a restart, migration or external write.
      const boundary = known.revisionCount === 0 ? null : this.db.prepare(`
        SELECT rowid AS position FROM diary_revision ORDER BY rowid LIMIT 1 OFFSET ?
      `).get(known.revisionCount - 1) as { position: number } | undefined;
      if (boundary === undefined) return this.snapshot();
      const prefix = boundary === null ? '' : (this.db.prepare(`
        SELECT group_concat(id, '') AS ids FROM (SELECT id FROM diary_revision WHERE rowid <= ? ORDER BY id)
      `).get(boundary.position) as { ids: string }).ids;
      if (hashSortedRevisionIds(prefix) !== fingerprint) return this.snapshot();

      const rows = boundary === null
        ? this.db.prepare('SELECT revision FROM diary_revision ORDER BY id').all()
        : this.db.prepare('SELECT revision FROM diary_revision WHERE rowid > ? ORDER BY id').all(boundary.position);
      if (rows.length === 0 && current.gate === gate) return null;
      const additions = rows.map(row => JSON.parse(row.revision as string) as Revision);
      return { additions, gate: current.gate === null ? null : JSON.parse(current.gate) as Gate };
    } finally {
      this.db.exec('ROLLBACK');
    }
  }
  private writeBackupPhotos(incoming: Bundle, photos: BackupPhoto[]) {
    for (const { photo, sql, args } of backupPhotoInserts(incoming, photos)) {
      this.db.prepare(sql).run(...args);
      if (!samePhoto(this.db.prepare(readPhotoReference).get(photo.id) as PhotoReference | undefined, photo)) {
        throw new Error('本机无法存入备份中的照片，请检查剩余容量');
      }
    }
  }
  async merge(incoming: Bundle, _known?: Bundle, photos?: BackupPhoto[]): Promise<Bundle> {
    return this.transaction(() => {
      const before = this.snapshot();
      if (photos !== undefined) {
        if (before) throw new Error('请在日记本内预览并导入照片备份');
        validateBundle(incoming);
        this.writeBackupPhotos(incoming, photos);
      }
      return this.writeMerge(before, incoming);
    });
  }
  async importBackup(incoming: Bundle, expectedHistory: string, expectedGateSalt: string | null, photos?: BackupPhoto[]) {
    return this.transaction(() => {
      const { bundle, additions, receipt } = planBackupWrite(this.snapshot(), incoming, expectedHistory, expectedGateSalt);
      if (receipt && photos !== undefined) this.writeBackupPhotos(incoming, photos);
      for (const { sql, params } of revisionInserts(additions)) this.db.prepare(sql).run(...params);
      return { bundle, receipt };
    });
  }
  async importMarkdown(incoming: Bundle, selectedIds: readonly string[] | undefined, expectedGateSalt: string | null) {
    return this.transaction(() => {
      const { bundle, additions, skipped } = planMarkdownWrite(this.snapshot(), incoming, selectedIds, expectedGateSalt);
      for (const { sql, params } of revisionInserts(additions)) this.db.prepare(sql).run(...params);
      return { bundle, added: additions.length, skipped };
    });
  }
  async renameTag(commit: TagRenameCommit, expectedGateSalt: string | null) {
    return this.transaction(() => {
      const { bundle, additions, applied } = planTagRenameWrite(this.snapshot(), commit, randomBytes, expectedGateSalt);
      for (const { sql, params } of revisionInserts(additions)) this.db.prepare(sql).run(...params);
      return { bundle, applied };
    });
  }
  async commitRevision(commit: RevisionCommit, _known?: Bundle, photoBytes?: Uint8Array) {
    return this.saveRevision(commit, undefined, photoBytes).result;
  }
  async saveEditorPhoto(vaultId: unknown, expectedGateSalt: unknown, data: ReturnType<typeof photoInsert>) {
    return this.writeSnapshot(before => {
      if (!before || before.header.vaultId !== vaultId) throw new VaultMismatchError();
      requireCurrentAppLock(before.gate, expectedGateSalt);
      const { photo, sql, args } = data;
      this.db.prepare(sql).run(...args);
      if (!samePhoto(this.db.prepare(readPhotoReference).get(photo.id) as PhotoReference | undefined, photo)) {
        throw new Error('本机照片超过 128 MiB 容量上限');
      }
      return { bundle: before, result: photo };
    });
  }
  async commitRevisionForClient(commit: RevisionCommit, knownHistory: unknown) {
    const { result, matches } = this.saveRevision(commit, knownHistory);
    return matches ? { revision: result.revision, gate: result.bundle.gate ?? null } : result;
  }
  private saveRevision(commit: RevisionCommit, knownHistory: unknown, photoBytes?: Uint8Array) {
    return this.writeSnapshot(before => {
      const { bundle, revision } = applyRevisionCommit(before, commit);
      if (photoBytes) {
        if (!revision.content.photo) throw new Error('日记版本缺少照片引用');
        const { sql, args } = photoInsert(photoBytes, revision.content.photo);
        this.db.prepare(sql).run(...args);
      }
      if (revision.content.photo) {
        const saved = this.db.prepare(readPhotoReference).get(revision.content.photo.id) as PhotoReference | undefined;
        if (!samePhoto(saved, revision.content.photo)) throw new Error('照片未保存，请检查附件和存储空间');
      }
      if (bundle !== before) {
        for (const { sql, params } of revisionInserts([revision])) this.db.prepare(sql).run(...params);
      }
      const matches = !!before && typeof knownHistory === 'string' && knownHistory === revisionHistoryFingerprint(before);
      return { bundle, result: { result: { bundle, revision }, matches } };
    });
  }
  async receive(incoming: Bundle): Promise<Bundle> {
    return this.writeSnapshot(before => {
      const bundle = this.writeReceived(before, incoming);
      return { bundle, result: bundle };
    });
  }
  private writeReceived(before: Bundle | null, incoming: Bundle): Bundle {
    const combined = this.writeMerge(before, incoming);
    this.recordSyncReceipt(before, combined);
    return combined;
  }
  private recordSyncReceipt(before: Bundle | null, after: Bundle) {
    const receipt = transferReceipt(before, after, true);
    const json = JSON.stringify(receipt);
    this.db.prepare('INSERT INTO sync_receipt(id,receipt) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET receipt=excluded.receipt').run(json);
    if (receipt.changes.revisions > 0) {
      this.db.prepare('INSERT INTO sync_received(id,receipt) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET receipt=excluded.receipt').run(json);
    }
  }
  syncManifest(vaultId: string, ids: unknown) {
    const known = parseRevisionIds(ids);
    const dataVersion = this.dataVersion();
    if (this.snapshotCache?.dataVersion === dataVersion) {
      const { header, revisions } = this.snapshotCache.bundle;
      if (header.vaultId !== vaultId) throw new VaultMismatchError();
      for (const { id } of revisions) known.delete(id);
      return [...known].join('');
    }
    const header = this.db.prepare("SELECT json_extract(header, '$.vaultId') AS vaultId FROM diary_vault WHERE id=1")
      .get() as { vaultId: string } | undefined;
    if (header && header.vaultId !== vaultId) throw new VaultMismatchError();
    for (const { id } of this.db.prepare('SELECT id FROM diary_revision').iterate()) known.delete(id as string);
    return [...known].join('');
  }
  hasPhotoReference(id?: string) {
    const where = "WHERE json_type(revision, '$.content.photo') = 'object'";
    return id === undefined ? !!this.db.prepare(`SELECT 1 FROM diary_revision ${where} LIMIT 1`).get()
      : !!this.db.prepare(`SELECT 1 FROM diary_revision ${where} AND json_extract(revision, '$.content.photo.id') = ? LIMIT 1`).get(id);
  }
  receiveDelta(vaultId: string, ids: unknown, revisions: Revision[], digest: unknown, digestVersion?: 2,
    stagedPhotos?: ReadonlyMap<string, ReturnType<typeof photoInsert>>) {
    const known = parseRevisionIds(ids);
    if (!Array.isArray(revisions) || revisions.length > known.size || typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest)) {
      throw new Error('同步版本清单无效');
    }
    return this.writeSnapshot(before => {
      if (before && before.header.vaultId !== vaultId) throw new VaultMismatchError();
      if (before && revisions.length === 0 && before.revisions.length === known.size &&
        before.revisions.every(revision => known.has(revision.id))) {
        if (sharedRevisionDigest(before.revisions, digestVersion) !== digest) throw new RevisionCollisionError();
        this.recordSyncReceipt(before, before);
        return { bundle: before, result: [] };
      }
      const sent = new Set<string>();
      for (const revision of revisions) {
        if (!known.has(revision?.id) || sent.has(revision.id)) throw new Error('同步版本清单无效');
        sent.add(revision.id);
      }
      const existing = before?.revisions ?? [];
      const common = existing.length === known.size - sent.size && existing.every(revision => known.has(revision.id) && !sent.has(revision.id))
        ? existing : existing.filter(revision => known.has(revision.id) && !sent.has(revision.id));
      if (common.length + sent.size !== known.size) {
        throw new Error('同步版本清单无效');
      }
      if (sharedRevisionDigest(common, digestVersion) !== digest) throw new RevisionCollisionError();
      if (before && revisions.length === 0) {
        this.recordSyncReceipt(before, before);
        return { bundle: before, result: before.revisions.filter(revision => !known.has(revision.id)) };
      }
      if (!before) {
        const incoming: Bundle = { format: 'diary-inbox', header: { version: 2, vaultId }, revisions };
        validateBundle(incoming);
        this.applyStagedPhotos(revisions, stagedPhotos);
        const bundle = this.writeReceived(null, incoming);
        return { bundle, result: [] };
      }
      const sharedIds = new Set(common.map(revision => revision.id));
      const { bundle, additions } = mergeRevisionDelta(before, revisions, { sharedIds });
      this.applyStagedPhotos(additions, stagedPhotos);
      for (const { sql, params } of revisionInserts(additions)) this.db.prepare(sql).run(...params);
      this.recordSyncReceipt(before, bundle);
      return { bundle, result: bundle.revisions.filter(revision => !known.has(revision.id)) };
    });
  }
  private applyStagedPhotos(revisions: readonly Revision[], stagedPhotos?: ReadonlyMap<string, ReturnType<typeof photoInsert>>) {
    if (!stagedPhotos) return;
    for (const reference of referencedPhotos(revisions).values()) {
      const staged = stagedPhotos.get(reference.id);
      if (!staged) continue;
      if (!samePhoto(staged.photo, reference)) throw new Error('照片引用不一致');
      this.db.prepare(staged.sql).run(...staged.args);
    }
  }
  syncStatus(): DesktopSyncStatus | null {
    // Read the count, lock identifier and receipt without reading revision bodies.
    const row = this.db.prepare(`
      SELECT json_extract(header, '$.vaultId') AS vaultId,
        (SELECT count(*) FROM diary_revision) AS revisionCount,
        json_extract(gate, '$.salt') AS gateSalt,
        (SELECT receipt FROM sync_receipt WHERE id=1) AS receipt,
        (SELECT receipt FROM sync_received WHERE id=1) AS lastReceived
      FROM diary_vault WHERE id=1
    `).get() as Omit<DesktopSyncStatus, 'receipt' | 'lastReceived'> & { receipt: string | null; lastReceived: string | null } | undefined;
    if (!row) return null;
    const { lastReceived, receipt: latest, ...status } = row;
    const receipt = latest === null ? null : JSON.parse(latest) as TransferReceipt;
    const previous = receipt?.changes?.revisions === 0 && lastReceived !== null ? JSON.parse(lastReceived) as TransferReceipt : undefined;
    return { ...status, receipt, ...(previous?.vaultId === status.vaultId ? { lastReceived: previous } : {}) };
  }
  async updateGate(change: GateChange, password: string): Promise<Bundle> {
    return this.transaction(() => {
      const current = this.snapshot();
      if (!current) throw new Error('本机日记本不存在');
      unlock(current, password);
      const updated = applyGateChange(current, change);
      this.db.prepare(updateVaultGate).run(encodeGate(updated));
      return updated;
    });
  }
  close() { if (!this.closed) { this.db.close(); this.closed = true; } }
}
