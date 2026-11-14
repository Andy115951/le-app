import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { append, applyGateChange, applyRevisionCommit, applyRevisionReply, backupContents, compareBackupHistory, diaryTagUsage, entryRevisions, findRevision, insertRevision, revisionHistoryFingerprint, parsePairing, packTransport, unpackTransport, createGate, createRevision, createVault, entries, markdown, mergeBundles, parseBundle, planTagRename, sharedBundle, splitTags, transferChanges, unlock, validateBundle, vaultBytes, vaultSnapshotBytes, MAX_BYTES, VaultCapacityError, type Bundle, type Store, type VaultRefreshReply } from '../src/core.ts';
import { loadCurrentVault, Session } from '../src/session.ts';
import { reviewByMonth, reviewByYear, reviewMemories, reviewTopics } from '../src/review.ts';
import { mergeRevisionDelta, RevisionCollisionError, sharedRevisionDigest, transferReceipt } from '../src/core.ts';
const random = (n: number) => new Uint8Array(randomBytes(n));
const content = (text: string, deleted = false) => ({ date: '2026-01-15', text, deleted, updatedAt: '2026-01-15T12:00:00.000Z' });
test('revision deltas validate the available parent graph and keep exact size without changing the original snapshot', () => {
  const base = append(createVault('fictional-lock', random), random, content('Fictional base'));
  const [root] = base.revisions;
  const edit = createRevision(random, content('虚构的新版本'), root.entryId, [root.id]);
  const child = createRevision(random, content('Fictional child'), root.entryId, [edit.id]);
  const { bundle, additions } = mergeRevisionDelta(base, [child, edit]);
  assert.deepEqual(additions, [child, edit]);
  assert.deepEqual(bundle, mergeBundles(base, { ...base, revisions: [root, child, edit] }));
  assert.equal(vaultSnapshotBytes(bundle), vaultBytes(bundle));
  assert.equal(bundle.gate, base.gate);
  assert.equal(mergeRevisionDelta(bundle, [child, edit]).bundle, bundle);
  assert.throws(() => mergeRevisionDelta(base, [child]), /缺少前序版本/);
  assert.throws(() => mergeRevisionDelta(base, [edit], { sharedIds: new Set() }), /缺少前序版本/);
  assert.throws(() => mergeRevisionDelta(base, [{ ...edit, entryId: edit.id }]), /缺少前序版本/);
  assert.throws(() => mergeRevisionDelta(base, [{ ...edit, parents: [child.id] }, child]), /版本存在循环/);
  assert.throws(() => mergeRevisionDelta(base, [edit, edit]), /版本重复/);
  assert.throws(() => mergeRevisionDelta(base, [root], { rejectExisting: true }), /版本重复/);
  assert.throws(() => mergeRevisionDelta(base, [{ ...root, content: content('Fictional collision') }]), RevisionCollisionError);
  assert.deepEqual(base.revisions, [root]);
});
test('accepting a sync delta sends only new objects and preserves a concurrent local save', async () => {
  const base = append(createVault('fictional-lock', random), random, content('Fictional base'));
  const received = createRevision(random, content('Fictional incoming'));
  const concurrent = createRevision(random, content('Fictional concurrent save'));
  let disk = mergeRevisionDelta(base, [concurrent]).bundle;
  const store: Store = {
    load: async () => disk,
    merge: async () => { throw new Error('Unexpected full merge'); },
    mergeSyncedRevisions: async (known, revisions, expected) => {
      assert.equal(known, base);
      assert.deepEqual(revisions, [received]);
      assert.equal(expected, disk.gate?.salt);
      return (disk = mergeRevisionDelta(disk, revisions).bundle);
    },
    importBackup: async () => { throw new Error('Unexpected backup import'); },
    importMarkdown: async () => { throw new Error('Unexpected Markdown import'); },
    renameTag: async () => { throw new Error('Unexpected tag rename'); },
    updateGate: async () => { throw new Error('Unexpected lock change'); }
  };
  const session = Session.openStored(base, 'fictional-lock', store, random);
  await session.acceptSync(base, { ...sharedBundle(base), revisions: [...base.revisions, received] });
  assert.equal(session.bundle, disk);
  assert.equal(session.entries.length, 3);
});

test('version 2 sync digests match ordered subsets and still cover shared revision content', () => {
  const first = createRevision(random, { ...content('虚构日记'), tags: ['fictional'], mood: 'calm' });
  const second = createRevision(random, content('Fictional second diary'));
  const added = createRevision(random, content('Fictional new diary'));
  const before = [first, second];
  const after = [second, added, first];
  const digest = sharedRevisionDigest(before, 2);
  assert.notEqual(digest, sharedRevisionDigest(before));
  assert.notEqual(digest, sharedRevisionDigest(after, 2));
  assert.equal(digest, sharedRevisionDigest(after.filter(row => row.id !== added.id), 2));
  const altered = { ...first, content: { ...first.content, tags: ['altered'] } };
  assert.notEqual(digest, sharedRevisionDigest([second, altered], 2));
});
test('single revision insertion preserves order and compatible history fingerprints', () => {
  const base = createVault(null, random);
  const row = (digit: string) => createRevision(n => new Uint8Array(n).fill(parseInt(digit, 16)), content('Fictional version'));
  const [first, middle, last] = ['1', '5', 'a'].map(row);
  const unsorted = [last, first];
  const old = { ...base, revisions: unsorted };
  const fingerprint = createHash('sha256').update(first.id + last.id).digest('hex');
  assert.equal(revisionHistoryFingerprint(old), fingerprint);
  assert.equal(revisionHistoryFingerprint({ ...old, gate: createGate('fictional-lock', random) }), fingerprint);
  assert.equal(revisionHistoryFingerprint({ ...old, revisions: [first, last] }), fingerprint);
  for (const revisions of [unsorted, [first, last]]) {
    assert.equal(insertRevision(revisions, first), revisions);
    const inserted = insertRevision(revisions, middle);
    assert.deepEqual(inserted, [first, middle, last]);
    const expected = createHash('sha256').update(first.id + middle.id + last.id).digest('hex');
    assert.equal(revisionHistoryFingerprint({ ...old, revisions: inserted }), expected);
  }
  assert.deepEqual(unsorted, [last, first]);
  assert.deepEqual(insertRevision([], middle), [middle]);
  assert.deepEqual(insertRevision([middle, last], first), [first, middle, last]);
  assert.deepEqual(insertRevision([first, middle], last), [first, middle, last]);
});

test('revision lookup follows new snapshots and preserves each entry’s history', () => {
  const base = append(createVault(null, random), random, content('Fictional base'));
  const original = base.revisions[0];
  const history = entryRevisions(base, original.entryId);
  assert.equal(entryRevisions({ ...base }, original.entryId), history);
  assert.equal(findRevision(base, original.id), original);
  const other = append(base, random, content('Fictional separate diary'));
  const saved = append(other, random, content('Fictional edit'), original.entryId, [original.id]);
  const edited = saved.revisions.at(-1)!;
  assert.deepEqual(entryRevisions(saved, original.entryId), [original, edited]);
  assert.deepEqual(history, [original]);
  assert.equal(findRevision(base, edited.id), undefined);
  assert.equal(findRevision(saved, edited.id), edited);
  assert.deepEqual(entryRevisions(saved, 'missing'), []);
});
test('tag usage counts current live entries once across conflicting versions', () => {
  const initial = append(createVault(null, random), random, { ...content('Fictional original'), tags: ['Former'] });
  const root = initial.revisions[0];
  const left = append(initial, random, { ...content('Fictional left'), tags: ['Read'] }, root.entryId, [root.id]);
  const right = append(initial, random, { ...content('Fictional right'), tags: ['READ', 'Books'] }, root.entryId, [root.id]);
  const more = append(mergeBundles(left, right), random, { ...content('Fictional other'), tags: ['read'] });
  const removed = append(more, random, { ...content('Fictional removed'), tags: ['Deleted'] });
  const last = removed.revisions.at(-1)!;
  const bundle = append(removed, random, content('', true), last.entryId, [last.id]);
  assert.deepEqual(diaryTagUsage(entries(bundle)).map(({ key, count }) => [key, count]), [['books', 1], ['read', 2]]);
});
test('tag rename merges an existing tag and excludes trash and conflicting entries', () => {
  const base = append(createVault(null, random), random, { ...content('Fictional normal'), tags: ['Read', 'Books', 'Weekend'] });
  const conflicted = append(base, random, { ...content('Fictional conflict'), tags: ['READ'] });
  const root = conflicted.revisions.at(-1)!;
  const left = append(conflicted, random, { ...root.content, text: 'Fictional left' }, root.entryId, [root.id]);
  const right = append(conflicted, random, { ...root.content, text: 'Fictional right' }, root.entryId, [root.id]);
  const original = append(mergeBundles(left, right), random, { ...content('Fictional trash'), tags: ['Read'] });
  const trash = original.revisions.at(-1)!;
  const vault = append(original, random, content('', true), trash.entryId, [trash.id]);
  const plan = planTagRename(entries(vault), 'read', ' books ');
  assert.equal(plan.conflicts, 1);
  assert.equal(plan.targets.length, 1);
  assert.deepEqual(plan.targets[0], { parent: base.revisions[0], tags: ['Books', 'Weekend'] });
  assert.deepEqual(planTagRename(entries(base), 'read', 'READ').targets[0].tags, ['READ', 'Books', 'Weekend']);
  assert.throws(() => planTagRename(entries(base), 'read', 'Books,Weekend'), /标签/);
});
test('backup comparison distinguishes missing, extra, and conflicting versions', () => {
  const base = append(createVault('fictional-lock', random), random, content('Fictional original'));
  const [root] = base.revisions;
  const local = append(base, random, content('', true), root.entryId, [root.id]);
  const other = append(base, random, { ...content('Fictional original'), mood: 'calm' }, root.entryId, [root.id]);
  const missingEntries = [{ version: local.revisions[1], saved: 0, deleted: 1 }];
  assert.deepEqual(compareBackupHistory(local, sharedBundle(base)), { localOnly: 1, backupOnly: 0, mismatched: 0, missingEntries });
  assert.deepEqual(compareBackupHistory(base, sharedBundle(local)), { localOnly: 0, backupOnly: 1, mismatched: 0, missingEntries: [] });
  assert.deepEqual(compareBackupHistory(local, sharedBundle(other)), { localOnly: 1, backupOnly: 1, mismatched: 0, missingEntries });
  const restored = append(local, random, { ...content('Fictional restored entry'), updatedAt: '2026-01-16T12:00:00.000Z' }, root.entryId, [local.revisions[1].id]);
  assert.deepEqual(compareBackupHistory(restored, sharedBundle(base))?.missingEntries, [{ version: restored.revisions[2], saved: 1, deleted: 1 }]);
  const exact = structuredClone(sharedBundle(local));
  exact.revisions.reverse();
  assert.deepEqual(compareBackupHistory(local, exact), { localOnly: 0, backupOnly: 0, mismatched: 0, missingEntries: [] });
  exact.revisions[1].content.mood = 'tired';
  assert.deepEqual(compareBackupHistory(local, exact), { localOnly: 0, backupOnly: 0, mismatched: 1, missingEntries: [] });
  assert.equal(compareBackupHistory(local, createVault(null, random)), null);
});
test('backup inspection counts entries once and uses live dates instead of superseded and trashed dates', () => {
  const blank = createVault(null, random);
  assert.deepEqual(backupContents(blank), {
    active: 0, trashed: 0, conflicts: 0, revisions: 0, firstDate: undefined, lastDate: undefined
  });
  const first = append(blank, random, { ...content('Fictional original'), date: '2025-01-01' });
  const original = first.revisions[0];
  const second = append(first, random, { ...content('Fictional entry to delete'), date: '2027-01-01' });
  const removed = second.revisions[1];
  const trashed = append(second, random, { ...content('', true), date: '2027-01-01' }, removed.entryId, [removed.id]);
  const left = append(trashed, random, content('Fictional January edit'), original.entryId, [original.id]);
  const right = append(trashed, random, { ...content('Fictional February edit'), date: '2026-02-01' }, original.entryId, [original.id]);
  const backup = parseBundle(JSON.stringify(sharedBundle(mergeBundles(left, right))));
  assert.deepEqual(backupContents(backup), {
    active: 1, trashed: 1, conflicts: 1, revisions: 5, firstDate: '2026-01-15', lastDate: '2026-02-01'
  });
});
test('vault size counts UTF-8 bytes and rejects content over the same measured limit', () => {
  const id = (number: number) => number.toString(16).padStart(32, '0');
  const diary = createVault(null, random);
  const body = content('日'.repeat(50000));
  for (let index = 0; index < 112; index++) {
    diary.revisions.push({ id: id(index + 1), entryId: id(index + 1000), parents: [], content: body });
  }
  assert.ok(JSON.stringify(diary).length < MAX_BYTES);
  assert.equal(vaultBytes(diary), Buffer.byteLength(JSON.stringify(diary)));
  assert.ok(vaultBytes(diary) > MAX_BYTES);
  assert.throws(() => validateBundle(diary), (error: unknown) => error instanceof VaultCapacityError && error.limit === 'bytes');
});
test('saved snapshots report exact capacity across successive revisions, retries and lock changes', () => {
  const base = createVault(null, random);
  const vaultId = base.header.vaultId;
  const first = createRevision(random, content('合成日记\n🙂'));
  const save = (bundle: Bundle, revision: typeof first) =>
    applyRevisionCommit(bundle, { vaultId, revision, reuseDraft: true }).bundle;
  assert.equal(vaultSnapshotBytes(base), vaultBytes(base));
  const saved = save(base, first);
  assert.equal(vaultSnapshotBytes(saved), vaultBytes(saved));
  assert.equal(save(saved, first), saved);
  const gate = createGate('fictional-lock', random);
  const locked = applyGateChange(saved, { vaultId, expected: null, next: gate });
  assert.equal(vaultSnapshotBytes(locked), vaultBytes(locked));
  const second = createRevision(random, content('合成更新\n\"'), first.entryId, [first.id]);
  const edited = save(locked, second);
  assert.equal(vaultSnapshotBytes(edited), vaultBytes(edited));
  const unlocked = applyGateChange(edited, { vaultId, expected: gate, next: null });
  assert.equal(vaultSnapshotBytes(unlocked), vaultBytes(unlocked));
});

test('compact save replies carry exact capacity through revisions, retries and lock changes', () => {
  const original = createVault('fictional-passcode', random);
  const first = createRevision(random, content('树🌲\n合成日记'));
  const add = (bundle: Bundle, revision: typeof first, gate = bundle.gate ?? null) =>
    applyRevisionReply(bundle, { revision, gate }).bundle;
  const check = (bundle: Bundle) => assert.equal(vaultSnapshotBytes(bundle), vaultBytes(bundle));
  check(add({ ...original }, first));
  check(original);
  const saved = add(original, first);
  check(saved);
  const second = createRevision(random, content('合成更新\n"'), first.entryId, [first.id]);
  const unlocked = add(saved, second, null);
  check(unlocked);
  assert.equal(unlocked.gate, undefined);
  const newGate = createGate('fictional-next-passcode', random);
  const retried = add(unlocked, second, newGate);
  check(retried);
  assert.equal(retried.revisions, unlocked.revisions);
  assert.equal(retried.gate, newGate);
  const full = { bundle: original, revision: first };
  assert.equal(applyRevisionReply(unlocked, full), full);
});

test('cold and indexed commits validate every merge parent and reuse an already saved draft', () => {
  const base = append(createVault(null, random), random, content('Fictional start'));
  const root = base.revisions[0];
  const left = createRevision(random, content('Fictional left'), root.entryId, [root.id]);
  const right = createRevision(random, content('Fictional right'), root.entryId, [root.id]);
  const other = createRevision(random, content('Fictional unrelated'));
  const parents = [left.id, right.id];
  const merged = createRevision(random, content('Fictional merge'), root.entryId, parents);
  const vaultId = base.header.vaultId;
  for (const warm of [false, true]) {
    const before = { ...base, revisions: [root, other, left, right] };
    if (warm) assert.equal(findRevision(before, right.id), right);
    const invalid = createRevision(random, merged.content, root.entryId, [left.id, other.id]);
    assert.throws(() => applyRevisionCommit(before, { vaultId, revision: invalid, reuseDraft: true }), /缺少前序版本/);
    const saved = applyRevisionCommit(before, { vaultId, revision: merged, reuseDraft: true });
    const retry = createRevision(random, merged.content, root.entryId, [...parents].reverse());
    if (warm) assert.equal(findRevision(saved.bundle, merged.id), merged);
    assert.deepEqual(applyRevisionCommit(saved.bundle, { vaultId, revision: retry, reuseDraft: true }), saved);
  }
});
test('monthly review counts live entries once per month and uses the current diary dates', () => {
  const blank = createVault(null, random);
  assert.equal(reviewByMonth(entries(blank)).size, 0);
  const initial = append(blank, random, { ...content('Fictional diary moved later'), date: '2026-02-01', tags: ['Old'], mood: 'low' });
  const moved = initial.revisions[0];
  const next = append(initial, random, { ...content('Fictional diary in Trash'), tags: ['Trash'], mood: 'tired' });
  const removed = next.revisions.at(-1)!;
  const other = append(next, random, { ...content('Fictional separate entry'), date: '2026-03-14', tags: ['Trail'], mood: 'calm' });
  const base = append(other, random, { ...content('Fictional second entry that day'), date: '2026-03-15' });
  const march = append(base, random, { ...content('Fictional March version'), date: '2026-03-15', tags: ['Trail'], mood: 'calm' },
    moved.entryId, [moved.id]);
  const sameDay = append(base, random, { ...content('Fictional competing March version'), date: '2026-03-15', tags: ['trail', 'Garden'], mood: 'calm' },
    moved.entryId, [moved.id]);
  const april = append(base, random, { ...content('Fictional April version'), date: '2026-04-01', tags: ['Sea'], mood: 'happy' },
    moved.entryId, [moved.id]);
  const trash = append(mergeBundles(mergeBundles(march, sameDay), april), random, content('', true), removed.entryId, [removed.id]);
  const months = reviewByMonth(entries(trash));
  assert.deepEqual([...months.keys()].sort(), ['2026-03', '2026-04']);
  const inMarch = months.get('2026-03')!;
  assert.deepEqual([...inMarch.days].sort(), [['2026-03-14', 1], ['2026-03-15', 2]]);
  assert.equal(inMarch.entries.length, 3);
  assert.equal(inMarch.entries.find(({ entry }) => entry.id === moved.entryId)?.heads.length, 2);
  assert.equal(months.get('2026-04')!.entries[0].entry.id, moved.entryId);
  const topics = reviewTopics(inMarch.entries);
  assert.deepEqual(topics.tags.map(({ key, count }) => ({ key, count })), [{ key: 'trail', count: 2 }, { key: 'garden', count: 1 }]);
  assert.deepEqual(topics.moods, [{ mood: 'calm', count: 2 }]);
  assert.deepEqual(reviewTopics(months.get('2026-04')!.entries), {
    tags: [{ key: 'sea', label: 'Sea', count: 1 }], moods: [{ mood: 'happy', count: 1 }]
  });
  const years = reviewByYear(months);
  assert.deepEqual([...years.keys()], ['2026']);
  const annual = years.get('2026')!;
  assert.equal(annual.diaries, 3);
  assert.equal(annual.days, 3);
  assert.deepEqual([...annual.months].sort(), [['2026-03', 3], ['2026-04', 1]]);
});
test('memories use the exact calendar day and exclude future and deleted diaries', () => {
  const dated = (text: string, date: string, deleted = false) => ({ ...content(text, deleted), date });
  const blank = createVault(null, random);
  const first = append(blank, random, dated('Fictional leap day', '2024-02-29'));
  const conflictBase = append(first, random, dated('Fictional older leap day', '2020-02-29'));
  const conflict = conflictBase.revisions.at(-1)!;
  const left = append(conflictBase, random, dated('Fictional first version', '2020-02-29'), conflict.entryId, [conflict.id]);
  const right = append(conflictBase, random, dated('Fictional second version', '2020-02-29'), conflict.entryId, [conflict.id]);
  const removed = append(mergeBundles(left, right), random, dated('Fictional removed leap day', '2016-02-29'));
  const deleted = removed.revisions.at(-1)!;
  const trash = append(removed, random, dated('', '2016-02-29', true), deleted.entryId, [deleted.id]);
  const withNearDay = append(trash, random, dated('Fictional near leap day', '2027-02-28'));
  const withToday = append(withNearDay, random, dated('Fictional today', '2028-02-29'));
  const all = append(withToday, random, dated('Fictional future leap day', '2032-02-29'));
  const { previousYears, randomPool } = reviewMemories(entries(all), '2028-02-29');
  assert.deepEqual(previousYears.map(({ heads }) => heads[0].content.date), ['2024-02-29', '2020-02-29']);
  assert.equal(previousYears[1].heads.length, 2);
  assert.deepEqual(randomPool.map(({ head }) => head.content.date).sort(), ['2024-02-29', '2027-02-28']);
  assert.deepEqual(reviewMemories(entries(blank), '2028-02-29'), { previousYears: [], randomPool: [] });
});
test('transfer preview distinguishes new diaries, edits, deletions, conflicts and repeat imports', () => {
  const first = append(createVault(null, random), random, content('Fictional diary to update'));
  const before = append(first, random, content('Fictional diary to remove'));
  const [old, removed] = before.revisions;
  const left = append(before, random, content('Fictional branch one'), old.entryId, [old.id]);
  const right = append(before, random, content('Fictional branch two'), old.entryId, [old.id]);
  const deleted = append(left, random, content('', true), removed.entryId, [removed.id]);
  const incoming = append(mergeBundles(deleted, right), random, content('Fictional new diary'));
  const after = mergeBundles(before, incoming);
  const affected: import('../src/core.ts').TransferEntryChange[] = [];
  assert.deepEqual(transferChanges(before, after, item => affected.push(item)),
    { added: 1, updated: 1, deleted: 1, conflicts: 1, revisions: 4 });
  assert.deepEqual(affected.map(item => item.kind).sort(), ['added', 'deleted', 'updated']);
  assert.equal(affected.find(item => item.kind === 'updated')?.heads.length, 2);
  assert.equal(affected.find(item => item.kind === 'deleted')?.prior[0].content.text, 'Fictional diary to remove');
  const added = incoming.revisions.at(-1)!;
  const receipt = transferReceipt(before, after, true);
  assert.deepEqual(new Set(receipt.entryIds), new Set([old.entryId, removed.entryId, added.entryId]));
  assert.equal(receipt.entryIds?.length, 3);
  assert.equal(receipt.changes.revisions, 4);
  const archived = append(createVault(null, random), random, content('', true), old.entryId);
  const receiptForDeleted = transferReceipt(null, archived, true);
  assert.equal(receiptForDeleted.changes.added, 0);
  assert.deepEqual(receiptForDeleted.entryIds, [old.entryId]);
  assert.equal(transferReceipt(after, after, true).entryIds, undefined);
  assert.deepEqual(transferChanges(after, mergeBundles(after, incoming)), {
    added: 0, updated: 0, deleted: 0, conflicts: 0, revisions: 0
  });
  assert.equal(before.revisions.length, 2);
});
test('older backups still load, and organization survives backup and concurrent edits', () => {
  const old = append(createVault(null, random), random, content('Fictional original'));
  const backup = parseBundle(JSON.stringify(sharedBundle(old)));
  const original = backup.revisions[0];
  assert.equal(original.content.tags, undefined);
  assert.equal(original.content.mood, undefined);
  const tags = splitTags(' Read，周末、read,,周末 ');
  assert.deepEqual(tags, ['Read', '周末']);
  const tagged = append(backup, random, { ...original.content, tags, favorite: true, mood: 'calm' }, original.entryId, [original.id]);
  const competing = append(backup, random, content('Fictional offline edit'), original.entryId, [original.id]);
  const merged = mergeBundles(competing, parseBundle(JSON.stringify(sharedBundle(tagged))));
  const heads = entries(merged)[0].heads;
  assert.equal(heads.length, 2);
  const organized = heads.find(head => head.content.favorite)!;
  assert.deepEqual(organized.content.tags, ['Read', '周末']);
  assert.equal(organized.content.mood, 'calm');
  assert.match(markdown(merged), /标签：Read、周末 · 已收藏 · 心情：平静/);
  const changed = structuredClone(tagged);
  changed.revisions.at(-1)!.content.favorite = false;
  assert.throws(() => mergeBundles(tagged, changed), /编号冲突/);
  changed.revisions.at(-1)!.content.favorite = true;
  changed.revisions.at(-1)!.content.mood = 'tired';
  assert.throws(() => mergeBundles(tagged, changed), /编号冲突/);
  Object.assign(changed.revisions.at(-1)!.content, { mood: '__proto__' });
  assert.throws(() => validateBundle(changed), /心情格式错误/);
  assert.throws(() => append(backup, random, { ...original.content, tags: ['Read', 'read'] }), /重复/);
});
test('diaries accept one character and use only a device-local app lock', async () => {
  assert.throws(() => createVault('', random));
  const bundle = createVault('1', random);
  assert.equal(bundle.header.version, 2);
  await unlock(bundle, '1');
  assert.throws(() => unlock(bundle, '2'));
  const saved = append(bundle, random, content('Fictional plaintext diary'));
  assert.ok(JSON.stringify(saved).includes('Fictional plaintext diary'));
  assert.ok(!JSON.stringify(sharedBundle(saved)).includes('verifier'));
});
test('imports set an independent device lock, which sync cannot overwrite or export', async () => {
  let disk: Bundle | null = null;
  const store: Store = {
    importBackup: async () => { throw new Error('Unexpected backup import'); },
    importMarkdown: async () => { throw new Error('Unexpected Markdown import'); },
    renameTag: async () => { throw new Error('Unexpected tag rename'); },
    load: async () => disk,
    merge: async b => (disk = mergeBundles(disk, b)),
    updateGate: async (change, password) => {
      unlock(disk!, password);
      return (disk = applyGateChange(disk, change));
    }
  };
  const first = createVault('1', random);
  const blankImport = await Session.open(sharedBundle(first), '本机', {
    ...store,
    merge: b => {
      assert.ok(b.gate, 'First protected import must persist with a lock');
      return store.merge(b);
    }
  }, random);
  blankImport.lock();
  disk = sharedBundle(first); // A computer may receive the history before setting its lock.
  const imported = await Session.open(sharedBundle(first), '本机', store, random);
  await imported.save(content('Fictional imported entry'));
  await imported.import(first);
  assert.ok(disk);
  await unlock(disk, '本机');
  assert.throws(() => unlock(disk!, '1'));
  assert.equal(imported.entries.length, 1);
  imported.lock();
  const reopened = await Session.open(disk, '本机', store, random);
  assert.equal(reopened.entries.length, 1);
  reopened.lock();
  assert.throws(() => reopened.entries, /已锁定/);
  await assert.rejects(reopened.save(content('Fictional locked edit')), /已锁定/);
});
test('a delayed incremental refresh reads again after a lock change on the same session', async () => {
  const base = append(createVault(null, random), random, content('Fictional original'));
  const incoming = createRevision(random, content('Fictional incoming diary'));
  const gate = createGate('fictional-new-lock', random);
  let release!: (reply: VaultRefreshReply) => void;
  const delayed = new Promise<VaultRefreshReply>(resolve => { release = resolve; });
  let disk = base;
  const store: Store = {
    load: async () => disk,
    loadChanged: async known => {
      if (!known.gate) return delayed;
      assert.deepEqual(known, disk);
      return null;
    },
    merge: async () => { throw new Error('Unexpected merge'); },
    importBackup: async () => { throw new Error('Unexpected backup import'); },
    importMarkdown: async () => { throw new Error('Unexpected Markdown import'); },
    renameTag: async () => { throw new Error('Unexpected tag rename'); },
    updateGate: async () => (disk = { ...disk, gate })
  };
  const opened = await Session.open(base, null, store, random);
  const refresh = opened.refresh();
  disk = mergeBundles(disk, { ...base, revisions: [...base.revisions, incoming] });
  await opened.changeGate(gate, '');
  release({ additions: [incoming], gate: null });
  assert.equal(await refresh, false);
  assert.deepEqual(opened.bundle, disk);
  opened.verifyPassword('fictional-new-lock');
});

test('opening a loaded diary rechecks its lock and revisions without a second full read', async () => {
  const original = append(createVault('fictional-original-lock', random), random, content('Fictional original'));
  const revision = createRevision(random, content('Fictional later entry'));
  const gate = createGate('fictional-new-lock', random);
  let reply: VaultRefreshReply = null;
  let checks = 0;
  const store: Store = {
    loadChanged: async known => { assert.equal(known, original); checks++; return reply; },
    load: async () => { throw new Error('Unexpected full read'); },
    merge: async () => { throw new Error('Unexpected merge'); },
    importBackup: async () => { throw new Error('Unexpected backup import'); },
    importMarkdown: async () => { throw new Error('Unexpected Markdown import'); },
    renameTag: async () => { throw new Error('Unexpected tag rename'); },
    updateGate: async () => { throw new Error('Unexpected lock change'); }
  };
  const unchanged = await loadCurrentVault(store, original);
  assert.equal(unchanged, original);
  assert.throws(() => Session.openStored(unchanged!, 'wrong', store, random), /口令不正确/);
  assert.equal(Session.openStored(unchanged!, 'fictional-original-lock', store, random).bundle, original);
  reply = { additions: [revision], gate };
  const changed = (await loadCurrentVault(store, original))!;
  assert.throws(() => Session.openStored(changed, 'fictional-original-lock', store, random), /口令不正确/);
  const opened = Session.openStored(changed, 'fictional-new-lock', store, random);
  assert.equal(opened.needsUnlock(gate.salt), false);
  assert.equal(opened.entries.length, 2);
  assert.ok(findRevision(opened.bundle, revision.id));
  reply = { missing: true };
  assert.equal(await loadCurrentVault(store, original), null);
  const loaded = Session.openStored(original, 'fictional-original-lock', store, random);
  await assert.rejects(loaded.refresh(), /无法读取本机日记库/);
  assert.equal(loaded.bundle, original);
  reply = null;
  assert.equal(await loaded.refresh(), false);
  assert.equal(checks, 5);
});

test('opening a stored diary skips rewriting its history but still persists incoming revisions', async () => {
  let disk = append(createVault('fictional-lock', random), random, content('Fictional original'));
  let writes = 0;
  const store: Store = {
    importBackup: async () => { throw new Error('Unexpected backup import'); },
    importMarkdown: async () => { throw new Error('Unexpected Markdown import'); },
    renameTag: async () => { throw new Error('Unexpected tag rename'); },
    load: async () => disk,
    merge: async bundle => {
      writes++;
      return (disk = mergeBundles(disk, bundle));
    },
    updateGate: async () => { throw new Error('Unexpected app-lock update'); }
  };
  const snapshot = structuredClone(disk);
  await assert.rejects(Session.open(snapshot, 'wrong', store, random), /口令不正确/);
  assert.equal(writes, 0);
  const opened = await Session.open(snapshot, 'fictional-lock', store, random);
  assert.deepEqual(opened.bundle, disk);
  assert.equal(writes, 0);
  assert.equal(opened.needsUnlock(snapshot.gate!.salt), false);

  const extra = append(sharedBundle(snapshot), random, content('Fictional imported entry'));
  const imported = await Session.open(extra, 'fictional-lock', store, random);
  assert.equal(writes, 1);
  assert.equal(imported.bundle.revisions.length, 2);
  assert.deepEqual(imported.bundle.gate, snapshot.gate);

  const changed = createGate('fictional-new-lock', random);
  disk = { ...disk, gate: changed };
  assert.equal(await opened.refresh(), true);
  assert.equal(opened.needsUnlock(opened.bundle.gate!.salt), true);
  assert.equal((await Session.open(opened.bundle, 'fictional-new-lock', store, random)).needsUnlock(changed.salt), false);
  disk = sharedBundle(disk);
  assert.equal((await Session.open(snapshot, 'fictional-lock', store, random)).bundle.gate, undefined);
});
test('reset replaces only the verifier and an outdated merge cannot restore a disabled lock', () => {
  const initial = createVault('1', random);
  const first = append(initial, random, content('Fictional first draft'));
  const r = first.revisions[0];
  const edited = append(first, random, content('Fictional final draft'), r.entryId, [r.id]);
  const deleted = append(edited, random, content('', true), r.entryId, [edited.revisions.at(-1)!.id]);
  const recoveryId = 'ac'.repeat(16);
  const enrolled = { ...deleted, gate: { ...deleted.gate!, recoveryId } };
  const change = {
    vaultId: enrolled.header.vaultId, expected: enrolled.gate,
    next: { ...createGate('2', random), recoveryId }
  };
  const reset = applyGateChange(enrolled, change);
  assert.deepEqual(sharedBundle(reset), sharedBundle(enrolled));
  assert.throws(() => unlock(reset, '1'));
  unlock(reset, '2');
  assert.throws(() => applyGateChange(reset, change), /已变化/);
  const disabled = applyGateChange(reset, { ...change, expected: reset.gate!, next: null });
  const synced = mergeBundles(disabled, enrolled);
  assert.equal(synced.gate, undefined);
  assert.deepEqual(sharedBundle(synced), sharedBundle(mergeBundles(disabled, sharedBundle(enrolled))));
  unlock(synced, null);
});
test('offline histories converge, retain conflicts, resolve, and preserve deletion', async () => {
  const bundle = createVault('1', random);
  const start = append(bundle, random, content('Fictional first entry'));
  const r = start.revisions[0];
  const a = append(start, random, content('Fictional phone edit'), r.entryId, [r.id]);
  const b = append(start, random, content('Fictional computer edit'), r.entryId, [r.id]);
  const merged = mergeBundles(a, b);
  assert.deepEqual(mergeBundles(merged, a), merged);
  assert.deepEqual(mergeBundles(a, b), mergeBundles(b, a));
  assert.equal(entries(merged)[0].heads.length, 2);
  const deleted = append(merged, random, content('', true), r.entryId, entries(merged)[0].heads.map(h => h.id));
  assert.equal(entries(mergeBundles(deleted, b))[0].heads[0].content.deleted, true);
});
test('resolving reviewed heads leaves a version that arrived during confirmation pending', async () => {
  const initial = append(createVault(null, random), random, content('Fictional base'));
  const root = initial.revisions[0];
  const phone = append(initial, random, content('Fictional phone version'), root.entryId, [root.id]);
  const computer = append(initial, random, content('', true), root.entryId, [root.id]);
  let stored = mergeBundles(phone, computer);
  const store: Store = {
    importBackup: async () => { throw new Error('Unexpected backup import'); },
    importMarkdown: async () => { throw new Error('Unexpected Markdown import'); },
    renameTag: async () => { throw new Error('Unexpected tag rename'); },
    load: async () => stored,
    merge: async bundle => stored = mergeBundles(stored, bundle),
    updateGate: async () => { throw new Error('Unexpected app-lock update'); }
  };
  const session = await Session.open(stored, null, store, random);
  const reviewed = session.entries[0].heads.map(head => head.id);
  const late = append(initial, random, content('Fictional concurrent version'), root.entryId, [root.id]);
  const lateId = late.revisions.at(-1)!.id;
  await store.merge(late);
  const confirmation = await session.save(content('', true), root.entryId, reviewed);
  assert.deepEqual(confirmation.parents, reviewed.sort());
  assert.deepEqual(session.entries[0].heads.map(head => head.id).sort(), [confirmation.id, lateId].sort());
  assert.equal(stored.revisions.length, 5);
});
test('retrying a committed draft after a lost save response retains concurrent edits without adding a revision', async () => {
  const initial = append(createVault(null, random), random, content('Fictional original'));
  const root = initial.revisions[0];
  const draft = { ...content('Fictional local edit'), tags: ['Test'], mood: 'calm' as const };
  let stored = initial;
  let loseResponse = false;
  const store: Store = {
    importBackup: async () => { throw new Error('Unexpected backup import'); },
    importMarkdown: async () => { throw new Error('Unexpected Markdown import'); },
    renameTag: async () => { throw new Error('Unexpected tag rename'); },
    load: async () => stored,
    merge: async bundle => {
      stored = mergeBundles(stored, bundle);
      if (loseResponse) throw new Error('Synthetic response loss');
      return stored;
    },
    updateGate: async () => { throw new Error('Unexpected app-lock update'); }
  };
  const session = await Session.open(initial, null, store, random);
  loseResponse = true;
  await assert.rejects(session.saveDraft(draft, root.entryId, [root.id]), /Synthetic response loss/);
  const committed = stored.revisions.find(revision => revision.content.text === draft.text)!;
  assert.ok(committed);
  loseResponse = false;
  const remote = append(initial, random, { ...draft, mood: 'happy' }, root.entryId, [root.id]);
  await store.merge(remote);
  const retried = await session.saveDraft({ ...draft, updatedAt: '2026-01-16T12:00:00Z' }, root.entryId, [root.id]);
  assert.equal(retried.id, committed.id);
  assert.equal(stored.revisions.length, 3);
  assert.deepEqual(session.entries[0].heads.map(head => head.content.mood).sort(), ['calm', 'happy']);
  await session.saveDraft(draft, root.entryId, [committed.id]);
  assert.equal(stored.revisions.length, 4);
});
test('invalid dates, cyclic histories and version collisions are rejected', async () => {
  const bundle = createVault('1', random);
  assert.throws(() => append(bundle, random, { ...content('Fictional entry'), date: '2026-02-30' }));
  const saved = append(bundle, random, content('Fictional entry'));
  const cycle = structuredClone(saved); cycle.revisions[0].parents = [cycle.revisions[0].id];
  assert.throws(() => validateBundle(cycle));
  const changed = structuredClone(saved); changed.revisions[0].content.text = 'Fictional modified version';
  assert.throws(() => mergeBundles(saved, changed));
});

test('pairing accepts private addresses and authenticates encrypted transport in both directions', () => {
  const token = 'ef'.repeat(32);
  const url = 'http://192.168.1.2:47831';
  assert.deepEqual(parsePairing(JSON.stringify({ url, token })), { url, token });
  const expiring = { url, token, incremental: true, expires: 1770000300000 };
  assert.deepEqual(parsePairing(JSON.stringify(expiring)), expiring);
  assert.deepEqual(parsePairing(JSON.stringify({ ...expiring, digestVersion: 2 })), { ...expiring, digestVersion: 2 });
  for (const expires of [-1, 1.2, '1770000300000', null]) {
    assert.throws(() => parsePairing(JSON.stringify({ ...expiring, expires })), /有效期无效/);
  }
  for (const url of ['http://example.com', 'http://8.8.8.8', 'http://user:password@192.168.1.2', 'http://192.168.1.2/sync']) {
    assert.throws(() => parsePairing(JSON.stringify({ url, token })));
  }
  const sealed = packTransport(token, { text: 'Fictional transport message' }, random, 'request');
  assert.deepEqual(unpackTransport(token, sealed, 'request'), { text: 'Fictional transport message' });
  assert.throws(() => unpackTransport(token, sealed, 'response'));
  assert.throws(() => unpackTransport('ab'.repeat(32), sealed, 'request'));
});
