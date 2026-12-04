const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { extractSouthernNav } = require("../lib/qdii-southern-nav-check");
const { continuousReplayRows, configureCapacity } = require("../lib/qdii-southern-terms-replay");
const { prepareSouthernDealing, reserveModeledDca } = require("../lib/qdii-southern-minimum-study");
const { auditFomcFillBlock } = require("../lib/nq-fomc-fill-audit");

const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const calendar = require("../research-protocols/fomc-announced-schedule-2015-2026.json");
const periods = [2024, 2025, 2026].map((y) => require(`../research-protocols/southern-i-announced-terms-${y}.json`));
const read = (file) => readFileSync(file, "utf8");

try {
  const [marketFile, guangfaFile, southernFile, ...extra] = process.argv.slice(2);
  if (!southernFile || extra.length) throw new Error("Usage: study-nq-fomc-fill-audit.js NDX.csv GUANGFA_NAV.json SOUTHERN_RAW.json");
  const market = parseFredNdxCsv(read(marketFile)).filter(({ date }) => date !== "2019-04-19");
  const guangfa = prepareQdiiNavBasis(JSON.parse(read(guangfaFile))).series;
  const raw = extractSouthernNav(JSON.parse(read(southernFile)));
  const end = periods.at(-1).through;
  if (raw.some(({ date, unitNav, cumulativeNav }) => date <= end && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Reconcile Southern distributions before comparing event waits");
  }
  const model = continuousReplayRows(periods, protocol, market, raw.map(({ date, unitNav: nav }) => ({ date, nav })));
  const audit = (rows, from, through) => auditFomcFillBlock({ rows, from, through, calendar, protocol });
  const older = [["2015-01-01", "2018-12-31"], ["2019-01-01", "2023-12-31"]].map(([from, through]) => {
    const { rows } = prepareSouthernDealing({ market, nav: guangfa, from, through, protocol });
    return audit(reserveModeledDca(rows, protocol.ordinaryCents, 20000, 100)
      .map((row) => ({ ...row, grossCents: 20000, headroom: row.netCapacityCents })), from, through);
  });
  console.log(JSON.stringify({ scope: "original_calendar_only_historical_fill_audit_not_event_outcomes_or_orders",
    premiumBps: 10, guangfaModeled200: older,
    southernAnnounced: audit(configureCapacity(model.rows, protocol, "announced"), "2024-05-01", end) }, null, 2));
} catch (error) {
  console.error("FOMC fill audit failed:", error.message);
  process.exitCode = 1;
}
