const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");
const { allocateCoreHeadroom } = require("./top-up-portfolio-impact");

const WAIT = 22;
const DISCOUNT = 3;
const POLICIES = ["fixedWait", "oldPeakReview", "localDip"];
const RELEASE_GROUPS = ["triggered", "deadline"];
const MONTHS = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
const startMonth = (year, month) => `${year}-${month}-01`;
const average = (values) => values.reduce((sum, n) => sum + n, 0) / values.length;
const mean = (values) => values.length ? 0 + Number(average(values).toFixed(4)) : null;

function priorCloses(days, market) {
  let i = -1;
  return days.map(({ date }) => {
    while (market[i + 1]?.date < date) i++;
    return market[i]?.adjustedClose ?? null;
  });
}

function localDipPlan(days, closes) {
  return days.flatMap((day, index) => {
    if (!day.deposit) return [];
    const reference = closes[index];
    if (!(reference > 0) || !days[index + WAIT]) throw new Error("Missing prior close or the full dealing window");
    for (let lag = 1; lag < WAIT; lag++) {
      const recent = closes[index + lag];
      if (!(recent > 0)) throw new Error("Missing prior close within a funded window");
      // Check the latest available close again after holidays; an old dip is not an executable signal.
      if (recent <= reference * (1 - DISCOUNT / 100) + 1e-9) return [lag];
    }
    return [WAIT];
  });
}

function seasonalRotations(lags) {
  return Array.from({ length: lags.length / 12 - 1 }, (_, year) => {
    const i = (year + 1) * 12;
    return [...lags.slice(i), ...lags.slice(0, i)];
  });
}

function attributeUncappedTail({ deals, deposits, lags, lot }) {
  const tail = Math.floor(lot / 2);
  const groups = Object.fromEntries(RELEASE_GROUPS.map((key) =>
    [key, { lots: 0, cheaperThanArrival: 0, vsArrivalBps: 0, vsFixedWaitBps: 0 }]));
  // Both legs pay the same proportional fee; it and the common final mark cancel.
  const baseline = deposits.reduce((units, i) => units + lot / deals[i], 0);
  for (const [j, i] of deposits.entries()) {
    const lag = lags[j];
    const entry = deals[i], actual = deals[i + lag], fixed = deals[i + WAIT];
    const group = groups[lag < WAIT ? "triggered" : "deadline"];
    group.lots++;
    if (actual < entry) group.cheaperThanArrival++;
    group.vsArrivalBps += 10_000 * tail * (1 / actual - 1 / entry) / baseline;
    group.vsFixedWaitBps += 10_000 * tail * (1 / actual - 1 / fixed) / baseline;
  }
  return groups;
}

function summarize(windows) {
  const attributed = windows.flatMap(({ uncappedTailAttribution }) => uncappedTailAttribution ? [uncappedTailAttribution] : []);
  return {
    windows: windows.length,
    uncappedTailAttribution: attributed.length ? Object.fromEntries(RELEASE_GROUPS.map((key) => [key, {
      meanVsArrivalBps: mean(attributed.map((row) => row[key].vsArrivalBps)),
      meanVsFixedWaitBps: mean(attributed.map((row) => row[key].vsFixedWaitBps))
    }])) : null,
    meanEarlyReleasePercent: mean(windows.map((row) => row.earlyReleasePercent)),
    meanReleaseLag: mean(windows.map((row) => row.meanReleaseLag)),
    meanCheaperNavAmongEarlyReleasesPercent: mean(windows.map((row) => row.cheaperNavAmongEarlyReleasesPercent).filter(Number.isFinite)),
    meanLocalVersusFixedWholeBps: mean(windows.map((row) => row.policies.localDip.deltaWholeBps - row.policies.fixedWait.deltaWholeBps)),
    meanLocalVersusRotatedWholeBps: mean(windows.map((row) => row.localVersusRotatedWholeBps).filter(Number.isFinite)),
    policies: Object.fromEntries(POLICIES.map((key) => {
      const rows = windows.map((row) => row.policies[key]);
      return [key, { meanWholeBps: mean(rows.map((row) => row.deltaWholeBps)),
        meanExtraBps: mean(rows.map((row) => row.deltaExtraBps)),
        aboveArrivalWindows: rows.filter((row) => row.deltaWholeBps > 1e-8).length,
        meanUninvestedPercent: mean(rows.map((row) => row.uninvestedPercent)) }];
    }))
  };
}

function disjoint(windows) {
  let mark = "";
  return windows.filter((row) => {
    if (row.from <= mark) return false;
    mark = row.mark;
    return true;
  });
}

function* cohortBounds(fromYear, through, years, allCalendarMonths) {
  for (let year = fromYear; startMonth(year + years, "01") <= through; year++) {
    for (const month of allCalendarMonths ? MONTHS : ["01"]) {
      const until = startMonth(year + years, month);
      if (until <= through) yield { from: startMonth(year, month), until };
    }
  }
}

function summarizeRetained(windows) {
  return { windows: windows.length, earliestFrom: windows[0]?.from ?? null, latestMark: windows.at(-1)?.mark ?? null,
    meanWholeBps: Object.fromEntries(POLICIES.map((key) => [key, mean(windows.map((row) => row.policies[key].deltaWholeBps))])) };
}

function omitFiveYearBlocks(windows, fromYear, through) {
  const blocks = [];
  for (let year = fromYear; startMonth(year + 5, "01") <= through; year += 5) {
    const from = startMonth(year, "01"), until = startMonth(year + 5, "01");
    // Omit windows that touch the block, including settlement; do not splice the price history.
    const retained = windows.filter((row) => row.mark < from || row.from >= until);
    if (retained.length === windows.length) continue;
    blocks.push({ omittedFrom: from, omittedUntil: until, omittedWindows: windows.length - retained.length,
      rolling: summarizeRetained(retained), disjoint: summarizeRetained(disjoint(retained)) });
  }
  const ranges = Object.fromEntries(["rolling", "disjoint"].map((mode) => [mode,
    Object.fromEntries(POLICIES.map((key) => {
      const values = blocks.map((block) => block[mode].meanWholeBps[key]).filter(Number.isFinite);
      return [key, { scoredBlocks: values.length, blocksAboveArrival: values.filter((v) => v > 0).length,
        worstMeanWholeBps: values.length ? Math.min(...values) : null,
        bestMeanWholeBps: values.length ? Math.max(...values) : null }];
    }))]));
  return { blockYears: 5, blocks, ranges };
}

function summarizeCalendarPhases(windows, rule) {
  const phasesByYear = new Map();
  for (const row of windows) {
    const year = row.from.slice(0, 4);
    if (!phasesByYear.has(year)) phasesByYear.set(year, new Set());
    phasesByYear.get(year).add(row.from.slice(5, 7));
  }
  // Give every start month the same history, including the same number of end-of-sample windows.
  const commonYears = new Set([...phasesByYear].filter(([, months]) => months.size === MONTHS.length).map(([year]) => year));
  const sharedHistory = windows.filter((row) => commonYears.has(row.from.slice(0, 4)));
  const byStartMonth = Object.fromEntries(MONTHS.map((month) => {
    const rows = sharedHistory.filter((row) => row.from.slice(5, 7) === month);
    return [month, { rolling: summarize(rows), disjoint: summarize(disjoint(rows)) }];
  }));
  const rangeByAnchorMonth = Object.fromEntries(["rolling", "disjoint"].map((mode) => [mode,
    Object.fromEntries(POLICIES.map((key) => {
      const values = Object.values(byStartMonth).map((row) => row[mode].policies[key].meanWholeBps).filter(Number.isFinite);
      return [key, { anchorMonthsWithData: values.length, anchorMonthsAboveArrival: values.filter((v) => v > 0).length,
        worstMeanWholeBps: values.length ? Math.min(...values) : null,
        bestMeanWholeBps: values.length ? Math.max(...values) : null }];
    }))]));
  return { commonFromYears: [...commonYears].map(Number), excludedPartialYears: phasesByYear.size - commonYears.size,
    matchedRolling: summarize(sharedHistory), byStartMonth, rangeByAnchorMonth,
    ...(rule ? { fiveYearOmissions: omitFiveYearBlocks(sharedHistory, rule.fromYear, rule.through) } : {}) };
}

function buildTopUpLocalDip(options) {
  if ((options.reservePercent !== undefined && options.reservePercent !== 50) ||
      (options.waitSessions !== undefined && options.waitSessions !== WAIT)) {
    throw new Error("This research candidate fixes 50% reserve and a 22-session deadline");
  }
  const { open, observedPrices, rule } = prepareExtraAllocation({ ...options, reservePercent: 50, waitSessions: WAIT });
  const { extraPercent = 25, initialMonths = 24, allCalendarMonths = false } = options;
  if (typeof allCalendarMonths !== "boolean") throw new Error("allCalendarMonths must be boolean");
  if (!Number.isInteger(extraPercent) || extraPercent < 1 || extraPercent > 100 ||
      !Number.isInteger(initialMonths) || initialMonths < 0 || initialMonths > 120 ||
      Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length || rule.cashAnnualYieldPercent !== 0) {
    throw new Error("Use synthetic funding, no pre-subtracted DCA, and zero cash yield");
  }
  const coreCents = rule.budgetCents, lot = Math.floor(coreCents * extraPercent / 100);
  if (Math.floor(lot / 2) < rule.minOrderCents) throw new Error("Both halves must meet the order minimum");
  const labeled = priorCloses(open, options.market);
  const horizons = [5, 10].map((years) => {
    const windows = [], skipped = [];
    for (const { from, until } of cohortBounds(rule.fromYear, rule.through, years, allCalendarMonths)) {
      const first = open.findIndex((row) => row.date >= from);
      const end = open.findIndex((row) => row.date >= until);
      if (first < 0 || end <= first || !open[end - 1 + 63]) continue;
      const days = open.slice(first, end + 63).map((row) => row.date < until ? row : { ...row, deposit: false });
      if (days.filter((row) => row.deposit).length !== years * 12) continue;
      const room = allocateCoreHeadroom(days, coreCents, rule.minOrderCents);
      if (!room) { skipped.push({ from, reason: "unknown_shared_quota" }); continue; }
      const nav = { rows: observedPrices, endIndex: days.at(-1).navIndex };
      const sim = (policy, plan, amount, delayPlan) => simulateExtraAllocation(policy, plan, nav,
        { ...rule, budgetCents: amount, delayPlan });
      const extra = (policy, lags) => sim(policy, room.remainingDays, lot, lags);
      const lags = localDipPlan(days, labeled.slice(first, end + 63));
      const deposits = days.flatMap((day, i) => day.deposit ? [i] : []);
      const early = deposits.flatMap((i, j) => lags[j] < WAIT ? [[i, i + lags[j]]] : []);
      const cheaper = rule.capMode === "unlimited" && early.length ? early.filter(([a, b]) =>
        observedPrices[days[b].navIndex].nav < observedPrices[days[a].navIndex].nav).length / early.length * 100 : null;
      const arrival = extra("arrival").endingValueCents;
      const core = sim("arrival", days, coreCents).endingValueCents;
      const initial = initialMonths * coreCents * observedPrices[nav.endIndex].nav / observedPrices[days[0].navIndex].nav;
      const baseline = core + initial + arrival;
      const local = extra("calendarReserve", lags);
      const results = { fixedWait: extra("calendarReserve"), oldPeakReview: extra("review15And20"), localDip: local };
      const policies = Object.fromEntries(Object.entries(results).map(([key, row]) => {
        if (row.status !== "scored" || row.contributions !== years * 12 * lot) throw new Error("Matched funding is required");
        return [key, { deltaWholeBps: (row.endingValueCents - arrival) / baseline * 10000,
          deltaExtraBps: (row.endingValueCents - arrival) / arrival * 10000,
          uninvestedPercent: (row.contributions - row.investedCents) / row.contributions * 100 }];
      }));
      // Rotations use realized future waits and are diagnostic only, never a production timing rule.
      const rotatedValue = rule.capMode === "unlimited" ? average(seasonalRotations(lags)
        .map((schedule) => extra("calendarReserve", schedule).endingValueCents)) : null;
      let uncappedTailAttribution = null;
      if (rule.capMode === "unlimited") {
        uncappedTailAttribution = attributeUncappedTail({ deals: days.map(({ navIndex }) => observedPrices[navIndex].nav),
          deposits, lags, lot });
        for (const [key, delta] of [
          ["vsArrivalBps", policies.localDip.deltaExtraBps],
          ["vsFixedWaitBps", policies.localDip.deltaExtraBps - policies.fixedWait.deltaExtraBps]
        ]) {
          const attributed = RELEASE_GROUPS.reduce((sum, group) => sum + uncappedTailAttribution[group][key], 0);
          if (!Number.isFinite(attributed) || !Number.isFinite(delta) || Math.abs(attributed - delta) > 1e-7) {
            throw new Error("Uncapped tail contributions do not match the settled portfolio result");
          }
        }
      }
      windows.push({ from, until, mark: days.at(-1).date, earlyReleasePercent: early.length / lags.length * 100,
        meanReleaseLag: mean(lags), cheaperNavAmongEarlyReleasesPercent: cheaper, policies, uncappedTailAttribution,
        localVersusRotatedWholeBps: rotatedValue === null ? null :
          (local.endingValueCents - rotatedValue) / baseline * 10000 });
    }
    return { years, rolling: summarize(windows), disjoint: summarize(disjoint(windows)), skipped, windows,
      ...(allCalendarMonths ? { calendarPhases: summarizeCalendarPhases(windows, rule) } : {}) };
  });
  return { version: "top-up-local-dip-v1", researchOnly: true, rule: { ...rule, extraPercent, initialMonths,
    discountFromKnownClosePercent: DISCOUNT, settlementSessions: 63, allCalendarMonths }, horizons };
}

module.exports = { buildTopUpLocalDip, priorCloses, localDipPlan, seasonalRotations, summarizeCalendarPhases, omitFiveYearBlocks,
  attributeUncappedTail };
