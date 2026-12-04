const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachKnownRsi, rsiWait } = require("./top-up-rsi-short");
const { fundingDates } = require("./top-up-short-wait");
const { challengerLag } = require("./top-up-burst-study");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { jointBands, POLICIES: ORIGINAL } = require("./top-up-edge-audit");

const PAYDAYS = [1, 7, 14, 21, 28];
const POLICIES = [...ORIGINAL, "lowRsi", "highRsi"];
const CAP = 20000, MINIMUM = 100, MIN_YEARS = 12;
const mean = (values) => values.length ? values.reduce((sum, x) => sum + x, 0) / values.length : null;
const keyFor = (payday, policy) => `day${payday}:${policy}`;
const equalKey = (policy) => `equalSchedules:${policy}`;
const KEYS = [...PAYDAYS.flatMap((day) => POLICIES.map((policy) => keyFor(day, policy))), ...POLICIES.map(equalKey)];
const columns = (keys, fn) => Object.fromEntries(keys.map((key) => [key, fn(key)]));

function annualFamilyPanel(schedules, from, through) {
  const first = Number(from.slice(0, 4)) + (from.endsWith("-01-01") ? 0 : 1);
  const last = Number(through.slice(0, 4)) - (through.endsWith("-12-31") ? 0 : 1);
  const complete = [], missing = [];
  for (let year = first; year <= last; year++) {
    const entries = PAYDAYS.map((payday) => {
      const lots = schedules[payday].filter(({ scheduledDate }) => scheduledDate.startsWith(`${year}-`));
      const months = new Set(lots.map(({ scheduledDate }) => scheduledDate.slice(5, 7)));
      return { payday, lots, full: months.size === 12 && lots.length === 12 &&
        lots.every(({ edges }) => POLICIES.every((policy) => Number.isFinite(edges?.[policy]))) };
    });
    if (entries.some(({ full }) => !full)) {
      missing.push({ year, schedules: entries.filter(({ full }) => !full).map(({ payday }) => payday) });
      continue;
    }
    const edges = Object.fromEntries(entries.flatMap(({ payday, lots }) =>
      POLICIES.map((policy) => [keyFor(payday, policy), mean(lots.map((lot) => lot.edges[policy]))])));
    for (const policy of POLICIES) edges[equalKey(policy)] = mean(PAYDAYS.map((day) => edges[keyFor(day, policy)]));
    complete.push({ year, edges });
  }
  return { complete, missing };
}

function priceFamily({ from, through, market, nav, protocol, closedDates }) {
  const { rows } = prepareSouthernDealing({ from, through, market, protocol, closedDates,
    nav: nav ?? market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })) });
  const days = reserveModeledDca(attachKnownRsi(rows, market), protocol.ordinaryCents, CAP, MINIMUM);
  const cache = days.map((row, index) => {
    const last = days[index + protocol.waitSessions];
    if (!last) return null;
    const slice = days.slice(index, last.index + 1);
    const earliest = replaySingleRelease(slice, 0, protocol);
    const arms = columns(POLICIES, (policy) => {
      const lag = policy === "lowRsi" || policy === "highRsi" ? rsiWait(policy, row) :
        policy === "fixed5" ? 5 : challengerLag(policy, slice, protocol);
      return replaySingleRelease(slice, lag, protocol);
    });
    const matched = [earliest, ...Object.values(arms)].every(({ investedCents }) => investedCents === protocol.budgetCents);
    return { date: row.date, mark: last.date, edges: matched ? columns(POLICIES, (key) =>
      (arms[key].valueCents / earliest.valueCents - 1) * 100) : null };
  });
  return columns(PAYDAYS, (day) => fundingDates(days, day).flatMap(({ index, scheduledDate }) =>
    cache[index] ? [{ ...cache[index], scheduledDate }] : []));
}

function buildTopUpFamilyAudit(options) {
  const { from, through, protocol } = options;
  if (protocol?.waitSessions !== 22 || protocol.reservePercent !== 50 || protocol.dipPercent !== 3) {
    throw new Error("Use the fixed half-lot, 22-session mark, and common 3 percent barrier");
  }
  const schedules = priceFamily(options);
  const { complete, missing } = annualFamilyPanel(schedules, from, through);
  const ready = !missing.length && complete.length >= MIN_YEARS;
  const bands = ready ? [1, 3].map((size) => jointBands(complete, size, KEYS)) : [];
  const allPositive = (key) => bands.every((band) => band.policies[key].simultaneousBandPercent?.[0] > 0);
  const allNegative = (key) => bands.every((band) => band.policies[key].simultaneousBandPercent?.[1] < 0);
  const recent = complete.filter(({ year }) => year >= 2015);
  return { scope: "historical_joint_sensitivity_not_prospective_or_all_possible_rules",
    basis: options.nav ? "fund_nav" : "ndx_price_index_proxy", from, through, paydays: PAYDAYS, policies: POLICIES,
    candidatesInSimultaneousFamily: KEYS.length, pairedLotsBySchedule: columns(PAYDAYS, (day) =>
      schedules[day].filter(({ edges }) => edges !== null).length),
    status: ready ? "scored" : missing.length ? "incomplete_annual_panel" : "insufficient_history",
    completeYears: complete.map(({ year }) => year), missingYears: missing, recentCompleteYears: recent.length,
    recentMeansPercent: columns(KEYS, (key) => mean(recent.map(({ edges }) => edges[key]))), bands,
    positiveFamilyMembersAtBothLengths: ready ? KEYS.filter(allPositive) : null,
    negativeEqualSchedulePoliciesAtBothLengths: ready ? POLICIES.filter((policy) => allNegative(equalKey(policy))) : null,
    policiesPositiveAcrossAllPaydaysAtBothLengths: ready ? POLICIES.filter((policy) =>
      [...PAYDAYS.map((day) => keyFor(day, policy)), equalKey(policy)].every(allPositive)) : null };
}

module.exports = { buildTopUpFamilyAudit, annualFamilyPanel, POLICIES, PAYDAYS };
