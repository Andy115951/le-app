import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assets,
  exportBackup,
  nowInLedger,
  report,
  type Command,
} from "@ledger/core";
import { openNodeLedger, nodeDriver } from "../src/node";
import { LedgerRepository, type SqlDriver } from "../src/index";
const ctx = () => ({
  operationId: randomUUID(),
  source: "cli" as const,
  now: nowInLedger(),
  newId: randomUUID,
});
test("SQLite restart, concurrent client conflict, idempotency and whole-book restore", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ledger-synthetic-"));
  const path = join(directory, "test.sqlite");
  let a = await openNodeLedger(path);
  let b = await openNodeLedger(path);
  try {
    const first = await a.snapshot();
    const command: Command = {
      type: "account.create",
      name: "Synthetic bank",
      kind: "cash",
      openingMinor: 10000,
      openedAt: "2026-01-01T00:00:00",
    };
    const context = ctx();
    const next = await a.run(command, context, { token: first.token });
    assert.equal((await b.snapshot()).ledger.accounts.length, 1);
    await assert.rejects(
      () => b.run(command, ctx(), { token: first.token }),
      /刷新/,
    );
    assert.equal(
      (await b.run(command, context, { token: first.token })).replayed,
      true,
    );
    const preview = await a.run({ ...command, name: "Preview only" }, ctx(), {
      token: next.token,
      dryRun: true,
    });
    assert.equal(preview.ledger.accounts.length, 2);
    assert.equal((await a.snapshot()).ledger.accounts.length, 1);
    const backup = exportBackup(next.ledger);
    await a.close();
    a = await openNodeLedger(path);
    assert.deepEqual((await a.snapshot()).ledger, next.ledger);
    let current = await a.snapshot();
    const restored = await a.restore(backup, current.token, ctx());
    assert.notEqual(restored.token, current.token);
    assert.deepEqual(
      assets(restored.ledger).accounts,
      assets(current.ledger).accounts,
    );
    assert.equal((await a.backups()).length, 1);
    assert.equal(
      JSON.parse(await a.readBackup(restored.backupId!)).ledger.accounts.length,
      1,
    );
    current = await a.snapshot();
    await a.restore(backup, current.token, ctx());
    assert.equal(
      (await a.snapshot()).ledger.accounts.length,
      1,
      "repeated restore replaces, never appends",
    );
    current = await a.snapshot();
    await assert.rejects(() => a.restore('{"bad":true}', current.token, ctx()));
    assert.equal((await a.snapshot()).token, current.token);
    await assert.rejects(() => a.run(command, ctx(), { token: first.token }));
  } finally {
    await a.close();
    await b.close();
    await rm(directory, { recursive: true, force: true });
  }
});
test("restore failure rolls back both replacement and pre-import backup", async () => {
  const base = nodeDriver(":memory:");
  let fail = false;
  const driver: SqlDriver = {
    ...base,
    transaction: (fn) =>
      base.transaction((tx) =>
        fn({
          ...tx,
          async run(sql, params) {
            if (fail && sql.startsWith("INSERT INTO ledger_meta"))
              throw new Error("Injected synthetic write failure");
            await tx.run(sql, params);
          },
        }),
      ),
  };
  const repo = new LedgerRepository(driver, randomUUID);
  await repo.initialize();
  const snapshot = await repo.snapshot();
  fail = true;
  await assert.rejects(
    () => repo.restore(exportBackup(snapshot.ledger), snapshot.token, ctx()),
    /Injected/,
  );
  fail = false;
  assert.deepEqual(await repo.snapshot(), snapshot);
  assert.deepEqual(await repo.backups(), []);
  await repo.close();
});

test("account deletion backs up atomically, previews without writes, rejects stale snapshots and replays once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ledger-delete-synthetic-"));
  const path = join(directory, "test.sqlite");
  let repo = await openNodeLedger(path);
  const peer = await openNodeLedger(path);
  try {
    let state = await repo.snapshot();
    state = await repo.run(
      {
        type: "account.create",
        name: "Synthetic deletion bank",
        kind: "cash",
        openingMinor: 10000,
        openedAt: "2026-01-01T00:00:00",
      },
      ctx(),
      { token: state.token },
    );
    const account = state.ledger.accounts[0];
    const command: Command = {
      type: "account.delete",
      id: account.id,
      expectedVersion: account.version,
      deleteRecords: true,
    };
    const op = ctx();
    await repo.run(command, ctx(), { token: state.token, dryRun: true });
    assert.deepEqual(await repo.snapshot(), {
      ledger: state.ledger,
      token: state.token,
    });
    assert.equal((await repo.backups()).length, 0);
    await peer.run(
      {
        type: "entry.create",
        entry: {
          kind: "income",
          accountId: account.id,
          amountMinor: 1000,
          occurredAt: "2026-03-01T00:00:00",
          note: "Synthetic concurrent income",
        },
      },
      ctx(),
      { token: state.token },
    );
    await assert.rejects(
      () => repo.run(command, op, { token: state.token }),
      /刷新/,
    );
    assert.equal((await repo.backups()).length, 0);
    const before = await repo.snapshot();
    await assert.rejects(
      () =>
        repo.run({ ...command, deleteRecords: false }, ctx(), {
          token: before.token,
        }),
      /关联记录/,
    );
    const deleted = await repo.run(command, op, { token: before.token });
    assert.equal(deleted.ledger.accounts.length, 0);
    assert.ok(deleted.backupId);
    assert.deepEqual(
      JSON.parse(await repo.readBackup(deleted.backupId!)).ledger,
      before.ledger,
    );
    assert.equal(
      (await repo.run(command, op, { token: before.token })).replayed,
      true,
    );
    assert.equal((await repo.backups()).length, 1);
    await repo.close();
    repo = await openNodeLedger(path);
    assert.equal((await repo.snapshot()).ledger.accounts.length, 0);
    const current = await repo.snapshot();
    const restored = await repo.restore(
      await repo.readBackup(deleted.backupId!),
      current.token,
      ctx(),
    );
    assert.deepEqual(restored.ledger.accounts, before.ledger.accounts);
    assert.deepEqual(restored.ledger.entries, before.ledger.entries);
  } finally {
    await repo.close();
    await peer.close();
    await rm(directory, { recursive: true, force: true });
  }
});
test("a failed account delete rolls back both deleted rows and its automatic backup", async () => {
  const base = nodeDriver(":memory:");
  let fail = false;
  const driver: SqlDriver = {
    ...base,
    transaction: (fn) =>
      base.transaction((tx) =>
        fn({
          ...tx,
          async run(sql, params) {
            if (fail && sql.startsWith("DELETE FROM ledger_records"))
              throw new Error("Injected account deletion failure");
            await tx.run(sql, params);
          },
        }),
      ),
  };
  const repo = new LedgerRepository(driver, randomUUID);
  await repo.initialize();
  try {
    let current = await repo.snapshot();
    await repo.run(
      {
        type: "account.create",
        name: "Synthetic rollback bank",
        kind: "cash",
        openingMinor: 100,
        openedAt: "2026-01-01T00:00:00",
      },
      ctx(),
      { token: current.token },
    );
    current = await repo.snapshot();
    const account = current.ledger.accounts[0];
    fail = true;
    await assert.rejects(
      () =>
        repo.run(
          {
            type: "account.delete",
            id: account.id,
            expectedVersion: account.version,
          },
          ctx(),
          { token: current.token },
        ),
      /Injected/,
    );
    fail = false;
    assert.deepEqual(await repo.snapshot(), current);
    assert.equal((await repo.backups()).length, 0);
  } finally {
    await repo.close();
  }
});

test("switching an existing SQLite ledger to simple mode backs it up and restores the new format", async () => {
  const directory = await mkdtemp(join(tmpdir(), "ledger-synthetic-"));
  const path = join(directory, "test.sqlite");
  let repo = await openNodeLedger(path);
  try {
    const empty = await repo.snapshot();
    const previous = await repo.run(
      {
        type: "account.create",
        name: "Synthetic cash",
        kind: "cash",
        openingMinor: 20_000,
        openedAt: "2026-01-01T00:00:00",
      },
      ctx(),
      { token: empty.token },
    );
    const command: Command = {
      type: "assets.checkpoint",
      cashMinor: 20_000,
      investmentMinor: 5_000,
      debtMinor: 500,
    };
    const operation = { ...ctx(), now: "2026-03-15T12:00:00" };
    const switched = await repo.run(command, operation, {
      token: previous.token,
    });
    assert.equal(switched.ledger.formatVersion, 2);
    assert.deepEqual(
      JSON.parse(await repo.readBackup(switched.backupId!)).ledger,
      previous.ledger,
    );
    assert.equal(
      (await repo.run(command, operation, { token: previous.token })).replayed,
      true,
    );
    assert.equal((await repo.backups()).length, 1);
    await repo.close();
    repo = await openNodeLedger(path);
    assert.deepEqual((await repo.snapshot()).ledger, switched.ledger);
    const restored = await repo.restore(
      exportBackup(switched.ledger),
      switched.token,
      ctx(),
    );
    assert.deepEqual(
      restored.ledger.assetCheckpoints,
      switched.ledger.assetCheckpoints,
    );
    assert.equal(restored.ledger.recordingMode, "simple");
  } finally {
    await repo.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("account-based books can record only spending without losing accounts or changing modes", async () => {
  const repo = await openNodeLedger(":memory:");
  try {
    const initial = await repo.snapshot();
    const oldBook = await repo.run(
      {
        type: "account.create",
        kind: "cash",
        name: "Synthetic bank",
        openedAt: "2026-01-01T00:00:00",
        openingMinor: 10_000,
      },
      ctx(),
      { token: initial.token },
    );
    const spend = await repo.run(
      {
        type: "entry.create",
        entry: {
          kind: "expense",
          amountMinor: 3_000,
          occurredAt: "2026-03-01T12:00:00",
          note: "Synthetic expense",
        },
      },
      ctx(),
      { token: oldBook.token },
    );
    const accountId = oldBook.ledger.accounts[0].id;
    assert.equal(spend.ledger.recordingMode, "accounts");
    assert.equal(spend.ledger.defaultAccountId, accountId);
    assert.equal(spend.ledger.formatVersion, 2);
    const spendingAssets = assets(spend.ledger, "2026-03-03T00:00:00");
    assert.equal(spendingAssets.accounts[0].balanceMinor, 10_000);
    assert.equal(spendingAssets.quickChangeMinor, -3_000);
    assert.equal(spendingAssets.netMinor, 7_000);
    assert.equal(report(spend.ledger, "2026-03").expenseMinor, 3_000);
    assert.equal(
      JSON.parse(await repo.readBackup(spend.backupId!)).ledger.formatVersion,
      1,
    );

    const refund = await repo.run(
      {
        type: "entry.create",
        entry: {
          kind: "refund",
          originalId: spend.resultId,
          amountMinor: 1_000,
          occurredAt: "2026-03-02T12:00:00",
          note: "",
        },
      },
      ctx(),
      { token: spend.token },
    );
    const exact = await repo.run(
      {
        type: "entry.create",
        entry: {
          kind: "expense",
          accountId,
          amountMinor: 500,
          occurredAt: "2026-03-02T12:00:00",
          note: "",
        },
      },
      ctx(),
      { token: refund.token },
    );
    assert.equal(report(exact.ledger, "2026-03").expenseMinor, 2_500);
    const mixedAssets = assets(exact.ledger, "2026-03-03T00:00:00");
    assert.equal(mixedAssets.accounts[0].balanceMinor, 9_500);
    assert.equal(mixedAssets.quickChangeMinor, -2_000);
    assert.equal(mixedAssets.netMinor, 7_500);

    const reconciled = await repo.run(
      {
        type: "reconcile",
        accountId,
        actualMinor: 7_500,
        occurredAt: "2026-03-03T00:00:00",
        note: "",
      },
      { ...ctx(), now: "2026-03-03T00:00:00" },
      { token: exact.token },
    );
    const confirmed = await repo.run(
      { type: "assets.confirmQuick" },
      { ...ctx(), now: "2026-03-03T00:00:01" },
      { token: reconciled.token },
    );
    assert.equal(
      assets(confirmed.ledger, "2026-03-03T00:00:01").netMinor,
      7_500,
    );
    assert.equal(
      assets(confirmed.ledger, "2026-03-03T00:00:01").quickEntryCount,
      0,
    );
    assert.equal(report(confirmed.ledger, "2026-03").expenseMinor, 2_500);
    const next = await repo.run(
      {
        type: "entry.create",
        entry: {
          kind: "expense",
          amountMinor: 300,
          occurredAt: "2026-03-04T00:00:00",
          note: "",
        },
      },
      { ...ctx(), now: "2026-03-04T00:00:00" },
      { token: confirmed.token },
    );
    assert.equal(assets(next.ledger, "2026-03-04T00:00:00").netMinor, 7_200);
  } finally {
    await repo.close();
  }
});
