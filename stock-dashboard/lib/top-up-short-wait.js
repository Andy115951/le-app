const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { simulateExtraAllocation } = require("./extra-allocation-study");

const CAP = 20000;
const MINIMUM = 100;
const TRIGGER = 2;
const PAYDAYS = [1, 7, 14, 21, 28];
const POLICIES = ["fixed1", "fixed2", "afterDrop", "afterRise"];
const EPS = 1e-8;
const edge = (now, baseline) => (now / baseline - 1) * 100;
const mean = (xs) => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length + 0 : null;

function attachShortWaitSignals(rows, market) {
  let index = -1;
  return rows.map((row) => {
    while (market[index + 1]?.date < row.date) index++;
    const recent = market[index], older = market[index - 1];
    if (!older) throw new Error("Short-wait signals require two earlier Nasdaq closes");
    const previousReturnPercent = edge(recent.adjustedClose, older.adjustedClose);
    const bucket = previousReturnPercent <= -TRIGGER + EPS ? "drop" :
      previousReturnPercent >= TRIGGER - EPS ? "rise" : "neither";
    return { ...row, priorCloseDate: recent.date, previousReturnPercent, bucket };
  });
}

function fundingDates(rows, payday) {
  const dates = [];
  let index = 0;
  for (const { date } of rows.filter(({ deposit }) => deposit)) {
    const scheduledDate = `${date.slice(0, 7)}-${String(payday).padStart(2, "0")}`;
    while (rows[index] && rows[index].date < scheduledDate) index++;
    if (!rows[index]) break;
    if (dates.at(-1)?.index === index) throw new Error("Two scheduled deposits cannot map to the same modeled dealing day");
    dates.push({ ...rows[index], scheduledDate });
  }
  return dates;
}

function delay(policy, { bucket }) {
  switch (policy) {
    case "fixed1": return 1;
    case "fixed2": return 2;
    case "afterDrop": return bucket === "drop" ? 1 : 0;
    case "afterRise": return bucket === "rise" ? 1 : 0;
    default: throw new Error("Unknown short-wait policy");
  }
}

function summarize(rows) {
  const scores = rows.filter(({ comparable }) => comparable);
  const indices = new Set(scores.map(({ from }) => from.slice(0, 4)));
  const groups = Object.fromEntries(["drop", "rise", "neither"].map((bucket) => {
    const sample = scores.filter((row) => row.bucket === bucket);
    return [bucket, { lots: sample.length, years: new Set(sample.map(({ from }) => from.slice(0, 4))).size,
      meanOneDayEdgePercent: mean(sample.map(({ differences }) => differences.fixed1)) }];
  }));
  return { lots: rows.length, comparableLots: scores.length, groups,
    policies: Object.fromEntries(POLICIES.map((policy) => {
      const active = scores.filter((row) => delay(policy, row) > 0);
      const leaveOneYearOut = [...indices].map((year) =>
        mean(scores.filter(({ from }) => !from.startsWith(year)).map(({ differences }) => differences[policy])))
        .filter((x) => x !== null);
      return [policy, { changedLots: active.length, meanEdgePercent: mean(scores.map(({ differences }) => differences[policy])),
        meanWhenChangedPercent: mean(active.map(({ differences }) => differences[policy])),
        leaveOneYearOutRangePercent: leaveOneYearOut.length ? [Math.min(...leaveOneYearOut), Math.max(...leaveOneYearOut)] : null }];
    })) };
}

function replayBlock(rows, sample, protocol) {
  const first = sample[0].index, last = sample.at(-1).end;
  const byIndex = new Map(sample.map((lot) => [lot.index, lot]));
  const priced = rows.slice(first, last + 1).map((day, i) => ({ ...day, i, navIndex: i,
    headroom: day.netCapacityCents, deposit: byIndex.has(day.index) }));
  const nav = { rows: priced, endIndex: priced.length - 1 };
  const run = (policy, delayPlan) => simulateExtraAllocation(policy, priced, nav, { ...protocol, delayPlan,
    minOrderCents: MINIMUM, cashAnnualYieldPercent: 0 });
  const reference = run("arrival");
  const challengers = POLICIES.map((policy) => [policy, run("calendarReserve", sample.map((row) => delay(policy, row)))]);
  if ([reference, ...challengers.map(([, outcome]) => outcome)].some((row) =>
    row.status !== "scored" || row.contributions !== sample.length * protocol.budgetCents)) {
    throw new Error("Short-wait replay must preserve each original funded lot");
  }
  const comparable = reference.investedCents > 0 && challengers.every(([, row]) => row.investedCents === reference.investedCents);
  return { from: sample[0].from, mark: rows[last].date, lots: sample.length, comparable,
    differences: comparable ? Object.fromEntries(challengers.map(([key, row]) =>
      [key, edge(row.endingValueCents, reference.endingValueCents)])) : null };
}

function threeYearBlocks(rows, lots, protocol, from, through) {
  const start = Number(from.slice(0, 4)) + (from.slice(5) === "01-01" ? 0 : 1);
  const blocks = [];
  for (let year = start; `${year + 3}-01-01` <= through; year += 3) {
    const sample = lots.filter((lot) => lot.from >= `${year}-01-01` && lot.mark < `${year + 3}-01-01`);
    if (sample.length >= 34) blocks.push(replayBlock(rows, sample, protocol));
  }
  const matched = blocks.filter(({ comparable }) => comparable);
  return { scoredBlocks: matched.length, excludedUnmatchedBlocks: blocks.length - matched.length,
    meanRelativeValuePercent: Object.fromEntries(POLICIES.map((policy) =>
      [policy, mean(matched.map(({ differences }) => differences[policy]))])), blocks };
}

function buildShortWaitStudy(options) {
  const { from, through, market, nav, protocol } = options;
  if (protocol?.waitSessions !== 22 || protocol.reservePercent !== 50) {
    throw new Error("Use the shared 50 percent lot and the same day-22 valuation");
  }
  const { rows } = prepareSouthernDealing({ ...options, nav: nav ?? market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })) });
  const daily = reserveModeledDca(attachShortWaitSignals(rows, market), protocol.ordinaryCents, CAP, MINIMUM);
  const paydays = Object.fromEntries(PAYDAYS.map((payday) => {
    const lots = fundingDates(daily, payday).flatMap(({ index, date, scheduledDate, bucket, priorCloseDate, previousReturnPercent }) => {
      const end = index + protocol.waitSessions;
      if (!daily[end]) return [];
      const days = daily.slice(index, end + 1);
      const earliest = replaySingleRelease(days, 0, protocol);
      const arms = POLICIES.map((policy) => [policy, replaySingleRelease(days, delay(policy, { bucket }), protocol)]);
      const comparable = earliest.investedCents > 0 && arms.every(([, row]) => row.investedCents === earliest.investedCents);
      return [{ from: date, scheduledDate, mark: daily[end].date, index, end, bucket, priorCloseDate, previousReturnPercent, comparable,
        reference: { investedCents: earliest.investedCents, valueCents: earliest.valueCents },
        differences: comparable ? Object.fromEntries(arms.map(([key, row]) => [key, edge(row.valueCents, earliest.valueCents)])) : null }];
    });
    const cohorts = [["before2015", from, "2015-01-01"], ["2015on", "2015-01-01", null]];
    return [payday, { all: summarize(lots), cohorts: Object.fromEntries(cohorts.map(([key, start, end]) =>
      [key, summarize(lots.filter((lot) => lot.from >= start && (!end || lot.mark < end)))])),
    cumulative: threeYearBlocks(daily, lots, protocol, from, through), lots }];
  }));
  return { version: "top-up-short-wait-v1", scope: "retrospective_not_an_order_or_forecast",
    basis: nav ? "southern_i_rmb_nav" : "ndx_close_proxy", from, through, thresholdPercent: TRIGGER,
    maxWaitSessions: 2, markAfterSessions: protocol.waitSessions, ordinaryCents: protocol.ordinaryCents,
    extraCents: protocol.budgetCents, dailyCapCents: CAP, minOrderCents: MINIMUM, paydays };
}

module.exports = { buildShortWaitStudy, attachShortWaitSignals, fundingDates, shortWaitDelay: delay };
