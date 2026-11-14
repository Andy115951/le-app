import * as SQLite from 'expo-sqlite';
import SQLiteStorage from 'expo-sqlite/kv-store';
import * as Crypto from 'expo-crypto';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { AppState, Linking, PermissionsAndroid, Platform } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
import { applyGateChange, applyRevisionCommit, mergeRevisionDelta, requireCurrentAppLock, unlock, validateBundle, MAX_BYTES, VaultMismatchError, type Store, type Bundle, type GateChange } from './core';
import { decodeChangedVault, decodeLegacyVault, decodeVault, encodeGate, hasLegacyVault, insertVault, planBackupWrite, planMarkdownWrite, planTagRenameWrite, planVaultWrite,
  readChangedVault, readLegacyVault, readVault, revisionInserts, updateVaultGate, vaultSchema, type ChangedVaultRow, type VaultRow } from './sqlite-vault';
import type { ScreenLock } from './screen-lock';
import type { DiaryReminder } from './reminder';
import { encodePhoto, MAX_PHOTO_BYTES, photoInsert, readPhotoReference, samePhoto, sqlitePhotos, type DiaryPhoto, type PhotoReference } from './photo-storage';
import { backupPhotoInserts, MAX_BACKUP_BYTES, serializeDiaryBackup, type BackupPhoto } from './diary-backup';
import type { DraftStorage } from './working-drafts';

export const random = (n: number) => Crypto.getRandomBytes(n);
export function listenForSharedText(onText: (text: string) => void) {
  if (Platform.OS !== 'android') return () => {};
  const receive = () => {
    let payloads: ReturnType<typeof Sharing.getSharedPayloads>;
    try {
      payloads = Sharing.getSharedPayloads();
      if (!payloads.length) return;
      Sharing.clearSharedPayloads();
    } catch {
      return;
    }
    for (const payload of payloads) {
      if (payload.mimeType === 'text/plain' && (payload.shareType === 'text' || payload.shareType === 'url') &&
        typeof payload.value === 'string' && payload.value.trim()) onText(payload.value);
    }
  };
  const link = Linking.addEventListener('url', receive);
  const state = AppState.addEventListener('change', next => { if (next === 'active') receive(); });
  receive();
  return () => { link.remove(); state.remove(); };
}
export const draftStorage: DraftStorage = {
  keys: () => SQLiteStorage.getAllKeysSync(),
  get: key => SQLiteStorage.getItemSync(key),
  set: (key, value) => SQLiteStorage.setItemSync(key, value),
  remove: key => { SQLiteStorage.removeItemSync(key); }
};
export async function openDraftOwner(_id: string): Promise<string | undefined> {
  return undefined;
}
export async function changeRecoveredDraft<T>(_id: string, change: (isOpen: (owner: string) => boolean) => T): Promise<T> {
  return change(() => false);
}
export async function changeSavedFilters<T>(_vaultId: string, change: () => T): Promise<T> {
  return change();
}
export const screenLock = requireOptionalNativeModule<ScreenLock>('DiaryScreenLock');
export const diaryReminder = requireOptionalNativeModule<DiaryReminder>('DiaryReminder');

export async function requestReminderPermission() {
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return true;
  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  return await PermissionsAndroid.check(permission) ||
    await PermissionsAndroid.request(permission) === PermissionsAndroid.RESULTS.GRANTED;
}
let db: Promise<SQLite.SQLiteDatabase> | undefined;
let writes: Promise<unknown> = Promise.resolve();

async function readSnapshot(connection: SQLite.SQLiteDatabase): Promise<Bundle | null> {
  return decodeVault(await connection.getFirstAsync<VaultRow>(readVault));
}

function readChangedSnapshot(connection: SQLite.SQLiteDatabase, known: Bundle) {
  return connection.getFirstAsync<ChangedVaultRow>(readChangedVault,
    known.header.vaultId, encodeGate(known), known.revisions.length);
}

async function writeMerge(connection: SQLite.SQLiteDatabase, before: Bundle | null, incoming: Bundle): Promise<Bundle> {
  const { bundle, additions } = planVaultWrite(before, incoming);
  if (!before) await connection.runAsync(insertVault, JSON.stringify(bundle.header), encodeGate(bundle));
  for (const { sql, params } of revisionInserts(additions)) await connection.runAsync(sql, params);
  return bundle;
}

async function openDatabase() {
  const connection = await SQLite.openDatabaseAsync('diary.sqlite');
  try {
    await connection.execAsync('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;');
    await connection.withExclusiveTransactionAsync(async tx => {
      await tx.execAsync(vaultSchema);
      if (!await tx.getFirstAsync(hasLegacyVault)) return;
      const legacy = await tx.getFirstAsync<{ bundle: string }>(readLegacyVault);
      if (legacy) await writeMerge(tx, await readSnapshot(tx), decodeLegacyVault(legacy.bundle));
      await tx.execAsync('DROP TABLE vault');
    });
    return connection;
  } catch (error) {
    await connection.closeAsync();
    throw error;
  }
}

function database() {
  return db ??= openDatabase().catch(error => {
    db = undefined;
    throw error;
  });
}

export const photos = sqlitePhotos({
  insert: (sql, args) => write(async tx => (await tx.runAsync(sql, args)).changes),
  get: async (sql, id) => (await database()).getFirstAsync<DiaryPhoto>(sql, id)
});

export const backupFileContents = (bundle: Bundle) => serializeDiaryBackup(bundle, photos.load);

async function writeBackupPhotos(tx: SQLite.SQLiteDatabase, bundle: { revisions: readonly Bundle['revisions'][number][] }, photos: BackupPhoto[]) {
  for (const { photo, sql, args } of backupPhotoInserts(bundle, photos)) {
    await tx.runAsync(sql, args);
    const saved = await tx.getFirstAsync<PhotoReference>(readPhotoReference, photo.id);
    if (!samePhoto(saved ?? undefined, photo)) throw new Error('本机无法存入备份中的照片，请检查剩余容量');
  }
}
export const loadSyncPhoto = photos.load;

export async function pickDiaryPhoto(): Promise<Uint8Array | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: ['image/jpeg', 'image/png'], copyToCacheDirectory: true });
  if (result.canceled) return null;
  const file = new File(result.assets[0].uri);
  try {
    if (file.size > MAX_PHOTO_BYTES) throw new Error('单张照片不能超过 5 MiB');
    return await file.bytes();
  } finally { file.delete(); }
}

export async function saveEditorPhoto(bundle: Bundle, bytes: Uint8Array) {
  return write(async tx => {
    const row = await readChangedSnapshot(tx, bundle);
    const current = row?.revisions === null ? bundle : decodeChangedVault(row);
    if (!current || current.header.vaultId !== bundle.header.vaultId) throw new VaultMismatchError();
    requireCurrentAppLock(current.gate, bundle.gate?.salt ?? null);
    const { photo, sql, args } = photoInsert(bytes);
    await tx.runAsync(sql, args);
    const saved = await tx.getFirstAsync<PhotoReference>(readPhotoReference, photo.id);
    if (!samePhoto(saved ?? undefined, photo)) throw new Error('本机照片超过 128 MiB 容量上限');
    return photo;
  });
}

export async function readEditorPhotoUrl(_bundle: Bundle, reference: PhotoReference) {
  const photo = await readEditorPhoto(_bundle, reference);
  return `data:${photo.mime};base64,${encodePhoto(photo).data}`;
}

export async function readEditorPhoto(bundle: Bundle, reference: PhotoReference): Promise<DiaryPhoto> {
  const photo = await photos.load(reference.id);
  if (!photo || !samePhoto(photo, reference)) throw new Error('找不到这张照片');
  const current = await (await database()).getFirstAsync<{ vaultId: string; gate: string | null }>(
    "SELECT json_extract(header, '$.vaultId') AS vaultId, gate FROM diary_vault WHERE id=1"
  );
  if (current?.vaultId !== bundle.header.vaultId) throw new VaultMismatchError();
  requireCurrentAppLock(current.gate === null ? undefined : JSON.parse(current.gate), bundle.gate?.salt ?? null);
  return photo;
}

function write<T>(job: (connection: SQLite.SQLiteDatabase) => Promise<T>): Promise<T> {
  const next = writes.catch(() => {}).then(async () => {
    const connection = await database();
    let result!: T;
    await connection.withExclusiveTransactionAsync(async tx => { result = await job(tx); });
    return result;
  });
  writes = next;
  return next;
}

function updateGate(change: GateChange, authorize: (current: Bundle) => void | Promise<void>) {
  return write(async tx => {
    const current = await readSnapshot(tx);
    if (!current) throw new Error('本机日记本不存在');
    const updated = applyGateChange(current, change);
    await authorize(current);
    await tx.runAsync(updateVaultGate, encodeGate(updated));
    return updated;
  });
}

export const store: Store = {
  async load() { return readSnapshot(await database()); },
  async loadChanged(known) {
    const row = await readChangedSnapshot(await database(), known);
    return row ? decodeChangedVault(row) : { missing: true };
  },
  merge: (bundle, known, photos) => write(async tx => {
    if (photos !== undefined) {
      if (await readSnapshot(tx)) throw new Error('请在日记本内预览并导入照片备份');
      validateBundle(bundle);
      await writeBackupPhotos(tx, bundle, photos);
      return writeMerge(tx, null, bundle);
    }
    if (!known) return writeMerge(tx, await readSnapshot(tx), bundle);
    const row = await readChangedSnapshot(tx, known);
    return writeMerge(tx, row?.revisions === null ? known : decodeChangedVault(row), bundle);
  }),
  mergeSyncedRevisions: (known, revisions, expectedGateSalt, photos) => write(async tx => {
    const row = await readChangedSnapshot(tx, known);
    const before = row?.revisions === null ? known : decodeChangedVault(row);
    if (before?.header.vaultId !== known.header.vaultId) throw new VaultMismatchError();
    requireCurrentAppLock(before.gate, expectedGateSalt);
    const { bundle, additions } = mergeRevisionDelta(before, revisions);
    if (photos) await writeBackupPhotos(tx, { revisions }, photos);
    for (const { sql, params } of revisionInserts(additions)) await tx.runAsync(sql, params);
    return bundle;
  }),
  importBackup: (incoming, expectedHistory, expectedGateSalt, photos) => write(async tx => {
    const { bundle, additions, receipt } = planBackupWrite(await readSnapshot(tx), incoming, expectedHistory, expectedGateSalt);
    if (receipt && photos !== undefined) await writeBackupPhotos(tx, incoming, photos);
    for (const { sql, params } of revisionInserts(additions)) await tx.runAsync(sql, params);
    return { bundle, receipt };
  }),
  importMarkdown: (incoming, selectedIds, expectedGateSalt) => write(async tx => {
    const { bundle, additions, skipped } = planMarkdownWrite(await readSnapshot(tx), incoming, selectedIds, expectedGateSalt);
    for (const { sql, params } of revisionInserts(additions)) await tx.runAsync(sql, params);
    return { bundle, added: additions.length, skipped };
  }),
  renameTag: (commit, expectedGateSalt) => write(async tx => {
    const { bundle, additions, applied } = planTagRenameWrite(await readSnapshot(tx), commit, random, expectedGateSalt);
    for (const { sql, params } of revisionInserts(additions)) await tx.runAsync(sql, params);
    return { bundle, applied };
  }),
  commitRevision: (commit, known, photoBytes) => write(async tx => {
    const row = await readChangedSnapshot(tx, known);
    // In this vault revisions only append. A matching header, gate, and count
    // let us reuse the validated session snapshot inside the write transaction.
    const before = row?.revisions === null ? known : decodeChangedVault(row);
    const { bundle, revision } = applyRevisionCommit(before, commit);
    if (photoBytes) {
      if (!revision.content.photo) throw new Error('日记版本缺少照片引用');
      const { sql, args } = photoInsert(photoBytes, revision.content.photo);
      await tx.runAsync(sql, args);
    }
    if (revision.content.photo) {
      const saved = await tx.getFirstAsync<PhotoReference>(readPhotoReference, revision.content.photo.id);
      if (!samePhoto(saved ?? undefined, revision.content.photo)) throw new Error('照片未保存，请检查附件和存储空间');
    }
    if (bundle !== before) {
      for (const { sql, params } of revisionInserts([revision])) await tx.runAsync(sql, params);
    }
    return { bundle, revision };
  }),
  updateGate: (change, password) => updateGate(change, current => unlock(current, password))
};
export function resetAppPassword(change: GateChange, authorization: string) {
  return updateGate(change, async current => {
    const recoveryId = current.gate?.recoveryId;
    if (!recoveryId || change.next?.recoveryId !== recoveryId || !await screenLock?.consume(recoveryId, authorization)) {
      throw new Error('锁屏验证已失效，请重新验证');
    }
  });
}
export async function pickBackup(format: 'backup' | 'markdown' = 'backup'): Promise<string | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: '*/*', copyToCacheDirectory: true });
  if (result.canceled) return null;
  const file = new File(result.assets[0].uri);
  try {
    if (file.size > (format === 'backup' ? MAX_BACKUP_BYTES : MAX_BYTES)) throw new Error('文件超过大小上限');
    return await file.text();
  } finally { file.delete(); }
}
export async function download(content: string | Uint8Array<ArrayBuffer>, name: string, mime: string) {
  if (!await Sharing.isAvailableAsync()) throw new Error('当前设备不能分享文件');
  const file = new File(Paths.cache, name);
  file.create({ overwrite: true });
  try {
    file.write(content);
    await Sharing.shareAsync(file.uri, { mimeType: mime, dialogTitle: '保存到你自己的位置' });
  }
  finally { file.delete(); }
}
export async function localApi(_path: string, _method = 'GET'): Promise<any> { throw new Error('请在电脑端开启配对'); }
