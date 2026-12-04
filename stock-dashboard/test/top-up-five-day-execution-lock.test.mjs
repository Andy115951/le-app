import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createExecutionLock, executionManifest, verifyExecutionLock } from "../lib/top-up-five-day-execution-lock.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const model = { sha256: "a".repeat(64), start: "2026-12-01", recordedAt: "2026-11-30T07:00:00.000Z" };
const runtimeMajor = 22, recordedAt = "2026-11-30T07:30:00.000Z";
const pretend = (name, children = []) => ({ filename: join(root, name), children });

test("transitive and explicit dependencies are canonical and detected on change", () => {
  const leaf = pretend("lib/fictional-leaf.js");
  const parent = pretend("lib/fictional-parent.js", [leaf]);
  const opts = { root, modules: [parent, leaf], fixedFiles: ["scripts/fictional-reader.mjs"], read: () => "fictional\n" };
  const manifest = executionManifest(opts);
  assert.deepEqual(manifest, executionManifest({ ...opts, modules: [leaf, parent], read: () => "fictional\r\n" }));
  assert.equal(manifest.length, 3);
  const record = createExecutionLock({ model, manifest, recordedAt, runtimeMajor });
  const verification = { record, model, manifest, asOf: "2026-12-01T05:01:00.000Z", runtimeMajor };
  assert.equal(verifyExecutionLock(verification), record);
  const changed = executionManifest({ ...opts, read: (file) => file === leaf.filename ? "replaced" : "fictional\n" });
  assert.throws(() => verifyExecutionLock({ ...verification, manifest: changed }), /registered before/);
  assert.throws(() => verifyExecutionLock({ ...verification, runtimeMajor: 25 }), /registered before/);
  assert.throws(() => verifyExecutionLock({ ...verification, model: { ...model, sha256: "b".repeat(64) } }), /registered before/);
  assert.throws(() => executionManifest({ ...opts, fixedFiles: [".local-research/fake.csv"] }), /public project files/);
});

test("the scorer cannot be registered before the model or at the Shanghai start boundary", () => {
  const manifest = [["lib/fictional.js", "a".repeat(64)]], options = { model, manifest, runtimeMajor };
  assert.throws(() => createExecutionLock({ ...options, recordedAt: "2026-11-30T06:59:59.999Z" }), /registered before/);
  assert.throws(() => createExecutionLock({ ...options, recordedAt: "2026-11-30T16:00:00.000Z" }), /registered before/);
  assert.doesNotThrow(() => createExecutionLock({ ...options, recordedAt: "2026-11-30T15:59:59.999Z" }));
});
