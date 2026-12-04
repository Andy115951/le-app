const assert = require("node:assert/strict");
const { test } = require("node:test");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const { seal, recordOnce, readLock, scoreLockedDay } = require("../lib/top-up-five-day-model-lock");
const spec = require("../research-protocols/qdii-southern-five-day-checkpoint-observer-v1.json");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const fake = (width, edge) => ({ center: Array(width).fill(0), scale: Array(width).fill(1),
  intercepts: [0, edge], coefficients: [Array(width).fill(0), Array(width).fill(0)], trainingLots: 9 });
const initial = { trainingLots: 9, lastAvailable: "2025-12-04", fitted: { withRelative: fake(6, 0.3) } };
const checkpoint = { ...initial, fitted: { withRelative: fake(6, -0.1), price: fake(4, 0.3) } };
const models = spec.budgetCents.map((budgetCents) => ({ budgetCents, initial,
  checkpoints: [1, 2, 3, 4].map((offset) => ({ offset, ...checkpoint })) }));
const recordedAt = "2026-11-30T15:59:59.000Z";
const inputs = { spec, protocol, models, recordedAt, implementationSha256: "a".repeat(64),
  inputSha256: Object.fromEntries(["market", "nav", "vxn", "vix"].map((key) => [key, "b".repeat(64)])) };

test("refuse post-window registration, training leakage and overwrites", (t) => {
  assert.throws(() => seal({ ...inputs, recordedAt: "2026-11-30T16:00:00.000Z" }), /pre-start/);
  assert.throws(() => seal({ ...inputs, models: models.map((row) =>
    ({ ...row, initial: { ...initial, lastAvailable: "2026-01-01" } })) }), /settled earlier/);
  const root = mkdtempSync(join(tmpdir(), "checkpoint-lock-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = join(root, "model.json"), record = seal(inputs);
  const opts = { spec, protocol, asOf: "2026-12-01T05:00:00.000Z", implementationSha256: inputs.implementationSha256 };
  recordOnce(path, record);
  assert.deepEqual(readLock(path, opts), record);
  assert.throws(() => recordOnce(path, record), { code: "EEXIST" });
  assert.throws(() => readLock(path, { ...opts, implementationSha256: "f".repeat(64) }), /original implementation/);
  writeFileSync(path, JSON.stringify({ ...record, fundingYear: 2027 }));
  assert.throws(() => readLock(path, opts), /original implementation/);
});

test("paired arms share the first decision, use their own checkpoint fit, and stop on missing inputs or day five", () => {
  const record = seal(inputs);
  const day = { fundingDate: "2026-12-01", budgetCents: 4000, price: [0, 0, 0, 0], ranks: [50, 50], policy: "price" };
  assert.equal(scoreLockedDay(record, { ...day, offset: 0 }).keepWaiting, true);
  assert.equal(scoreLockedDay(record, { ...day, offset: 0, policy: "withRelative" }).keepWaiting, true);
  assert.equal(scoreLockedDay(record, { ...day, offset: 1 }).keepWaiting, true);
  assert.equal(scoreLockedDay(record, { ...day, offset: 1, policy: "withRelative" }).keepWaiting, false);
  assert.deepEqual(scoreLockedDay(record, { ...day, offset: 1, ranks: null }),
    { keepWaiting: false, reason: "missing_paired_features" });
  assert.equal(scoreLockedDay(record, { ...day, offset: 5 }).reason, "deadline");
  assert.throws(() => scoreLockedDay(record, { ...day, fundingDate: "2027-01-04", offset: 0 }), /locked funding year/);
});
