const { FILL_MENU, scorePolicy } = require("./top-up-review-stage-fill-signal");

const DAYS = 14, DAY_MS = 86400000, EPS = 1e-8;
const parents = FILL_MENU.filter(({ scope }) => scope === "all");
const gates = parents.filter(({ percent }) => percent).flatMap((rule) => ["strict", "clip"].map((headroomGate) => ({
  ...rule, id: `${rule.id}:${headroomGate}`, parent: rule.id, headroomGate
})));
const HEADROOM_MENU = [...parents, ...gates];

function valueRange(terms, day, through, field, current, combine) {
  // A notice with no verified intraday timestamp cannot be used on its publication date.
  const prior = terms.filter(({ published, effective }) => published < day && effective <= through);
  const active = prior.findLast(({ effective }) => effective <= day);
  const forthcoming = prior.filter(({ effective }) => effective > day);
  return combine(current, active?.[field] ?? current, ...forthcoming.map((row) => row[field]));
}

function withNextCapacityFloor(rows, protocol, terms = null) {
  const limits = (terms ?? []).flatMap(({ limits }) => limits);
  const minimums = (terms ?? []).flatMap(({ minimums }) => minimums ?? []);
  let pending = 0;
  return rows.map((row) => {
    const gross = row.grossCents ?? Infinity;
    if (row.deposit) pending += protocol.ordinaryCents;
    if (gross !== Infinity) pending -= gross - row.headroom;
    else if (pending >= row.minOrderCents) pending = 0;
    if (pending < 0) throw new Error("The dated ordinary contribution queue does not reconcile with capacity");
    const windowThrough = new Date(Date.parse(row.date) + DAYS * DAY_MS).toISOString().slice(0, 10);
    const cap = valueRange(limits, row.date, windowThrough, "limitCents", gross, Math.min);
    const min = valueRange(minimums, row.date, windowThrough, "minOrderCents", row.minOrderCents, Math.max);
    const ordinaryReserve = pending + (row.date.slice(0, 7) === windowThrough.slice(0, 7) ? 0 : protocol.ordinaryCents);
    return { ...row, nextCapacityFloor: { room: Math.max(0, cap - ordinaryReserve), minOrderCents: min } };
  });
}

function auditStageHeadroom(training, holdouts) {
  const panel = (rows) => {
    const rounds = rows.filter(({ fillSignalPaths }) => fillSignalPaths?.length && fillSignalPaths.every(Boolean));
    return { rounds: rounds.length, policies: Object.fromEntries(HEADROOM_MENU.map(({ id, headroomGate, parent }) => {
      const score = scorePolicy(rounds, id);
      const cappedTimelyDecisionDays = headroomGate ? rounds.reduce((sum, row) =>
        sum + row.fillSignalPaths[0][id].blockedHeadroomDays, 0) : 0;
      return [id, score ? { ...score, cappedTimelyDecisionDays, ...(parent ? { parent } : {}) } : null];
    })) };
  };
  const fit = panel(training);
  const choose = (menu) => menu.reduce((best, { id }) => {
    if (fit.rounds < 4) return best;
    const result = fit.policies[id];
    if (result.incompleteRounds || result.overdueRounds || result.weakestWithOneRestoredPercent <= best.percent + EPS) return best;
    return { id, percent: result.weakestWithOneRestoredPercent };
  }, { id: "earliest", percent: 0 });
  return { scope: "known_capacity_sensitivity_not_a_quota_guarantee", assumptionWindowDays: DAYS, candidateCount: HEADROOM_MENU.length,
    frozenUngated: choose(parents), frozenGated: choose(gates), training: fit,
    holdouts: Object.fromEntries(Object.entries(holdouts).map(([id, rows]) => [id, panel(rows)])) };
}

module.exports = { withNextCapacityFloor, auditStageHeadroom, HEADROOM_MENU };
