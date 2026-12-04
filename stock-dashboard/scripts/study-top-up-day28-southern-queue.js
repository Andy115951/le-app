const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav, ANCHOR } = require("../lib/qdii-southern-nav-check");
const { continuousReplayRows, configureCapacity } = require("../lib/qdii-southern-terms-replay");
const { auditSouthernDay28Queue } = require("../lib/top-up-day28-southern-queue");
const { auditDay28BasisTransfer } = require("../lib/top-up-day28-basis-transfer");
const { parseReturnBasisCsv } = require("../lib/top-up-return-basis");
const { parseDexchusCsv } = require("../lib/top-up-fx-attribution");
const { auditClosingFill } = require("../lib/top-up-closing-fill");
const { auditClosingRise } = require("../lib/top-up-closing-rise-audit");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const { FUNDS, buildTransferCohort } = require("../lib/top-up-capacity-label-transfer");
const { hypotheticalHeadroom } = require("../lib/top-up-capacity-training-labels");
const { attachShortWaitSignals } = require("../lib/top-up-short-wait");
const { scanDrawdown } = require("../lib/top-up-trend-study");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));

function main() {
  const [marketPath, navPath, ...extra] = process.argv.slice(2);
  const includeFrontier = extra.length === 1 && extra[0] === "--frontier";
  const includeWaitBudget = extra.length === 1 && extra[0] === "--wait-budget";
  const includeArrivalSpread = extra.length === 1 && extra[0] === "--arrival-spread";
  const basisTransfer = extra.length === 3 && extra[0] === "--basis-transfer" && extra.slice(1).every((file) => !file.startsWith("--"));
  const closingFill = [1, 4].includes(extra.length) &&
    ["--closing-fill", "--closing-rise-audit", "--closing-access-audit", "--closing-stability-audit"].includes(extra[0]) &&
    extra.slice(1).every((value) => !value.startsWith("--"));
  const closingRise = closingFill && extra[0] !== "--closing-fill";
  const includeAccessAudit = closingRise && extra[0] === "--closing-access-audit";
  const includeStabilityAudit = closingRise && extra[0] === "--closing-stability-audit";
  if (!marketPath || !navPath || (extra.length && !includeFrontier && !includeWaitBudget && !includeArrivalSpread && !closingFill && !basisTransfer)) {
    throw new Error("Usage: study:top-up-day28-southern-queue -- NASDAQ100.csv SOUTHERN_I_NAV.json " +
      "[--frontier | --wait-budget | --arrival-spread | --basis-transfer NASDAQXNDX.csv DEXCHUS.csv | (--closing-fill | --closing-rise-audit | --closing-access-audit | --closing-stability-audit) " +
      "[CATHAY_NAV.json GUANGFA_NAV.json DACHENG_NAV.json]]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const market = parseFredNdxCsv(read(marketPath)).filter(({ date }) => date <= ANCHOR.date && date !== "2019-04-19");
  const raw = extractSouthernNav(JSON.parse(read(navPath))).filter(({ date }) => date <= ANCHOR.date);
  if (raw.at(-1)?.date !== ANCHOR.date || raw.at(-1).unitNav !== ANCHOR.unitNav ||
      raw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 0.00001)) {
    throw new Error("Reconcile the Southern I NAV endpoint and distributions before replaying");
  }
  const nav = raw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const { rows } = continuousReplayRows(terms, protocol, market, nav);
  const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  if (basisTransfer) {
    const gross = parseReturnBasisCsv(read(extra[1]), "gross"), rates = parseDexchusCsv(read(extra[2]));
    const report = auditDay28BasisTransfer({ market, rows, gross, rates, protocol });
    console.log(JSON.stringify({ ...report, sourceSha256: { market: digest(market), nav: digest(nav),
      terms: digest(terms), model: digest(protocol), gross: digest(gross), rates: digest(rates) } }, null, 2));
    return;
  }
  const episodeByClose = includeStabilityAudit ? new Map(scanDrawdown(market, "rolling252")
    .flatMap((day) => day ? [[day.date, day.episode]] : [])) : null;
  const rise = (days) => auditClosingRise({ rows: days, includeAccessAudit, episodeByClose });
  const closing = (days) => ({ ...auditClosingFill({ rows: days, protocol }), ...(closingRise ? { riseAudit: rise(days) } : {}) });
  const report = closingFill ? closing(configureCapacity(rows, protocol, "announced")) :
    auditSouthernDay28Queue({ market, rows, protocol, includeFrontier, includeWaitBudget, includeArrivalSpread });
  if (closingRise) {
    const windows = [["1987-01-01", "1999-12-31"], ["2000-01-01", "2014-12-31"]];
    if (includeStabilityAudit) windows.push(["2015-01-01", "2025-12-31"], ["1987-01-01", "2025-12-31"]);
    report.indexExtension = { basis: "index_close_proxy_and_hypothetical_cap_not_historical_fund_access",
      windows: windows.map(([from, through]) => {
        const prices = market.filter(({ date }) => date >= from && date <= through)
          .map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, minOrderCents: 100 }));
        return { from, through, ...rise(attachShortWaitSignals(hypotheticalHeadroom(prices, protocol), market)) };
      }) };
  }
  if (closingFill && extra.length === 4) {
    const proxies = extra.slice(1).map((path) => prepareAlertProxy({
      market, from: "2015-01-01", through: "2023-08-31", history: JSON.parse(read(path))
    }));
    const input = Object.fromEntries(FUNDS.map((name, i) => [name, proxies[i].rows]));
    const replay = (from, through) => {
      const { capacity } = buildTransferCohort({ ...input, protocol, from, through });
      return Object.fromEntries(FUNDS.map((name, i) => [name, {
        ...closing(attachShortWaitSignals(capacity[i], market)), navSha256: digest(proxies[i].nav)
      }]));
    };
    const earlier = replay("2020-01-01", "2023-08-31");
    const check = replay("2015-01-01", "2019-12-31");
    const selectedSmallLotChecks = ({ mark, fundingMonths, lots, riseAudit }) => {
      const scenarios = lots.find(({ lotCents }) => lotCents === 4000).scenarios;
      const pick = (day, access, rule) => scenarios.find(({ payday, offset }) => payday === day && offset === access).rules[rule];
      return { mark, fundingMonths, late14thFixed: pick("14", 1, "fixed"), onTime1stRise: pick("01", 0, "closingRise"),
        ...(closingRise ? { riseAudit } : {}) };
    };
    report.transfer = { basis: "earlier_nav_proxies_under_hypothetical_common_quota", funds: earlier,
      selectedSmallLotChecks: Object.fromEntries(Object.entries(check).map(([name, result]) => [name, selectedSmallLotChecks(result)])) };
  }
  console.log(JSON.stringify({ ...report,
    sourceSha256: { market: digest(market), nav: digest(nav), terms: digest(terms), model: digest(protocol) } }, null, 2));
}

try { main(); } catch (error) {
  console.error("Day-28 Southern I queue replay failed:", error.message);
  process.exitCode = 1;
}
