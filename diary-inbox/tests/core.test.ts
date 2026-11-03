import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { append, parsePairing, packTransport, unpackTransport, createVault, entries, mergeBundles, sharedBundle, unlock, validateBundle, type Bundle } from '../src/core.ts';
import { Session } from '../src/session.ts';
const random = (n: number) => new Uint8Array(randomBytes(n));
const content = (text: string, deleted = false) => ({ date: '2026-01-15', text, deleted, updatedAt: '2026-01-15T12:00:00.000Z' });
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
  const store = { load: async () => disk, merge: async (b: Bundle) => (disk = mergeBundles(disk, b)) };
  const first = createVault('1', random);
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
  assert.equal(parsePairing(JSON.stringify({ url: 'http://192.168.1.2:47831', token })).token, token);
  for (const url of ['http://example.com', 'http://8.8.8.8', 'http://user:password@192.168.1.2', 'http://192.168.1.2/sync']) {
    assert.throws(() => parsePairing(JSON.stringify({ url, token })));
  }
  const sealed = packTransport(token, { text: 'Fictional transport message' }, random, 'request');
  assert.deepEqual(unpackTransport(token, sealed, 'request'), { text: 'Fictional transport message' });
  assert.throws(() => unpackTransport(token, sealed, 'response'));
  assert.throws(() => unpackTransport('ab'.repeat(32), sealed, 'request'));
});
