import { findSavedDraftRevision, isMood, MAX_DIARY_TEXT, MAX_REVISION_PARENTS, MAX_TAG_INPUT, splitTags, type Bundle, type Mood, type Random } from './core.ts';
import { validPhotoReference, type PhotoReference } from './photo-storage.ts';

type DraftFields = {
  id: string;
  entryId: string;
  parents: string[];
  date: string;
  text: string;
  tagsText?: string;
  favorite?: boolean;
  mood?: Mood;
  photo?: PhotoReference;
};

export type WorkingDraft = DraftFields & ({ kind: 'write'; templateOnly?: true } | { kind: 'edit'; revisionId: string; originalParents?: string[] });
export type StoredDraft = WorkingDraft & { updatedAt: number; owner?: string };

export interface DraftStorage {
  keys(): string[];
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const prefix = (vaultId: string) => `diary-working-draft:${vaultId}:`;
export const isWorkingDraftKey = (vaultId: string, key: string | null) => key === null || key.startsWith(prefix(vaultId));
const isId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
export const newDraftId = (random: Random) => Array.from(random(16), byte => byte.toString(16).padStart(2, '0')).join('');

export function saveWorkingDraft(storage: DraftStorage, vaultId: string, draft: WorkingDraft, owner?: string) {
  const stored: StoredDraft = { ...draft, updatedAt: Date.now(), owner };
  storage.set(prefix(vaultId) + draft.id, JSON.stringify(stored));
  return stored;
}

export function removeWorkingDraft(storage: DraftStorage, vaultId: string, id: string) {
  storage.remove(prefix(vaultId) + id);
}

function parseDraft(value: string | null, id: string): StoredDraft | null {
  if (!value) return null;
  try {
    const draft = JSON.parse(value) as StoredDraft;
    if (!draft || draft.id !== id || !isId(draft.id) || !isId(draft.entryId) ||
      !Array.isArray(draft.parents) || draft.parents.length > MAX_REVISION_PARENTS || !draft.parents.every(isId) ||
      typeof draft.date !== 'string' || draft.date.length > 10 || typeof draft.text !== 'string' ||
      draft.text.length > MAX_DIARY_TEXT || !Number.isFinite(draft.updatedAt) ||
      (draft.owner !== undefined && !isId(draft.owner)) ||
      (draft.tagsText !== undefined && (typeof draft.tagsText !== 'string' || draft.tagsText.length > MAX_TAG_INPUT)) ||
      (draft.favorite !== undefined && typeof draft.favorite !== 'boolean') ||
      (draft.mood !== undefined && !isMood(draft.mood)) ||
      (draft.photo !== undefined && !validPhotoReference(draft.photo))) return null;
    if (draft.kind === 'write' && (draft.templateOnly === undefined || draft.templateOnly === true)) return draft;
    if (draft.kind === 'edit' && isId(draft.revisionId) && draft.parents.includes(draft.revisionId) && (draft.originalParents === undefined ||
      (Array.isArray(draft.originalParents) && draft.originalParents.length <= MAX_REVISION_PARENTS &&
        draft.originalParents.includes(draft.revisionId) && draft.originalParents.every(isId)))) return draft;
  } catch {
    // A damaged checkpoint cannot prevent the diary from opening.
  }
  return null;
}

export function loadWorkingDraft(storage: DraftStorage, bundle: Bundle, id: string): StoredDraft | null {
  const draft = parseDraft(storage.get(prefix(bundle.header.vaultId) + id), id);
  if (!draft) return null;
  const saved = findSavedDraftRevision(bundle, draft.entryId, draft.parents, {
    date: draft.date, text: draft.text, tags: splitTags(draft.tagsText ?? ''),
    favorite: draft.favorite, mood: draft.mood, photo: draft.photo
  });
  // A shutdown between committing the revision and removing the draft is safe to retry.
  return saved ? null : draft;
}

export function loadWorkingDrafts(storage: DraftStorage, bundle: Bundle): StoredDraft[] {
  const start = prefix(bundle.header.vaultId);
  const drafts: StoredDraft[] = [];
  for (const key of storage.keys()) {
    if (!key.startsWith(start)) continue;
    const draft = loadWorkingDraft(storage, bundle, key.slice(start.length));
    if (draft) drafts.push(draft);
  }
  return drafts.sort((a, b) => b.updatedAt - a.updatedAt);
}
