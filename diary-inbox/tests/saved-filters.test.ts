import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadSavedFilters, removeHistoryFilter, renameSavedFilterTag, saveHistoryFilter, type SavedFilter } from '../src/saved-filters.ts';
import type { DraftStorage } from '../src/working-drafts.ts';

test('retargeting saved tag filters preserves their other conditions and reports write failures', () => {
  const data = new Map<string, string>();
  let rejectedKey = '';
  const storage: DraftStorage = {
    keys: () => [...data.keys()],
    get: key => data.get(key) ?? null,
    set: (key, value) => {
      if (key === rejectedKey) throw new Error('Synthetic write failure');
      data.set(key, value);
    },
    remove: key => { data.delete(key); }
  };
  const first: SavedFilter = {
    id: '1'.repeat(32), name: 'Synthetic favorite entries',
    filters: { tag: 'Travel', query: 'Travel coffee', includeHistory: true, favorites: true, photos: true, conflicts: false, order: 'modified',
      dates: { start: '2026-01-01', end: '2026-01-31' }, mood: 'calm' }
  };
  const second: SavedFilter = {
    id: '2'.repeat(32), name: 'Synthetic pending filter', filters: { ...first.filters, tag: 'travel' }
  };
  const unrelated: SavedFilter = {
    id: '3'.repeat(32), name: 'Synthetic other tag', filters: { ...first.filters, tag: 'Home' }
  };
  for (const item of [first, second, unrelated]) saveHistoryFilter(storage, 'diary-one', item);
  saveHistoryFilter(storage, 'diary-two', first);
  rejectedKey = [...data.keys()].find(key => key.endsWith(second.id))!;
  assert.deepEqual(renameSavedFilterTag(storage, 'diary-one', 'TRAVEL', 'Outdoors'), { updated: 1, failed: 1 });
  const current = new Map(loadSavedFilters(storage, 'diary-one').map(item => [item.id, item]));
  assert.deepEqual(current.get(first.id), { ...first, filters: { ...first.filters, tag: 'Outdoors' } });
  assert.deepEqual(current.get(second.id), second);
  assert.deepEqual(current.get(unrelated.id), unrelated);
  assert.deepEqual(loadSavedFilters(storage, 'diary-two'), [first]);
  rejectedKey = '';
  assert.deepEqual(renameSavedFilterTag(storage, 'diary-one', 'Travel', 'Outdoors'), { updated: 1, failed: 0 });
  assert.deepEqual(renameSavedFilterTag(storage, 'diary-one', 'Travel', 'Outdoors'), { updated: 0, failed: 0 });
});

test('saved filters accept recent-modification order by itself and keep older filters readable', () => {
  const data = new Map<string, string>();
  const storage: DraftStorage = {
    keys: () => [...data.keys()], get: key => data.get(key) ?? null,
    set: (key, value) => { data.set(key, value); }, remove: key => { data.delete(key); }
  };
  const vault = 'synthetic-diary';
  const query = { query: '', favorites: false, conflicts: false };
  const earlier: SavedFilter = { id: '1'.repeat(32), name: 'Earlier', filters: { ...query, query: 'Fictional cherry' } };
  const recent: SavedFilter = { id: '2'.repeat(32), name: 'Recent', filters: { ...query, order: 'modified' } };
  const untagged: SavedFilter = { id: '3'.repeat(32), name: 'Untagged', filters: { ...query, tag: null } };
  const photos: SavedFilter = { id: '4'.repeat(32), name: 'Photos', filters: { ...query, photos: true } };
  saveHistoryFilter(storage, vault, earlier);
  saveHistoryFilter(storage, vault, recent);
  saveHistoryFilter(storage, vault, untagged);
  saveHistoryFilter(storage, vault, photos);
  assert.deepEqual(loadSavedFilters(storage, vault), [earlier, photos, recent, untagged]);
  assert.throws(() => saveHistoryFilter(storage, vault, { ...recent, filters: { ...query, order: 'date' } }, recent), /筛选条件/);
  assert.throws(() => saveHistoryFilter(storage, vault, { ...recent, filters: { ...recent.filters, includeHistory: true } }, recent), /筛选条件/);
  const updated: SavedFilter = { ...recent, filters: { ...earlier.filters, order: 'date' } };
  saveHistoryFilter(storage, vault, updated, recent);
  assert.deepEqual(loadSavedFilters(storage, vault), [earlier, photos, updated, untagged]);
});

test('editing a saved filter at capacity preserves its ID and rejects stale changes', () => {
  const data = new Map<string, string>();
  const storage: DraftStorage = {
    keys: () => [...data.keys()],
    get: key => data.get(key) ?? null,
    set: (key, value) => { data.set(key, value); },
    remove: key => { data.delete(key); }
  };
  const vaultId = 'synthetic-diary';
  const filters = { query: 'Fictional coffee', favorites: false, conflicts: false };
  for (let index = 0; index < 20; index++) {
    saveHistoryFilter(storage, vaultId, {
      id: index.toString(16).padStart(32, '0'), name: `Synthetic filter ${index}`, filters
    });
  }
  const original = loadSavedFilters(storage, vaultId).find(item => item.name === 'Synthetic filter 0')!;
  assert.throws(() => saveHistoryFilter(storage, vaultId, { ...original, name: 'synthetic filter 1' }, original), /同名/);
  const edited = { ...original, name: 'Synthetic renamed', filters: { ...filters, favorites: true } };
  saveHistoryFilter(storage, vaultId, edited, original);
  assert.throws(() => saveHistoryFilter(storage, vaultId, original, original), /其他窗口更新或删除/);
  assert.throws(() => removeHistoryFilter(storage, vaultId, original), /其他窗口更新或删除/);
  const current = loadSavedFilters(storage, vaultId);
  assert.equal(current.length, 20);
  assert.deepEqual(current.find(item => item.id === original.id), edited);
  removeHistoryFilter(storage, vaultId, edited);
  assert.throws(() => saveHistoryFilter(storage, vaultId, edited, edited), /其他窗口更新或删除/);
});
