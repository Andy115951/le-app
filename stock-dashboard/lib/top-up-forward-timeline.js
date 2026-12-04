const DAY = 86_400_000;

const asDate = (time) => new Date(time).toISOString().slice(0, 10);
const isDate = (date) => typeof date === "string" && Number.isFinite(Date.parse(date)) && asDate(Date.parse(date)) === date;
const weekday = (time) => {
  const day = new Date(time).getUTCDay();
  return day > 0 && day < 6;
};

function weekdayFloor(date, sessions) {
  let time = Date.parse(date);
  while (!weekday(time)) time += DAY;
  while (sessions > 0) {
    time += DAY;
    if (weekday(time)) sessions--;
  }
  return asDate(time);
}

function buildForwardTimeline(gate, specs) {
  if (gate?.scope !== "verified_forward_evidence_only_no_orders" || !gate.cohorts?.length ||
      gate.cohorts.length !== Object.keys(specs).length || !Number.isFinite(gate.thresholdPercent)) {
    throw new Error("Expected the complete forward evidence gate");
  }
  const scoredStates = new Set(["did_not_clear_screen", "candidate_for_independent_validation"]);
  const seen = new Set();
  const cohorts = gate.cohorts.map((row) => {
    const spec = Object.hasOwn(specs, row.key) ? specs[row.key] : null;
    if (!spec || seen.has(row.key) || row.protocolId !== spec.id || row.sampleStart !== spec.start ||
        row.primaryMonths !== spec.months || !Number.isSafeInteger(spec.months) || spec.months < 1 ||
        !/^\d{4}-\d{2}-01$/.test(spec.start) || !isDate(spec.start) || !Number.isSafeInteger(spec.lastPayday) ||
        spec.lastPayday < 1 || spec.lastPayday > 28 || !Number.isSafeInteger(spec.tailSessions) || spec.tailSessions < 1 ||
        !Number.isSafeInteger(row.fundedMonths) || row.fundedMonths < 0 || row.fundedMonths > spec.months) {
      throw new Error("Timeline inputs must match the registered cohort, funding and settlement fields");
    }
    seen.add(row.key);
    const last = new Date(spec.start);
    last.setUTCMonth(last.getUTCMonth() + spec.months - 1, spec.lastPayday);
    const finalNominalFundingDay = asDate(last);
    const markNotBefore = weekdayFloor(finalNominalFundingDay, spec.tailSessions);
    const scored = row.candidates.some(({ state }) => scoredStates.has(state));
    if (scored && (row.fundedMonths !== spec.months || !isDate(row.primaryMark) || row.primaryMark < markNotBefore)) {
      throw new Error("A scored primary window cannot precede its funding and settlement floor");
    }
    return { cohort: row.key, start: spec.start, fundingMonths: spec.months, verifiedFundedMonths: row.fundedMonths,
      finalNominalFundingDay, tailSessions: spec.tailSessions, markNotBefore,
      verifiedScoredMark: scored ? row.primaryMark : null,
      disjointStartNotBefore: asDate(Date.parse(scored ? row.primaryMark : markNotBefore) + DAY) };
  });
  return { scope: "weekday_only_planning_floor_not_a_forecast_or_score", gateState: gate.state,
    minEdgePercent: gate.thresholdPercent, authorizesChange: false, baseline: gate.baseline,
    scoredCohorts: cohorts.filter(({ verifiedScoredMark }) => verifiedScoredMark !== null).length,
    earliestMarkNotBefore: cohorts.map(({ markNotBefore }) => markNotBefore).sort()[0], cohorts };
}

function buildIndexSettlementTimeline({ market, start, calendarVerifiedThrough, closedDates, reviewWait, dipWait, primaryMonths }) {
  const capturedThrough = market?.at(-1)?.date;
  if (!isDate(capturedThrough) || !isDate(start) || !isDate(calendarVerifiedThrough) ||
      capturedThrough > calendarVerifiedThrough || !Array.isArray(closedDates) || !closedDates.every(isDate) ||
      ![reviewWait, dipWait, primaryMonths].every((n) => Number.isSafeInteger(n) && n > 0)) {
    throw new Error("Expected a verified index prefix, funding schedule and exchange calendar");
  }
  const dates = market.filter(({ date }) => date >= start).map(({ date }) => date);
  const verifiedCount = dates.length;
  const closed = new Set(closedDates);
  const nextUncaptured = Math.max(Date.parse(start), Date.parse(capturedThrough) + DAY);
  for (let t = nextUncaptured; t <= Date.parse(calendarVerifiedThrough); t += DAY) {
    if (weekday(t) && !closed.has(asDate(t))) dates.push(asDate(t));
  }
  const funding = dates.flatMap((date, i) => (i === 0 || date.slice(0, 7) !== dates[i - 1].slice(0, 7)) ? [i] : []);
  const settlement = (fundingIndex, wait) => {
    const i = fundingIndex + wait;
    return { fundingDate: dates[fundingIndex], fundingVerified: fundingIndex < verifiedCount,
      settlementDate: dates[i] ?? null,
      state: i < verifiedCount ? "verified" : dates[i] ? "awaiting_verified_close" : "calendar_extension_required" };
  };
  const line = (wait) => {
    const first = funding[0], next = funding.find((i) => i + wait >= verifiedCount);
    return { waitSessions: wait,
      firstSettlement: first === undefined ? null : settlement(first, wait),
      nextUnsettled: next === undefined ? null : settlement(next, wait) };
  };
  const lastFunding = new Date(start);
  lastFunding.setUTCMonth(lastFunding.getUTCMonth() + primaryMonths - 1, 1);
  const finalNominalFundingDay = asDate(lastFunding.getTime());
  return { scope: "index_calendar_planning_not_a_score",
    capturedThrough, calendarVerifiedThrough,
    dip: line(dipWait), review: line(reviewWait), common: line(Math.max(reviewWait, dipWait)),
    primary: { months: primaryMonths, finalNominalFundingDay,
      dipWeekdayFloor: weekdayFloor(finalNominalFundingDay, dipWait),
      reviewWeekdayFloor: weekdayFloor(finalNominalFundingDay, reviewWait) } };
}

module.exports = { buildForwardTimeline, buildIndexSettlementTimeline };
