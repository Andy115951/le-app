const { isDate } = require("./drawdown-vxn-study");
const { makeAnnouncedSessions } = require("./qdii-southern-terms-replay");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { reserveModeledDca } = require("./qdii-southern-minimum-study");
const { fundingDates } = require("./top-up-short-wait");

const MINUTE = 60000;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3,9}Z$/;
const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const CONTRACT = /^NQ[HMUZ]\d{2}$/;
const PAYDAYS = [1, 14, 28];
const DIP = -1;
const EPS = 1e-8;
const iso = (time) => new Date(time).toISOString();
const mean = (items) => items.length ? items.reduce((sum, n) => sum + n, 0) / items.length : null;
const isInstant = (value) => typeof value === "string" && DATETIME.test(value) && Number.isFinite(Date.parse(value)) &&
  iso(Date.parse(value)).slice(0, 23) === value.slice(0, 23);
const canonicalInstant = (value) => value.slice(0, -1).padEnd(29, "0") + "Z";
const nyZone = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" });

function equityCloseUtc(date, clock = "16:00") {
  if (!isDate(date) || !HHMM.test(clock)) throw new Error("Need a valid cash-market close in America/New_York");
  const offset = nyZone.formatToParts(new Date(date + "T17:00:00Z")).find(({ type }) => type === "timeZoneName")?.value;
  if (!/^GMT-[45]$/.test(offset ?? "")) throw new Error("Could not normalize the cash close to UTC");
  return iso(Date.parse(date + "T" + clock + ":00Z") - Number(offset.slice(3)) * 3600000);
}

function delayFloor(observedAt, minutes) {
  const shifted = iso(Date.parse(observedAt) + minutes * MINUTE);
  return shifted.slice(0, -1) + observedAt.slice(23);
}

function quoteIndex(document) {
  if (document === undefined) return { basis: null, rows: new Map() };
  const { availabilityBasis, quotes } = document;
  if (!["timestamped_receipt", "licensed_feed_receive"].includes(availabilityBasis) || !Array.isArray(quotes)) {
    throw new Error("Supply licensed, timestamped intraday observations with a declared availability basis");
  }
  const rows = new Map();
  for (const input of quotes) {
    if (!CONTRACT.test(input.contract ?? "") || !Number.isFinite(input.price) || input.price <= 0 ||
        !isInstant(input.observedAt) || !isInstant(input.availableAt) ||
        canonicalInstant(input.availableAt) < canonicalInstant(input.observedAt)) {
      throw new Error("Need individual NQ contracts, positive trade prices and ordered UTC timestamps");
    }
    const q = { ...input, observedAt: canonicalInstant(input.observedAt), availableAt: canonicalInstant(input.availableAt) };
    const list = rows.get(q.contract) ?? new Map();
    const key = q.observedAt + "\n" + q.availableAt;
    if (list.has(key) && list.get(key).price !== q.price) throw new Error("Conflicting prices at the same NQ timestamps");
    list.set(key, q);
    rows.set(q.contract, list);
  }
  return { basis: availabilityBasis, rows: new Map([...rows].map(([symbol, list]) =>
    [symbol, [...list.values()].sort((a, b) => a.observedAt.localeCompare(b.observedAt) || b.availableAt.localeCompare(a.availableAt))])) };
}

function latestInWindow(rows, window, minimumQuoteDelayMinutes = 0) {
  const start = canonicalInstant(window.observedFrom), end = canonicalInstant(window.observedThrough);
  const cutoff = canonicalInstant(window.availableThrough);
  return rows.findLast(({ observedAt, availableAt }) => {
    const observed = canonicalInstant(observedAt);
    return observed >= start && observed <= end && canonicalInstant(availableAt) <= cutoff &&
      (!minimumQuoteDelayMinutes || delayFloor(observed, minimumQuoteDelayMinutes) <= cutoff);
  });
}

function timingEnvelope(plans) {
  const paired = plans.filter(({ fixedEdgePercent }) => Number.isFinite(fixedEdgePercent));
  const known = paired.filter(({ scored }) => scored);
  const best = (edge) => Math.max(0, edge);
  const worst = (edge) => Math.min(0, edge);
  const average = (summarize) => mean(paired.map(({ scored, policyEdgePercent, fixedEdgePercent }) =>
    scored ? policyEdgePercent : summarize(fixedEdgePercent)));
  const lower = average(worst), upper = average(best);
  const fixed = mean(paired.map(({ fixedEdgePercent }) => fixedEdgePercent));
  const priorClose = mean(paired.map(({ priorCloseDropEdgePercent }) => priorCloseDropEdgePercent));
  const shift = (edge) => lower === null ? null : [lower - edge, upper - edge];
  return { pairedDates: paired.length, knownDecisions: known.length, missingDecisions: paired.length - known.length,
    excludedUnequalDeploymentDates: plans.length - paired.length,
    fixedWaitVsEarliestPercent: fixed, priorCloseDropVsEarliestPercent: priorClose,
    oracleUpperVsEarliestPercent: mean(paired.map(({ fixedEdgePercent }) => best(fixedEdgePercent))),
    oracleLowerVsEarliestPercent: mean(paired.map(({ fixedEdgePercent }) => worst(fixedEdgePercent))),
    possibleMeanVsEarliestPercent: shift(0), possibleMeanVsFixedWaitPoints: shift(fixed),
    possibleMeanVsPriorCloseDropPoints: shift(priorClose),
    lowerBeatsAllControls: lower === null ? null : lower > Math.max(0, fixed, priorClose) + EPS,
    upperCanBeatAllControls: upper === null ? null : upper > Math.max(0, fixed, priorClose) + EPS };
}

function buildNqSouthernSample({ model, terms, protocol, market, nav, evidence, minimumQuoteDelayMinutes = 0,
  receiveMinutesBeforeCutoff = 0 }) {
  if (!HHMM.test(model?.cutoffShanghai ?? "") || model.cutoffShanghai > "15:00" || model.lookbackMinutes !== 15 ||
      !Array.isArray(model.contracts) || !model.contracts.length || model.contracts[0].from > terms.from ||
      model.contracts.some((c, i) => !isDate(c.from) || !CONTRACT.test(c.symbol) || (i && model.contracts[i - 1].from >= c.from)) ||
      protocol?.waitSessions !== 22 || protocol.reservePercent !== 50 || protocol.shareCode !== terms.shareCode) {
    throw new Error("Use the bounded Southern sample, a fixed contract calendar and a cutoff at or before 15:00 Shanghai");
  }
  if (!Number.isInteger(minimumQuoteDelayMinutes) || minimumQuoteDelayMinutes < 0 || minimumQuoteDelayMinutes > 60) {
    throw new Error("Use an integer minimum quote delay from 0 to 60 minutes");
  }
  if (!Number.isInteger(receiveMinutesBeforeCutoff) || receiveMinutesBeforeCutoff < 0 || receiveMinutesBeforeCutoff > 60) {
    throw new Error("Use an integer receipt lead time from 0 to 60 minutes");
  }
  const q = quoteIndex(evidence);
  const rows = reserveModeledDca(makeAnnouncedSessions({ terms, market, nav }), protocol.ordinaryCents, 20000, 100);
  const schedules = Object.fromEntries(PAYDAYS.map((day) => [day, new Set(fundingDates(rows, day).map(({ date }) => date))]));
  const plans = rows.filter(({ index, date }) => rows[index + protocol.waitSessions] && PAYDAYS.some((day) => schedules[day].has(date)))
    .map((row) => {
      const { date, index, priorCloseDate } = row;
      const contract = model.contracts.findLast(({ from }) => from <= date).symbol;
      const cutoffAt = iso(Date.parse(date + "T" + model.cutoffShanghai + ":00+08:00"));
      const priorAt = equityCloseUtc(priorCloseDate, model.earlyCashClosesNy?.[priorCloseDate]);
      const latestReceipt = iso(Date.parse(cutoffAt) - receiveMinutesBeforeCutoff * MINUTE);
      if (priorAt >= latestReceipt) throw new Error("Prior cash close must precede the Shanghai receipt deadline");
      const window = (end) => ({ observedFrom: iso(Date.parse(end) - 15 * MINUTE),
        observedThrough: end, availableThrough: latestReceipt });
      const reference = window(priorAt), snapshot = window(cutoffAt);
      const trades = q.rows.get(contract) ?? [];
      const before = latestInWindow(trades, reference, minimumQuoteDelayMinutes);
      const current = latestInWindow(trades, snapshot, minimumQuoteDelayMinutes);
      const mark = rows[index + protocol.waitSessions].date;
      const plan = { date, mark, contract, reference, snapshot, schedules: PAYDAYS.filter((day) => schedules[day].has(date)) };
      const days = rows.slice(index, index + protocol.waitSessions + 1);
      const early = replaySingleRelease(days, 0, protocol), fixed = replaySingleRelease(days, 1, protocol);
      if (early.investedCents !== protocol.budgetCents || fixed.investedCents !== protocol.budgetCents) {
        return { ...plan, missing: "unequal_deployment" };
      }
      const fixedEdgePercent = (fixed.valueCents / early.valueCents - 1) * 100;
      const benchmark = { ...plan, fixedEdgePercent, priorCloseDropEdgePercent: row.bucket === "drop" ? fixedEdgePercent : 0 };
      if (!before || !current) return { ...benchmark, missing: !before && !current ? "both" : !before ? "reference" : "snapshot" };
      const change = (current.price / before.price - 1) * 100;
      const held = change <= DIP + 1e-10;
      return { ...benchmark, scored: true, held, policyEdgePercent: held ? fixedEdgePercent : 0 };
    });
  return { version: "nq-southern-sample-v1", scope: "local_historical_no_order_no_adoption",
    cutoffShanghai: model.cutoffShanghai, availabilityBasis: q.basis, researchDropPercent: DIP,
    coverage: { eligibleDates: plans.length, requestedWindows: plans.length * 2,
      scored: plans.filter(({ scored }) => scored).length, status: !q.basis ? "awaiting_licensed_intraday_data" : "supplied_data_only" },
    historicalDecisionBounds: { scope: "counterfactual_nav_only_not_signal_accuracy_or_independent_windows",
      allUniqueDates: timingEnvelope(plans),
      byFundingSchedule: Object.fromEntries(PAYDAYS.map((day) => [day, timingEnvelope(plans.filter(({ schedules }) => schedules.includes(day)))])) },
    schedules: Object.fromEntries(PAYDAYS.map((day) => {
      const slice = plans.filter(({ schedules }) => schedules.includes(day)), scored = slice.filter((r) => r.scored);
      return [day, { planned: slice.length, scored: scored.length, triggered: scored.filter(({ held }) => held).length,
        meanEdgeVsEarliestPercent: mean(scored.map(({ policyEdgePercent }) => policyEdgePercent)),
        meanEdgeVsFixedOneDayPoints: mean(scored.map(({ policyEdgePercent, fixedEdgePercent }) => policyEdgePercent - fixedEdgePercent)) }];
    })), plans };
}

module.exports = { buildNqSouthernSample, equityCloseUtc, latestInWindow, timingEnvelope };
