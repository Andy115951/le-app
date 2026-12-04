const { isDate } = require("./drawdown-vxn-study");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { challengerLag, fillTrace } = require("./top-up-burst-study");
const { quotaAttribution, rotateObservedLags } = require("./qdii-southern-quota-attribution");
const { buildCashControl } = require("./qdii-southern-cash-control");
const { buildArrivalBlockAudit } = require("./qdii-southern-arrival-blocks");
const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");
const { reviewDates, replaySouthernReviewQueue } = require("./qdii-southern-review-queue");
const { buildSouthernQueueHorizons } = require("./qdii-southern-queue-horizons");
const { buildSouthernPostDropHistory } = require("./qdii-southern-post-drop-history");
const { replaySouthernHeadroomImpact } = require("./qdii-southern-headroom-impact");
const { buildSouthernArrivalTailRisk } = require("./qdii-southern-arrival-tail-risk");

const DAY = 86400000, MIN = 100, SETTLEMENT_BUFFER = 5;
const SCENARIOS = ["announced", "constant200", "uncapped"];
const POLICIES = ["earliest", "fixed1", "fixed2", "afterDrop", "afterRise", "fixed22", "dip3", "dual3"];
const PAYDAYS = [1, 14, 28];
const LOTS = [4000, 80000];
const EPS = 1e-8;
const mean = (numbers) => numbers.length ? numbers.reduce((sum, x) => sum + x, 0) / numbers.length : null;
const stamp = (t) => new Date(t).toISOString().slice(0, 10);
const officialSource = (source) => typeof source === "string" &&
  (/^https:\/\/(www\.)?(nffund\.com|nasdaq\.com|sse\.com\.cn|szse\.cn|sse\.org\.cn)\/[^?#]+$/.test(source) ||
    /^https:\/\/www\.nasdaqtrader\.com\/(content\/technicalsupport\/\d{4}tradingcalendar\.pdf|TraderNews\.aspx\?id=ETA\d{4}-\d+)$/.test(source) ||
    /^https:\/\/static\.cninfo\.com\.cn\/finalpage\/\d{4}-\d{2}-\d{2}\/\d{10}\.PDF$/.test(source) ||
    /^https:\/\/pdf\.dfcfw\.com\/pdf\/H2_AN\d{18}_1\.pdf$/.test(source));
const BRIDGE_VENUES = [
  /^https:\/\/(www\.)?(nasdaq\.com|nasdaqtrader\.com)\//,
  /^https:\/\/(www\.)?sse\.com\.cn\//,
  /^https:\/\/(www\.)?(szse\.cn|sse\.org\.cn)\//
];

function verifyTerms(terms) {
  const minimums = terms?.minimums ?? [];
  if (terms?.shareCode !== "021000" || !isDate(terms.from) || !isDate(terms.through) || terms.from >= terms.through ||
      !terms.limits?.length || terms.limits[0].effective > terms.from ||
      terms.limits.some((row, i, list) => !isDate(row.effective) || !isDate(row.published) || row.published > row.effective ||
        row.effective > terms.through || (i > 0 && list[i - 1].effective >= row.effective) ||
        !Number.isSafeInteger(row.limitCents) || row.limitCents < MIN)) throw new Error("Need a bounded, dated Southern I notice timeline");
  if (!Array.isArray(minimums) || (terms.minimums !== undefined &&
      (!minimums.length || minimums[0].effective > terms.from || minimums.some((row, i) =>
        !isDate(row.effective) || !isDate(row.published) || row.published > row.effective || row.effective > terms.through ||
        (i > 0 && minimums[i - 1].effective >= row.effective) ||
        !Number.isSafeInteger(row.minOrderCents) || row.minOrderCents < MIN)))) {
    throw new Error("Need a bounded, dated Southern I order minimum timeline");
  }
  const sources = [...terms.limits.map(({ source }) => source), terms.nasdaqCalendar.source, terms.fundCalendar.source,
    ...terms.mainlandCalendars.sources, ...minimums.map(({ source }) => source), ...(terms.evidenceSources ?? [])];
  if (sources.some((source) => !officialSource(source))) {
    throw new Error("Supply official notice and calendar URLs");
  }
  for (const date of [...terms.nasdaqCalendar.closedDates, ...terms.fundCalendar.closedDates,
    ...terms.mainlandCalendars.closedRanges.flat()]) {
    if (!isDate(date) || date < terms.from || date > terms.through) throw new Error("Closure outside the reviewed notice window");
  }
  if (terms.mainlandCalendars.closedRanges.some(([from, through]) => from > through)) throw new Error("Invalid domestic holiday range");
}

function makeAnnouncedSessions({ terms, market, nav }) {
  verifyTerms(terms);
  const missing = [], rows = [];
  const indexByDate = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const navByDate = new Map(nav.map(({ date, nav }) => [date, nav]));
  const usClosed = new Set(terms.nasdaqCalendar.closedDates), fundClosed = new Set(terms.fundCalendar.closedDates);
  const minimums = terms.minimums ?? [];
  let last = "", regime = 0, minimumRegime = 0;
  for (let t = Date.parse(terms.from); t <= Date.parse(terms.through); t += DAY) {
    if ([0, 6].includes(new Date(t).getUTCDay())) continue;
    const date = stamp(t);
    const usOpen = !usClosed.has(date);
    const expectedOpen = usOpen && !fundClosed.has(date) &&
      !terms.mainlandCalendars.closedRanges.some(([a, b]) => date >= a && date <= b);
    const price = navByDate.get(date);
    if ((usOpen && !(indexByDate.get(date) > 0)) || (expectedOpen && !(price > 0))) { missing.push(date); continue; }
    if (!expectedOpen) continue;
    while (terms.limits[regime + 1]?.effective <= date) regime++;
    while (minimums[minimumRegime + 1]?.effective <= date) minimumRegime++;
    rows.push({ date, index: rows.length, deposit: date.slice(0, 7) !== last, nav: price,
      grossCents: terms.limits[regime].limitCents, minOrderCents: minimums[minimumRegime]?.minOrderCents ?? MIN });
    last = date.slice(0, 7);
  }
  if (missing.length) throw new Error("Missing close or NAV on modeled sessions: " + missing.join(", "));
  const checkedMarket = market.filter(({ date }) => !usClosed.has(date));
  const labels = attachShortWaitSignals(rows, checkedMarket);
  const result = labels.map((row) => ({ ...row, priorClose: indexByDate.get(row.priorCloseDate) }));
  return result;
}

function configureCapacity(rows, protocol, mode) {
  let pending = 0;
  return rows.map((row) => {
    if (row.deposit) pending += protocol.ordinaryCents;
    const cap = mode === "announced" ? row.grossCents : mode === "constant200" ? 20000 : Infinity;
    const requested = Math.min(pending, cap);
    const ordinary = requested >= row.minOrderCents ? requested : 0;
    pending -= ordinary;
    return { ...row, headroom: cap - ordinary };
  });
}

function lotSessions(rows, index, protocol) {
  const dayCount = protocol.waitSessions + SETTLEMENT_BUFFER + 1;
  const days = rows.slice(index, index + dayCount).map((row, i) => ({ ...row, i, deposit: i === 0 }));
  if (days.length !== dayCount) throw new Error("Need the full common settlement window");
  return days;
}

function priceRelease(days, budgetCents, protocol, lag) {
  const trace = fillTrace(days, budgetCents, protocol, [lag]);
  return { lag, investedCents: trace.invested, valueCents: trace.markedFundCents + budgetCents - trace.invested,
    lastFill: days[trace.amounts.findLastIndex((n) => n > 0)]?.date ?? null, trace: trace.amounts };
}

function measureLotRisk(days, marks, outcome, budgetCents, feeBps, earlyThrough) {
  const fills = new Map(days.map(({ date }, i) => [date, outcome.trace[i]]));
  let cash = budgetCents, units = 0, value = budgetCents, peak = value, trough = value, earlyTrough = value, drawdown = 0;
  for (const { date, nav } of marks) {
    const amount = fills.get(date) ?? 0;
    cash -= amount;
    units += amount / (1 + feeBps / 10000) / nav;
    value = cash + units * nav;
    peak = Math.max(peak, value);
    trough = Math.min(trough, value);
    if (earlyThrough && date <= earlyThrough) earlyTrough = Math.min(earlyTrough, value);
    drawdown = Math.max(drawdown, (1 - value / peak) * 100);
  }
  if (cash !== budgetCents - outcome.investedCents || Math.abs(value - outcome.valueCents) > EPS * budgetCents) {
    throw new Error("Daily risk path must reconcile to fills and common terminal value");
  }
  return { principalLossPercent: (1 - trough / budgetCents) * 100, maxDrawdownPercent: drawdown,
    ...(earlyThrough ? { earlyLossPercent: (1 - earlyTrough / budgetCents) * 100 } : {}) };
}

function simulateLot(rows, index, budgetCents, protocol, marks, pathRiskTail) {
  const days = lotSessions(rows, index, protocol);
  const releaseDays = days.slice(0, protocol.waitSessions + 1);
  const outcomes = Object.fromEntries(POLICIES.map((policy) => {
    const lag = policy === "earliest" ? 0 : challengerLag(policy, releaseDays, protocol);
    const outcome = priceRelease(days, budgetCents, protocol, lag);
    const earlyThrough = pathRiskTail ? days[5].date : undefined;
    if (marks) outcome.risk = measureLotRisk(days, marks, outcome, budgetCents, protocol.purchaseFeeBps, earlyThrough);
    if (pathRiskTail && policy === "earliest") outcome.openOnlyRisk = measureLotRisk(days, days, outcome, budgetCents, protocol.purchaseFeeBps, earlyThrough);
    return [policy, outcome];
  }));
  return { fullyInvested: Object.values(outcomes).every((r) => r.investedCents === budgetCents), outcomes };
}

function scheduledFunding(rows, payday, lastIndex) {
  const candidates = [];
  let cursor = 0;
  for (const { date } of rows.filter(({ deposit }) => deposit)) {
    const scheduled = date.slice(0, 7) + "-" + String(payday).padStart(2, "0");
    while (rows[cursor]?.date < scheduled) cursor++;
    if (!rows[cursor + lastIndex]) break;
    if (candidates.at(-1)?.index === cursor) throw new Error("Two monthly lots have the same modeled funding date");
    candidates.push({ ...rows[cursor], scheduled });
  }
  return candidates;
}

function verifiedReplayRows({ terms, protocol, market, nav }) {
  if (protocol?.shareCode !== terms?.shareCode || protocol.waitSessions !== 22 || protocol.dipPercent !== 3 ||
      protocol.reservePercent !== 50 || !Array.isArray(market) || !Array.isArray(nav) ||
      [market, nav].some((series) => series.some((row, i) => !isDate(row.date) ||
        (i && series[i - 1].date >= row.date) || !Number.isFinite(row.adjustedClose ?? row.nav) || (row.adjustedClose ?? row.nav) <= 0))) {
    throw new Error("Need sorted positive Nasdaq closes, Southern I NAV and fixed paired replay settings");
  }
  return makeAnnouncedSessions({ terms, market, nav });
}

function buildSouthernTermsReplay({ terms, protocol, market, nav }) {
  const rows = verifiedReplayRows({ terms, protocol, market, nav });
  const indexByDate = new Map(rows.map(({ date, index }) => [date, index]));
  const scenarios = Object.fromEntries(SCENARIOS.map((mode) => [mode, configureCapacity(rows, protocol, mode)]));
  const settle = protocol.waitSessions + SETTLEMENT_BUFFER;
  return { version: "southern-i-notice-replay-v1", scope: "retrospective_not_verified_account_or_daily_availability",
    from: terms.from, through: terms.through, modeledDays: rows.length,
    ...(terms.minimums ? { minimumRegimes: terms.minimums } : { minimumAssumedCents: MIN }),
    releaseSessions: protocol.waitSessions, markAfterSessions: settle,
    capRegimes: terms.limits.map(({ effective, limitCents, source }) => ({ effective, limitCents, source })),
    budgets: LOTS.map((budgetCents) => ({ budgetCents, paydays: PAYDAYS.map((payday) => {
      const windows = scheduledFunding(rows, payday, settle)
        .map(({ date, scheduled, index, grossCents }) => {
          const scores = Object.fromEntries(SCENARIOS.map((key) => [key, simulateLot(scenarios[key], index, budgetCents, protocol)]));
          return { date, scheduled, mark: rows[index + settle].date, grossCents, scores,
            comparable: SCENARIOS.every((key) => scores[key].fullyInvested) };
        });
      const matched = windows.filter(({ comparable }) => comparable);
      const equalFill = (x, y) => x.trace.every((amount, i) => amount === y.trace[i]);
      return { payday, windows: windows.length, matched: matched.length,
        policies: Object.fromEntries(POLICIES.map((policy) => [policy, {
          meanEdgeByCapacityPercent: Object.fromEntries(SCENARIOS.map((key) => [key, mean(matched.map(({ scores }) =>
            (scores[key].outcomes[policy].valueCents / scores[key].outcomes.earliest.valueCents - 1) * 100))])),
          announcedVsConstantFillChanged: matched.filter(({ scores }) =>
            !equalFill(scores.announced.outcomes[policy], scores.constant200.outcomes[policy])).length,
          announcedSameFillsAsEarliest: matched.filter(({ scores }) =>
            equalFill(scores.announced.outcomes[policy], scores.announced.outcomes.earliest)).length
        }])), attribution: Object.fromEntries(["fixed1", "dip3", "dual3"].map((policy) => [
          policy, quotaAttribution(matched, policy, terms.limits.at(-1).effective)
        ])), matchedWaitControls: Object.fromEntries(["dip3", "dual3"].map((policy) => [policy,
          rotateObservedLags(matched, policy, ({ date }, lag) =>
            priceRelease(lotSessions(scenarios.announced, indexByDate.get(date), protocol), budgetCents, protocol, lag))
        ])), windows };
    }) })) };
}

function summarizeArrivals(scored, policy) {
  const realized = scored.map(({ day, outcomes }) => {
    const choice = outcomes[policy], earliest = outcomes.earliest;
    return {
      date: day.date, priorCloseDate: day.priorCloseDate, priorReturnPercent: day.previousReturnPercent,
      edgePercent: (choice.valueCents / earliest.valueCents - 1) * 100, lag: choice.lag,
      changed: choice.trace.some((amount, i) => amount !== earliest.trace[i])
    };
  });
  const changed = realized.filter((row) => row.changed);
  const monthly = new Map();
  for (const row of realized) {
    const month = row.date.slice(0, 7);
    if (!monthly.has(month)) monthly.set(month, []);
    monthly.get(month).push(row.edgePercent);
  }
  const monthlyMeans = Object.fromEntries([...monthly].map(([month, edges]) => [month, mean(edges)]));
  return {
    plannedWait: realized.filter(({ lag }) => lag > 0).length, changedFills: changed.length,
    changedWins: changed.filter(({ edgePercent }) => edgePercent > EPS).length,
    changedLosses: changed.filter(({ edgePercent }) => edgePercent < -EPS).length,
    meanEdgePercent: mean(realized.map(({ edgePercent }) => edgePercent)),
    changedMeanEdgePercent: mean(changed.map(({ edgePercent }) => edgePercent)),
    equalMonthMeanEdgePercent: mean(Object.values(monthlyMeans)), monthlyMeans,
    ...(policy === "afterDrop" ? { triggeringDates: realized.filter(({ lag }) => lag > 0) } : {})
  };
}

function summarizeArrivalRisk(scored) {
  const all = Object.fromEntries(POLICIES.map((policy) => {
    const paths = scored.map(({ outcomes }) => {
      const reference = outcomes.earliest, candidate = outcomes[policy];
      return { ...candidate.risk,
        principalLossImprovementPoints: reference.risk.principalLossPercent - candidate.risk.principalLossPercent,
        maxDrawdownImprovementPoints: reference.risk.maxDrawdownPercent - candidate.risk.maxDrawdownPercent,
        terminalEdgePercent: (candidate.valueCents / reference.valueCents - 1) * 100 };
    });
    const principalLosses = paths.map(({ principalLossPercent }) => principalLossPercent).sort((a, b) => a - b);
    return [policy, {
      meanPrincipalLossPercent: mean(principalLosses),
      p90PrincipalLossPercent: principalLosses[Math.ceil(principalLosses.length * 0.9) - 1] ?? null,
      meanPrincipalLossImprovementPoints: mean(paths.map((row) => row.principalLossImprovementPoints)),
      meanMaxDrawdownImprovementPoints: mean(paths.map((row) => row.maxDrawdownImprovementPoints)),
      lowerPrincipalLoss: paths.filter((row) => row.principalLossImprovementPoints > EPS).length,
      higherPrincipalLoss: paths.filter((row) => row.principalLossImprovementPoints < -EPS).length,
      lowerPrincipalLossAndHigherTerminal: paths.filter((row) =>
        row.principalLossImprovementPoints > EPS && row.terminalEdgePercent > EPS).length,
      lowerPrincipalLossAndLowerTerminal: paths.filter((row) =>
        row.principalLossImprovementPoints > EPS && row.terminalEdgePercent < -EPS).length,
      meanTerminalEdgePercent: mean(paths.map((row) => row.terminalEdgePercent))
    }];
  }));
  return { matchedArrivals: scored.length, policies: all };
}

function buildSouthernAllArrivals({ terms, protocol, market, nav, pathRisk = false, pathRiskTail = false, cashControl = false, blockAudit = false,
  sharedQueue = false, reviewQueue = false, queueHorizons = false, postDropHistory = false, headroomImpact = false }) {
  const periods = Array.isArray(terms) ? terms : [terms];
  if (!periods.length) throw new Error("Supply at least one reviewed terms period");
  const continuous = periods.length > 1;
  const { rows, bridgedClosures } = continuous
    ? continuousReplayRows(periods, protocol, market, nav)
    : { rows: verifiedReplayRows({ terms: periods[0], protocol, market, nav }) };
  const settle = protocol.waitSessions + SETTLEMENT_BUFFER;
  const capacity = configureCapacity(rows, protocol, "announced");
  const matured = capacity.slice(0, Math.max(0, capacity.length - settle));
  const crossesPeriod = (day) => capacity[day.index + settle].date > day.periodThrough;
  const navIndex = pathRisk || pathRiskTail || cashControl ? new Map(nav.map(({ date }, i) => [date, i])) : null;
  const marksFor = (date, mark) => nav.slice(navIndex.get(date), navIndex.get(mark) + 1);
  const closed = reviewQueue ? new Set([...periods.flatMap((t) => t.nasdaqCalendar.closedDates),
    ...(bridgedClosures ?? []).map(({ date }) => date)]) : null;
  const reviews = reviewQueue ? reviewDates(rows, market.filter(({ date }) => !closed.has(date))) : null;
  const schedules = sharedQueue || reviewQueue || queueHorizons || headroomImpact
    ? PAYDAYS.map((payday) => ({ payday, deposits: scheduledFunding(capacity, payday, settle) })) : [];
  return {
    version: "southern-i-all-arrivals-v1", scope: "retrospective_alternative_arrivals_not_concurrent_deposits",
    from: periods[0].from, through: periods.at(-1).through, modeledDays: rows.length, maturedArrivals: matured.length,
    markAfterSessions: settle, latestMaturedArrival: matured.at(-1)?.date ?? null,
    ...(continuous ? { bridgedClosures, crossPeriodArrivals: matured.filter(crossesPeriod).length } : {}),
    ...(reviewQueue ? { reviewedDates: reviews } : {}),
    ...(postDropHistory ? { postDropHistory: buildSouthernPostDropHistory({ capacity, from: periods[0].from, model: protocol }) } : {}),
    budgets: LOTS.map((budgetCents) => {
      const scored = matured.map((day) => {
        const mark = capacity[day.index + settle].date;
        const marks = navIndex ? marksFor(day.date, mark) : undefined;
        return { day, mark, ...simulateLot(capacity, day.index, budgetCents, protocol, marks, pathRiskTail) };
      }).filter(({ fullyInvested }) => fullyInvested);
      const policiesFor = (sample) => Object.fromEntries(POLICIES.map((policy) => [policy, summarizeArrivals(sample, policy)]));
      const crossing = continuous ? scored.filter(({ day }) => crossesPeriod(day)) : [];
      const years = pathRisk ? [...new Set(scored.map(({ day }) => day.date.slice(0, 4)))] : [];
      return {
        budgetCents, matchedArrivals: scored.length, excludedUnequalPrincipal: matured.length - scored.length,
        policies: policiesFor(scored),
        ...(pathRisk ? { pathRisk: { ...summarizeArrivalRisk(scored), byArrivalYear: Object.fromEntries(years.map((year) =>
          [year, summarizeArrivalRisk(scored.filter(({ day }) => day.date.startsWith(year)))])) } } : {}),
        ...(pathRiskTail ? { pathRiskTail: buildSouthernArrivalTailRisk(scored, POLICIES) } : {}),
        ...(blockAudit ? { blockAudit: buildArrivalBlockAudit({ windows: scored, dealingDates: rows.map(({ date }) => date),
          markAfterSessions: settle, policies: POLICIES }) } : {}),
        ...(sharedQueue ? { sharedQueue: { scope: "monthly_extra_sleeve_same_announced_capacity", paydays: schedules.map(({ payday, deposits }) => ({
          payday, ...replaySouthernSharedQueue({ rows: capacity, deposits, budgetCents, protocol, policies: POLICIES })
        })) } } : {}),
        ...(reviewQueue ? { reviewQueue: schedules.map(({ payday, deposits }) => ({
          payday, ...replaySouthernReviewQueue({ rows: capacity, deposits, budgetCents, protocol, reviews })
        })) } : {}),
        ...(queueHorizons ? { queueHorizons: buildSouthernQueueHorizons({ rows: capacity, from: periods[0].from,
          schedules, budgetCents, protocol, policies: POLICIES, settlementSessions: settle }) } : {}),
        ...(headroomImpact ? { headroomImpact: schedules.map(({ payday, deposits }) => ({
          payday, ...replaySouthernHeadroomImpact({ rows: capacity, deposits, budgetCents, protocol })
        })) } : {}),
        ...(cashControl ? { cashControl: buildCashControl({ windows: scored, budgetCents, maxLag: protocol.waitSessions,
          replay: ({ day, mark }, lag, withRisk) => {
            const days = lotSessions(capacity, day.index, protocol);
            const outcome = priceRelease(days, budgetCents, protocol, lag);
            if (withRisk) outcome.risk = measureLotRisk(days, marksFor(day.date, mark), outcome, budgetCents, protocol.purchaseFeeBps);
            return outcome;
          } }) } : {}),
        ...(continuous ? { crossPeriod: { matchedArrivals: crossing.length, policies: policiesFor(crossing) } } : {})
      };
    })
  };
}

function continuousReplayRows(periods, protocol, market, nav) {
  const bridgedClosures = [], usClosed = new Set(), rows = [];
  const marketByDate = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  let lastMonth = "";
  for (const [i, terms] of periods.entries()) {
    const segment = verifiedReplayRows({ terms, protocol, market, nav });
    if (i) {
      const missing = (Date.parse(terms.from) - Date.parse(periods[i - 1].through)) / DAY - 1;
      const bridges = terms.precedingClosures ?? [];
      if (!Array.isArray(bridges) || missing !== bridges.length || bridges.some((closure, j) =>
        closure?.date !== stamp(Date.parse(periods[i - 1].through) + (j + 1) * DAY) ||
        marketByDate.has(closure.date) || !Array.isArray(closure.sources) ||
        closure.sources.some((source) => !officialSource(source)) ||
        BRIDGE_VENUES.some((venue) => !closure.sources.some((source) => venue.test(source))))) {
        throw new Error("Terms must be ordered with no overlaps or unverified calendar gaps");
      }
      for (const closure of bridges) {
        bridgedClosures.push(closure);
        usClosed.add(closure.date);
      }
    }
    for (const date of terms.nasdaqCalendar.closedDates) usClosed.add(date);
    for (const row of segment) {
      const month = row.date.slice(0, 7);
      rows.push({ ...row, index: rows.length, deposit: month !== lastMonth, periodThrough: terms.through });
      lastMonth = month;
    }
  }
  const labeled = attachShortWaitSignals(rows, market.filter(({ date }) => !usClosed.has(date)));
  return { rows: labeled.map((row) => ({ ...row, priorClose: marketByDate.get(row.priorCloseDate) })), bridgedClosures };
}

module.exports = { makeAnnouncedSessions, configureCapacity, continuousReplayRows, buildSouthernTermsReplay, buildSouthernAllArrivals };
