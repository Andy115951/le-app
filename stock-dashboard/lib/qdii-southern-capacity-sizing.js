const { fillTrace } = require("./top-up-burst-study");

const EPS = 1e-8;
const SPLIT = "2025-01-01";
const PREMIUM = 10;
const RULES = [{ key: "earliest" }, { key: "fixedHalfAfterDrop", gated: true, fixedHalf: true },
  ...[true, false].flatMap((gated) => [25, 50, 75].map((percent) => ({
    key: (gated ? "afterDrop" : "always") + percent, gated, percent
  })))];

function executable(cash, { headroom, minOrderCents }) {
  const eligible = Math.min(cash, headroom);
  return eligible >= minOrderCents ? eligible : 0;
}

function capacityHold(carry, funded, row, percent) {
  const first = executable(carry + funded, row);
  const protect = Math.min(first, Math.max(row.minOrderCents, carry + 1));
  const reduction = Math.min(first - protect, Math.floor(first * percent / 100));
  // The held amount must clear the part already blocked by the cap before it can move today's fill.
  return reduction > 0 ? carry + funded - first + reduction : 0;
}

function replaySizing(plan, funded, protocol, rule, missed) {
  const fee = 1 + protocol.purchaseFeeBps / 10000;
  let ready = 0, lockedUntilTomorrow = 0, units = 0, deployed = 0, requested = 0, effective = 0;
  const fills = plan.map((day, i) => {
    ready += lockedUntilTomorrow;
    lockedUntilTomorrow = 0;
    if (day.deposit) {
      const today = executable(ready + funded, day);
      if (i === missed) lockedUntilTomorrow = funded;
      else if (!rule.gated || day.bucket === "drop") {
        const hold = rule.fixedHalf ? Math.floor(funded / 2) :
          rule.percent ? capacityHold(ready, funded, day, rule.percent) : 0;
        lockedUntilTomorrow = hold;
        requested += Number(hold > 0);
        effective += Number(executable(ready + funded - hold, day) < today);
      }
      ready += funded - lockedUntilTomorrow;
    }
    const fill = executable(ready, day);
    ready -= fill;
    deployed += fill;
    units += fill / (fee * day.nav);
    return fill;
  });
  return { fills, units, deployed, requested, effective };
}

function scheduledPlan(rows, payday, tail) {
  const indices = new Set();
  let cursor = 0;
  for (const { date } of rows.filter(({ deposit }) => deposit)) {
    const nominal = date.slice(0, 7) + "-" + String(payday).padStart(2, "0");
    while (rows[cursor]?.date < nominal) cursor++;
    if (!rows[cursor + tail]) break;
    if (indices.has(cursor)) throw new Error("Use one distinct opening for each scheduled lot");
    indices.add(cursor);
  }
  return rows.map((day, i) => ({ ...day, i, deposit: indices.has(i) }));
}

function auditCohort({ rows, lots, protocol, tail }) {
  const cases = [];
  const fee = 1 + protocol.purchaseFeeBps / 10000;
  for (let payday = 1; payday <= 28; payday++) {
    const plan = scheduledPlan(rows, payday, tail);
    const anchors = plan.flatMap(({ deposit }, i) => deposit ? [i] : []);
    if (!anchors.length) throw new Error("Use a settled funding period for every payday");
    for (const funded of lots) for (const missed of [-1, ...anchors]) {
      const base = replaySizing(plan, funded, protocol, RULES[0], missed), principal = anchors.length * funded;
      if (missed === -1) {
        const check = fillTrace(plan, funded, protocol);
        if (check.invested !== base.deployed || check.amounts.some((n, i) => n !== base.fills[i])) {
          throw new Error("Capacity-aware replay must reproduce the original earliest fills");
        }
      }
      const ruleScores = Object.fromEntries(RULES.map((rule) => {
        const run = rule.key === "earliest" ? base : replaySizing(plan, funded, protocol, rule, missed);
        const moved = run.fills.reduce((sum, fill, i) => sum + Math.max(0, fill - base.fills[i]) / (fee * plan[i].nav), 0);
        return [rule.key, { edge: run.deployed === principal && base.deployed === principal ?
          100 * (run.units - base.units - moved * PREMIUM / (10000 + PREMIUM)) / base.units : null,
        requested: run.requested, effective: run.effective,
        changed: run.fills.some((fill, i) => fill !== base.fills[i]) }];
      }));
      cases.push({ payday, funded, missed: plan[missed]?.date ?? null, months: anchors.length, ruleScores });
    }
  }
  return cases;
}

function summarize(cases, key) {
  const valid = cases.map((row) => ({ ...row.ruleScores[key], payday: row.payday, funded: row.funded, missed: row.missed }))
    .filter(({ edge }) => Number.isFinite(edge));
  const worst = valid.reduce((a, b) => !a || a.edge > b.edge ? b : a, null);
  return { scenarios: cases.length, matched: valid.length, worst, strongestPercent: valid.length ? Math.max(...valid.map(({ edge }) => edge)) : null,
    better: valid.filter(({ edge }) => edge > EPS).length, worse: valid.filter(({ edge }) => edge < -EPS).length,
    changedFills: valid.filter(({ changed }) => changed).length };
}

function buildCapacitySizingStudy({ rows, lots, protocol, minimumTrailingSessions: tail }) {
  if (!Array.isArray(lots) || !lots.length || !lots.every((n) => Number.isSafeInteger(n) && n > 0) ||
      !Number.isSafeInteger(tail) || tail < 2 || rows.some((r) => !Number.isFinite(r.nav) || r.nav <= 0)) {
    throw new Error("Require integral lots, positive NAVs, and a common settlement buffer");
  }
  const earlyRows = rows.filter(({ date }) => date < SPLIT), laterRows = rows.filter(({ date }) => date >= SPLIT);
  const train = auditCohort({ rows: earlyRows, lots, protocol, tail });
  const later = auditCohort({ rows: laterRows, lots, protocol, tail });
  const modes = Object.fromEntries([false, true].map((oneMiss) => {
    const eligible = (set) => set.filter(({ missed }) => oneMiss || missed == null);
    const older = eligible(train), newer = eligible(later);
    const training = RULES.map(({ key }) => ({ key, ...summarize(older, key) }));
    if (training[0].matched !== training[0].scenarios) throw new Error("The fit needs a fully settled earliest training sleeve");
    const select = (rules) => rules.reduce((a, b) => b.matched === b.scenarios && b.worst.edge > a.worst.edge + EPS ? b : a, training[0]);
    const gated = select(training.filter(({ key }) => !key.startsWith("always")));
    const blind = select(training.filter(({ key }) => key.startsWith("always")));
    const fixed = (cases) => Object.fromEntries(RULES.map(({ key }) => [key, summarize(cases, key)]));
    return [oneMiss ? "atMostOneMiss" : "onTime", {
      matchedForAll: newer.filter(({ ruleScores }) => RULES.every(({ key }) => Number.isFinite(ruleScores[key].edge))).length,
      lockedGated: { trained: gated, later: summarize(newer, gated.key) },
      lockedBlind: { trained: blind, later: summarize(newer, blind.key) },
      fixedCandidatesInLater: fixed(newer),
      fixedLaterByLot: Object.fromEntries(lots.map((lot) => [lot, fixed(newer.filter(({ funded }) => funded === lot))]))
    }];
  }));
  return { scope: "historical_locked_capacity_aware_sizing_not_a_prospective_result", authorizesChange: false, premiumBps: PREMIUM,
    split: SPLIT, trainThrough: earlyRows.at(-1).date, laterThrough: laterRows.at(-1).date,
    trainMonths: [...new Set(train.map(({ months }) => months))].sort((a, b) => a - b),
    laterMonths: [...new Set(later.map(({ months }) => months))].sort((a, b) => a - b), modes };
}

module.exports = { capacityHold, replaySizing, scheduledPlan, buildCapacitySizingStudy, SPLIT, PREMIUM };
