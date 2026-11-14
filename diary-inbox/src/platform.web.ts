import { AppLockChangedError, applyRevisionReply, MAX_BYTES, VaultCapacityError, revisionHistoryFingerprint, sharedBundle,
  type Bundle, type GateChange, type RevisionCommitReply, type Store } from './core';
import type { ScreenLock } from './screen-lock';
import type { DiaryReminder } from './reminder';
import { MAX_BACKUP_BYTES } from './diary-backup';
import { decodePhoto, encodePhoto, identifyPhoto, MAX_PHOTO_BYTES, type PhotoReference } from './photo-storage';
import type { DraftStorage } from './working-drafts';
export const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));
export function listenForSharedText(_onText: (text: string) => void) { return () => {}; }
export const draftStorage: DraftStorage = {
  keys: () => Object.keys(window.localStorage),
  get: key => window.localStorage.getItem(key),
  set: (key, value) => window.localStorage.setItem(key, value),
  remove: key => window.localStorage.removeItem(key)
};
const draftOwnerLock = (id: string) => `diary-draft-owner:${id}`;
export function openDraftOwner(id: string): Promise<string | undefined> {
  if (!navigator.locks) return Promise.resolve(undefined);
  return new Promise(resolve => {
    // The browser releases the owner when its document closes or reloads.
    void navigator.locks.request(draftOwnerLock(id), () => {
      resolve(id);
      return new Promise<void>(() => {});
    }).catch(() => resolve(undefined));
  });
}
export function changeRecoveredDraft<T>(id: string, change: (isOpen: (owner: string) => boolean) => T): Promise<T> {
  if (!navigator.locks) return Promise.resolve(change(() => false));
  return navigator.locks.request(`diary-draft-change:${id}`, async () => {
    const { held = [] } = await navigator.locks.query();
    const owners = new Set(held.map(lock => lock.name));
    return change(owner => owners.has(draftOwnerLock(owner)));
  });
}
export async function changeSavedFilters<T>(vaultId: string, change: () => T): Promise<T> {
  return navigator.locks ? navigator.locks.request(`diary-saved-filters:${vaultId}`, change) : change();
}
export const screenLock = null as ScreenLock | null;
export const diaryReminder = null as DiaryReminder | null;
export async function loadSyncPhoto(_id: string) { return null; }
export async function requestReminderPermission() { return false; }
let token: string | undefined;
async function requestLocal(path: string, method: string, body?: unknown) {
  if (!token) {
    const r = await fetch('/api/session', { cache: 'no-store' });
    if (!r.ok) throw new Error('请使用 npm run desktop 启动电脑端');
    token = (await r.json()).session;
  }
  return fetch(path, { method, cache: 'no-store', headers: { 'X-Diary-Session': token!, 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
}
export async function localApi(path: string, method = 'GET', body?: unknown): Promise<any> {
  const sentToken = token;
  let res = await requestLocal(path, method, body);
  if (res.status === 401 && sentToken) {
    if (token === sentToken) token = undefined;
    res = await requestLocal(path, method, body);
  }
  const result = await res.json();
  if (res.status === 413 && (result.capacity === 'bytes' || result.capacity === 'revisions')) {
    throw new VaultCapacityError(result.capacity);
  }
  if (res.status === 409 && result.code === 'app-lock-changed') {
    throw new AppLockChangedError(result.gate);
  }
  if (!res.ok) throw new Error(result.error ?? '本机服务没有响应');
  return result;
}
export async function backupFileContents(bundle: Bundle): Promise<string> {
  if (!bundle.revisions.some(revision => revision.content.photo)) {
    return JSON.stringify(sharedBundle(bundle));
  }
  const result = await localApi('/api/backup-export', 'POST', {
    vaultId: bundle.header.vaultId, revisions: bundle.revisions.map(revision => revision.id).join(''),
    expectedGateSalt: bundle.gate?.salt ?? null
  });
  return result.text;
}

export const store: Store = {
  load: () => localApi('/api/store'),
  loadChanged: known => localApi('/api/store/refresh', 'POST', {
    vaultId: known.header.vaultId, revisionCount: known.revisions.length, gate: known.gate ?? null,
    knownHistory: revisionHistoryFingerprint(known)
  }),
  merge: (bundle, _known, photos) => photos === undefined ? localApi('/api/store', 'POST', bundle)
    : localApi('/api/backup-restore', 'POST', { bundle, photos }),
  importBackup: (incoming, expectedHistory, expectedGateSalt, photos) =>
    localApi('/api/backup-import', 'POST', { incoming, expectedHistory, expectedGateSalt, photos }),
  importMarkdown: (bundle, selectedIds, expectedGateSalt) => localApi('/api/markdown-import', 'POST', { ...bundle, selectedIds, expectedGateSalt }),
  renameTag: (commit, expectedGateSalt) => localApi('/api/tag-rename', 'POST', { ...commit, expectedGateSalt }),
  async commitRevision(commit, known, photoBytes) {
    if (photoBytes) throw new Error('当前界面不支持上传照片');
    const reply: RevisionCommitReply = await localApi('/api/revision', 'POST', {
      ...commit, knownHistory: revisionHistoryFingerprint(known)
    });
    return applyRevisionReply(known, reply);
  },
  updateGate: (change, password) => localApi('/api/lock', 'PUT', { change, password })
};
export async function resetAppPassword(_change: GateChange, _authorization: string): Promise<Bundle> {
  throw new Error('手机锁屏验证仅在支持的安卓设备上可用');
}
function pickLocalFile(accept: string): Promise<File | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = accept;
    input.hidden = true;
    input.oncancel = () => { input.remove(); resolve(null); };
    input.onchange = () => { const file = input.files?.[0] ?? null; input.remove(); resolve(file); };
    document.body.appendChild(input);
    try { input.click(); } catch (e) { input.remove(); reject(e); }
  });
}
export async function pickBackup(format: 'backup' | 'markdown' = 'backup'): Promise<string | null> {
  const file = await pickLocalFile(format === 'markdown' ? '.md,.markdown,text/markdown,text/plain' : '.diary,application/json');
  if (!file) return null;
  if (file.size > (format === 'backup' ? MAX_BACKUP_BYTES : MAX_BYTES)) throw new Error('文件超过大小上限');
  return file.text();
}

export async function pickDiaryPhoto(): Promise<Uint8Array | null> {
  const file = await pickLocalFile('image/jpeg,image/png');
  if (!file) return null;
  if (file.size > MAX_PHOTO_BYTES) throw new Error('单张照片不能超过 5 MiB');
  return new Uint8Array(await file.arrayBuffer());
}

export async function saveEditorPhoto(bundle: Bundle, bytes: Uint8Array): Promise<PhotoReference> {
  const reference = identifyPhoto(bytes);
  return localApi('/api/editor-photo', 'POST', {
    vaultId: bundle.header.vaultId, expectedGateSalt: bundle.gate?.salt ?? null, reference,
    data: encodePhoto({ ...reference, bytes }).data
  });
}

function readEncodedPhoto(bundle: Bundle, reference: PhotoReference): Promise<{ data: unknown }> {
  return localApi('/api/editor-photo/read', 'POST', {
    vaultId: bundle.header.vaultId, expectedGateSalt: bundle.gate?.salt ?? null, reference
  });
}
export async function readEditorPhotoUrl(bundle: Bundle, reference: PhotoReference): Promise<string> {
  const { data } = await readEncodedPhoto(bundle, reference);
  return `data:${reference.mime};base64,${data}`;
}
export async function readEditorPhoto(bundle: Bundle, reference: PhotoReference) {
  const { data } = await readEncodedPhoto(bundle, reference);
  const { photo, args } = decodePhoto(data, reference);
  return { ...photo, bytes: args[3] };
}
export async function download(content: string | Uint8Array<ArrayBuffer>, name: string, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
