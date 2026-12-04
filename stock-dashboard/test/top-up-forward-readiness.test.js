const assert = require("node:assert/strict");
const test = require("node:test");
const { buildForwardReadiness, buildMarketForwardReadiness, qdiiReadiness } = require("../lib/top-up-forward-readiness");
const { buildTopUpForward, digest, seriesHash } = require("../lib/top-up-forward");
const { makeReceipt } = require("../lib/qdii-southern-shadow");
const realFeed = require("../research-protocols/top-up-forward-v1.json");
const realDip = require("../research-protocols/top-up-local-forward-v2.json");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const cathay = require("../research-protocols/qdii-forward-shadow-v1.json");
const postDrop = require("../research-protocols/qdii-southern-post-drop-forward-v1.json");
const normalized = require("../research-protocols/qdii-southern-normalized-forward-v1.json");
const pullback = require("../research-protocols/qdii-southern-pullback-forward-v1.json");

const anchor = Array.from({ length: 600 }, (_, i) => ({
  date: new Date(Date.parse(realFeed.anchor.through) - i * 86400000).toISOString().slice(0, 10),
  adjustedClose: 100
})).reverse().filter(({ date }) => ![0, 6].includes(new Date(date).getUTCDay()));
const feed = { ...realFeed, anchor: { through: anchor.at(-1).date, sessions: anchor.length, marketSha256: seriesHash(anchor) } };
const localDip = { ...realDip, feedProtocolSha256: digest(JSON.stringify(feed)) };
const journal = buildTopUpForward({ protocol: feed, market: anchor, capturedAt: "2026-11-27T12:00:00.000Z" }).journal;
const market = [...anchor, ...["2026-11-27", "2026-11-30", "2026-12-01"].map((date) => ({ date, adjustedClose: 100 }))];
const checked = { calendarVerifiedThrough: "2026-12-31", waitingForConfirmedCloses: [] };
const archive = (receipts, firstUnarchived = null) => ({ receipts, archivedReceipts: receipts.length, firstUnarchived });
const open = () => makeReceipt({ protocol, receipts: [], recordedAt: "2026-12-01T05:00:00.000Z",
  entry: { kind: "open", shareCode: "021000", date: "2026-12-01", cutoffLocal: "14:30",
    limitCents: 20000, minOrderCents: 100, priorCloseDate: "2026-11-30", priorClose: 100 } });

test("the review screen includes the Southern studies as one archive group and requires verified input", () => {
  const asOf = "2026-12-02T01:00:00.000Z";
  const saved = buildTopUpForward({ protocol: feed, journal, market, capturedAt: asOf }).journal;
  const qdiiArchives = [cathay, protocol].map((p) => ({ protocol: p, archive: archive([]) }));
  const input = { feed, localDip, journal: saved, market, qdiiArchives, asOf };
  const archived = buildForwardReadiness({ ...input, screen: { postDrop, normalized, pullback, archiveVerified: true } });
  assert.equal(archived.evidenceGate.cohorts.length, 7);
  assert.equal(archived.evidenceGate.state, "keep_benchmark");
  const [southern, short, volatility, ladder] = archived.evidenceGate.cohorts.slice(-4);
  assert.equal(short.sourceGroup, southern.sourceGroup);
  assert.equal(short.candidates[0].state, "awaiting_mature_window");
  assert.equal(volatility.sourceGroup, southern.sourceGroup);
  assert.equal(volatility.candidates[0].extraControl, "matchedFrequencyDrop");
  assert.equal(ladder.sourceGroup, southern.sourceGroup);
  assert.ok(ladder.candidates.every(({ state }) => state === "source_verification_pending"));
  assert.equal(ladder.sourceGap.date, "2026-12-01");
  assert.deepEqual(archived.evidenceGate.lineage.distinctKnownStarts, [protocol.start]);
  assert.deepEqual(archived.evidenceGate.lineage.cohortsWithUnknownStart, []);
  assert.equal(archived.evidenceGate.lineage.archiveGroups.southern_i_rmb_archive.length, 4);
  assert.ok(archived.qdii.every((row) => !Object.hasOwn(row, "report")));
  const unsettled = buildForwardReadiness({ ...input, screen: { postDrop, normalized, pullback, archiveVerified: false } });
  assert.ok(unsettled.evidenceGate.cohorts.every(({ candidates }) =>
    candidates.every(({ state }) => state === "source_verification_pending")));
});

test("new official closes remain uncounted until the verified capture is present", () => {
  const input = { feed, localDip, journal, market, qdiiArchives: [], asOf: "2026-12-02T01:00:00.000Z" };
  const before = JSON.stringify(journal);
  const candidate = buildForwardReadiness(input);
  assert.equal(candidate.market.status, "capture_pending");
  assert.equal(candidate.market.inputThrough, "2026-12-01");
  assert.equal(candidate.market.capturedThrough, "2026-11-25");
  assert.equal(candidate.market.availableButUncaptured, 3);
  assert.equal(candidate.market.validationSessions, 0);
  assert.equal(candidate.market.v2Primary.fundedMonths, 0);
  assert.equal(JSON.stringify(journal), before);
  const saved = buildTopUpForward({ protocol: feed, journal, market, capturedAt: input.asOf }).journal;
  const result = buildForwardReadiness({ ...input, journal: saved });
  assert.equal(result.market.status, "captured");
  assert.equal(result.market.validationSessions, 1);
  assert.equal(result.market.v2Primary.fundedMonths, 1);
  assert.equal(buildForwardReadiness({ ...input, journal: undefined }).market.status, "journal_not_initialized");
  assert.throws(() => buildForwardReadiness({ ...input, journal: saved, market: anchor }), /captured index closes/);
});

test("the isolated market study cannot score an uncaptured close and hides provisional outcomes", () => {
  const asOf = "2026-12-02T01:00:00.000Z";
  const input = { feed, localDip, market, asOf, journal };
  assert.throws(() => buildMarketForwardReadiness(input), /latest verified archive/);
  const saved = buildTopUpForward({ protocol: feed, journal, market, capturedAt: asOf }).journal;
  const report = buildMarketForwardReadiness({ ...input, journal: saved });
  assert.equal(report.captureSha256, saved.captures.at(-1).hash);
  assert.equal(report.market.validationSessions, 1);
  assert.ok(!Object.hasOwn(report, "qdii"));
  assert.equal(report.studies.length, 2);
  assert.equal(report.settledDip.settledLots, 0);
  assert.equal(report.settledDip.pendingLots, 1);
  assert.equal(report.settledDip.outcomes, null);
  assert.deepEqual(report.settledReview, report.settledDip);
  assert.ok(report.studies.every(({ horizons }) => horizons.every((row) =>
    row.status === "provisional" && row.fundedMonths === 1 && row.matureOutcomes === null)));
});

test("settled-lot diagnostics use the actual later fill, wait through the deadline and keep the two controls separate", () => {
  const calendarExtension = { verifiedThrough: "2027-12-31", closedDates: [] };
  const closed = new Set(feed.calendar.closedDates);
  const tail = [];
  for (let t = Date.parse(anchor.at(-1).date) + 86400000; t <= Date.parse("2027-01-12"); t += 86400000) {
    const day = new Date(t);
    const date = day.toISOString().slice(0, 10);
    if (![0, 6].includes(day.getUTCDay()) && !closed.has(date)) tail.push({ date, adjustedClose: 100 });
  }
  const start = tail.findIndex(({ date }) => date === feed.start);
  tail[start + 1].adjustedClose = 95;
  tail[start + 2].adjustedClose = 99;
  tail[start + 22].adjustedClose = 98;
  const replay = (rows, asOf) => {
    const sample = [...anchor, ...rows];
    const saved = buildTopUpForward({ protocol: feed, journal, market: sample, calendarExtension, capturedAt: asOf }).journal;
    return buildMarketForwardReadiness({
      feed, localDip, market: sample, calendarExtension, asOf, journal: saved
    }).settledDip;
  };
  const partial = replay(tail.slice(0, start + 21), "2027-01-13T01:00:00.000Z");
  assert.equal(partial.pendingLots, 1);
  assert.equal(partial.outcomes, null);
  const atDeadline = replay(tail.slice(0, start + 23), "2027-01-13T01:00:00.000Z");
  const later = replay(tail, "2027-01-13T01:00:00.000Z");
  assert.equal(later.settledLots, 1);
  assert.equal(later.pendingLots, 1);
  assert.equal(later.latestSettlementDate, tail[start + 22].date);
  assert.deepEqual(later.outcomes, atDeadline.outcomes);
  const { triggered, atDeadline: expired, betterThanArrival, betterThanFixed, signalVsArrivalPercent,
    signalVsFixedPercent } = later.outcomes;
  assert.deepEqual([triggered, expired, betterThanArrival, betterThanFixed], [1, 0, 1, 0]);
  assert.ok(Math.abs(signalVsArrivalPercent - (100 / 99 - 1) * 50) < 1e-10);
  assert.ok(signalVsFixedPercent < 0);
});

test("the review diagnostic counts a triggered lot only after its 63-session deadline", () => {
  const calendarExtension = { verifiedThrough: "2027-12-31", closedDates: [] };
  const tail = [];
  for (let t = Date.parse(anchor.at(-1).date) + 86400000; t <= Date.parse("2027-05-01"); t += 86400000) {
    const day = new Date(t);
    const date = day.toISOString().slice(0, 10);
    if (day.getUTCDay() % 6 && !feed.calendar.closedDates.includes(date)) tail.push({ date, adjustedClose: 100 });
  }
  const start = tail.findIndex(({ date }) => date === feed.start);
  tail[start + 1].adjustedClose = 96;
  tail[start + 2].adjustedClose = 97;
  tail[start + 4].adjustedClose = 83;
  tail[start + 5].adjustedClose = 90;
  tail[start + 22].adjustedClose = 98;
  tail[start + 63].adjustedClose = 80;
  const replay = (count) => {
    const sample = [...anchor, ...tail.slice(0, count)];
    const asOf = "2027-05-02T01:00:00.000Z";
    const saved = buildTopUpForward({ protocol: feed, journal, market: sample, calendarExtension, capturedAt: asOf }).journal;
    return buildMarketForwardReadiness({ feed, localDip, market: sample, calendarExtension, asOf, journal: saved });
  };
  const before = replay(start + 63);
  assert.equal(before.settledReview.settledLots, 0);
  assert.equal(before.settledReview.outcomes, null);
  assert.ok(before.settledDip.settledLots > 0);
  assert.equal(before.settledCommon.settledLots, 0);
  assert.equal(before.settledCommon.outcomes, null);
  const report = replay(start + 64);
  const { outcomes, fundedLots, settledLots, pendingLots, latestSettlementDate } = report.settledReview;
  assert.equal(settledLots, 1);
  assert.equal(pendingLots, fundedLots - 1);
  assert.equal(latestSettlementDate, tail[start + 63].date);
  assert.deepEqual([outcomes.triggered, outcomes.atDeadline, outcomes.betterThanArrival, outcomes.betterThanFixed], [1, 0, 1, 0]);
  assert.ok(Math.abs(outcomes.signalVsArrivalPercent - (100 / 90 - 1) * 50) < 1e-10);
  assert.ok(Math.abs(outcomes.signalVsFixedPercent - ((0.5 / 100 + 0.5 / 90) / (0.5 / 100 + 0.5 / 80) - 1) * 100) < 1e-10);
  const common = report.settledCommon;
  assert.equal(common.cutoffSessions, 63);
  assert.equal(common.settledLots, 1);
  assert.equal(common.latestSettlementDate, latestSettlementDate);
  assert.ok(report.settledDip.settledLots > common.settledLots);
  assert.deepEqual(common.outcomes.review15And20, outcomes);
  const units = (close) => 0.5 / 100 + 0.5 / close;
  const edge = (a, b) => (units(a) / units(b) - 1) * 100;
  assert.ok(Math.abs(common.outcomes.localDip3.signalVsFixedPercent - edge(97, 98)) < 1e-10);
  assert.ok(Math.abs(common.outcomes.reviewVsDipPercent - edge(90, 97)) < 1e-10);
  assert.equal(report.market.v1Primary.status, "provisional");
  assert.ok(report.studies[0].horizons.every(({ matureOutcomes }) => matureOutcomes === null));
});

test("a mature market diagnostic reports both controls but cannot replace the frozen primary window", () => {
  const calendarExtension = { verifiedThrough: "2028-12-31", closedDates: [] };
  const closed = new Set(feed.calendar.closedDates);
  const sample = [...anchor];
  for (let t = Date.parse(anchor.at(-1).date) + 86400000; t <= Date.parse("2028-03-01"); t += 86400000) {
    const day = new Date(t);
    const date = day.toISOString().slice(0, 10);
    if (![0, 6].includes(day.getUTCDay()) && !closed.has(date)) sample.push({ date, adjustedClose: 100 });
  }
  const funded = sample.flatMap(({ date }, i) =>
    date >= feed.start && date.slice(0, 7) !== sample[i - 1]?.date.slice(0, 7) ? [i] : []);
  const { waitSessions } = localDip.rule;
  const matched = sample.slice(0, funded[11] + waitSessions + 1);
  matched[funded[4] + 1].adjustedClose = 96;
  matched[funded[4] + 2].adjustedClose = 97;
  matched[funded[4] + waitSessions].adjustedClose = 103;
  const asOf = "2028-03-02T01:00:00.000Z";
  const saved = buildTopUpForward({ protocol: feed, journal, market: matched, calendarExtension, capturedAt: asOf }).journal;
  const { studies, market: view, settledDip } = buildMarketForwardReadiness({
    feed, localDip, market: matched, calendarExtension, asOf, journal: saved
  });
  const [broad, dip] = studies.map(({ horizons }) => horizons[0]);
  assert.equal(broad.status, "provisional");
  assert.equal(dip.status, "mature");
  assert.equal(dip.fundedMonths, 12);
  assert.equal(settledDip.settledLots, 12);
  assert.equal(settledDip.latestSettlementDate, dip.asOfMark);
  assert.ok(settledDip.outcomes.signalVsArrivalPercent > 0);
  assert.ok(Math.abs(dip.matureOutcomes.localDip3.endValueDeltaPercent - settledDip.outcomes.signalVsArrivalPercent) < 1e-10);
  assert.ok(Math.abs(dip.matureOutcomes.localDip3.endValueDeltaVsFixedPercent - settledDip.outcomes.signalVsFixedPercent) < 1e-10);
  assert.equal(dip.matureOutcomes.localDip3.review, "no_adoption");
  assert.equal(view.v1Primary.status, "provisional");
  assert.equal(view.v2Primary.status, "provisional");
});

test("the market-only report does not nominate a drawdown signal beaten by fixed waiting", () => {
  const calendarExtension = { verifiedThrough: "2032-12-31", closedDates: [] };
  const closed = new Set(feed.calendar.closedDates);
  const sample = [...anchor];
  for (let t = Date.parse(anchor.at(-1).date) + 86400000; t <= Date.parse("2032-04-01"); t += 86400000) {
    const day = new Date(t);
    const date = day.toISOString().slice(0, 10);
    if (![0, 6].includes(day.getUTCDay()) && !closed.has(date)) {
      sample.push({ date, adjustedClose: 100 * 0.998 ** (sample.length - anchor.length) });
    }
  }
  const asOf = "2032-04-02T01:00:00.000Z";
  const saved = buildTopUpForward({ protocol: feed, journal, market: sample, calendarExtension, capturedAt: asOf });
  const frozen = saved.report.horizons.find(({ months }) => months === 60);
  assert.equal(frozen.policies.review15And20.review, "candidate_for_independent_validation");
  const { studies } = buildMarketForwardReadiness({
    feed, localDip, market: sample, calendarExtension, asOf, journal: saved.journal
  });
  const primary = studies[0].horizons.find(({ months }) => months === 60);
  assert.equal(primary.status, "mature");
  const { review15And20, calendarReserve } = primary.matureOutcomes;
  assert.equal(review15And20.review, "no_adoption");
  assert.ok(review15And20.endValueDeltaPercent >= feed.gate.minEndValueEdgePercent);
  assert.ok(review15And20.endValueDeltaVsFixedPercent < 0);
  assert.equal(calendarReserve.review, "candidate_for_independent_validation");
  const atPrimaryMark = sample.filter(({ date }) => date <= primary.asOfMark);
  const marked = buildTopUpForward({ protocol: feed, journal, market: atPrimaryMark, calendarExtension, capturedAt: asOf }).journal;
  const { settledReview } = buildMarketForwardReadiness({
    feed, localDip, market: atPrimaryMark, calendarExtension, asOf, journal: marked
  });
  assert.equal(settledReview.settledLots, 60);
  assert.equal(settledReview.latestSettlementDate, primary.asOfMark);
  assert.ok(Math.abs(settledReview.outcomes.signalVsArrivalPercent - review15And20.endValueDeltaPercent) < 1e-10);
  assert.ok(Math.abs(settledReview.outcomes.signalVsFixedPercent - review15And20.endValueDeltaVsFixedPercent) < 1e-10);
});

test("Shanghai date and cutoff distinguish today's action from a recorded or missing past session", () => {
  const examine = (asOf, evidence = archive([])) => qdiiReadiness({ protocol, archive: evidence, asOf, market, checked });
  assert.equal(examine("2026-11-30T15:59:00.000Z").todayAction, "awaiting_start");
  const beforeUsClose = examine("2026-11-30T16:00:00.000Z");
  assert.equal(beforeUsClose.todayAction, "awaiting_prior_us_close");
  assert.deepEqual(beforeUsClose.priorClose, { status: "awaiting_prior_us_close", expectedDate: "2026-11-30" });
  assert.equal(examine("2026-12-01T06:59:00.000Z").todayAction, "check_channel_cutoff_and_capture");
  assert.equal(examine("2026-12-01T07:00:00.000Z").todayAction, "pre_cutoff_evidence_window_elapsed");
  assert.equal(examine("2026-12-01T07:01:00.000Z", archive([open()])).todayAction, "availability_recorded");
  assert.equal(examine("2026-12-05T01:00:00.000Z").todayAction, "weekend");
  const pending = examine("2026-12-03T04:00:00.000Z", archive([open()]));
  assert.deepEqual(pending.firstMissingForValuation, { date: "2026-12-01", reason: "awaiting_published_nav" });
  assert.equal(pending.firstPastAvailabilityGap, "2026-12-02");
  assert.deepEqual(pending.pendingPublishedNav, ["2026-12-01"]);
  assert.equal(pending.validationDealingDays, 0);
});

test("only source-archived closures count; a missing sidecar blocks a verified daily status", () => {
  const closed = makeReceipt({ protocol, receipts: [], recordedAt: "2026-11-27T12:00:00.000Z",
    entry: { kind: "closed", shareCode: "021000", date: "2026-12-01" } });
  const input = { protocol, asOf: "2026-12-01T05:00:00.000Z", market, checked };
  assert.equal(qdiiReadiness({ ...input, archive: archive([closed]) }).todayAction, "verified_closed");
  assert.equal(qdiiReadiness({ ...input, archive: archive([], { kind: "closed", date: "2026-12-01" }) }).todayAction,
    "archive_prefix_unverified");
});
