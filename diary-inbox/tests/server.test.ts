import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { request } from 'node:http';
import { DesktopStore } from '../desktop/storage.ts';
import { createDiaryServer } from '../desktop/server.ts';
import { append, applyVaultRefresh, createGate, createRevision, createVault, entries, revisionHistoryFingerprint, sharedBundle, exchange, packTransport, unpackTransport,
  RevisionCollisionError, sharedRevisionDigest, SyncPairingError, type Bundle,
  unlock, vaultBytes, vaultSnapshotBytes, MAX_BYTES, MAX_DIARY_TEXT, MAX_REVISIONS, VaultCapacityError, type VaultRefreshDelta } from '../src/core.ts';

test('SQLite persists plaintext behind the app lock and merges simultaneous writers without losing history', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-synthetic-test-'));
  const path = join(dir, 'fixture.sqlite');
  const store = new DesktopStore(path);
  try {
    const random = (n: number) => new Uint8Array(randomBytes(n));
    const bundle = createVault('fictional-sqlite-passphrase', random);
    const marker = 'FICTIONAL_SENTINEL_NOT_IN_DATABASE';
    const a = append(bundle, random, { text: marker, date: '2026-02-01', updatedAt: new Date().toISOString(), deleted: false });
    const b = append(bundle, random, { text: marker, date: '2026-02-02', updatedAt: new Date().toISOString(), deleted: false });
    await Promise.all([store.merge(a), store.merge(b)]);
    assert.equal((await store.load())!.revisions.length, 2);
    store.close();
    assert.equal((await readFile(path)).includes(Buffer.from(marker)), true);
    const reopened = new DesktopStore(path);
    assert.equal((await reopened.load())!.revisions.length, 2); reopened.close();
  } finally { store.close(); await rm(dir, { recursive: true, force: true }); }
});

test('a cached revision save sees changes committed by another SQLite connection', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-revision-cache-test-'));
  const filename = join(dir, 'fixture.sqlite');
  const store = new DesktopStore(filename);
  const other = new DesktopStore(filename);
  try {
    const base = createVault(null, randomBytes);
    const vaultId = base.header.vaultId;
    const body = { date: '2026-02-15', text: 'Fictional first window', updatedAt: '2026-02-15T12:00:00Z', deleted: false };
    await store.merge(base);
    const first = createRevision(randomBytes, body);
    await store.commitRevision({ vaultId, revision: first, reuseDraft: false });
    const known = (await store.load())!;
    const remote = createRevision(randomBytes, { ...body, text: 'Fictional second window' });
    await other.commitRevision({ vaultId, revision: remote, reuseDraft: false });
    const update = createRevision(randomBytes, { ...body, text: 'Fictional update' }, remote.entryId, [remote.id]);
    const result = await store.commitRevisionForClient({ vaultId, revision: update, reuseDraft: false }, revisionHistoryFingerprint(known));
    assert.ok('bundle' in result);
    assert.deepEqual(result.bundle, await other.load());
    assert.equal(result.bundle.revisions.length, 3);
    const gate = createGate('fictional-second-window-lock', randomBytes);
    await other.updateGate({ vaultId, expected: null, next: gate }, '');
    const refreshed = await store.commitRevisionForClient({ vaultId, revision: update, reuseDraft: false }, revisionHistoryFingerprint(result.bundle));
    assert.deepEqual(refreshed, { revision: update, gate });
    const knownIds = result.bundle.revisions.map(row => row.id).join('');
    const candidate = createRevision(randomBytes, { ...body, text: 'Fictional entry from second connection' });
    const candidateIds = knownIds + candidate.id;
    assert.equal(store.syncManifest(vaultId, candidateIds), candidate.id);
    await other.commitRevision({ vaultId, revision: candidate, reuseDraft: false });
    assert.equal(store.syncManifest(vaultId, candidateIds), '');
    assert.deepEqual(await store.load(), await other.load());
  } finally {
    other.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('desktop loads reuse the save snapshot and discard it after another connection writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-load-cache-test-'));
  const filename = join(dir, 'fixture.sqlite');
  const store = new DesktopStore(filename);
  const other = new DesktopStore(filename);
  try {
    const base = createVault(null, randomBytes);
    const vaultId = base.header.vaultId;
    assert.equal(await store.load(), null);
    await other.merge(base);
    const opened = (await store.load())!;
    assert.equal(opened.header.vaultId, vaultId);
    assert.equal(await store.load(), opened);
    const body = { date: '2026-02-15', text: 'Fictional cache check', updatedAt: '2026-02-15T12:00:00Z', deleted: false };
    const first = createRevision(randomBytes, body);
    const { bundle: saved } = await store.commitRevision({ vaultId, revision: first, reuseDraft: false });
    assert.equal(await store.load(), saved);
    const second = createRevision(randomBytes, body);
    await other.commitRevision({ vaultId, revision: second, reuseDraft: false });
    const updated = (await store.load())!;
    assert.deepEqual(updated.revisions.map(revision => revision.id).sort(), [first.id, second.id].sort());
    assert.equal(await store.load(), updated);
    const gate = createGate('fictional-cache-lock', randomBytes);
    await store.updateGate({ vaultId, expected: null, next: gate }, '');
    assert.deepEqual((await store.load())!.gate, gate);
  } finally {
    other.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('cached saves enforce the exact UTF-8 byte limit without charging a retry', async t => {
  const store = new DesktopStore(':memory:');
  t.after(() => store.close());
  const base = createVault(null, randomBytes);
  const vaultId = base.header.vaultId;
  const body = { date: '2026-02-15', text: '中'.repeat(MAX_DIARY_TEXT), updatedAt: '2026-02-15T12:00:00Z', deleted: false };
  const final = createRevision(randomBytes, { ...body, text: '合成\n🙂' });
  base.revisions = Array.from({ length: 111 }, () => createRevision(randomBytes, body));
  const spare = createRevision(randomBytes, { ...body, text: '' });
  base.revisions.push(spare);
  const sizeWithFinal = vaultBytes({ ...base, revisions: [...base.revisions, final] });
  assert.ok(sizeWithFinal < MAX_BYTES && MAX_BYTES - sizeWithFinal < MAX_DIARY_TEXT * 3);
  const remaining = MAX_BYTES - sizeWithFinal;
  spare.content.text = '中'.repeat(Math.floor(remaining / 3)) + 'x'.repeat(remaining % 3);
  const initial = await store.merge(base);
  const save = (revision: typeof final, known = initial) =>
    store.commitRevisionForClient({ vaultId, revision, reuseDraft: false }, revisionHistoryFingerprint(known));
  assert.deepEqual(await save(initial.revisions[0]), { revision: initial.revisions[0], gate: null });
  assert.deepEqual(await save(final), { revision: final, gate: null });
  const full = (await store.load())!;
  assert.equal(vaultBytes(full), MAX_BYTES);
  assert.deepEqual(await save(final, full), { revision: final, gate: null });
  await assert.rejects(save(createRevision(randomBytes, { ...body, text: 'x' }), full),
    (error: unknown) => error instanceof VaultCapacityError && error.limit === 'bytes');
  const extra = createRevision(randomBytes, { ...body, text: 'x' });
  const ids = full.revisions.map(row => row.id).join('') + extra.id;
  assert.throws(() => store.receiveDelta(vaultId, ids, [extra], sharedRevisionDigest(full.revisions, 2), 2),
    (error: unknown) => error instanceof VaultCapacityError && error.limit === 'bytes');
  assert.equal(store.syncStatus()?.receipt, null);
  assert.deepEqual(await store.load(), full);
});

test('a paired merge over the revision limit reports capacity and leaves the database unchanged', async () => {
  const id = (number: number) => number.toString(16).padStart(32, '0');
  const store = new DesktopStore(':memory:');
  const server = createDiaryServer(store, '.', { lan: true });
  const full = createVault(null, randomBytes);
  const body = { date: '2026-02-15', text: 'Synthetic capacity entry', updatedAt: '2026-02-15T12:00:00Z', deleted: false };
  full.revisions = Array.from({ length: MAX_REVISIONS }, (_, index) => ({
    id: id(index + 1), entryId: id(MAX_REVISIONS + 1), parents: index ? [id(index)] : [], content: body
  }));
  await store.merge(full);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    const { session } = await (await fetch(url + '/api/session')).json();
    const headers = { 'X-Diary-Session': session, 'Content-Type': 'application/json' };
    const { token } = await (await fetch(url + '/api/pair', { method: 'POST', headers })).json();
    const incoming = append({ ...full, revisions: [] }, randomBytes, body);
    await assert.rejects(exchange({ url, token }, incoming, randomBytes),
      (error: unknown) => error instanceof VaultCapacityError && error.limit === 'revisions');
    await assert.rejects(exchange({ url, token, incremental: true, digestVersion: 2 }, incoming, randomBytes),
      (error: unknown) => error instanceof VaultCapacityError && error.limit === 'revisions');
    const local = await fetch(url + '/api/store', { method: 'POST', headers, body: JSON.stringify(incoming) });
    assert.equal(local.status, 413);
    assert.equal((await local.json()).capacity, 'revisions');
    const commit = { vaultId: full.header.vaultId, revision: incoming.revisions[0], reuseDraft: true, expectedGateSalt: null };
    const revision = await fetch(url + '/api/revision', { method: 'POST', headers, body: JSON.stringify(commit) });
    assert.equal(revision.status, 413);
    assert.equal((await revision.json()).capacity, 'revisions');
    assert.deepEqual(await store.load(), full);
    assert.deepEqual(store.syncStatus(), { vaultId: full.header.vaultId, revisionCount: MAX_REVISIONS, gateSalt: null, receipt: null });
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  }
});

test('single revision saves require local authorization and preserve history on retries and invalid parents', async t => {
  const store = new DesktopStore(':memory:');
  const server = createDiaryServer(store, '.');
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const rootContent = { date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', deleted: false, text: 'Fictional base' };
  const before = append(createVault('fictional-lock', randomBytes), randomBytes, rootContent);
  await store.merge(before);
  const [root] = before.revisions;
  const edit = { ...rootContent, text: 'Fictional desktop edit' };
  const revision = createRevision(randomBytes, edit, root.entryId, [root.id]);
  const commit = { vaultId: before.header.vaultId, revision, reuseDraft: true, expectedGateSalt: before.gate!.salt as string | null | undefined };
  const { session } = await (await fetch(url + '/api/session')).json();
  const save = (value: typeof commit & { knownHistory?: string; expectedGateSalt?: string | null } = commit, headers: Record<string, string> = { 'X-Diary-Session': session }) =>
    fetch(url + '/api/revision', { method: 'POST', headers, body: JSON.stringify(value) });
  const known = { vaultId: commit.vaultId, revisionCount: before.revisions.length, gate: before.gate! };
  const refresh = (value: typeof known, authorized = true) => fetch(url + '/api/store/refresh', {
    method: 'POST', headers: authorized ? { 'X-Diary-Session': session } : {}, body: JSON.stringify(value)
  });
  assert.equal((await refresh(known, false)).status, 401);
  assert.equal((await refresh({ ...known, revisionCount: -1 })).status, 400);
  const unchanged = await refresh(known);
  assert.equal(unchanged.status, 200);
  assert.equal(await unchanged.json(), null);
  assert.equal((await save(commit, {})).status, 401);
  assert.equal((await save({ ...commit, expectedGateSalt: undefined })).status, 400);
  assert.equal((await save(commit, { 'X-Diary-Session': session, Origin: 'https://example.com' })).status, 403);
  assert.equal((await save({ ...commit, vaultId: '01'.repeat(16) })).status, 400);
  assert.equal((await save({ ...commit, revision: { ...revision, parents: ['02'.repeat(16)] } })).status, 400);
  assert.equal((await save({ ...commit, revision: { ...revision, content: { ...edit, date: '2026-02-30' } } })).status, 400);
  assert.deepEqual(await store.load(), before);

  const incoming = append(before, randomBytes, { ...edit, text: 'Fictional phone edit' }, root.entryId, [root.id]);
  await store.receive(sharedBundle(incoming));
  assert.deepEqual(await (await refresh(known)).json(), await store.load());
  const saved = await save({ ...commit, knownHistory: revisionHistoryFingerprint(before) });
  assert.equal(saved.status, 200);
  const result = await saved.json();
  assert.deepEqual(result.revision, revision);
  assert.deepEqual(result.bundle, await store.load());
  assert.equal(result.bundle.revisions.length, 3);
  assert.deepEqual(result.bundle.gate, before.gate);
  assert.deepEqual(await (await save()).json(), result);
  const sameCountDifferentHistory = { ...result.bundle, revisions: [root, revision, revision] };
  assert.deepEqual(await (await save({ ...commit, knownHistory: revisionHistoryFingerprint(sameCountDifferentHistory) })).json(), result);
  const retried = createRevision(randomBytes, { ...edit, updatedAt: '2026-02-16T12:00:00Z' }, root.entryId, [root.id]);
  assert.deepEqual(await (await save({ ...commit, revision: retried })).json(), result);
  assert.equal((await save({ ...commit, revision: { ...revision, content: { ...edit, text: 'Fictional collision' } } })).status, 400);
  assert.deepEqual(await store.load(), result.bundle);

  const nextGate = createGate('fictional-changed-lock', randomBytes);
  const relocked = await store.updateGate({ vaultId: commit.vaultId, expected: before.gate!, next: nextGate }, 'fictional-lock');
  const pending = createRevision(randomBytes, { ...edit, text: 'Fictional unsaved change' }, root.entryId, [revision.id]);
  for (const expectedGateSalt of [null, before.gate!.salt]) {
    const stale = await save({ ...commit, revision: pending, expectedGateSalt });
    assert.equal(stale.status, 409);
    assert.deepEqual(await stale.json(), {
      code: 'app-lock-changed', gate: nextGate, error: '应用锁已更新，请重新解锁后重试'
    });
    assert.deepEqual(await store.load(), relocked);
  }
  assert.equal((await save({ ...commit, revision: pending, expectedGateSalt: 'invalid' })).status, 400);

  const reordered = { ...result.bundle, revisions: [...result.bundle.revisions].reverse() };
  const status = async () => (await fetch(url + '/api/sync-status', {
    headers: { 'X-Diary-Session': session }
  })).json();
  assert.deepEqual(await status(), {
    vaultId: commit.vaultId, revisionCount: 3, gateSalt: nextGate.salt, receipt: store.syncStatus()?.receipt
  });
  await store.updateGate({ vaultId: commit.vaultId, expected: nextGate, next: null }, 'fictional-changed-lock');
  assert.deepEqual(await (await refresh({ ...known, revisionCount: reordered.revisions.length })).json(), await store.load());
  assert.equal((await status()).gateSalt, null);
  assert.equal((await status()).revisionCount, 3);
  const next = createRevision(randomBytes, { ...edit, text: 'Fictional follow-up' }, root.entryId, [revision.id]);
  const small = await save({ ...commit, revision: next, expectedGateSalt: nextGate.salt, knownHistory: revisionHistoryFingerprint(reordered) });
  assert.equal(small.status, 200);
  assert.deepEqual(await small.json(), { revision: next, gate: null });
  assert.equal((await store.load())?.revisions.length, 4);
});

test('desktop refresh returns only new revisions for a verified snapshot and falls back for divergent history', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-refresh-test-'));
  const filename = join(dir, 'fixture.sqlite');
  const store = new DesktopStore(filename);
  const writer = new DesktopStore(filename);
  const server = createDiaryServer(store, '.');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    writer.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { session } = await (await fetch(url + '/api/session')).json();
  const body = { date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', deleted: false, text: '虚构日记'.repeat(100) };
  const base = createVault(null, randomBytes);
  const requestBody = (snapshot: Bundle) => ({ vaultId: snapshot.header.vaultId, revisionCount: snapshot.revisions.length,
    knownHistory: revisionHistoryFingerprint(snapshot), gate: snapshot.gate ?? null });
  const refresh = (known: ReturnType<typeof requestBody>) => fetch(url + '/api/store/refresh', { method: 'POST',
    headers: { 'X-Diary-Session': session }, body: JSON.stringify(known) });
  assert.deepEqual(await (await refresh(requestBody(base))).json(), { missing: true });
  const before = await writer.merge({ ...base, revisions: Array.from({ length: 512 }, (_, i) => ({
    ...createRevision(randomBytes, body), id: (i + 512).toString(16).padStart(32, '0')
  })) });
  assert.equal(await (await refresh(requestBody(before))).json(), null);
  assert.equal((await refresh({ ...requestBody(before), knownHistory: 'invalid' })).status, 400);
  const first = before.revisions[0];
  const added = { ...createRevision(randomBytes, { ...body, text: '虚构的手机同步内容' }, first.entryId, [first.id]), id: '1'.padStart(32, '0') };
  await writer.receive({ ...before, revisions: [...before.revisions, added] });
  const current = (await store.load())!;
  const reply = await refresh(requestBody({ ...before, revisions: [...before.revisions].reverse() }));
  assert.equal(reply.status, 200);
  const wire = await reply.text();
  assert.ok(Buffer.byteLength(wire) < 512);
  assert.ok(vaultSnapshotBytes(current) > 500_000);
  const delta = JSON.parse(wire) as VaultRefreshDelta;
  assert.deepEqual(delta, { additions: [added], gate: null });
  vaultSnapshotBytes(before);
  const refreshed = applyVaultRefresh(before, delta);
  assert.deepEqual(refreshed, current);
  assert.equal(vaultSnapshotBytes(refreshed), vaultBytes(current));
  const empty = { ...before, revisions: [] };
  vaultSnapshotBytes(empty);
  const fromEmpty = applyVaultRefresh(empty, await (await refresh(requestBody(empty))).json());
  assert.deepEqual(fromEmpty, current);
  assert.equal(vaultSnapshotBytes(fromEmpty), vaultBytes(current));
  const nonPrefix = { ...current, revisions: current.revisions.filter(row => row.id !== before.revisions[1].id) };
  assert.deepEqual(await (await refresh(requestBody(nonPrefix))).json(), current);
  const divergent = { ...current, revisions: [...before.revisions, createRevision(randomBytes, body)] };
  assert.deepEqual(await (await refresh(requestBody(divergent))).json(), current);
  const gate = createGate('fictional-refresh-lock', randomBytes);
  await writer.updateGate({ vaultId: current.header.vaultId, expected: null, next: gate }, '');
  const gateOnly = await (await refresh(requestBody(current))).json();
  assert.deepEqual(gateOnly, { additions: [], gate });
  const locked = applyVaultRefresh(refreshed, gateOnly);
  assert.equal(locked.revisions, refreshed.revisions);
  assert.equal(vaultSnapshotBytes(locked), vaultBytes(locked));
  assert.equal(await (await refresh(requestBody(locked))).json(), null);
});

test('backup import requires the previewed history in the write transaction', async t => {
  const store = new DesktopStore(':memory:');
  const server = createDiaryServer(store, '.');
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const body = { date: '2026-02-15', text: 'Synthetic base', updatedAt: '2026-02-15T12:00:00Z', deleted: false };
  const before = await store.merge(append(createVault('fictional-local-lock', randomBytes), randomBytes, body));
  const incoming = { ...append(before, randomBytes, { ...body, text: 'Synthetic backup entry' }),
    gate: createGate('fictional-backup-lock', randomBytes) };
  const { session } = await (await fetch(url + '/api/session')).json();
  const submit = (expectedHistory: string, token = session, expectedGateSalt: string | null = before.gate!.salt) => fetch(url + '/api/backup-import', {
    method: 'POST', headers: { 'X-Diary-Session': token }, body: JSON.stringify({ incoming, expectedHistory, expectedGateSalt })
  });
  const expected = revisionHistoryFingerprint(before);
  assert.equal((await submit(expected, '')).status, 401);
  assert.equal((await submit('malformed')).status, 400);
  const sync = await store.receive(append(before, randomBytes, { ...body, text: 'Synthetic synced entry' }));
  const stale = await submit(expected);
  assert.equal(stale.status, 200);
  assert.deepEqual(await stale.json(), { bundle: sync, receipt: null });
  assert.deepEqual(await store.load(), sync);
  const next = createGate('fictional-new-lock', randomBytes);
  const relocked = await store.updateGate({
    vaultId: before.header.vaultId, expected: before.gate!, next
  }, 'fictional-local-lock');
  assert.deepEqual(await (await submit(revisionHistoryFingerprint(sync))).json(), { bundle: relocked, receipt: null });
  assert.deepEqual(await store.load(), relocked);
  const accepted = await submit(revisionHistoryFingerprint(sync), session, next.salt);
  assert.equal(accepted.status, 200);
  const result = await accepted.json();
  assert.deepEqual(result.receipt.changes, { added: 1, updated: 0, deleted: 0, conflicts: 0, revisions: 1 });
  assert.deepEqual(result.bundle, await store.load());
  assert.deepEqual(result.bundle.gate, next);
  assert.equal(result.bundle.revisions.length, 3);
  assert.deepEqual(await (await submit(revisionHistoryFingerprint(sync), session, next.salt)).json(), { bundle: result.bundle, receipt: null });
});

test('bulk tag rename requires the confirmed versions and applies only once', async t => {
  const store = new DesktopStore(':memory:');
  const server = createDiaryServer(store, '.');
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const content = {
    date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', deleted: false,
    text: 'Fictional desktop entry', tags: ['garden']
  };
  const first = append(createVault(null, randomBytes), randomBytes, content);
  const before = append(first, randomBytes, { ...content, text: 'Fictional second entry' });
  await store.merge(before);
  const [root, second] = before.revisions;
  const commit = {
    vaultId: before.header.vaultId, source: 'garden', destination: 'outdoors',
    parents: [root.id, second.id], conflicts: 0
  };
  const submit = (value: typeof commit, session = '', expectedGateSalt: string | null = null) => fetch(url + '/api/tag-rename', {
    method: 'POST', headers: { 'X-Diary-Session': session }, body: JSON.stringify({ ...value, expectedGateSalt })
  });
  assert.equal((await submit(commit)).status, 401);
  const { session } = await (await fetch(url + '/api/session')).json();
  const phoneEdit = { ...content, text: 'Fictional phone edit' };
  const edited = append(before, randomBytes, phoneEdit, root.entryId, [root.id]);
  const incoming = append(edited, randomBytes, { ...content, text: 'Fictional new phone entry' });
  const synced = await store.receive(sharedBundle(incoming));
  const stale = await submit(commit, session);
  assert.equal(stale.status, 200);
  assert.deepEqual(await stale.json(), { bundle: synced, applied: false });
  assert.deepEqual(await store.load(), synced);

  const confirmed = { ...commit, parents: entries(synced).map(entry => entry.heads[0].id) };
  const gate = createGate('fictional-lock-for-tags', randomBytes);
  const locked = await store.updateGate({ vaultId: commit.vaultId, expected: null, next: gate }, '');
  const staleLock = await submit(confirmed, session);
  assert.equal(staleLock.status, 409);
  assert.deepEqual(await staleLock.json(), { code: 'app-lock-changed', gate, error: '应用锁已更新，请重新解锁后重试' });
  assert.deepEqual(await store.load(), locked);
  const response = await submit(confirmed, session, gate.salt);
  assert.equal(response.status, 200);
  const saved = await store.load();
  assert.ok(saved);
  assert.deepEqual(await response.json(), { bundle: saved, applied: true });
  assert.equal(saved.revisions.length, synced.revisions.length + confirmed.parents.length);
  for (const revision of synced.revisions) {
    assert.deepEqual(saved.revisions.find(row => row.id === revision.id), revision);
  }
  for (const { heads } of entries(saved)) {
    assert.equal(heads.length, 1);
    const [head] = heads;
    assert.deepEqual(head.content.tags, ['outdoors']);
    assert.equal(head.content.text, entries(synced).find(entry => entry.id === head.entryId)?.heads[0].content.text);
  }
  assert.deepEqual(await (await submit(confirmed, session, gate.salt)).json(), { bundle: saved, applied: false });
  assert.deepEqual(await store.load(), saved);
});

test('retry after a lost sync response converges both diaries without duplicate revisions', async t => {
  const phone = new DesktopStore(':memory:');
  const computer = new DesktopStore(':memory:');
  const server = createDiaryServer(computer, '.', { lan: true });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    phone.close();
    computer.close();
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { session } = await (await fetch(url + '/api/session')).json();
  const { token } = await (await fetch(url + '/api/pair', { method: 'POST', headers: { 'X-Diary-Session': session } })).json();
  const pair = { url, token, incremental: true as const, digestVersion: 2 as const };
  const entry = { date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', deleted: false };
  const base = append(createVault(null, randomBytes), randomBytes, { ...entry, text: 'Fictional common entry' });
  const [root] = base.revisions;
  const mobile = append(base, randomBytes, { ...entry, text: 'Fictional phone edit' }, root.entryId, [root.id]);
  const desktop = append(base, randomBytes, { ...entry, text: 'Fictional computer edit' }, root.entryId, [root.id]);
  await phone.merge(mobile);
  const savedDesktop = await computer.merge(desktop);
  const remote = await exchange(pair, null, randomBytes);
  assert.deepEqual(remote, savedDesktop);
  const originalFetch = globalThis.fetch;
  const uploads: string[][] = [];
  const lostResponse = t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const payload = unpackTransport(token, JSON.parse(String(args[1]?.body)), 'request') as
      { kind: string; revisions?: typeof mobile.revisions; digestVersion?: number };
    assert.equal(payload.digestVersion, 2);
    const response = await originalFetch(...args);
    assert.equal(response.status, 200);
    if (payload.kind === 'manifest') return response;
    assert.equal(payload.kind, 'delta');
    uploads.push(payload.revisions!.map(revision => revision.id));
    await response.arrayBuffer();
    // Simulate the native networking stack retrying the identical encrypted POST.
    return originalFetch(...args);
  });
  try {
    await assert.rejects(exchange(pair, mobile, randomBytes), /响应未收到，请重试同步/);
  } finally {
    lostResponse.mock.restore();
  }
  assert.deepEqual(uploads, [[mobile.revisions[1].id]]);
  assert.deepEqual(await phone.load(), { ...mobile, revisions: [...mobile.revisions].sort((a, b) => a.id.localeCompare(b.id)) });
  const committed = await computer.load();
  assert.equal(committed?.revisions.length, 3);
  const desktopOnly = desktop.revisions[1];
  const invalidParent = createRevision(randomBytes, { ...entry, text: 'Fictional invalid branch' }, root.entryId, [desktopOnly.id]);
  const syncStatus = computer.syncStatus();
  assert.equal(syncStatus?.receipt?.changes.revisions, 1);
  assert.deepEqual(syncStatus?.receipt?.entryIds, [root.entryId]);
  assert.throws(() => computer.receiveDelta(base.header.vaultId, root.id + invalidParent.id, [invalidParent],
    sharedRevisionDigest([root], 2), 2), /缺少前序版本/);
  assert.equal(await computer.load(), committed);
  assert.deepEqual(computer.syncStatus(), syncStatus);
  const requests: string[] = [];
  const recordRequest = t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const payload = unpackTransport(token, JSON.parse(String(args[1]?.body)), 'request') as { kind: string };
    requests.push(payload.kind);
    return originalFetch(...args);
  });
  let retry;
  try {
    retry = await exchange(pair, mobile, randomBytes);
    assert.deepEqual(requests.splice(0), ['manifest']);
    assert.deepEqual(computer.syncStatus()?.lastReceived, syncStatus?.receipt);
    const unchanged = await exchange(pair, retry!, randomBytes);
    assert.equal(unchanged?.revisions, retry?.revisions);
    assert.equal(await computer.load(), committed);
    assert.deepEqual(requests, ['manifest']);
  } finally {
    recordRequest.mock.restore();
  }
  assert.deepEqual(retry, committed);
  assert.deepEqual(computer.syncStatus()?.receipt?.changes,
    { added: 0, updated: 0, deleted: 0, conflicts: 0, revisions: 0 });
  assert.deepEqual(computer.syncStatus()?.lastReceived, syncStatus?.receipt);
  assert.deepEqual(await phone.merge(retry!), committed);
  assert.deepEqual(await computer.load(), committed);
  assert.equal(entries(retry!)[0].heads.length, 2);
  const collision = { ...retry!, revisions: retry!.revisions.map(revision => revision.id === root.id
    ? { ...revision, content: { ...revision.content, text: 'Fictional mismatched shared content' } }
    : revision) };
  const statusBeforeCollision = computer.syncStatus();
  const cacheBeforeCollision = await computer.load();
  const legacyIncremental = { url, token, incremental: true as const };
  for (const connection of [pair, legacyIncremental, { url, token }]) {
    await assert.rejects(exchange(connection, collision, randomBytes), {
      name: RevisionCollisionError.name, message: /相同编号的日记版本，但内容不一致/
    });
  }
  assert.deepEqual(await phone.load(), committed);
  assert.deepEqual(await computer.load(), committed);
  assert.equal(await computer.load(), cacheBeforeCollision);
  assert.deepEqual(computer.syncStatus(), statusBeforeCollision);
  assert.deepEqual(await exchange(legacyIncremental, mobile, randomBytes), committed);
  const send = async (bundle: typeof mobile, reply?: 'missing') => {
    const requestId = randomBytes(16).toString('hex');
    const response = await fetch(url + '/sync', {
      method: 'POST', body: JSON.stringify(packTransport(token, { requestId, bundle, reply }, randomBytes, 'request'))
    });
    assert.equal(response.status, 200);
    return { requestId, payload: unpackTransport(token, await response.json(), 'response') };
  };
  const partial = await send(mobile, 'missing');
  assert.deepEqual(partial.payload, { requestId: partial.requestId, missing: desktop.revisions.slice(1) });
  const current = await send(retry!, 'missing');
  assert.deepEqual(current.payload, { requestId: current.requestId, missing: [] });
  const legacy = await send(mobile);
  assert.deepEqual(legacy.payload, { requestId: legacy.requestId, bundle: sharedBundle(committed!) });
});

test('Markdown import counts repeated entries and avoids duplicates across concurrent submissions', async t => {
  const store = new DesktopStore(':memory:');
  const server = createDiaryServer(store, '.');
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const content = { date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', deleted: false, text: 'Fictional entry' };
  const base = append(createVault(null, randomBytes), randomBytes, content);
  await store.merge(base);
  const file = () => ({
    ...base, revisions: [
      createRevision(randomBytes, content), createRevision(randomBytes, content),
      createRevision(randomBytes, { ...content, text: 'Fictional other entry' })
    ]
  });
  const post = (incoming: ReturnType<typeof file> & { selectedIds?: string[] }, session = '', expectedGateSalt: string | null = null) => fetch(url + '/api/markdown-import', {
    method: 'POST', headers: { 'X-Diary-Session': session }, body: JSON.stringify({ ...incoming, expectedGateSalt })
  });
  assert.equal((await post(file())).status, 401);
  const { session } = await (await fetch(url + '/api/session')).json();
  const results = await Promise.all([file(), file()].map(async incoming => {
    const response = await post(incoming, session);
    assert.equal(response.status, 200);
    return response.json();
  }));
  assert.deepEqual(results.map(result => result.added).sort(), [0, 2]);
  assert.deepEqual(results.map(result => result.skipped).sort(), [1, 3]);
  assert.equal((await store.load())?.revisions.length, 3);

  const selected = createRevision(randomBytes, content);
  const excluded = createRevision(randomBytes, { ...content, text: 'Fictional excluded entry' });
  const partial = { ...base, revisions: [createRevision(randomBytes, content), createRevision(randomBytes, content), selected, excluded] };
  const invalid = await post({ ...partial, selectedIds: ['01'.repeat(16)] }, session);
  assert.equal(invalid.status, 400);
  const selection = { ...partial, selectedIds: [selected.id] };
  const gate = createGate('fictional-lock-for-markdown', randomBytes);
  const locked = await store.updateGate({ vaultId: base.header.vaultId, expected: null, next: gate }, '');
  const staleLock = await post(selection, session);
  assert.equal(staleLock.status, 409);
  assert.deepEqual(await staleLock.json(), { code: 'app-lock-changed', gate, error: '应用锁已更新，请重新解锁后重试' });
  assert.deepEqual(await store.load(), locked);
  const response = await post(selection, session, gate.salt);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.added, 1);
  assert.equal(result.skipped, 0);
  const retry = await (await post(selection, session, gate.salt)).json();
  assert.equal(retry.added, 0);
  assert.equal(retry.skipped, 1);
  assert.equal((await store.load())?.revisions.length, 4);
  assert.ok(!(await store.load())?.revisions.some(revision => revision.id === excluded.id));

  const repeat = { ...content, text: 'Fictional repeated paragraph' };
  const earlier = createRevision(randomBytes, repeat);
  const later = createRevision(randomBytes, repeat);
  const repeatedFile = { ...base, revisions: [earlier, later] };
  const submit = async (revision: typeof earlier) => {
    const reply = await post({ ...repeatedFile, selectedIds: [revision.id] }, session, gate.salt);
    assert.equal(reply.status, 200);
    return reply.json();
  };
  assert.equal((await submit(later)).added, 1);
  assert.equal((await submit(later)).skipped, 1);
  assert.equal((await submit(earlier)).added, 1);
  const final = (await store.load())!;
  assert.deepEqual(final.revisions.filter(revision => revision.content.text === repeat.text).map(revision => revision.id),
    [earlier.id, later.id].sort());
});

test('sync deadline aborts a stalled response body without using AbortSignal.timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(AbortSignal, 'timeout', () => { throw new Error('Unavailable in React Native'); });
  let reading!: () => void;
  const readingBody = new Promise<void>(resolve => { reading = resolve; });
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const body = new ReadableStream({
      start(stream) {
        init.signal!.addEventListener('abort', () => stream.error(new Error('Request aborted')), { once: true });
        reading();
      }
    });
    return new Response(body, { status: 200 });
  });
  const sync = exchange({ url: 'http://127.0.0.1', token: randomBytes(32).toString('hex') }, null, randomBytes);
  const timedOut = assert.rejects(sync, /同步超时/);
  await Promise.race([readingBody, timedOut]);
  t.mock.timers.tick(15000);
  await timedOut;
});

test('sync explains an invalid encrypted response without exposing parser errors', async t => {
  const pair = { url: 'http://127.0.0.1', token: randomBytes(32).toString('hex') };
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>Fictional non-sync response</html>'));
  await assert.rejects(exchange(pair, null, randomBytes), {
    name: SyncPairingError.name, message: /无法验证电脑的同步响应/
  });
});

test('local-only mode keeps the diary available and refuses LAN pairing', async t => {
  const store = new DesktopStore(':memory:');
  const server = createDiaryServer(store, '.');
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { session } = await (await fetch(`${origin}/api/session`)).json();
  const headers = { 'X-Diary-Session': session };
  assert.equal((await fetch(`${origin}/api/store`, { headers })).status, 200);
  assert.equal((await fetch(`${origin}/api/pair`, { method: 'POST', headers })).status, 403);
  assert.deepEqual(await (await fetch(`${origin}/api/pair`, { headers })).json(), { lan: false, id: null });
  assert.equal((await fetch(`${origin}/sync`, { method: 'POST', body: '{}' })).status, 403);
});

test('LAN requires an encrypted pairing key; browser origins, replays and rebinding are denied', async () => {
  const store = new DesktopStore(':memory:');
  const server = createDiaryServer(store, '.', { lan: true });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    assert.equal((await fetch(`${origin}/api/store`)).status, 401);
    assert.equal((await fetch(`${origin}/api/sync-status`)).status, 401);
    assert.equal((await fetch(`${origin}/api/pair`)).status, 401);
    assert.equal((await fetch(`${origin}/api/session`, { headers: { Origin: 'https://example.com' } })).status, 403);
    // Undici normalizes Host; use the raw HTTP API to actually exercise rebinding.
    const reboundStatus = await new Promise<number | undefined>((resolve, reject) => {
      const req = request(`${origin}/api/session`, { headers: { Host: 'example.com' } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end();
    });
    assert.equal(reboundStatus, 403);
    assert.equal((await fetch(`${origin}/sync`, { method: 'POST', body: '{}' })).status, 401);
    const { session } = await (await fetch(`${origin}/api/session`)).json();
    const headers = { 'X-Diary-Session': session, 'Content-Type': 'application/json' };
    const pairingStatus = async () => (await fetch(`${origin}/api/pair`, { headers })).json();
    assert.deepEqual(await pairingStatus(), { lan: true, id: null });
    const pairing = await (await fetch(`${origin}/api/pair`, { method: 'POST', headers })).json();
    const random = (n: number) => new Uint8Array(randomBytes(n));
    const blank = createVault('fictional-network-passphrase', random);
    const bundle = append(blank, random, {
      date: '2026-01-15', text: 'Fictional organized diary', deleted: false,
      updatedAt: '2026-01-15T12:00:00Z', tags: ['读书'], favorite: true, mood: 'calm'
    });
    const pair = { url: origin, token: pairing.token };
    assert.equal(await exchange(pair, null, random), null);
    await store.merge(blank);
    const syncStatus = async () => (await fetch(`${origin}/api/sync-status`, { headers })).json();
    assert.deepEqual(await syncStatus(), { vaultId: blank.header.vaultId, revisionCount: 0, gateSalt: blank.gate!.salt, receipt: null });
    assert.deepEqual(await exchange(pair, bundle, random), sharedBundle(bundle));
    const { vaultId, revisionCount, gateSalt, receipt } = await syncStatus();
    assert.equal(gateSalt, blank.gate!.salt);
    assert.equal(vaultId, bundle.header.vaultId);
    assert.equal(revisionCount, 1);
    assert.deepEqual(receipt.changes, { added: 1, updated: 0, deleted: 0, conflicts: 0, revisions: 1 });
    assert.deepEqual(await exchange(pair, null, random), sharedBundle(bundle));
    await assert.rejects(exchange(pair, createVault(null, random), random), /这是另一个日记本/);
    assert.deepEqual(await syncStatus(), { vaultId, revisionCount, gateSalt, receipt });
    assert.deepEqual(await store.load(), bundle); // The local lock stays private and unchanged.
    const body = JSON.stringify(packTransport(pair.token, { requestId: 'ab'.repeat(16), bundle: null }, random, 'request'));
    assert.equal((await fetch(`${origin}/sync`, { method: 'POST', headers: { Origin: origin }, body })).status, 403);
    const response = await fetch(`${origin}/sync`, { method: 'POST', body });
    assert.equal(response.status, 200);
    assert.equal((unpackTransport(pair.token, await response.json(), 'response') as any).requestId, 'ab'.repeat(16));
    assert.equal((await fetch(`${origin}/sync`, { method: 'POST', body })).status, 425);
    const invalidId = JSON.stringify(packTransport(pair.token, { requestId: ['ab'.repeat(16)], bundle: null }, random, 'request'));
    assert.equal((await fetch(`${origin}/sync`, { method: 'POST', body: invalidId })).status, 401);
    assert.deepEqual(await exchange(pair, bundle, random), sharedBundle(bundle));
    const repeated = await syncStatus();
    assert.equal(repeated.revisionCount, 1);
    assert.equal(repeated.receipt.changes.revisions, 0);
    const local = append(bundle, random, { ...bundle.revisions[0].content, text: 'Fictional second window' });
    const withLocal = await store.merge(local);
    assert.deepEqual(await syncStatus(), { vaultId, revisionCount: 2, gateSalt, receipt: repeated.receipt, lastReceived: receipt });
    assert.deepEqual(await pairingStatus(), { lan: true, id: pairing.id });
    assert.notEqual(pairing.id, pairing.token);
    const replacement = await (await fetch(`${origin}/api/pair`, { method: 'POST', headers })).json();
    assert.deepEqual(await pairingStatus(), { lan: true, id: replacement.id });
    const close = async (id: string) => (await fetch(`${origin}/api/pair?id=${id}`, { method: 'DELETE', headers })).json();
    assert.deepEqual(await close(pairing.id), { ok: false });
    assert.deepEqual(await pairingStatus(), { lan: true, id: replacement.id });
    assert.deepEqual(await exchange({ url: origin, token: replacement.token }, null, random), sharedBundle(withLocal));
    assert.deepEqual(await close(replacement.id), { ok: true });
    assert.deepEqual(await pairingStatus(), { lan: true, id: null });
    await assert.rejects(exchange(pair, null, random), {
      name: SyncPairingError.name, message: /配对码已失效/
    });

    const change = { vaultId: bundle.header.vaultId, expected: bundle.gate!, next: null };
    const disable = (password: string, authorized = true) => fetch(`${origin}/api/lock`, {
      method: 'PUT', headers: authorized ? headers : { 'Content-Type': 'application/json' },
      body: JSON.stringify({ change, password })
    });
    assert.equal((await disable('fictional-network-passphrase', false)).status, 401);
    assert.equal((await disable('fictional-incorrect-passphrase')).status, 400);
    assert.equal((await disable('fictional-network-passphrase')).status, 200);
    assert.equal((await disable('fictional-network-passphrase')).status, 400);
    assert.equal((await store.merge(bundle)).gate, undefined);

    const enable = await fetch(`${origin}/api/lock`, {
      method: 'PUT', headers,
      body: JSON.stringify({
        change: { ...change, expected: null, next: createGate('fictional-new-passphrase', random) }, password: ''
      })
    });
    assert.equal(enable.status, 200);
    const updated = (await store.load())!;
    unlock(updated, 'fictional-new-passphrase');
    assert.deepEqual(sharedBundle(updated), sharedBundle(withLocal));
  } finally {
    server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); store.close();
  }
});
