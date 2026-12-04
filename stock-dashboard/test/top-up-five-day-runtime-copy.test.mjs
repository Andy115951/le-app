import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { snapshotRuntime, replayRuntime } from "../lib/top-up-five-day-runtime-copy.mjs";
import { createExecutionLock } from "../lib/top-up-five-day-execution-lock.mjs";
import forward from "../lib/top-up-forward.js";

const observer = "scripts/study-top-up-five-day-observe.mjs";
const id = "fictional-observer";
const hash = (x) => forward.digest(JSON.stringify(x));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "observer-runtime-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = join(root, "project"), copy = join(root, "copy"), evidenceDir = join(root, "evidence");
  mkdirSync(join(project, "scripts"), { recursive: true });
  mkdirSync(evidenceDir);
  const program = `import {readFileSync} from "node:fs";
    const r = JSON.parse(readFileSync(new URL("../.local-research/${id}.scoring.json", import.meta.url)));
    console.log(JSON.stringify({scoringRegistration:{scoringLockSha256:r.sha256},authorizesChange:false,scoredSchedules:0}));`;
  writeFileSync(join(project, observer), program);
  writeFileSync(join(project, ".env.local"), "FAKE_FOR_TEST=not-a-credential");
  writeFileSync(join(evidenceDir, "ignored.csv"), "fictional series");
  const modelPayload = { modelId: id, recordedAt: "2026-11-30T07:00:00.000Z", start: "2026-12-01" };
  const model = { ...modelPayload, sha256: hash(modelPayload) };
  const entries = [[observer, forward.digest(program)]];
  const execution = createExecutionLock({ model, manifest: entries, recordedAt: "2026-11-30T07:30:00.000Z",
    runtimeMajor: Number(process.versions.node.split(".")[0]) });
  writeFileSync(join(evidenceDir, id + ".model.json"), JSON.stringify(model));
  writeFileSync(join(evidenceDir, id + ".scoring.json"), JSON.stringify(execution));
  return { project, copy, evidenceDir, id, entries, asOf: "2026-12-02T05:00:00.000Z" };
}

test("the source-only copy replays after worktree changes without copying evidence or secret files", (t) => {
  const opts = fixture(t);
  assert.equal(snapshotRuntime(opts).files, 1);
  assert.ok(!existsSync(join(opts.copy, ".local-research")));
  assert.ok(!existsSync(join(opts.copy, ".env.local")));
  assert.throws(() => snapshotRuntime(opts), { code: "EEXIST" });
  writeFileSync(join(opts.project, observer), "synthetic changed workspace source");
  const result = replayRuntime(opts);
  assert.equal(result.scoredSchedules, 0);
  assert.equal(result.authorizesChange, false);
  writeFileSync(join(opts.copy, observer), "fake changed archived file");
  assert.throws(() => replayRuntime(opts), /no longer matches/);
});

test("the runtime validates the original registration and rejects unexpected paths", (t) => {
  const opts = fixture(t);
  assert.throws(() => snapshotRuntime({ ...opts, entries: [[observer, "a".repeat(64)]] }), /registered before/);
  assert.ok(!existsSync(opts.copy));
  snapshotRuntime(opts);
  symlinkSync(join(opts.evidenceDir, "ignored.csv"), join(opts.copy, "unexpected.csv"));
  assert.throws(() => replayRuntime(opts), /symbolic links or special files/);
});
