import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { assessFiveDayResearchRights } from "../lib/top-up-five-day-research-rights.mjs";

const date = "2026-12-01";
const series = ["NASDAQ100", "VXNCLS", "VIXCLS"];
const rows = series.map((series) => ({ series, route: "fred", termsAndOwnerPermissionConfirmed: true,
  permitsLocalRetention: true, permitsSoftwareResearchAndValidation: true, effectiveOn: "2026-11-30", expiresOn: date }));
const report = (permissions, onDate = date) => assessFiveDayResearchRights({ version: 1, permissions }, onDate);

test("all three series need current, route-specific retention and model validation confirmation", () => {
  const ok = report(rows);
  assert.equal(ok.status, "research_rights_confirmed_by_operator");
  assert.equal(ok.authorizesChange, false);
  assert.equal(report(rows.slice(1)).series.NASDAQ100, "not_confirmed");
  const notModel = report([{ ...rows[0], permitsSoftwareResearchAndValidation: false }, ...rows.slice(1)]);
  assert.equal(notModel.series.NASDAQ100, "reuse_scope_not_confirmed");
  assert.equal(notModel.status, "research_rights_not_confirmed");
  assert.equal(report([{ ...rows[0], route: "separate_vendor" }, ...rows.slice(1)]).series.NASDAQ100,
    "source_route_does_not_match_frozen_trial");
  assert.equal(report(rows, "2026-12-02").series.VXNCLS, "outside_permission_dates");
});

test("missing or malformed confirmations are not accepted and operator details are not returned", () => {
  const absent = assessFiveDayResearchRights(null, date);
  assert.equal(absent.status, "research_rights_not_confirmed");
  assert.deepEqual(Object.keys(absent.series), series);
  assert.equal(report([rows[0], rows[0]]).status, "invalid_research_rights_confirmation");
  assert.equal(report([{ ...rows[0], extra: "synthetic private note" }]).status, "invalid_research_rights_confirmation");
  assert.equal(report([{ ...rows[0], expiresOn: "not-a-date" }]).series.NASDAQ100, "invalid_permission_dates");
});

test("retention flag alone fails closed before reading the given CSV paths", () => {
  const script = fileURLToPath(new URL("../scripts/check-top-up-five-day-collection.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [script, "--record-pair", "--allow-local-retention", "--cutoff-local", "12:00",
    "--vxn", "synthetic-nonexistent-vxn.csv", "--vix", "synthetic-nonexistent-vix.csv"], { encoding: "utf8" });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, "research_rights_not_confirmed");
});
