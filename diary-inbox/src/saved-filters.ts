import { isMood, MAX_TAG_LENGTH, tagKey, validDate, type Mood } from './core.ts';
import type { DateRange } from './calendar.ts';
import type { DraftStorage } from './working-drafts.ts';

export type HistoryOrder = 'date' | 'modified';
export type HistoryFilters = {
  query: string;
  includeHistory?: true;
  dates?: DateRange;
  tag?: string | null;
  mood?: Mood;
  favorites: boolean;
  photos?: true;
  conflicts: boolean;
  order?: HistoryOrder;
};
export type SavedFilter = { id: string; name: string; filters: HistoryFilters };
export const MAX_FILTER_NAME = 32;
const maxSavedFilters = 20;
const prefix = (vaultId: string) => `diary-saved-filter:${vaultId}:`;
export const isSavedFilterKey = (vaultId: string, key: string | null) => key === null || key.startsWith(prefix(vaultId));

function validFilter(value: unknown, id: string): value is SavedFilter {
  const saved = value as SavedFilter | null;
  const f = saved?.filters;
  return !!saved && /^[0-9a-f]{32}$/.test(id) && saved.id === id && typeof saved.name === 'string' &&
    !!saved.name.trim() && saved.name.length <= MAX_FILTER_NAME && !!f &&
    typeof f.query === 'string' &&
    (f.includeHistory === undefined || (f.includeHistory === true && !!f.query.trim())) &&
    (f.dates === undefined || (!!f.dates && typeof f.dates.start === 'string' && typeof f.dates.end === 'string' &&
      validDate(f.dates.start) && validDate(f.dates.end) && f.dates.start <= f.dates.end)) &&
    (f.tag == null || (typeof f.tag === 'string' && !!f.tag.trim() && f.tag.length <= MAX_TAG_LENGTH)) &&
    (f.mood === undefined || isMood(f.mood)) && typeof f.favorites === 'boolean' && typeof f.conflicts === 'boolean' &&
    (f.photos === undefined || f.photos === true) &&
    (f.order === undefined || f.order === 'date' || f.order === 'modified') &&
    !!(f.query.trim() || f.dates || f.tag !== undefined || f.mood || f.favorites || f.photos || f.conflicts || f.order === 'modified');
}

export function loadSavedFilters(storage: Pick<DraftStorage, 'keys' | 'get'>, vaultId: string): SavedFilter[] {
  const keyPrefix = prefix(vaultId);
  const filters: SavedFilter[] = [];
  for (const key of storage.keys()) {
    if (!key.startsWith(keyPrefix)) continue;
    const raw = storage.get(key);
    if (!raw) continue;
    try {
      const value: unknown = JSON.parse(raw);
      if (validFilter(value, key.slice(keyPrefix.length))) filters.push(value);
    } catch { /* Skip a damaged item. */ }
  }
  return filters.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
}

export function saveHistoryFilter(storage: DraftStorage, vaultId: string, saved: SavedFilter, previous?: SavedFilter) {
  if (!validFilter(saved, saved.id)) throw new Error('请填写名称，并设置筛选条件或选择按最近修改排序。');
  const filters = loadSavedFilters(storage, vaultId);
  const existing = filters.find(item => item.id === saved.id);
  if (previous ? previous.id !== saved.id || JSON.stringify(existing) !== JSON.stringify(previous) : existing) {
    throw new Error('常用筛选已在其他窗口更新或删除，请重新打开该项。');
  }
  if (!previous && filters.length >= maxSavedFilters) throw new Error(`最多保存 ${maxSavedFilters} 个常用筛选。`);
  if (filters.some(item => item.id !== saved.id && tagKey(item.name) === tagKey(saved.name))) {
    throw new Error('已有同名筛选，请换个名称。');
  }
  storage.set(prefix(vaultId) + saved.id, JSON.stringify(saved));
}

export function removeHistoryFilter(storage: DraftStorage, vaultId: string, previous: SavedFilter) {
  const existing = loadSavedFilters(storage, vaultId).find(item => item.id === previous.id);
  if (JSON.stringify(existing) !== JSON.stringify(previous)) {
    throw new Error('常用筛选已在其他窗口更新或删除，请重新打开该项。');
  }
  storage.remove(prefix(vaultId) + previous.id);
}

export function renameSavedFilterTag(storage: DraftStorage, vaultId: string, source: string, destination: string) {
  const sourceKey = tagKey(source);
  let updated = 0;
  let failed = 0;
  for (const item of loadSavedFilters(storage, vaultId)) {
    const tag = item.filters.tag;
    if (!tag || tag === destination || tagKey(tag) !== sourceKey) continue;
    const next = { ...item, filters: { ...item.filters, tag: destination } };
    try {
      storage.set(prefix(vaultId) + item.id, JSON.stringify(next));
      updated++;
    } catch {
      failed++;
    }
  }
  return { updated, failed };
}
