const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals, shortWaitDelay } = require("./top-up-short-wait");
const { dualReleasePlan } = require("./top-up-dual-barrier");
const { simulateExtraAllocation } = require("./extra-allocation-study");

const DAY = 86400000, MIN = 100, EPS = 1e-8;
const CAPS = [20000, 2000];
const OFFSETS = [0, 30, 60];
const POLICIES = ["fixed1", "fixed2", "afterDrop", "afterRise", "fixed22", "dip3", "dual3"];
const mean = (values) => values.length ? values.reduce((sum, x) => sum + x, 0) / values.length : null;
const quarter = (start, offset) => {
  const day = new Date(start);
  day.setUTCMonth(day.getUTCMonth() + offset * 3);
  return day.toISOString().slice(0, 10);
};

function fundedDays(rows, from, quarters, mode, offset) {
  if (mode === "monthly") return rows.filter((row) => row.date >= from && row.date < quarter(from, quarters) && row.deposit)
    .map(({ index }) => index);
  const deposits = [];
  for (let q = 0; q < quarters; q++) {
    const anchor = new Date(Date.parse(quarter(from, q)) + offset * DAY).toISOString().slice(0, 10);
    const start = rows.findIndex(({ date }) => date >= anchor);
    const count = mode === "burst" ? 3 : 1;
    if (start < 0 || !rows[start + count - 1] || rows[start + count - 1].date >= quarter(from, q + 1)) return [];
    for (let i = 0; i < count; i++) deposits.push(start + i);
  }
  return deposits;
}

function challengerLag(policy, days, protocol) {
  if (policy === "fixed22") return protocol.waitSessions;
  if (policy === "dual3") return dualReleasePlan(days, protocol.dipPercent).index;
  if (policy === "dip3") {
    const anchor = days[0].priorClose * (1 - protocol.dipPercent / 100);
    const hit = days.findIndex(({ priorClose }, i) => i > 0 && priorClose <= anchor);
    return hit < 0 ? protocol.waitSessions : hit;
  }
  return shortWaitDelay(policy, days[0]);
}

function fillTrace(plan, budgetCents, protocol, delayPlan) {
  const due = new Map();
  const tail = Math.floor(budgetCents * protocol.reservePercent / 100);
  let ready = 0, invested = 0, units = 0, next = 0;
  const amounts = plan.map(({ i, headroom, nav, deposit, minOrderCents = MIN }) => {
    ready += due.get(i) ?? 0;
    if (deposit) {
      const lag = delayPlan?.[next++] ?? 0;
      ready += budgetCents - (lag ? tail : 0);
      if (lag) due.set(i + lag, (due.get(i + lag) ?? 0) + tail);
    }
    const amount = Math.min(ready, headroom);
    if (amount < minOrderCents) return 0;
    ready -= amount;
    invested += amount;
    units += amount / (1 + protocol.purchaseFeeBps / 10000) / nav;
    return amount;
  });
  return { amounts, invested, markedFundCents: units * plan.at(-1).nav };
}

function replay({ rows, from, markIndex, count, mode, offset, protocol }) {
  const deposits = fundedDays(rows, from, count, mode, offset);
  const expectedLots = mode === "lump" ? count : count * 3;
  if (deposits.length !== expectedLots) return null;
  const first = deposits[0], dateIndices = new Set(deposits);
  const plan = rows.slice(first, markIndex + 1).map((row, i) => ({ ...row, i, navIndex: i,
    headroom: row.netCapacityCents, deposit: dateIndices.has(row.index) }));
  const nav = { rows: plan, endIndex: plan.length - 1 };
  const budgetCents = protocol.budgetCents * (mode === "lump" ? 3 : 1);
  const principal = count * 3 * protocol.budgetCents;
  const simulate = (policy, delayPlan) => {
    const result = simulateExtraAllocation(policy, plan, nav, {
      ...protocol, budgetCents, minOrderCents: MIN, cashAnnualYieldPercent: 0, trackSchedule: true, delayPlan
    });
    const trace = fillTrace(plan, budgetCents, protocol, delayPlan);
    if (result.investedCents !== trace.invested ||
        Math.abs(result.endingValueCents - trace.markedFundCents - (principal - trace.invested)) > EPS * principal) {
      throw new Error("Per-day fills must reconcile to the shared replay's terminal value");
    }
    return { ...result, trace: trace.amounts };
  };
  const earliest = simulate("arrival");
  const outcomes = Object.fromEntries(POLICIES.map((policy) => {
    const lags = deposits.map((start) => challengerLag(policy, rows.slice(start, start + protocol.waitSessions + 1), protocol));
    return [policy, simulate("calendarReserve", lags)];
  }));
  if ([earliest, ...Object.values(outcomes)].some(({ status, contributions }) => status !== "scored" || contributions !== principal)) {
    throw new Error("Each funding schedule must keep the same total principal and modeled regular-DCA priority");
  }
  const fullyInvested = [earliest, ...Object.values(outcomes)].every(({ investedCents }) => investedCents === principal);
  return { deposits: deposits.map((index) => rows[index].date), principal, fullyInvested, earliestInvestedCents: earliest.investedCents,
    policies: Object.fromEntries(POLICIES.map((key) => {
      const outcome = outcomes[key];
      return [key, { investedCents: outcome.investedCents, meanExtraCashDays: outcome.cashDealingDaysPerFundedUnit -
        earliest.cashDealingDaysPerFundedUnit,
        sameFillsAsEarliest: outcome.trace.every((amount, i) => amount === earliest.trace[i]),
        relativeValuePercent: fullyInvested ? (outcome.endingValueCents / earliest.endingValueCents - 1) * 100 : null }];
    })) };
}

function summarize(windows, key) {
  const values = windows.map(({ funding }) => funding[key]).filter(Boolean);
  const valid = values.filter(({ fullyInvested }) => fullyInvested);
  return { windows: valid.length, excluded: windows.length - valid.length,
    policies: Object.fromEntries(POLICIES.map((key) => {
      const edges = valid.map(({ policies }) => policies[key].relativeValuePercent);
      return [key, { meanEdgePercent: mean(edges), unchangedTerminalWindows: edges.filter((x) => Math.abs(x) <= EPS).length,
        identicalFillWindows: valid.filter(({ policies }) => policies[key].sameFillsAsEarliest).length,
        meanExtraCashDays: mean(valid.map(({ policies }) => policies[key].meanExtraCashDays)) }];
    })) };
}

function disjoint(windows) {
  let through = "";
  return windows.filter((window) => {
    if (window.from <= through) return false;
    through = window.mark;
    return true;
  });
}

function buildTopUpBurstStudy(options) {
  const { from, through, market, nav, protocol } = options;
  if (protocol?.waitSessions !== 22 || protocol.dipPercent !== 3 || protocol.reservePercent !== 50 ||
      typeof from !== "string" || !["01-01", "04-01", "07-01", "10-01"].includes(from.slice(5))) {
    throw new Error("Use a quarter start and fixed 3%/22-day rules");
  }
  const { rows } = prepareSouthernDealing({ ...options, nav: nav ?? market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })) });
  const labels = attachShortWaitSignals(rows, market);
  const profiles = [{ key: "monthly", mode: "monthly", offset: 0 },
    ...["lump", "burst"].flatMap((mode) => OFFSETS.map((offset) => ({ key: mode + offset, mode, offset })))];
  const caps = CAPS.map((cap) => {
    const priced = reserveModeledDca(labels, protocol.ordinaryCents, cap, MIN);
    return { capCents: cap, horizons: [1, 3].map((years) => {
      const windows = [];
      const count = years * 4;
      for (let start = from; quarter(start, count) < through; start = quarter(start, 1)) {
        const boundary = priced.findIndex(({ date }) => date >= quarter(start, count));
        const markIndex = boundary - 1 + protocol.waitSessions;
        if (boundary < 1 || !priced[markIndex]) continue;
        const funding = Object.fromEntries(profiles.map(({ key, mode, offset }) =>
          [key, replay({ rows: priced, from: start, markIndex, count, mode, offset, protocol })]));
        windows.push({ from: start, mark: priced[markIndex].date, funding });
      }
      const separate = disjoint(windows);
      return { years, schedules: Object.fromEntries(profiles.map(({ key }) => [key, {
        rolling: summarize(windows, key), disjoint: summarize(separate, key) }])), windows };
    }) };
  });
  return { version: "top-up-burst-v1", scope: "hypothetical_historical_same_funding",
    basis: nav ? "southern_i_rmb_nav" : "ndx_close_proxy", from, through, extraMonthlyEquivalentCents: protocol.budgetCents,
    ordinaryMonthlyCents: protocol.ordinaryCents, minimumCents: MIN, offsetsDays: OFFSETS, caps };
}

module.exports = { buildTopUpBurstStudy, challengerLag, fillTrace };
