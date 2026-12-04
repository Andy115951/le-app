const { isDate } = require("./drawdown-vxn-study");
const { scanDrawdown } = require("./top-up-trend-study");
const { fillTrace } = require("./top-up-burst-study");
const { configureCapacity } = require("./qdii-southern-terms-replay");

const WAIT = 22, BUFFER = 5, EPS = 1e-8;
const policies = { earliest: null, fixed22: null, wait15: 15, wait20: 20 };
const mean = (xs) => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : null;

function tailSchedule(prior, alert, first, level) {
  for (let i = first; i < first + WAIT; i++) {
    const observed = prior[i];
    if (observed.episode !== alert.date) return { lag: i - first, reason: "recovered" };
    if ((alert.hits[level] ?? Infinity) <= observed.index) return { lag: i - first, reason: "depth" };
  }
  return { lag: WAIT, reason: "deadline" };
}

function priceWindow(plan, marks, size, protocol, schedules) {
  const traces = Object.fromEntries(Object.entries(schedules).map(([key, { lag }]) =>
    [key, fillTrace(plan, size, protocol, [lag])]));
  const reference = traces.earliest;
  const matched = Object.values(traces).every(({ invested }) => invested === size);
  function lowestPercent({ amounts, markedFundCents, invested }) {
    const byDate = new Map(plan.map(({ date }, i) => [date, amounts[i]]));
    let cash = size, units = 0, low = size, value = size;
    for (const { date, nav } of marks) {
      const amount = byDate.get(date) ?? 0;
      cash -= amount;
      units += amount / (1 + protocol.purchaseFeeBps / 10000) / nav;
      value = cash + units * nav;
      low = Math.min(low, value);
    }
    if (cash !== size - invested || Math.abs(value - cash - markedFundCents) > EPS * size) {
      throw new Error("Fund risk path did not reconcile to the filled principal and terminal value");
    }
    return 100 * (low / size - 1);
  }
  const low = lowestPercent(reference);
  return { matched, policies: Object.fromEntries(Object.entries(traces).map(([key, trace]) => [key, {
    ...schedules[key], releaseDate: plan[schedules[key].lag].date,
    investedCents: trace.invested, lastFill: plan[trace.amounts.findLastIndex((n) => n > 0)]?.date ?? null,
    fillDaysChanged: trace.amounts.filter((amount, i) => amount !== reference.amounts[i]).length,
    relativeEndValuePercent: matched ? 100 * (trace.markedFundCents / reference.markedFundCents - 1) : null,
    lowFromPrincipalImprovementPoints: matched ? lowestPercent(trace) - low : null
  }])) };
}

function summarize(windows, capacityBasis = "announced") {
  const common = windows.filter(({ outcomes }) => Object.values(outcomes).every(({ matched }) => matched));
  const panel = (mode, list) => Object.fromEntries(Object.keys(policies).map((key) => {
    const values = list.map(({ outcomes }) => outcomes[mode].policies[key]);
    const edges = values.map(({ relativeEndValuePercent }) => relativeEndValuePercent);
    return [key, { depthFills: values.filter(({ reason }) => reason === "depth").length,
      changedFills: values.filter(({ fillDaysChanged }) => fillDaysChanged > 0).length,
      beatsEarliest: edges.filter((n) => n > EPS).length,
      relativeEndValuePercent: mean(edges),
      worstLeaveOneRoundOutPercent: edges.length > 1 ? mean(edges.toSorted((a, b) => a - b).slice(0, -1)) : null,
      lowFromPrincipalImprovementPoints: mean(values.map(({ lowFromPrincipalImprovementPoints }) => lowFromPrincipalImprovementPoints)) }];
  }));
  const unmatchedKey = capacityBasis === "announced" ? "unmatchedAnnounced" : "unmatchedHypothetical";
  return { windows: windows.length, pairedAcrossCapacity: common.length,
    [unmatchedKey]: windows.filter(({ outcomes }) => !outcomes[capacityBasis].matched).length,
    unmatchedUncapped: windows.filter(({ outcomes }) => !outcomes.uncapped.matched).length,
    [capacityBasis]: panel(capacityBasis, common), uncapped: panel("uncapped", common) };
}

function studyQdiiAlertSplit({ rows, market, nav, protocol, from, lotSizes = [4000, 80000], capacityBasis = "announced" }) {
  const ordered = (series, field) => series?.length && series.every((row, i) =>
    isDate(row.date) && Number.isFinite(row[field]) && row[field] > 0 && (!i || row.date > series[i - 1].date));
  if (!isDate(from) || !ordered(market, "adjustedClose") || !ordered(rows, "nav") || !ordered(nav, "nav") ||
      rows[0].date < from || !["announced", "hypothetical"].includes(capacityBasis) ||
      protocol.waitSessions !== WAIT || protocol.reservePercent !== 50 ||
      !Number.isSafeInteger(protocol.ordinaryCents) || protocol.ordinaryCents < 0 ||
      !Number.isFinite(protocol.purchaseFeeBps) || protocol.purchaseFeeBps < 0 || !lotSizes.length ||
      new Set(lotSizes).size !== lotSizes.length || lotSizes.some((n) => !Number.isSafeInteger(n) || n < 2)) {
    throw new Error("Use checked market and fund histories with the 22-day half-lot protocol");
  }
  const snapshots = scanDrawdown(market, "history");
  const indexByDate = new Map(snapshots.map((row) => [row.date, row]));
  const navByDate = new Map(nav.map((row) => [row.date, row.nav]));
  const prior = rows.map((row, i) => {
    const seen = indexByDate.get(row.priorCloseDate);
    if (!seen || seen.date >= row.date || (i && seen.date < rows[i - 1].priorCloseDate) ||
        navByDate.get(row.date) !== row.nav || !Number.isSafeInteger(row.grossCents) || row.grossCents < 0 ||
        !Number.isSafeInteger(row.minOrderCents) || row.minOrderCents <= 0) {
      throw new Error("Require the checked prior close, NAV, capacity and order minimum for every modeled opening");
    }
    return seen;
  });
  const alerts = new Map();
  for (const snap of snapshots) {
    if (snap.date >= from && snap.hits.includes(10)) alerts.set(snap.date, { date: snap.date, index: snap.index, hits: {} });
    const round = alerts.get(snap.episode);
    if (round) for (const level of snap.hits) round.hits[level] = snap.index;
  }
  const pending = [];
  const windows = [...alerts.values()].flatMap((alert) => {
    const first = prior.findIndex(({ index }) => index >= alert.index);
    const mark = first + WAIT + BUFFER;
    if (first < 0 || !rows[mark]) {
      pending.push({ alert: alert.date, firstFillEligible: rows[first]?.date ?? null });
      return [];
    }
    const schedule = Object.fromEntries(Object.entries(policies).map(([key, level]) => [key,
      key === "earliest" ? { lag: 0, reason: "arrival" } : level === null ? { lag: WAIT, reason: "deadline" }
        : tailSchedule(prior, alert, first, level)]));
    return [{ alert: alert.date, first, mark, schedule }];
  });
  const modes = { [capacityBasis]: configureCapacity(rows, protocol, "announced"),
    uncapped: configureCapacity(rows, protocol, "uncapped") };
  const lots = Object.fromEntries(lotSizes.map((size) => {
    const events = windows.map(({ alert, first, mark, schedule }) => {
      const firstDate = rows[first].date, markDate = rows[mark].date;
      const marks = nav.filter(({ date }) => firstDate <= date && date <= markDate);
      const outcomes = Object.fromEntries(Object.entries(modes).map(([mode, list]) => [
        mode, priceWindow(list.slice(first, mark + 1).map((row, i) => ({ ...row, i, deposit: i === 0 })),
          marks, size, protocol, schedule)
      ]));
      return { alert, firstFillEligible: firstDate, mark: markDate, outcomes };
    });
    return [size, { ...summarize(events, capacityBasis), events }];
  }));
  return { scope: "retrospective_rmb_fund_nav_equal_funded_isolated_alert_lots_no_orders",
    from, through: rows.at(-1).date, pending, waitDealingDays: WAIT, extraSettlementDays: BUFFER, lots };
}

module.exports = { studyQdiiAlertSplit, summarizeAlertSplit: summarize };
