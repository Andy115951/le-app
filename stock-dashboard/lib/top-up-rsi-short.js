const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals, fundingDates } = require("./top-up-short-wait");
const { fillTrace } = require("./top-up-burst-study");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");

const PERIOD = 14, LOW = 30, HIGH = 70;
const CAP = 20000, MINIMUM = 100, EPS = 1e-8;
const PAYDAYS = [1, 7, 14, 21, 28];
const POLICIES = ["fixedOne", "priorDrop", "lowRsi", "highRsi"];
const ERAS = [
  ["before2015", "1990-01-01", "2015-01-01"],
  ["2015to2020", "2015-01-01", "2021-01-01"],
  ["since2021", "2021-01-01", null]
];
const mean = (numbers) => numbers.length ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length : null;
const relative = (value, earliest) => (value / earliest - 1) * 100;

function wilderRsi(market) {
  let gains = 0, losses = 0;
  return market.map(({ adjustedClose }, i) => {
    if (!Number.isFinite(adjustedClose) || adjustedClose <= 0) throw new Error("Require positive Nasdaq closes for RSI");
    if (i === 0) return null;
    const delta = adjustedClose - market[i - 1].adjustedClose;
    const gain = Math.max(delta, 0), loss = Math.max(-delta, 0);
    gains = i <= PERIOD ? gains + gain : gains * (PERIOD - 1) / PERIOD + gain;
    losses = i <= PERIOD ? losses + loss : losses * (PERIOD - 1) / PERIOD + loss;
    if (i < PERIOD) return null;
    // Maintain both smoothed averages scaled by the same period; their ratio is unchanged.
    return gains + losses === 0 ? 50 : 100 * gains / (gains + losses);
  });
}

function attachKnownRsi(rows, market) {
  const levels = wilderRsi(market);
  const close = new Map(market.map(({ date }, i) => [date, levels[i]]));
  return attachShortWaitSignals(rows, market).map((row) => {
    const rsi = close.get(row.priorCloseDate);
    if (!Number.isFinite(rsi)) throw new Error("RSI needs a warmed-up close before funding");
    return { ...row, rsi };
  });
}

const wait = (policy, { rsi, bucket }) => Number(policy === "fixedOne" || (policy === "priorDrop" && bucket === "drop") ||
  (policy === "lowRsi" && rsi <= LOW + EPS) || (policy === "highRsi" && rsi >= HIGH - EPS));

function summarizeRsiLots(lots) {
  const matched = lots.filter(({ fixedEdgePercent }) => fixedEdgePercent !== null);
  return { lots: lots.length, matchedLots: matched.length, policies: Object.fromEntries(POLICIES.map((policy) => {
    const value = (lot) => wait(policy, lot) ? lot.fixedEdgePercent : 0;
    const active = matched.filter((lot) => wait(policy, lot));
    const total = active.reduce((sum, row) => sum + value(row), 0);
    const omissions = active.map((row) => (total - value(row)) / matched.length);
    return [policy, { triggerDates: active.map(({ date }) => date),
      meanEdgeVsEarliestPercent: mean(matched.map(value)),
      meanEdgeVsFixedPoints: mean(matched.map((lot) => value(lot) - lot.fixedEdgePercent)),
      meanTriggeredEdgePercent: mean(active.map(value)),
      omitOneTriggerRangePercent: omissions.length ? [Math.min(...omissions), Math.max(...omissions)] : null }];
  })) };
}

function replayRsiQueue(rows, lots, protocol) {
  const principal = lots.length * protocol.budgetCents;
  const funded = new Set(lots.map(({ index }) => index));
  const plan = rows.slice(lots[0].index, lots.at(-1).end + 1)
    .map((row, i) => ({ ...row, i, headroom: row.netCapacityCents, deposit: funded.has(row.index) }));
  const trace = (policy) => fillTrace(plan, protocol.budgetCents, protocol, lots.map((lot) => wait(policy, lot)));
  const earliest = trace("earliest");
  const arms = Object.fromEntries(POLICIES.map((policy) => [policy, trace(policy)]));
  const matched = earliest.invested === principal && Object.values(arms).every(({ invested }) => invested === principal);
  return { firstFunding: plan[0].date, terminalMark: plan.at(-1).date, principal, matched,
    policies: Object.fromEntries(Object.entries(arms).map(([policy, candidate]) =>
      [policy, { changedFillDays: candidate.amounts.filter((n, i) => n !== earliest.amounts[i]).length,
        edgeVsEarliestPercent: matched ? relative(candidate.markedFundCents, earliest.markedFundCents) : null,
        edgeVsFixedPercent: matched ? relative(candidate.markedFundCents, arms.fixedOne.markedFundCents) : null }])) };
}

function buildRsiShortStudy({ market, nav, protocol, from, through }) {
  if (protocol?.waitSessions !== 22 || protocol.reservePercent !== 50) throw new Error("Use the fixed half-lot and day-22 mark");
  const { rows } = prepareSouthernDealing({ from, through, market, protocol,
    nav: nav ?? market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })) });
  const daily = reserveModeledDca(attachKnownRsi(rows, market), protocol.ordinaryCents, CAP, MINIMUM);
  const entries = Object.fromEntries(PAYDAYS.map((payday) => {
    const lots = fundingDates(daily, payday).flatMap((row) => {
      const { index } = row;
      const end = index + protocol.waitSessions;
      if (!daily[end]) return [];
      const days = daily.slice(index, end + 1);
      const funded = replaySingleRelease(days, 0, protocol), waitOne = replaySingleRelease(days, 1, protocol);
      return [{ date: row.date, priorCloseDate: row.priorCloseDate, rsi: row.rsi, bucket: row.bucket,
        mark: daily[end].date, index, end, fixedEdgePercent: funded.investedCents === protocol.budgetCents &&
          waitOne.investedCents === protocol.budgetCents ? relative(waitOne.valueCents, funded.valueCents) : null }];
    });
    const eras = Object.fromEntries(ERAS.map(([key, a, b]) => {
      const period = lots.filter(({ date, mark }) => date >= a && (!b || mark < b));
      const groups = [];
      for (let year = Number(a.slice(0, 4)); `${year + 3}-01-01` <= (b && b < through ? b : through); year += 3) {
        const start = `${year}-01-01`, stop = `${year + 3}-01-01`;
        if (start < from) continue;
        const group = period.filter(({ date, mark }) => date >= start && mark < stop);
        if (group.length) groups.push({ start, ...replayRsiQueue(daily, group, protocol) });
      }
      const matched = groups.filter(({ matched }) => matched);
      const blockMeans = Object.fromEntries(POLICIES.map((policy) => [policy, {
        meanEdgeVsEarliestPercent: mean(matched.map(({ policies }) => policies[policy].edgeVsEarliestPercent)),
        meanEdgeVsFixedPercent: mean(matched.map(({ policies }) => policies[policy].edgeVsFixedPercent))
      }]));
      return [key, { ...summarizeRsiLots(period), matchedThreeYearBlocks: matched.length, blockMeans, groups }];
    }));
    return [payday, { ...summarizeRsiLots(lots), eras, lots }];
  }));
  return { scope: "retrospective_fixed_rsi_rule_not_adoption_or_forecast", basis: nav ? "southern_i_rmb_nav" : "ndx_close_proxy",
    from, through, rsiSessions: PERIOD, rsiLow: LOW, rsiHigh: HIGH, markAfterSessions: protocol.waitSessions,
    grossCapCents: CAP, minOrderCents: MINIMUM, paydays: entries };
}

module.exports = { buildRsiShortStudy, wilderRsi, attachKnownRsi, replayRsiQueue, summarizeRsiLots, rsiWait: wait };
