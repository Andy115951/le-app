const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const test = require("node:test");
const { digest, seriesHash } = require("../lib/top-up-forward");

const ROOT = join(__dirname, "..");
const MARKET_FILES = [
  "lib/drawdown-vxn-study.js",
  "lib/drawdown-vxn-top-up-study.js",
  "lib/extra-allocation-study.js",
  "lib/qdii-top-up-study.js",
  "lib/top-up-forward.js",
  "lib/top-up-forward-archive.js",
  "lib/top-up-forward-evidence-gate.js",
  "lib/top-up-forward-readiness.js",
  "lib/top-up-forward-timeline.js",
  "lib/top-up-local-forward.js",
  "lib/top-up-policy-study.js",
  "lib/top-up-settled-dip.js",
  "lib/top-up-trend-study.js",
  "research-protocols/nasdaq-calendar-extension-2027.json",
  "research-protocols/top-up-forward-v1.json",
  "research-protocols/top-up-local-forward-v2.json",
  "scripts/stage-top-up-forward-capture.js",
  "scripts/study-top-up-forward.js",
  "scripts/study-top-up-forward-archive.js",
  "scripts/study-top-up-forward-bundle.js",
  "scripts/study-top-up-forward-readiness.js",
  "scripts/study-top-up-forward-refresh.js",
  "scripts/study-top-up-local-forward.js"
];

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));

test("manual index capture and market-only replay work in a copy without fund modules or local evidence", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "ndx-market-only-test-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  for (const file of MARKET_FILES) {
    const target = join(scratch, file);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(ROOT, file), target);
  }

  // Keep the real implementation pins. Replace only the dates and prices with a synthetic study.
  const anchor = Array.from({ length: 400 }, (_, i) => new Date(Date.parse("2019-11-29") - i * 86_400_000))
    .reverse().filter((day) => [1, 2, 3, 4, 5].includes(day.getUTCDay()))
    .map((day) => ({ date: day.toISOString().slice(0, 10), adjustedClose: 100 }));
  const feedPath = join(scratch, "research-protocols/top-up-forward-v1.json");
  const dipPath = join(scratch, "research-protocols/top-up-local-forward-v2.json");
  const feed = { ...readJson(feedPath), frozenAt: "2019-11-30T10:00:00.000Z", start: "2019-12-01",
    anchor: { through: anchor.at(-1).date, sessions: anchor.length, marketSha256: seriesHash(anchor) },
    calendar: { verifiedThrough: "2019-12-31", closedDates: [] } };
  writeJson(feedPath, feed);
  writeJson(dipPath, { ...readJson(dipPath), frozenAt: "2019-11-30T11:00:00.000Z", start: feed.start,
    feedProtocolSha256: digest(JSON.stringify(feed)) });
  const csv = join(scratch, "fixture.csv"), calendar = join(scratch, "calendar.json");
  const history = ["observation_date,NASDAQ100", ...anchor.map(({ date, adjustedClose }) => `${date},${adjustedClose}`)];
  writeFileSync(csv, [...history, "2019-12-02,99"].join("\n") + "\n");
  writeJson(calendar, { verifiedThrough: "2027-12-31", closedDates: [] });

  const run = (script, args) => JSON.parse(execFileSync(process.execPath, [join(scratch, "scripts", script), ...args],
    { cwd: scratch, encoding: "utf8", timeout: 15_000 }));
  const capture = () => run("study-top-up-forward-archive.js", [csv, calendar]);
  const first = run("study-top-up-forward-bundle.js", [csv, calendar]);
  assert.equal(first.v1.appendedCapture, true);
  const repeat = capture();
  assert.equal(repeat.v1.appendedCapture, false);
  assert.equal(repeat.archivedEvidenceSha256, first.archivedEvidenceSha256);

  const journal = join(scratch, ".local-research/top-up-forward-v1.journal.json");
  const prior = readFileSync(journal);
  const replay = run("study-top-up-forward-readiness.js", ["--market-only"]);
  assert.equal(replay.archive.status, "verified_offline_replay");
  assert.equal(replay.archive.recordSha256, first.archivedEvidenceSha256);
  assert.equal(replay.archive.through, "2019-12-02");
  assert.equal(replay.market.validationSessions, 1);
  assert.ok(replay.studies.every(({ horizons }) => horizons[0].fundedMonths === 1 && horizons[0].matureOutcomes === null));
  assert.equal(replay.settledDip.settledLots, 0);
  assert.equal(replay.settledReview.settledLots, 0);
  assert.equal(replay.settledCommon.outcomes, null);
  assert.equal(replay.settlementTimeline.common.firstSettlement.state, "awaiting_verified_close");
  assert.deepEqual(readFileSync(journal), prior);

  const tail = [];
  for (let t = Date.parse("2019-12-02"); t <= Date.parse("2025-04-01"); t += 86_400_000) {
    const day = new Date(t);
    if (day.getUTCDay() % 6) tail.push(`${day.toISOString().slice(0, 10)},${99 * 0.998 ** tail.length}`);
  }
  writeFileSync(csv, [...history, ...tail].join("\n") + "\n");
  const matureCapture = capture();
  const matureReplay = run("study-top-up-forward-readiness.js", ["--market-only"]);
  assert.equal(matureReplay.archive.recordSha256, matureCapture.archivedEvidenceSha256);
  assert.equal(readJson(journal).captures.length, 2);
  assert.ok(matureReplay.settledReview.settledLots >= 60);
  assert.equal(matureReplay.settledCommon.settledLots, matureReplay.settledReview.settledLots);
  assert.equal(matureReplay.settlementTimeline.common.firstSettlement.state, "verified");
  for (const [i, name] of ["review15And20", "localDip3"].entries()) {
    const collected = (i ? matureCapture.v2 : matureCapture.v1).horizons.find(({ months }) => months === 60);
    const replayed = matureReplay.studies[i].horizons.find(({ months }) => months === 60);
    assert.equal(collected.status, "mature");
    assert.equal(replayed.status, "mature");
    assert.equal(collected.fundedMonths, 60);
    assert.equal(replayed.asOfMark, collected.asOfMark);
    assert.ok(collected.policies[name].endValueDeltaPercent >= 0.5);
    assert.ok(replayed.matureOutcomes[name].endValueDeltaVsFixedPercent < 0);
    assert.equal(collected.policies[name].endValueDeltaVsFixedPercent, replayed.matureOutcomes[name].endValueDeltaVsFixedPercent);
    assert.equal(replayed.matureOutcomes[name].review, "no_adoption");
    assert.equal(collected.policies[name].review, replayed.matureOutcomes[name].review);
  }
});
