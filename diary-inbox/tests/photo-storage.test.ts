import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { DesktopStore } from '../desktop/storage.ts';
import { createRevision, createVault, exchange, exchangeWithPhotos, findSavedDraftRevision, mergeBundles, packTransport, revisionHistoryFingerprint, sharedRevisionDigest, unpackTransport } from '../src/core.ts';
import { Session } from '../src/session.ts';
import { MAX_PHOTO_BYTES, MAX_PHOTO_STORAGE_BYTES, photoInsert } from '../src/photo-storage.ts';
import { parseDiaryBackup, serializeDiaryBackup } from '../src/diary-backup.ts';
import { createDiaryServer } from '../desktop/server.ts';

// A synthetic 1 x 1 PNG, with no camera metadata.
const pixel = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=', 'base64'));

test('SQLite stores photo bytes separately and deduplicates concurrent saves across connections', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-photo-test-'));
  const path = join(dir, 'test.sqlite');
  const existing = new DatabaseSync(path);
  existing.exec('CREATE TABLE diary_vault (id INTEGER PRIMARY KEY CHECK(id=1), header TEXT NOT NULL, gate TEXT)');
  existing.close();
  const left = new DesktopStore(path);
  const right = new DesktopStore(path);
  let reopened: DesktopStore | undefined;
  try {
    const [first, second] = await Promise.all([left.photos.save(pixel), right.photos.save(pixel)]);
    assert.deepEqual(first, second);
    assert.equal(first.mime, 'image/png');
    assert.equal(first.size, pixel.byteLength);
    left.close();
    right.close();
    reopened = new DesktopStore(path);
    assert.equal(await reopened.load(), null);
    assert.deepEqual(await reopened.photos.load(first.id), { ...first, bytes: pixel });
    assert.equal(await reopened.photos.load('0'.repeat(64)), null);
    const check = new DatabaseSync(path);
    try {
      assert.equal(check.prepare('SELECT count(*) AS count FROM diary_photo').get()?.count, 1);
      const changed = new Uint8Array(pixel);
      changed[47] ^= 1;
      check.prepare('UPDATE diary_photo SET bytes=? WHERE id=?').run(changed, first.id);
      await assert.rejects(reopened.photos.load(first.id), /已损坏/);
    } finally { check.close(); }
  } finally {
    reopened?.close();
    left.close();
    right.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('photo storage rejects bad input and mismatched manifest references before writing', async () => {
  const store = new DesktopStore(':memory:');
  try {
    const reference = await store.photos.save(pixel);
    await assert.rejects(store.photos.save(new Uint8Array(MAX_PHOTO_BYTES + 1)), /单张照片/);
    await assert.rejects(store.photos.save(new Uint8Array([1, 2, 3])), /JPEG 或 PNG/);
    await assert.rejects(store.photos.save(pixel, { ...reference, size: reference.size + 1 }), /附件清单/);
    await assert.rejects(store.photos.load('../test.png'), /照片编号无效/);
    assert.deepEqual(await store.photos.save(pixel, reference), reference);
  } finally { store.close(); }
});

test('full attachment storage still reuses existing photo bytes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-photo-capacity-'));
  const path = join(dir, 'test.sqlite');
  const store = new DesktopStore(path);
  const db = new DatabaseSync(path);
  try {
    const existing = await store.photos.save(pixel);
    const insert = db.prepare("INSERT INTO diary_photo VALUES (?, 'image/png', ?, zeroblob(?))");
    // Use the size cap without allocating large buffers in JavaScript.
    for (let remaining = MAX_PHOTO_STORAGE_BYTES - pixel.byteLength, index = 0; remaining > 0; index++) {
      const size = Math.min(remaining, MAX_PHOTO_BYTES);
      insert.run(String(index).padStart(64, '0'), size, size);
      remaining -= size;
    }
    assert.deepEqual(await store.photos.save(pixel), existing);
    const distinct = new Uint8Array(pixel);
    distinct[47] ^= 1;
    await assert.rejects(store.photos.save(distinct), /照片超过/);
  } finally {
    db.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('committing a photo revision is atomic, preserves historical bytes and allows retry', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-photo-commit-'));
  const path = join(dir, 'test.sqlite');
  const store = new DesktopStore(path);
  const db = new DatabaseSync(path);
  try {
    const bundle = await store.merge(createVault(null, randomBytes));
    const session = Session.openStored(bundle, null, store, randomBytes);
    const photo = photoInsert(pixel).photo;
    const revision = createRevision(randomBytes, {
      date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', text: 'Fictional photo diary', deleted: false, photo
    });
    await assert.rejects(session.commitRevision(revision), /照片未保存/);
    db.exec("CREATE TRIGGER reject_test_revision BEFORE INSERT ON diary_revision BEGIN SELECT RAISE(ABORT, 'Synthetic failure'); END");
    await assert.rejects(session.commitRevision(revision, false, pixel), /Synthetic failure/);
    assert.equal(await store.photos.load(photo.id), null);
    assert.equal((await store.load())?.revisions.length, 0);
    db.exec('DROP TRIGGER reject_test_revision');
    assert.deepEqual(await session.commitRevision(revision, false, pixel), revision);
    assert.deepEqual(await session.commitRevision(revision, false, pixel), revision);
    const edited = createRevision(randomBytes, { ...revision.content, text: 'Fictional edit' }, revision.entryId, [revision.id]);
    await session.commitRevision(edited);
    const withoutPhoto = createRevision(randomBytes, { ...edited.content, photo: undefined }, revision.entryId, [edited.id]);
    await session.commitRevision(withoutPhoto);
    assert.equal((await store.load())?.revisions.length, 3);
    assert.deepEqual(await store.photos.load(revision.content.photo!.id), { ...photo, bytes: pixel });
    assert.equal(db.prepare('SELECT count(*) AS count FROM diary_photo').get()?.count, 1);

    const otherBytes = new Uint8Array(pixel);
    otherBytes[47] ^= 1;
    const different = photoInsert(otherBytes).photo;
    const altered = { ...revision, content: { ...revision.content, photo: different } };
    const saved = (await store.load())!;
    assert.equal(findSavedDraftRevision(saved, revision.entryId, [], altered.content), undefined);
    assert.notEqual(sharedRevisionDigest([revision], 2), sharedRevisionDigest([altered], 2));
    assert.throws(() => mergeBundles(saved, { ...bundle, revisions: [altered] }), /编号冲突/);

    const remote = new DesktopStore(':memory:');
    try {
      await assert.rejects(remote.receive({ ...bundle, revisions: [revision] }), /缺少日记照片/);
      assert.equal(await remote.load(), null);
    } finally { remote.close(); }
  } finally {
    db.close();
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('backup restores a deduplicated historical photo and rejects omitted or altered bytes', async () => {
  const source = new DesktopStore(':memory:');
  const target = new DesktopStore(':memory:');
  try {
    const ss = await Session.create('synthetic-lock', source, randomBytes);
    const photo = photoInsert(pixel).photo;
    const content = { date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', text: 'Fictional photo', deleted: false, photo };
    const legacy = await serializeDiaryBackup(ss.bundle, source.photos.load);
    assert.equal(JSON.parse(legacy).format, 'diary-inbox');
    assert.equal(parseDiaryBackup(legacy).photos, undefined);
    const first = await ss.commitRevision(createRevision(randomBytes, content), false, pixel);
    const second = await ss.commitRevision(createRevision(randomBytes, { ...content, text: 'Fictional edit' }, first.entryId, [first.id]));
    await ss.commitRevision(createRevision(randomBytes, { ...content, photo: undefined }, first.entryId, [second.id]));
    const text = await serializeDiaryBackup(ss.bundle, source.photos.load);
    const backup = parseDiaryBackup(text);
    assert.equal(backup.photos?.length, 1);
    assert.equal(backup.bundle.gate, undefined);
    assert.equal(backup.bundle.revisions.filter(revision => revision.content.photo).length, 2);
    assert.throws(() => parseDiaryBackup(JSON.stringify(backup.bundle)), /照片数据不完整/);
    const malformed = JSON.parse(text);
    const altered = new Uint8Array(pixel);
    altered[47] ^= 1;
    malformed.photos[0].data = Buffer.from(altered).toString('base64');
    assert.throws(() => parseDiaryBackup(JSON.stringify(malformed)), /附件清单不一致/);
    await assert.rejects(target.merge(backup.bundle, undefined, malformed.photos), /附件清单不一致/);
    assert.equal(await target.load(), null);
    assert.equal(await target.photos.load(photo.id), null);
    const restored = await Session.open(backup.bundle, 'synthetic-new-lock', target, randomBytes, backup.photos);
    assert.deepEqual(restored.bundle.revisions, backup.bundle.revisions.map(revision => JSON.parse(JSON.stringify(revision))));
    assert.deepEqual(await target.photos.load(photo.id), { ...photo, bytes: pixel });
    const history = revisionHistoryFingerprint(restored.bundle);
    await restored.importBackup(backup.bundle, history, backup.photos);
    assert.equal((await target.load())?.revisions.length, 3);
    await assert.rejects(serializeDiaryBackup(backup.bundle, async () => null), /无法导出完整备份/);
  } finally { source.close(); target.close(); }
});

test('local photo backup endpoints restore bytes and use the exact selected revisions', async t => {
  const store = new DesktopStore(':memory:');
  const server = createDiaryServer(store, '.');
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    store.close();
  });
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { session } = await (await fetch(origin + '/api/session')).json();
  const post = (path: string, body: unknown, token = session) => fetch(origin + path, {
    method: 'POST', headers: { 'X-Diary-Session': token }, body: JSON.stringify(body)
  });
  const photo = photoInsert(pixel).photo;
  const content = { date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', text: 'Fictional photo', deleted: false, photo };
  const base = createVault('synthetic-lock', randomBytes);
  const first = createRevision(randomBytes, content);
  const other = createRevision(randomBytes, { ...content, photo: undefined, text: 'Fictional separate diary' });
  const bundle = { ...base, revisions: [first, other] };
  const photos = [{ id: photo.id, data: Buffer.from(pixel).toString('base64') }];
  assert.equal((await post('/api/backup-restore', { bundle, photos }, '')).status, 401);
  assert.equal((await post('/api/backup-restore', { bundle, photos })).status, 200);
  const selection = { vaultId: bundle.header.vaultId, revisions: first.id, expectedGateSalt: base.gate!.salt };
  assert.equal((await post('/api/backup-export', selection, '')).status, 401);
  assert.equal((await post('/api/backup-export', { ...selection, expectedGateSalt: null })).status, 409);
  const response = await post('/api/backup-export', selection);
  assert.equal(response.status, 200);
  const parsed = parseDiaryBackup((await response.json()).text);
  assert.deepEqual(parsed, { bundle: { format: 'diary-inbox', header: bundle.header, revisions: [first] }, photos });
  assert.deepEqual(await store.photos.load(photo.id), { ...photo, bytes: pixel });
  assert.equal((await post('/api/backup-restore', { bundle, photos })).status, 400);
});

test('encrypted photo exchange retries after the computer commits but the phone loses the response', async t => {
  const computer = new DesktopStore(':memory:');
  const phone = new DesktopStore(':memory:');
  const server = createDiaryServer(computer, '.', { lan: true });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    computer.close(); phone.close();
  });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const { session } = await (await fetch(url + '/api/session')).json();
  const { token, photoSync } = await (await fetch(url + '/api/pair', { method: 'POST', headers: { 'X-Diary-Session': session } })).json();
  assert.equal(photoSync, true);
  const pairing = { url, token, incremental: true, digestVersion: 2, photoSync: true } as const;
  const base = await computer.merge(createVault(null, randomBytes));
  await phone.merge(base);
  const computerPhoto = photoInsert(pixel).photo;
  const jpeg = Uint8Array.from([255, 216, 255, 217]);
  const phonePhoto = photoInsert(jpeg).photo;
  const content = { date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', text: 'Fictional exchange', deleted: false };
  const original = createRevision(randomBytes, { ...content, photo: computerPhoto });
  const local = createRevision(randomBytes, { ...content, photo: phonePhoto });
  await computer.commitRevision({ vaultId: base.header.vaultId, revision: original, reuseDraft: false }, base, pixel);
  const edited = createRevision(randomBytes, content, original.entryId, [original.id]);
  await computer.commitRevision({ vaultId: base.header.vaultId, revision: edited, reuseDraft: false });
  const before = (await phone.commitRevision({ vaultId: base.header.vaultId, revision: local, reuseDraft: false }, base, jpeg)).bundle;
  await assert.rejects(exchange({ url, token }, null, randomBytes), /更新两端/);
  const encrypted = (payload: object) => fetch(`${url}/sync`, { method: 'POST', body: JSON.stringify(packTransport(token,
    { requestId: randomBytes(16).toString('hex'), vaultId: base.header.vaultId, ...payload }, randomBytes, 'request')) });
  const upload = { kind: 'photo-put', reference: phonePhoto, data: Buffer.from(jpeg).toString('base64') };
  assert.equal((await encrypted({ ...upload, vaultId: '0'.repeat(32) })).status, 409);
  assert.equal((await encrypted(upload)).status, 200);
  assert.equal(await computer.photos.load(phonePhoto.id), null);
  assert.equal((await encrypted({ kind: 'photo-get', id: phonePhoto.id })).status, 400);
  assert.equal((await encrypted({ kind: 'delta', ids: local.id, revisions: [local], digest: '0'.repeat(64), digestVersion: 2, photoSync: true })).status, 422);
  assert.equal(await computer.photos.load(phonePhoto.id), null);

  const actions: string[] = [];
  let drop = true;
  server.prependListener('request', (req, res) => {
    if (req.url !== '/sync') return;
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const envelope = JSON.parse(Buffer.concat(chunks).toString());
      const payload = unpackTransport(token, envelope, 'request') as { kind?: string };
      actions.push(payload.kind ?? 'full');
      if (payload.kind === 'delta' && drop) {
        drop = false;
        res.destroy();
      }
    });
  });
  await assert.rejects(exchangeWithPhotos(pairing, before, randomBytes, phone.photos.load));
  assert.deepEqual(await computer.photos.load(phonePhoto.id), { ...phonePhoto, bytes: jpeg });
  assert.equal(await phone.photos.load(computerPhoto.id), null);
  assert.deepEqual(actions, ['manifest', 'photo-put', 'delta']);
  actions.length = 0;
  const incoming = (await exchangeWithPhotos(pairing, before, randomBytes, phone.photos.load))!;
  assert.deepEqual(actions, ['manifest', 'photo-get']);
  assert.equal(incoming.photos?.length, 1);
  assert.equal(incoming.photos?.[0].id, computerPhoto.id);
  const saved = await phone.importBackup(incoming.bundle, revisionHistoryFingerprint(before), null, [
    ...incoming.photos!, { id: phonePhoto.id, data: Buffer.from(jpeg).toString('base64') }
  ]);
  assert.equal(saved.bundle.revisions.length, 3);
  assert.deepEqual(await phone.photos.load(computerPhoto.id), { ...computerPhoto, bytes: pixel });
  actions.length = 0;
  assert.equal((await exchangeWithPhotos(pairing, saved.bundle, randomBytes, phone.photos.load))?.photos, undefined);
  assert.deepEqual(actions, ['manifest']);
  const received = (await exchangeWithPhotos(pairing, null, randomBytes, phone.photos.load))!;
  assert.equal(received.photos?.length, 2);
});
