import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capturePairedVolatility, inspectPairedVolatility, summarizePairedVolatility } from "../lib/vxn-paired-evidence.mjs";
import availability from "../lib/qdii-prior-close.js";

const protocol = { id: "fictional-paired-trial", shareCode: "021000", start: "2026-12-01" };
const calendar = availability.defaultPriorCloseCalendar;
const captureTime = "2026-12-01T05:00:00.000Z", cutoffTime = "2026-12-01T05:30:00.000Z";
const latest = "2026-11-30", buffered = "2026-11-27", day = "2026-12-01", holiday = "2026-11-26";

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "paired-volatility-fixture-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, "packets"), vxnFile = join(root, "vxn.csv"), vixFile = join(root, "vix.csv");
  const dates = Array.from({ length: 780 }, (_, i) => new Date(Date.parse(latest) - (779 - i) * 86400000))
    .filter((dt) => ![0, 6].includes(dt.getUTCDay())).map((dt) => dt.toISOString().slice(0, 10)).filter((d) => d !== holiday);
  const write = (file, series, end, close) => writeFileSync(file,
    ["observation_date," + series, ...dates.filter((date) => date < end).map((date) => date + ",20"), end + "," + close].join("\n"));
  write(vxnFile, "VXNCLS", latest, 30);
  write(vixFile, "VIXCLS", buffered, 2);
  const config = { directory, vxnFile, vixFile, protocol, calendar, cutoffLocal: "15:00" };
  const evidence = {
    ...config, asOf: "2026-12-01T07:01:00.000Z",
    fundArchive: { receipts: [{ entry: { kind: "open", date: day, cutoffLocal: "13:30", priorCloseDate: latest, priorClose: 123 },
      recordedAt: "2026-12-01T05:15:00.000Z" }] },
    marketInput: { market: dates.map((date) => ({ date, adjustedClose: 123 })),
      calendar: { from: dates[0], through: day, closedDates: [holiday] } },
    captureHistory: [{ status: "verified_saved_inputs", through: latest, capturedAt: "2026-12-01T04:30:00.000Z" }]
  };
  return { config, write, evidence };
}

test("both inputs bind to a single record, reject post-cutoff/future reads and detect tampering", (t) => {
  const { config, write } = setup(t);
  const options = { ...config, clock: () => captureTime };
  const times = [captureTime, "2026-12-01T04:59:59.000Z"];
  assert.throws(() => capturePairedVolatility({ ...options, clock: () => times.shift() }), /moved backward/);
  assert.throws(() => capturePairedVolatility({ ...options, cutoffLocal: "13:00" }), /at or after/);
  write(config.vixFile, "VIXCLS", day, 40);
  assert.throws(() => capturePairedVolatility(options), /later session/);
  assert.equal(existsSync(config.directory), false);
  write(config.vixFile, "VIXCLS", buffered, 2);
  const saved = capturePairedVolatility(options);
  assert.equal(saved.latestCommonDate, buffered);
  const inspect = { ...options, id: saved.id, asOf: captureTime };
  assert.deepEqual(inspectPairedVolatility(inspect), saved);
  writeFileSync(join(config.directory, "inputs", saved.vixSha256 + ".vix.csv"), "corrupted");
  assert.throws(() => inspectPairedVolatility(inspect), /matches its hash/);
});

test("joint ranks use the same buffered close and exclude a fresh pair at the real fund cutoff", (t) => {
  const { config, write, evidence } = setup(t);
  const first = capturePairedVolatility({ ...config, clock: () => captureTime });
  write(config.vixFile, "VIXCLS", latest, 60);
  capturePairedVolatility({ ...config, clock: () => cutoffTime });
  const bounded = summarizePairedVolatility(evidence);
  assert.equal(bounded.localCaptures, 2);
  assert.equal(bounded.rankedWithOneSessionBuffer, 1);
  assert.equal(bounded.rankedAtExpectedSession, 0);
  const detail = bounded.details[0];
  assert.equal(detail.captureId, first.id);
  assert.equal(detail.observedOn, buffered);
  assert.equal(detail.observations, 504);
  assert.equal(detail.vxnPercentile, 0);
  assert.equal(detail.vxnVixPercentile, 100);
  assert.equal(bounded.authorizesChange, false);

  const wider = { ...evidence, fundArchive: { receipts: evidence.fundArchive.receipts.map((r) =>
    ({ ...r, entry: { ...r.entry, cutoffLocal: "14:00" } })) }, includeConservative: true };
  const both = summarizePairedVolatility(wider);
  assert.equal(both.details[0].observedOn, latest);
  assert.equal(both.conservativeDetails[0].observedOn, buffered);
  assert.equal(both.conservativeDetails[0].captureId, first.id);

  const unverified = summarizePairedVolatility({ ...evidence, captureHistory:
    [{ ...evidence.captureHistory[0], capturedAt: "2026-12-01T06:00:00.000Z" }] });
  assert.equal(unverified.details[0].status, "waiting_for_verified_pre_receipt_ndx");
  assert.equal(unverified.rankedDays, 0);
});
