import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DesktopStore } from '../desktop/storage.ts';
import { append, createGate, createVault, entries, parseBundle, sharedBundle, unlock, type Bundle } from '../src/core.ts';
import { vaultSchema } from '../src/sqlite-vault.ts';

const id = (number: number) => number.toString(16).padStart(32, '0');
function legacyFixture(): Bundle {
  const bundle = createVault('fictional-migration-lock', randomBytes);
  for (let index = 0; index < 500; index++) {
    const entryId = id(10000 + index);
    const original = id(index * 2 + 1);
    const content = { date: '2026-02-15', updatedAt: '2026-02-15T12:00:00Z', text: 'Synthetic diary', deleted: false } as const;
    bundle.revisions.push({ id: original, entryId, parents: [], content });
    bundle.revisions.push({ id: id(index * 2 + 2), entryId, parents: [original], content: index === 0
      ? { ...content, deleted: true, text: '' } : { ...content, mood: 'calm', tags: ['读书'], favorite: true } });
  }
  return bundle;
}

function seedLegacy(db: DatabaseSync, bundle: Bundle) {
  db.exec('CREATE TABLE vault (id INTEGER PRIMARY KEY CHECK(id=1), bundle TEXT NOT NULL)');
  db.prepare('INSERT INTO vault(id,bundle) VALUES(1,?)').run(JSON.stringify(bundle));
}

test('legacy SQLite migrates 1000 versions with app lock, metadata, Trash and sync receipt intact', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-migration-fixture-'));
  const filename = join(dir, 'fixture.sqlite');
  const legacy = legacyFixture();
  const receipt = { vaultId: legacy.header.vaultId, at: '2026-02-15T12:00:00Z',
    changes: { added: 1, updated: 0, deleted: 0, conflicts: 0, revisions: 1 } };
  const db = new DatabaseSync(filename);
  let store: DesktopStore | undefined;
  try {
    seedLegacy(db, legacy);
    db.exec('CREATE TABLE sync_receipt (id INTEGER PRIMARY KEY, receipt TEXT NOT NULL)');
    db.prepare('INSERT INTO sync_receipt(id,receipt) VALUES(1,?)').run(JSON.stringify(receipt));
    store = new DesktopStore(filename);
    const opened = (await store.load())!;
    assert.deepEqual(opened, legacy);
    assert.deepEqual(store.syncStatus(), { vaultId: legacy.header.vaultId, revisionCount: legacy.revisions.length, gateSalt: legacy.gate?.salt ?? null, receipt });
    assert.doesNotThrow(() => unlock(opened, 'fictional-migration-lock'));
    assert.throws(() => unlock(opened, 'fictional-wrong-password'));
    assert.deepEqual(parseBundle(JSON.stringify(sharedBundle(opened))).revisions, legacy.revisions);
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='vault'").get(), undefined);
    // Retrying with no new versions keeps the receipt from before the schema upgrade.
    await store.receive(sharedBundle(opened));
    assert.equal(store.syncStatus()?.receipt?.changes.revisions, 0);
    assert.deepEqual(store.syncStatus()?.lastReceived, receipt);
    store.close();
    store = new DesktopStore(filename);
    assert.deepEqual(store.syncStatus()?.lastReceived, receipt);

    db.exec(`
      CREATE TRIGGER reject_revision_update BEFORE UPDATE ON diary_revision
      BEGIN SELECT RAISE(ABORT, 'revision rows are immutable'); END;
      CREATE TRIGGER reject_revision_delete BEFORE DELETE ON diary_revision
      BEGIN SELECT RAISE(ABORT, 'revision rows are immutable'); END;
    `);
    const entry = entries(opened).find(item => item.heads[0].content.favorite)!;
    const head = entry.heads[0];
    const next = append(opened, randomBytes, { ...head.content, text: 'Synthetic changed body' }, entry.id, [head.id]);
    const written = await store.merge(next);
    assert.equal(written.revisions.length, 1001);
    assert.deepEqual(await store.merge(next), written);
    const newGate = createGate('fictional-updated-lock', randomBytes);
    await store.updateGate({ vaultId: opened.header.vaultId, expected: opened.gate!, next: newGate }, 'fictional-migration-lock');
    store.close();
    store = new DesktopStore(filename);
    const reopened = (await store.load())!;
    assert.deepEqual(reopened.revisions, written.revisions);
    assert.deepEqual(reopened.gate, newGate);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM diary_revision').get()?.count, 1001);
    assert.equal(entries(reopened).filter(item => item.heads.every(version => version.content.deleted)).length, 1);
  } finally {
    store?.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('a failure during the last migration batch leaves the original vault and no partial rows', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'diary-migration-rollback-'));
  const filename = join(dir, 'fixture.sqlite');
  const db = new DatabaseSync(filename);
  let store: DesktopStore | undefined;
  try {
    const legacy = legacyFixture();
    seedLegacy(db, legacy);
    db.exec(vaultSchema);
    db.exec(`CREATE TRIGGER fail_migration BEFORE INSERT ON diary_revision WHEN NEW.id='${id(1000)}'
      BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;`);
    assert.throws(() => new DesktopStore(filename), /synthetic failure/);
    assert.equal(db.prepare('SELECT bundle FROM vault WHERE id=1').get()?.bundle, JSON.stringify(legacy));
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM diary_revision').get()?.count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM diary_vault').get()?.count, 0);
    db.exec('DROP TRIGGER fail_migration');
    store = new DesktopStore(filename);
    assert.deepEqual(await store.load(), legacy);
  } finally {
    store?.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
