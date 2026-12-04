import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { importVxnHistory } from "../scripts/import-vxn-history.mjs";

test("VXN cloud import is opt-in, defaults to validation and writes only to the intended account", async function (t) {
  const dir = await mkdtemp(join(tmpdir(), "synthetic-vxn-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "example.csv");
  await writeFile(file, "date,close\n2025-01-31,20\n2025-01-30,17.5");
  const userId = "00000000-0000-4000-8000-000000000001";
  const args = ["--file", file, "--source", "Example Market Data", "--user-id", userId];
  const writes = [];
  const dependencies = {
    getConfig: () => ({ url: "https://example.test" }),
    request: async (_, path, options) => { writes.push({ path, options }); }
  };
  await assert.rejects(importVxnHistory([...args, "--apply"], dependencies), /provider permits/);
  const dryRun = await importVxnHistory([...args, "--authorized"], dependencies);
  assert.deepEqual(dryRun, { rows: 2, latestDate: "2025-01-31", applied: false });
  assert.equal(writes.length, 0);

  assert.equal((await importVxnHistory([...args, "--authorized", "--apply"], dependencies)).applied, true);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].path, "/rest/v1/stock_vxn_history?on_conflict=user_id");
  const { user_id, series_csv, source_name } = writes[0].options.body;
  assert.equal(user_id, userId);
  assert.equal(series_csv, "date,close\n2025-01-30,17.5\n2025-01-31,20");
  assert.equal(source_name, "Example Market Data");

  await writeFile(file, "observation_date,VXNCLS\n2025-01-31,20");
  await assert.rejects(importVxnHistory([...args, "--authorized", "--apply"], dependencies), /date,close/);
  assert.equal(writes.length, 1);
});
