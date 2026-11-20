import { test } from "node:test";
import assert from "node:assert/strict";
import {
  assets,
  assetSummary,
  balance,
  emptyLedger,
  execute,
  expenseDailyCost,
  exportBackup,
  joyFundSummary,
  parseBackup,
  parseMoney,
  money,
  report,
  recordingMode,
  simpleAssets,
  validateLedger,
  defaultLabelIcon,
  type Command,
  type Ledger,
  type Entry,
} from "../src/index";
let seq = 0;
const newId = () => `synthetic-${++seq}`;
const time = "2026-01-01T00:00:00";
function run(s: Ledger, c: Command, op = newId()) {
  return execute(s, c, {
    newId,
    now: "2026-03-15T12:00:00",
    operationId: op,
    source: "ui",
  });
}
function fixture() {
  let s = emptyLedger(newId);
  for (const [name, kind, openingMinor] of [
    ["Test bank", "cash", 100_000],
    ["Test card", "credit", -10_000],
    ["Test fund", "investment", 50_000],
  ] as const)
    s = run(s, {
      type: "account.create",
      name,
      kind,
      openingMinor,
      openedAt: time,
    }).state;
  return s;
}
const entry = (
  accountId: string,
  kind: Entry["kind"],
  amountMinor: number,
  extra: Partial<Entry> = {},
): Omit<Entry, "id" | "version"> => ({
  accountId,
  kind,
  amountMinor,
  occurredAt: "2026-03-01T12:00:00",
  note: "Synthetic test",
  ...extra,
});
test("integer money rejects rounding, NaN and exponent inputs", () => {
  assert.equal(parseMoney("12.30"), 1230);
  assert.equal(parseMoney("-0.01"), -1);
  assert.equal(money(-123), "-1.23");
  for (const n of ["1.001", "1e3", "NaN", "", ".2", "1,000"])
    assert.throws(() => parseMoney(n));
});
test("optional built-in label icons survive backups and older label updates", () => {
  assert.equal(defaultLabelIcon("咖啡", "expense"), "coffee");
  assert.equal(defaultLabelIcon("constructor", "expense"), "tag");
  assert.equal(defaultLabelIcon("toString", "income"), "salary");
  const original = fixture();
  // Old v1 books without icon fields remain valid and unchanged.
  assert.ok(original.labels.every((l) => l.icon === undefined));
  assert.deepEqual(parseBackup(exportBackup(original)).ledger, original);
  let state = run(original, {
    type: "label.create",
    name: "Synthetic coffee",
    direction: "expense",
    icon: "coffee",
  }).state;
  let label = state.labels.find((l) => l.name === "Synthetic coffee")!;
  state = run(state, {
    type: "label.update",
    id: label.id,
    expectedVersion: label.version,
    name: "Synthetic cafe",
    hidden: false,
  }).state;
  label = state.labels.find((l) => l.id === label.id)!;
  assert.equal(
    label.icon,
    "coffee",
    "a client omitting icon preserves the existing choice",
  );
  const backup = parseBackup(exportBackup(state)).ledger;
  assert.equal(backup.labels.find((l) => l.id === label.id)?.icon, "coffee");
  const bad = structuredClone(backup);
  (bad.labels[0] as unknown as { icon: string }).icon = "external-icon-url";
  assert.throws(() => validateLedger(bad), /图标/);
  assert.deepEqual(state.accounts, original.accounts);
  assert.deepEqual(state.entries, original.entries);
  assert.equal(state.labels.find((l) => l.id === label.id)?.version, 2);
});
test("transfer create/edit/delete moves both accounts; repayment counts expense only once", () => {
  let s = fixture();
  const [bank, card, fund] = s.accounts;
  const net = assets(s, "2026-03-31T23:59:59").netMinor;
  s = run(s, {
    type: "entry.create",
    entry: entry(card.id, "expense", 2000),
  }).state;
  assert.equal(balance(s, card.id), -12000);
  assert.equal(report(s, "2026-03").expenseMinor, 2000);
  const transfer = run(s, {
    type: "entry.create",
    entry: entry(bank.id, "transfer", 5000, { toAccountId: card.id }),
  });
  s = transfer.state;
  assert.equal(balance(s, bank.id), 95000);
  assert.equal(balance(s, card.id), -7000);
  assert.equal(assets(s).netMinor, net - 2000);
  assert.equal(report(s, "2026-03").expenseMinor, 2000);
  const e = s.entries.find((e) => e.id === transfer.resultId)!;
  s = run(s, {
    type: "entry.update",
    id: e.id,
    expectedVersion: 1,
    entry: entry(bank.id, "transfer", 6000, { toAccountId: fund.id }),
  }).state;
  assert.equal(balance(s, card.id), -12000);
  assert.equal(balance(s, fund.id), 56000);
  assert.equal(assets(s).netMinor, net - 2000);
  s = run(s, { type: "entry.delete", id: e.id, expectedVersion: 2 }).state;
  assert.equal(balance(s, bank.id), 100000);
  assert.equal(balance(s, fund.id), 50000);
  assert.throws(() =>
    run(s, {
      type: "entry.create",
      entry: entry(bank.id, "transfer", 1, { toAccountId: bank.id }),
    }),
  );
});
test("opening values, overpaid card and reconciliation are not income", () => {
  let s = fixture();
  const card = s.accounts[1];
  s = run(s, {
    type: "reconcile",
    accountId: card.id,
    actualMinor: 3000,
    occurredAt: "2026-03-10T00:00:00",
    note: "",
  }).state;
  assert.equal(assets(s).debtMinor, 0);
  assert.equal(assets(s).assetMinor, 153000);
  assert.equal(report(s, "2026-03").incomeMinor, 0);
  s = run(s, {
    type: "entry.create",
    entry: entry(card.id, "expense", 1000, {
      occurredAt: "2026-03-02T00:00:00",
    }),
  }).state;
  assert.equal(
    balance(s, card.id),
    3000,
    "backdating before anchor does not rewrite actual balance",
  );
  s = run(s, {
    type: "entry.create",
    entry: entry(card.id, "expense", 500, {
      occurredAt: "2026-03-11T00:00:00",
    }),
  }).state;
  assert.equal(balance(s, card.id), 2500);
  s = run(s, {
    type: "reconciliation.delete",
    id: s.reconciliations[0].id,
    expectedVersion: 1,
  }).state;
  assert.equal(balance(s, card.id), -11500);
});
test("partial cross-month refunds reduce refund-month expense and cannot exceed purchase", () => {
  let s = fixture();
  const bank = s.accounts[0];
  let purchase = run(s, {
    type: "entry.create",
    entry: entry(bank.id, "expense", 5000, {
      occurredAt: "2026-02-28T12:00:00",
      labelId: s.labels[0].id,
    }),
  });
  s = purchase.state;
  s = run(s, {
    type: "entry.create",
    entry: entry(bank.id, "refund", 1200, { originalId: purchase.resultId }),
  }).state;
  assert.equal(report(s, "2026-02").expenseMinor, 5000);
  assert.equal(report(s, "2026-03").expenseMinor, -1200);
  assert.equal(report(s, "2026-03").incomeMinor, 0);
  assert.throws(() =>
    run(s, {
      type: "entry.create",
      entry: entry(bank.id, "refund", 4000, { originalId: purchase.resultId }),
    }),
  );
  assert.throws(() =>
    run(s, {
      type: "entry.delete",
      id: purchase.resultId!,
      expectedVersion: 1,
    }),
  );
  s = run(s, {
    type: "label.delete",
    id: s.labels[0].id,
    expectedVersion: 1,
  }).state;
  assert.equal(report(s, "2026-03").byLabel.unlabelled, -1200);
  assert.equal(s.entries[0].version, 2);
});
test("retry idempotency and stale record versions", () => {
  const s = fixture();
  const command: Command = {
    type: "entry.create",
    entry: entry(s.accounts[0].id, "income", 1000),
  };
  const first = run(s, command, "retry-op");
  const retry = run(first.state, command, "retry-op");
  assert.equal(retry.replayed, true);
  assert.equal(retry.state.entries.length, 1);
  assert.equal(retry.resultId, first.resultId);
  assert.throws(() =>
    run(
      first.state,
      { type: "entry.create", entry: entry(s.accounts[0].id, "income", 2000) },
      "retry-op",
    ),
  );
  assert.throws(() =>
    run(first.state, {
      type: "entry.delete",
      id: first.resultId!,
      expectedVersion: 3,
    }),
  );
});
test("backup roundtrip validates refs, IDs, integers, versions and calendar dates", () => {
  const s = fixture();
  assert.deepEqual(parseBackup(exportBackup(s)).ledger, s);
  for (const modify of [
    (x: Ledger) => {
      x.formatVersion = 2; // v2 requires explicit mode and checkpoint fields.
    },
    (x: Ledger) => {
      x.accounts.push({ ...x.accounts[0] });
    },
    (x: Ledger) => {
      x.accounts[0].openingMinor = 0.1;
    },
    (x: Ledger) => {
      x.accounts[0].openedAt = "2026-02-30T00:00:00";
    },
    (x: Ledger) => {
      x.defaultAccountId = "missing";
    },
  ]) {
    const copy = JSON.parse(JSON.stringify(s));
    modify(copy);
    assert.throws(() => validateLedger(copy));
  }
  assert.throws(() => parseBackup("{"));
  assert.throws(() =>
    parseBackup('{"kind":"ledger-backup","formatVersion":99}'),
  );
});

test("account deletion removes its opening asset/debt, retains other accounts and repairs the default", () => {
  const initial = fixture();
  let state = initial;
  const original = structuredClone(initial);
  const [bank, card, fund] = state.accounts;
  const operationId = newId();
  const command: Command = {
    type: "account.delete",
    id: bank.id,
    expectedVersion: bank.version,
  };
  const deleted = run(state, command, operationId);
  state = deleted.state;
  assert.equal(state.defaultAccountId, card.id);
  assert.deepEqual(state.accounts, [card, fund]);
  assert.equal(assets(state).netMinor, 40_000);
  assert.deepEqual(state.entries, original.entries);
  assert.deepEqual(state.labels, original.labels);
  assert.equal(state.audit.at(-1)?.action, "account.delete");
  assert.equal(state.audit.at(-1)?.recordId, bank.id);
  assert.equal(deleted.resultId, bank.id);
  assert.deepEqual(run(state, command, operationId), {
    state,
    resultId: bank.id,
    replayed: true,
  });
  assert.deepEqual(initial, original, "the input ledger is unchanged");
  // Removing a non-default account must leave the chosen default alone.
  state = run(state, {
    type: "account.delete",
    id: fund.id,
    expectedVersion: fund.version,
  }).state;
  assert.equal(state.defaultAccountId, card.id);
  state = run(state, {
    type: "account.delete",
    id: card.id,
    expectedVersion: card.version,
  }).state;
  assert.equal(state.accounts.length, 0);
  assert.equal(state.defaultAccountId, undefined);
  assert.equal(assets(state).netMinor, 0);
  assert.deepEqual(parseBackup(exportBackup(state)).ledger, state);
  assert.throws(() => run(state, command), /不存在/);
});
test("account deletion rejects stale versions and every reference without changing the input book", () => {
  const base = fixture();
  const [bank, card, fund] = base.accounts;
  assert.throws(
    () =>
      run(base, {
        type: "account.delete",
        id: bank.id,
        expectedVersion: bank.version + 1,
      }),
    /刷新/,
  );
  const scenarios: [Ledger, string][] = [];
  scenarios.push([
    run(base, { type: "entry.create", entry: entry(bank.id, "expense", 100) })
      .state,
    bank.id,
  ]);
  scenarios.push([
    run(base, { type: "entry.create", entry: entry(bank.id, "income", 100) })
      .state,
    bank.id,
  ]);
  const transferred = run(base, {
    type: "entry.create",
    entry: entry(bank.id, "transfer", 100, { toAccountId: card.id }),
  }).state;
  scenarios.push([transferred, bank.id], [transferred, card.id]);
  scenarios.push([
    run(base, {
      type: "reconcile",
      accountId: fund.id,
      actualMinor: 0,
      occurredAt: "2026-03-01T00:00:00",
      note: "Synthetic zero valuation",
    }).state,
    fund.id,
  ]);
  for (const [state, id] of scenarios) {
    const before = structuredClone(state);
    assert.throws(
      () =>
        run(state, {
          type: "account.delete",
          id,
          expectedVersion: state.accounts.find((a) => a.id === id)!.version,
        }),
      (e) => e instanceof Error && "code" in e && e.code === "ACCOUNT_IN_USE",
    );
    assert.deepEqual(state, before);
  }
});

test("archiving keeps historical reports and net assets, blocks new use, and can be reversed", () => {
  let state = fixture();
  const [bank, card] = state.accounts;
  state = run(state, {
    type: "entry.create",
    entry: entry(bank.id, "expense", 1000),
  }).state;
  const expense = state.entries[0];
  const before = structuredClone(state);
  const net = assets(state).netMinor;
  const reports = report(state, "2026-03");
  const cmd: Command = {
    type: "account.archive",
    id: bank.id,
    expectedVersion: bank.version,
    archived: true,
  };
  const operation = newId();
  state = run(state, cmd, operation).state;
  assert.equal(state.accounts[0].archived, true);
  assert.equal(state.defaultAccountId, card.id);
  assert.equal(assets(state).netMinor, net);
  assert.deepEqual(report(state, "2026-03"), reports);
  assert.deepEqual(state.entries, before.entries);
  assert.deepEqual(state.reconciliations, before.reconciliations);
  assert.equal(run(state, cmd, operation).replayed, true);
  assert.deepEqual(parseBackup(exportBackup(state)).ledger, state);
  for (const command of [
    { type: "entry.create", entry: entry(bank.id, "income", 100) },
    {
      type: "entry.create",
      entry: entry(card.id, "transfer", 100, { toAccountId: bank.id }),
    },
    {
      type: "reconcile",
      accountId: bank.id,
      actualMinor: 0,
      occurredAt: "2026-03-02T00:00:00",
      note: "",
    },
  ] as Command[])
    assert.throws(
      () => run(state, command),
      (e) => e instanceof Error && "code" in e && e.code === "ACCOUNT_ARCHIVED",
    );
  // Existing historical entries remain editable without forcing the account back into daily use.
  state = run(state, {
    type: "entry.update",
    id: expense.id,
    expectedVersion: expense.version,
    entry: entry(bank.id, "expense", 1200),
  }).state;
  assert.equal(state.defaultAccountId, card.id);
  assert.equal(balance(state, bank.id), 98800);
  const account = state.accounts[0];
  state = run(state, {
    type: "account.archive",
    id: account.id,
    expectedVersion: account.version,
    archived: false,
  }).state;
  state = run(state, {
    type: "entry.create",
    entry: entry(bank.id, "income", 100),
  }).state;
  assert.equal(balance(state, bank.id), 98900);
  const invalid = structuredClone(state);
  (invalid.accounts[0] as any).archived = "true";
  assert.throws(() => validateLedger(invalid), /归档/);
});
test("confirmed cascading account deletion removes both transfer sides, refunds and anchors but keeps unrelated history", () => {
  let state = fixture();
  const [bank, card, fund] = state.accounts;
  const purchase = run(state, {
    type: "entry.create",
    entry: entry(bank.id, "expense", 1000),
  });
  state = purchase.state;
  state = run(state, {
    type: "entry.create",
    entry: entry(bank.id, "refund", 300, { originalId: purchase.resultId }),
  }).state;
  state = run(state, {
    type: "entry.create",
    entry: entry(bank.id, "transfer", 2000, { toAccountId: card.id }),
  }).state;
  state = run(state, {
    type: "entry.create",
    entry: entry(fund.id, "transfer", 500, { toAccountId: bank.id }),
  }).state;
  state = run(state, {
    type: "reconcile",
    accountId: bank.id,
    actualMinor: 1234,
    occurredAt: "2026-03-12T00:00:00",
    note: "Synthetic anchor",
  }).state;
  state = run(state, {
    type: "entry.create",
    entry: entry(card.id, "expense", 400),
  }).state;
  const unrelated = state.entries.filter(
    (e) => e.accountId !== bank.id && e.toAccountId !== bank.id,
  );
  state = run(state, {
    type: "account.delete",
    id: bank.id,
    expectedVersion: bank.version,
    deleteRecords: true,
  }).state;
  assert.deepEqual(state.entries, unrelated);
  assert.equal(state.reconciliations.length, 0);
  assert.equal(balance(state, card.id), -10400);
  assert.equal(balance(state, fund.id), 50000);
  assert.equal(report(state, "2026-03").expenseMinor, 400);
  assert.deepEqual(parseBackup(exportBackup(state)).ledger, state);
});
test("archiving all accounts clears the default; reopening one restores a usable default", () => {
  let state = fixture();
  for (const a of state.accounts)
    state = run(state, {
      type: "account.archive",
      id: a.id,
      expectedVersion: a.version,
      archived: true,
    }).state;
  assert.equal(state.defaultAccountId, undefined);
  const a = state.accounts[1];
  state = run(state, {
    type: "account.archive",
    id: a.id,
    expectedVersion: a.version,
    archived: false,
  }).state;
  assert.equal(state.defaultAccountId, a.id);
  assert.equal(state.accounts[0].archived, true);
});

test("simple entries need no account or checkpoint and still count by month and label", () => {
  const blank = emptyLedger(newId);
  assert.equal(recordingMode(blank), "accounts");
  const fresh = run(blank, { type: "ledger.useSimple" }).state;
  assert.equal(recordingMode(fresh), "simple");
  assert.equal(
    recordingMode(parseBackup(exportBackup(fresh)).ledger),
    "simple",
  );
  const labelId = fresh.labels.find(
    (label) => label.direction === "expense",
  )!.id;
  const { state, resultId } = run(fresh, {
    type: "entry.create",
    entry: {
      kind: "expense",
      labelId,
      amountMinor: 3_800,
      occurredAt: "2026-03-01T12:00:00",
      note: "",
    },
  });
  assert.equal(state.entries[0].id, resultId);
  assert.equal(state.entries[0].accountId, undefined);
  assert.equal(report(state, "2026-03").byLabel[labelId], 3_800);
  assert.equal(assetSummary(state).netMinor, null);
  assert.deepEqual(parseBackup(exportBackup(state)).ledger, state);
});

test("simple net assets use the latest checkpoint and actual flow dates across months", () => {
  let state = fixture();
  const initial = state;
  const save = (command: Command, now: string) => {
    const result = execute(state, command, {
      newId,
      operationId: newId(),
      source: "ui",
      now,
    });
    state = result.state;
    return result.resultId!;
  };
  const checkpointAt = "2026-03-15T12:00:00";
  const april = "2026-04-03T12:00:00";
  const oldExpense = save(
    {
      type: "entry.create",
      entry: entry(state.accounts[0].id, "expense", 10_000),
    },
    checkpointAt,
  );
  const transferAt = "2026-03-16T12:00:00";
  save(
    {
      type: "entry.create",
      entry: entry(state.accounts[0].id, "transfer", 5_000, {
        toAccountId: state.accounts[2].id,
        occurredAt: transferAt,
      }),
    },
    transferAt,
  );
  save(
    {
      type: "assets.checkpoint",
      cashMinor: 80_000,
      investmentMinor: 55_000,
      debtMinor: 10_000,
    },
    checkpointAt,
  );
  const expenses = [
    ["2026-03-14T12:00:00", 2_000],
    [checkpointAt, 1_000],
    [april, 3_000],
  ] as const;
  let simpleExpense = "";
  for (const [occurredAt, amountMinor] of expenses) {
    simpleExpense = save(
      {
        type: "entry.create",
        entry: { kind: "expense", amountMinor, occurredAt, note: "" },
      },
      april,
    );
  }
  save(
    {
      type: "entry.create",
      entry: entry(state.accounts[0].id, "refund", 1_000, {
        originalId: oldExpense,
        occurredAt: april,
      }),
    },
    april,
  );
  assert.equal(report(state, "2026-03").expenseMinor, 13_000);
  assert.equal(report(state, "2026-04").expenseMinor, 2_000);
  assert.equal(simpleAssets(state, april)?.netMinor, 123_000);

  const secondCheckpoint = "2026-04-04T12:00:00";
  save(
    {
      type: "assets.checkpoint",
      cashMinor: 74_000,
      investmentMinor: 60_000,
      debtMinor: 10_000,
    },
    secondCheckpoint,
  );
  assert.equal(
    simpleAssets(state, secondCheckpoint)?.checkpoint.differenceMinor,
    1_000,
  );
  assert.equal(simpleAssets(state, secondCheckpoint)?.netMinor, 124_000);
  assert.deepEqual(state.accounts, initial.accounts);

  const balances = state.accounts.map((account) => ({
    accountId: account.id,
    actualMinor: account.openingMinor,
  }));
  const switchAt = "2026-04-05T12:00:00";
  assert.throws(
    () =>
      save(
        { type: "ledger.useAccounts", balances: balances.slice(1) },
        switchAt,
      ),
    /盘点/,
  );
  save({ type: "ledger.useAccounts", balances }, switchAt);
  assert.equal(recordingMode(state), "accounts");
  assert.equal(assets(state, switchAt).netMinor, 140_000);
  const refundAt = "2026-04-06T12:00:00";
  save(
    {
      type: "entry.create",
      entry: entry(state.accounts[0].id, "refund", 500, {
        originalId: simpleExpense,
        occurredAt: refundAt,
      }),
    },
    refundAt,
  );
  assert.equal(assets(state, refundAt).netMinor, 140_500);
  assert.equal(report(state, "2026-04").expenseMinor, 1_500);
  const restored = parseBackup(exportBackup(state)).ledger;
  assert.equal(restored.recordingMode, "accounts");
  assert.equal(restored.assetCheckpoints?.length, 2);
  assert.equal(
    restored.entries.find((item) => item.id === simpleExpense)?.accountId,
    undefined,
  );
});

test("editing account name and balance writes one revision and rejects a partial change", () => {
  const state = fixture();
  const account = state.accounts[0];
  const oldName = account.name;
  const command: Command = {
    type: "account.update",
    id: account.id,
    expectedVersion: account.version,
    name: "Synthetic renamed cash",
    reconciliation: {
      actualMinor: 81_000,
      occurredAt: "2026-03-15T12:00:00",
      note: "",
    },
  };
  assert.throws(
    () =>
      run(state, {
        ...command,
        reconciliation: {
          ...command.reconciliation!,
          occurredAt: "2025-12-31T12:00:00",
        },
      }),
    /开始记账时间/,
  );
  assert.equal(state.accounts[0].name, oldName);
  assert.equal(state.reconciliations.length, 0);

  const edited = run(state, command).state;
  assert.equal(edited.revision, state.revision + 1);
  assert.equal(edited.accounts[0].name, command.name);
  assert.equal(balance(edited, account.id, "2026-03-15T12:00:00"), 81_000);
  assert.equal(edited.reconciliations.length, 1);
  assert.deepEqual(report(edited, "2026-03"), report(state, "2026-03"));

  const renamed = run(edited, {
    type: "account.update",
    id: account.id,
    expectedVersion: edited.accounts[0].version,
    name: "Synthetic name only",
  }).state;
  assert.equal(renamed.reconciliations.length, 1);
  assert.equal(balance(renamed, account.id, "2026-03-15T12:00:00"), 81_000);
});

test("daily purchase cost counts calendar days and refunds through the calculation time", () => {
  const purchaseAt = "2026-01-31T23:50:00";
  const { state, resultId } = run(emptyLedger(newId), {
    type: "entry.create",
    entry: {
      kind: "expense",
      amountMinor: 100_000,
      occurredAt: purchaseAt,
      note: "Synthetic phone purchase",
    },
  });
  const refundAt = "2026-02-01T10:00:00";
  const refunded = run(state, {
    type: "entry.create",
    entry: {
      kind: "refund",
      originalId: resultId,
      amountMinor: 20_000,
      occurredAt: refundAt,
      note: "",
    },
  }).state;
  const id = resultId!;
  assert.equal(expenseDailyCost(refunded, id, "2026-01-31T23:49:59"), null);
  assert.deepEqual(expenseDailyCost(refunded, id, purchaseAt), {
    days: 1,
    netMinor: 100_000,
    refundedMinor: 0,
    dailyMinor: 100_000,
  });
  assert.equal(
    expenseDailyCost(refunded, id, "2026-02-01T00:00:00")?.dailyMinor,
    50_000,
  );
  assert.deepEqual(expenseDailyCost(refunded, id, refundAt), {
    days: 2,
    netMinor: 80_000,
    refundedMinor: 20_000,
    dailyMinor: 40_000,
  });
  assert.equal(
    expenseDailyCost(refunded, id, "2026-02-02T00:00:00")?.dailyMinor,
    26_667,
  );
});

test("joy allowance carries its limit forward, counts marked spending, and credits the purchase month", () => {
  let state = fixture();
  const accountId = state.accounts[0].id;
  const labelId = state.labels.find(
    (label) => label.direction === "expense",
  )!.id;
  const save = (command: Command) => {
    const result = run(state, command);
    state = result.state;
    return result.resultId;
  };
  save({ type: "joyBudget.set", month: "2026-01", limitMinor: 100_000 });
  save({ type: "joyBudget.set", month: "2026-03", limitMinor: 200_000 });
  const purchased = save({
    type: "entry.create",
    entry: entry(accountId, "expense", 30_000, {
      joyFund: true,
      labelId,
      occurredAt: "2026-02-27T12:00:00",
    }),
  });
  save({
    type: "entry.create",
    entry: entry(accountId, "expense", 15_000, {
      labelId,
      occurredAt: "2026-02-27T14:00:00",
    }),
  });
  save({
    type: "entry.create",
    entry: entry(accountId, "refund", 10_000, { originalId: purchased }),
  });
  assert.deepEqual(joyFundSummary(state, "2026-02"), {
    limitMinor: 100_000,
    spentMinor: 20_000,
  });
  assert.deepEqual(joyFundSummary(state, "2026-03"), {
    limitMinor: 200_000,
    spentMinor: 0,
  });
  assert.equal(report(state, "2026-02").byLabel[labelId], 45_000);
  assert.equal(report(state, "2026-03").expenseMinor, -10_000);
  const {
    id,
    version,
    joyFund: _,
    ...details
  } = state.entries.find((item) => item.id === purchased)!;
  save({
    type: "entry.update",
    id,
    expectedVersion: version,
    entry: { ...details, note: "Synthetic edit" },
  });
  assert.equal(joyFundSummary(state, "2026-02").spentMinor, 20_000);
  save({
    type: "entry.update",
    id,
    expectedVersion: version + 1,
    entry: { ...details, joyFund: false },
  });
  assert.equal(joyFundSummary(state, "2026-02").spentMinor, 0);
  const restored = parseBackup(exportBackup(state)).ledger;
  assert.equal(restored.formatVersion, 1);
  assert.deepEqual(restored.joyBudgets, state.joyBudgets);
});

test("loan advances and principal repayments update balances without counting as income or expenses", () => {
  let state = fixture();
  const bank = state.accounts[0].id;
  const openingNet = assets(state).netMinor;
  const loan = run(state, {
    type: "account.create",
    name: "Synthetic installment",
    kind: "credit",
    creditType: "loan",
    openingMinor: 0,
    openedAt: time,
  });
  state = loan.state;
  const loanId = loan.resultId!;
  state = run(state, {
    type: "entry.create",
    entry: entry(loanId, "transfer", 30_000, { toAccountId: bank }),
  }).state;
  assert.equal(assets(state).netMinor, openingNet);
  assert.equal(balance(state, loanId), -30_000);

  state = run(state, {
    type: "entry.create",
    entry: entry(bank, "transfer", 12_000, { toAccountId: loanId }),
  }).state;
  assert.equal(assets(state).netMinor, openingNet);
  assert.equal(balance(state, loanId), -18_000);
  assert.equal(report(state, "2026-03").incomeMinor, 0);
  assert.equal(report(state, "2026-03").expenseMinor, 0);

  state = run(state, {
    type: "entry.create",
    entry: entry(bank, "expense", 900, { note: "Synthetic interest" }),
  }).state;
  assert.equal(report(state, "2026-03").expenseMinor, 900);
  assert.equal(assets(state).netMinor, openingNet - 900);
  const restored = parseBackup(exportBackup(state)).ledger;
  assert.equal(restored.formatVersion, 1);
  assert.equal(
    restored.accounts.find((a) => a.id === loanId)?.creditType,
    "loan",
  );
});
