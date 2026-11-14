import { MAX_BYTES, MAX_REVISIONS, sharedBundle, validateBundle, type Bundle } from './core.ts';
import { decodePhoto, encodePhoto, MAX_PHOTO_STORAGE_BYTES, referencedPhotos, samePhoto, type DiaryPhoto, type EncodedPhoto } from './photo-storage.ts';

export type BackupPhoto = EncodedPhoto;
export type DiaryBackup = { bundle: Bundle; photos?: BackupPhoto[] };
export const MAX_BACKUP_BYTES = MAX_BYTES + Math.ceil(MAX_PHOTO_STORAGE_BYTES * 4 / 3) + MAX_REVISIONS * 100 + 4096;

export function* backupPhotoInserts(bundle: { revisions: readonly Bundle['revisions'][number][] }, value: unknown) {
  const expected = referencedPhotos(bundle.revisions);
  if (!expected.size && value === undefined) return;
  if (!Array.isArray(value) || value.length !== expected.size) throw new Error('备份中的照片数据不完整');
  for (const item of value) {
    const photo = expected.get(item?.id);
    if (!photo) throw new Error('备份中的照片数据无效');
    yield decodePhoto(item.data, photo);
    expected.delete(photo.id);
  }
}

export function parseDiaryBackup(text: string): DiaryBackup {
  if (text.length > MAX_BACKUP_BYTES) throw new Error('备份文件过大');
  const payload = JSON.parse(text);
  if (payload?.format !== 'diary-inbox-backup') {
    const bundle = sharedBundle(validateBundle(payload));
    if (referencedPhotos(bundle.revisions).size) throw new Error('备份中的照片数据不完整');
    return { bundle };
  }
  if (payload.version !== 1) throw new Error('不支持此备份格式');
  const bundle = sharedBundle(validateBundle(payload.bundle));
  // Checking a file also verifies its bytes, without writing any attachments.
  for (const _ of backupPhotoInserts(bundle, payload.photos)) { /* Validate the entire manifest. */ }
  return { bundle, photos: payload.photos };
}

export async function serializeDiaryBackup(bundle: Bundle, loadPhoto: (id: string) => Promise<DiaryPhoto | null>) {
  const history = sharedBundle(bundle);
  const references = referencedPhotos(history.revisions);
  if (!references.size) return JSON.stringify(history);
  const photos: BackupPhoto[] = [];
  for (const reference of references.values()) {
    const photo = await loadPhoto(reference.id);
    if (!photo || !samePhoto(reference, photo)) throw new Error('缺少日记照片，无法导出完整备份');
    photos.push(encodePhoto(photo));
  }
  return JSON.stringify({ format: 'diary-inbox-backup', version: 1, bundle: history, photos });
}
