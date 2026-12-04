const { makeAnnouncedSessions } = require("./qdii-southern-terms-replay");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { fundingDates } = require("./top-up-short-wait");

const MINIMUM = 100;
const CUTOFF = "13:30:00+08:00";
const MARK = 27;
const PAYDAYS = [1, 14, 28];
const RULES = ["fixed", "latestNdx", "sameAgeNdx", "publishedNav"];
const mean = (xs) => xs.length ? xs.reduce((sum, n) => sum + n, 0) / xs.length : null;

function snapshotLookup(rows, receipts) {
  if (receipts === undefined) return new Map();
  if (!Array.isArray(receipts)) throw new Error("NAV receipts must be an array");
  const byDate = new Map(rows.map((row) => [row.date, row]));
  const known = new Map();
  for (const { date, nav, seenAt } of receipts) {
    const row = byDate.get(date);
    const time = Date.parse(seenAt);
    if (!row || known.has(date) || !Number.isFinite(nav) || Math.abs(row.nav - nav) > 1e-8 ||
        !Number.isFinite(time) || new Date(time).toISOString() !== seenAt ||
        time < Date.parse(date + "T00:00:00+08:00") + 86400000) {
      throw new Error("Need a unique modeled date, matching NAV and receipt no earlier than the following Shanghai day");
    }
    known.set(date, time);
  }
  return known;
}

function observableNav(rows, lag, receipts) {
  if (lag !== null && ![2, 3].includes(lag)) throw new Error("Use two or three modeled sessions, or timestamped receipts");
  return rows.map(({ date }, i) => {
    if (lag !== null) return rows[i - lag] ?? null;
    const cutoff = Date.parse(date + "T" + CUTOFF);
    // Never use the valuation day's NAV before the corresponding decision. Avoid stale evidence.
    return rows.slice(Math.max(0, i - 5), i).findLast((prior) => receipts.get(prior.date) <= cutoff) ?? null;
  });
}

function releaseAfterDip(prices) {
  if (!prices.length || prices.some((price) => !Number.isFinite(price) || price <= 0)) {
    throw new Error("Each signal needs positive dated prices through the decision window");
  }
  const first = prices[0];
  const crossed = prices.findIndex((price, i) => i > 0 && price <= first * 0.97 + first * 1e-12);
  return crossed < 0 ? prices.length : crossed;
}

function summarize(lots) {
  const valid = lots.filter(({ edges }) => edges);
  return { targeted: lots.length, scored: valid.length,
    missingEvidence: lots.filter(({ excluded }) => excluded === "availability").length,
    unequalDeployment: lots.filter(({ excluded }) => excluded === "deployment").length,
    scores: Object.fromEntries(RULES.map((key) => [key, {
      meanEdgeVsEarliestPercent: mean(valid.map(({ edges }) => edges[key])),
      meanReleasedAfterDealingDays: mean(valid.map(({ lags }) => lags[key])),
      earlierThanDeadline: valid.filter(({ lags }) => lags[key] < 22).length
    }])),
    meanNavMinusSameAgeNdxPoints: mean(valid.map(({ edges }) => edges.publishedNav - edges.sameAgeNdx)),
    meanNavMinusLatestNdxPoints: mean(valid.map(({ edges }) => edges.publishedNav - edges.latestNdx)),
    navChangesReleaseVsSameAgeNdx: valid.filter(({ lags }) => lags.publishedNav !== lags.sameAgeNdx).length
  };
}

function buildSouthernNavSignalStudy({ terms, protocol, market, nav, receipts }) {
  if (protocol?.shareCode !== terms.shareCode || protocol.reservePercent !== 50 || protocol.waitSessions !== 22) {
    throw new Error("Use the Southern I half-lot and day-22 release deadline");
  }
  let ordinaryQueue = 0;
  const rows = makeAnnouncedSessions({ terms, market, nav }).map((row) => {
    if (row.deposit) ordinaryQueue += protocol.ordinaryCents;
    const order = Math.min(ordinaryQueue, row.grossCents);
    const filled = order >= MINIMUM ? order : 0;
    ordinaryQueue -= filled;
    return { ...row, minOrderCents: MINIMUM, netCapacityCents: row.grossCents - filled };
  });
  const snapshot = snapshotLookup(rows, receipts);
  const ndxByDate = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const evaluate = (mode, lag) => {
    const visible = observableNav(rows, lag, snapshot);
    return { mode, paydays: Object.fromEntries(PAYDAYS.map((payday) => {
      const lots = fundingDates(rows, payday).flatMap(({ date, index }) => {
        const mark = rows[index + MARK]?.date;
        if (!mark) return [];
        // Last possible early release is day 21; day 22 cannot benefit from an early signal.
        const known = visible.slice(index, index + 22);
        if (known.some((row) => !row)) return [{ date, mark, excluded: "availability" }];
        const signalDays = rows.slice(index, index + 22);
        const lags = { fixed: 22,
          latestNdx: releaseAfterDip(signalDays.map(({ priorClose }) => priorClose)),
          sameAgeNdx: releaseAfterDip(known.map(({ date: navDate }) => ndxByDate.get(navDate))),
          publishedNav: releaseAfterDip(known.map(({ nav: price }) => price)) };
        const dealing = rows.slice(index, index + MARK + 1);
        const baseline = replaySingleRelease(dealing, 0, protocol);
        const outcomes = Object.fromEntries(RULES.map((key) => [key, replaySingleRelease(dealing, lags[key], protocol)]));
        if ([baseline, ...Object.values(outcomes)].some(({ investedCents }) => investedCents !== protocol.budgetCents)) {
          return [{ date, mark, excluded: "deployment" }];
        }
        const edges = Object.fromEntries(RULES.map((key) => [key, (outcomes[key].valueCents / baseline.valueCents - 1) * 100]));
        return [{ date, mark, lags, edges }];
      });
      return [payday, { ...summarize(lots), lots }];
    })) };
  };
  return { version: "southern-i-nav-signal-v1", scope: "local_research_not_trade", termsThrough: terms.through,
    markAfterDealingDays: MARK, releaseDeadline: protocol.waitSessions, cutoffShanghai: "13:30",
    strictReceipts: snapshot.size, controls: [evaluate("modeled_t_plus_3", 3), evaluate("modeled_t_plus_2", 2),
      evaluate("receipt_by_cutoff", null)] };
}

module.exports = { buildSouthernNavSignalStudy, observableNav, releaseAfterDip, snapshotLookup };
