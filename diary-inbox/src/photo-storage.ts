import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import base64 from 'base64-js';

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
export const MAX_PHOTO_STORAGE_BYTES = 128 * 1024 * 1024;
export type PhotoMime = 'image/png' | 'image/jpeg';
export type PhotoReference = { id: string; mime: PhotoMime; size: number };
export type DiaryPhoto = PhotoReference & { bytes: Uint8Array };
export type EncodedPhoto = { id: string; data: string };

export const photoSchema = `
  CREATE TABLE IF NOT EXISTS diary_photo (
    id TEXT PRIMARY KEY NOT NULL,
    mime TEXT NOT NULL CHECK(mime IN ('image/png', 'image/jpeg')),
    size INTEGER NOT NULL CHECK(size BETWEEN 1 AND ${MAX_PHOTO_BYTES}),
    bytes BLOB NOT NULL CHECK(typeof(bytes) = 'blob' AND length(bytes) = size)
  );
`;

const addPhoto = `
  INSERT INTO diary_photo(id,mime,size,bytes)
  SELECT ?1,?2,?3,?4 WHERE ?3 <= ${MAX_PHOTO_STORAGE_BYTES} - COALESCE((SELECT sum(size) FROM diary_photo), 0)
    + COALESCE((SELECT size FROM diary_photo WHERE id = ?1), 0)
  ON CONFLICT(id) DO UPDATE SET mime=excluded.mime, size=excluded.size, bytes=excluded.bytes
    WHERE mime != excluded.mime OR size != excluded.size OR bytes != excluded.bytes
`;
const readPhoto = 'SELECT id,mime,size,bytes FROM diary_photo WHERE id=?';

export function validPhotoReference(value: unknown): value is PhotoReference {
  const photo = value as PhotoReference | undefined;
  return !!photo && typeof photo.id === 'string' && /^[0-9a-f]{64}$/.test(photo.id) &&
    (photo.mime === 'image/png' || photo.mime === 'image/jpeg') &&
    Number.isSafeInteger(photo.size) && photo.size > 0 && photo.size <= MAX_PHOTO_BYTES &&
    Object.keys(photo).length === 3;
}

export function samePhoto(a?: PhotoReference, b?: PhotoReference) {
  return a === b || (!!a && !!b && a.id === b.id && a.mime === b.mime && a.size === b.size);
}

export function referencedPhotos(revisions: readonly { content: { photo?: PhotoReference } }[]) {
  const photos = new Map<string, PhotoReference>();
  let size = 0;
  for (const { content: { photo } } of revisions) {
    if (!photo) continue;
    const prior = photos.get(photo.id);
    if (prior) {
      if (!samePhoto(prior, photo)) throw new Error('照片引用不一致');
      continue;
    }
    photos.set(photo.id, photo);
    size += photo.size;
    if (size > MAX_PHOTO_STORAGE_BYTES) throw new Error('照片超过 128 MiB 容量上限');
  }
  return photos;
}

export function identifyPhoto(bytes: Uint8Array): PhotoReference {
  if (bytes.byteLength > MAX_PHOTO_BYTES) throw new Error('单张照片不能超过 5 MiB');
  let mime: PhotoMime;
  if (bytes.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) {
    mime = 'image/png';
  } else if (bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
    bytes.at(-2) === 255 && bytes.at(-1) === 217) {
    mime = 'image/jpeg';
  } else throw new Error('只支持 JPEG 或 PNG 照片');
  return { id: bytesToHex(sha256(bytes)), mime, size: bytes.byteLength };
}

type PhotoSql = {
  insert(sql: string, args: [string, PhotoMime, number, Uint8Array]): Promise<number>;
  get(sql: string, id: string): Promise<DiaryPhoto | null | undefined>;
};

export function photoInsert(input: Uint8Array, expected?: PhotoReference) {
  // Copy before the write so the caller cannot mutate the hashed bytes.
  if (input.byteLength > MAX_PHOTO_BYTES) throw new Error('单张照片不能超过 5 MiB');
  const bytes = new Uint8Array(input);
  const photo = identifyPhoto(bytes);
  if (expected && !samePhoto(expected, photo)) throw new Error('照片与附件清单不一致');
  const args: Parameters<PhotoSql['insert']>[1] = [photo.id, photo.mime, photo.size, bytes];
  return { photo, sql: addPhoto, args };
}

export function encodePhoto(photo: DiaryPhoto): EncodedPhoto {
  return { id: photo.id, data: base64.fromByteArray(photo.bytes) };
}

export function decodePhoto(data: unknown, reference: PhotoReference) {
  if (typeof data !== 'string' || data.length !== Math.ceil(reference.size / 3) * 4 || /[^A-Za-z0-9+/=]/.test(data)) {
    throw new Error('照片数据无效');
  }
  const padding = (3 - reference.size % 3) % 3;
  if (data.indexOf('=') !== (padding ? data.length - padding : -1) || (padding === 2 && !data.endsWith('=='))) {
    throw new Error('照片数据无效');
  }
  return photoInsert(base64.toByteArray(data), reference);
}

export const readPhotoReference = 'SELECT id,mime,size FROM diary_photo WHERE id=?';

export function sqlitePhotos(sql: PhotoSql) {
  const load = async (id: string): Promise<DiaryPhoto | null> => {
    if (!/^[0-9a-f]{64}$/.test(id)) throw new Error('照片编号无效');
    const row = await sql.get(readPhoto, id);
    if (!row) return null;
    try {
      const actual = identifyPhoto(row.bytes);
      if (actual.id === id && row.id === id && actual.mime === row.mime && actual.size === row.size) {
        return { ...actual, bytes: row.bytes };
      }
    } catch { /* Report a stored payload that no longer matches its reference. */ }
    throw new Error('本机照片数据已损坏');
  };

  return {
    load,
    async save(input: Uint8Array, expected?: PhotoReference): Promise<PhotoReference> {
      const { photo, args } = photoInsert(input, expected);
      const inserted = await sql.insert(addPhoto, args);
      if (inserted || await load(photo.id)) return photo;
      throw new Error('本机照片超过 128 MiB 容量上限');
    }
  };
}
