const { readFileSync } = require("node:fs");
const { parseFredNdxCsv, digest } = require("../lib/top-up-forward");
const { firstReviewSignals } = require("../lib/top-up-trend-study");
const { scanLocalReviews } = require("../lib/top-up-local-reset-review");
const { selectLocalOnlyRounds } = require("../lib/top-up-review-local-transfer");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { ANCHOR, extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { continuousReplayRows, configureCapacity } = require("../lib/qdii-southern-terms-replay");
const { prepareSouthernDealing } = require("../lib/qdii-southern-minimum-study");
const { attachShortWaitSignals } = require("../lib/top-up-short-wait");
const { hypotheticalHeadroom } = require("../lib/top-up-capacity-training-labels");
const { stageCases, MENU } = require("../lib/top-up-review-stage-fit");
const { scanCentReleaseProfiles } = require("../lib/top-up-cent-release-scan");
const { auditStageQueueEnvelope } = require("../lib/top-up-stage-queue-envelope");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));
const CUT = "2015-01-01";
const baseline = [{ ...MENU[0], id: "fixed:0:0:0:0" }];

try {
  const [a, b, c, ...args] = process.argv.slice(2);
  const files = [a, b, c];
  const envelope = args.length === 1 && args[0] === "--stage-envelope";
  if (files.some((file) => !file) || (args.length && !envelope)) {
    throw new Error("Usage: study:top-up-cent-release -- NASDAQ100.csv CATHAY_NAV_INPUT.json SOUTHERN_RAW_NAV.json [--stage-envelope]");
  }
  const bytes = files.map((file) => readFileSync(file, "utf8"));
  const [ndx, cathayRaw, southernRaw] = bytes;
  const through = ANCHOR.date;
  const market = parseFredNdxCsv(ndx).filter(({ date }) => date <= through && date !== "2019-04-19");
  const early = market.filter(({ date }) => date < CUT);
  const { series: cathayNav } = prepareQdiiNavBasis(JSON.parse(cathayRaw));
  const raw = extractSouthernNav(JSON.parse(southernRaw)).filter(({ date }) => date <= through);
  if (raw.at(-1)?.date !== through || raw.at(-1)?.unitNav !== ANCHOR.unitNav ||
      raw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Verify official Southern I NAV and distributions before replay");
  }
  const southern = continuousReplayRows(terms, protocol, market, raw.map(({ date, unitNav }) => ({ date, nav: unitNav }))).rows;
  const modeledCap = (rows, known) => attachShortWaitSignals(hypotheticalHeadroom(rows.map((row) =>
    ({ ...row, minOrderCents: 100 })), protocol), known);
  const dated = {
    earlier: modeledCap(early.filter(({ date }) => date >= "1990-01-01").map(({ date, adjustedClose: nav }) => ({ date, nav })), early),
    cathay: modeledCap(prepareSouthernDealing({ market, nav: cathayNav, from: CUT, through, protocol }).rows, market),
    southern: configureCapacity(southern, protocol, "announced"),
    southern200: configureCapacity(southern, protocol, "constant200")
  };
  const historical = firstReviewSignals(market, "history");
  const target = [4000, 80000].map((lot) => {
    const cases = (rows, known, from, signals) => stageCases(rows, known, protocol, lot, from, false, baseline,
      false, null, false, signals.filter(({ date }) => date >= from));
    const fullEarly = cases(dated.earlier, early, dated.earlier[0].date, historical.filter(({ date }) => date < CUT));
    const local = cases(dated.earlier, early, dated.earlier[0].date, scanLocalReviews(early));
    const { matched } = selectLocalOnlyRounds(fullEarly, local, early.at(-1).date);
    const panels = Object.fromEntries(Object.entries(dated).map(([name, rows]) => [name, { rows,
      cases: name === "earlier" ? [...fullEarly, ...matched] : cases(rows, market, rows[0].date, historical) }]));
    return envelope ? { lotCents: lot, stageEnvelope: auditStageQueueEnvelope({ panels, lot, protocol }) }
      : scanCentReleaseProfiles({ panels, lot, protocol });
  });
  console.log(JSON.stringify({ scope: envelope ? "stage_specific_queue_bounds_not_actual_orders_or_forecast" :
    "bounded_integer_two_tranche_queue_scan_not_actual_orders_or_forecast",
    through, inputSha256: bytes.map(digest), studies: target }, null, 2));
} catch (error) {
  console.error("Cent release scan failed:", error.message);
  process.exitCode = 1;
}
