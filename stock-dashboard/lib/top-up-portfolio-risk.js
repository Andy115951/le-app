const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");
const { allocateCoreHeadroom } = require("./top-up-portfolio-impact");

const POLICIES = ["arrival", "calendarReserve", "review15And20", "review10To20", "monthly10"];
const SPLITS = [0, 25, 50, 75, 100];
const EPSILON = 1e-8;
const startYear = (year) => `${year}-01-01`;
const average = (values) => values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null;
const round = (value) => value === null ? null : Number(value.toFixed(4));
const mean = (values) => round(average(values));

function measurePortfolio(days, prices, { coreCents, extraCents, initialCents, reserveCents, releaseLags,
  purchaseFeeBps, minOrderCents }) {
  const release = new Map();
  let order = 0;
  for (const [i, day] of days.entries()) {
    if (!day.deposit) continue;
    const lag = releaseLags[order++];
    if (!Number.isInteger(lag) || lag < 0 || !days[i + lag]) throw new Error("Unsettled or missing monthly release");
    const at = i + lag;
    release.set(at, (release.get(at) ?? 0) + reserveCents);
  }
  if (order !== releaseLags.length) throw new Error("Release schedule and funded months disagree");
  const feeRatio = 1 + purchaseFeeBps / 10000;
  const first = days[0].navIndex, last = days.at(-1).navIndex;
  const heldUnits = initialCents / prices[first].nav;
  let coreUnits = 0, extraUnits = 0, corePaid = 0, extraPaid = 0, coreCash = 0, extraCash = 0, extraReady = 0;
  let wealth = initialCents, unit = 1, peak = 1, worst = 0, trough = first, dayCursor = 0;
  const drawdowns = [];
  for (let i = first; i <= last; i++) {
    const nav = prices[i].nav;
    const prior = (heldUnits + coreUnits + extraUnits) * nav + coreCash + extraCash;
    if (wealth > 0) unit *= prior / wealth;
    const day = days[dayCursor];
    let funding = 0;
    if (day?.navIndex === i) {
      if (day.deposit) {
        funding = coreCents + extraCents;
        coreCash += coreCents;
        extraCash += extraCents;
        extraReady += extraCents - reserveCents;
      }
      extraReady += release.get(dayCursor) ?? 0;
      dayCursor++;
      const { headroom } = day;
      if (headroom === null) throw new Error("Shared quota is unknown");
      const coreRequest = Math.min(coreCash, headroom);
      const coreFill = coreRequest >= minOrderCents ? coreRequest : 0;
      corePaid += coreFill;
      coreCash -= coreFill;
      coreUnits += coreFill / feeRatio / nav;
      const extraRequest = Math.min(extraReady, headroom - coreFill);
      const extraFill = extraRequest >= minOrderCents ? extraRequest : 0;
      extraPaid += extraFill;
      extraCash -= extraFill;
      extraReady -= extraFill;
      extraUnits += extraFill / feeRatio / nav;
    }
    wealth = (heldUnits + coreUnits + extraUnits) * nav + coreCash + extraCash;
    // New deposits buy portfolio units at the prevailing mark, not at the starting unit price.
    if (prior + funding > 0) unit *= wealth / (prior + funding);
    peak = Math.max(peak, unit);
    const drawdown = (unit / peak - 1) * 100;
    drawdowns.push(drawdown);
    if (drawdown < worst - EPSILON) { worst = drawdown; trough = i; }
  }
  return { wealth, corePaid, extraPaid, corePending: coreCash, extraPending: extraCash,
    maxDrawdownPercent: worst, trough: prices[trough].date, drawdowns, troughOffset: trough - first };
}

function disjoint(windows) {
  let mark = "";
  return windows.filter((row) => {
    if (row.from <= mark) return false;
    mark = row.mark;
    return true;
  });
}

function summarize(windows) {
  return { windows: windows.length, policies: Object.fromEntries(POLICIES.map((name) => {
    const rows = windows.map((row) => row.policies[name]);
    return [name, {
      meanMaxDrawdownPercent: mean(rows.map((row) => row.maxDrawdownPercent)),
      meanDrawdownImprovementPoints: mean(rows.map((row) => row.drawdownImprovementPoints)),
      meanImprovementAtBenchmarkTroughPoints: mean(rows.map((row) => row.improvementAtBenchmarkTroughPoints)),
      meanTerminalDeltaBps: mean(rows.map((row) => row.terminalDeltaBps)),
      windowsWithSmallerDrawdown: rows.filter((row) => row.drawdownImprovementPoints > EPSILON).length,
      windowsWithHigherTerminalValue: rows.filter((row) => row.terminalDeltaBps > EPSILON).length,
      windowsWithBoth: rows.filter((row) => row.drawdownImprovementPoints > EPSILON && row.terminalDeltaBps > EPSILON).length
    }];
  })) };
}

function buildTopUpPortfolioRisk(options) {
  const { open, observedPrices, rule } = prepareExtraAllocation(options);
  const { extraPercent = 25, initialMonths = 24 } = options;
  if (!Number.isInteger(extraPercent) || extraPercent < 1 || extraPercent > 100 ||
      !Number.isInteger(initialMonths) || initialMonths < 0 || initialMonths > 120) {
    throw new Error("Invalid synthetic extra funding or starting position");
  }
  if (rule.cashAnnualYieldPercent !== 0 || Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length) {
    throw new Error("Supply no modeled cash yield or pre-subtracted DCA for the portfolio path");
  }
  const coreCents = rule.budgetCents, extraCents = Math.floor(coreCents * extraPercent / 100);
  const reserveCents = Math.floor(extraCents * rule.reservePercent / 100);
  if (extraCents < rule.minOrderCents) throw new Error("Extra funding is below the order minimum");
  const settlement = Math.max(rule.waitSessions, 63);
  const horizons = [5, 10].map((years) => {
    const windows = [], skipped = [];
    for (let year = rule.fromYear; startYear(year + years) <= rule.through; year++) {
      const from = startYear(year), until = startYear(year + years);
      const first = open.findIndex((day) => day.date >= from);
      const end = open.findIndex((day) => day.date >= until);
      if (first < 0 || end <= first || !open[end - 1 + settlement]) continue;
      const days = open.slice(first, end + settlement).map((day) => day.date < until ? day : { ...day, deposit: false });
      if (days.filter((day) => day.deposit).length !== years * 12) continue;
      const room = allocateCoreHeadroom(days, coreCents, rule.minOrderCents);
      if (!room) { skipped.push({ from, reason: "unknown_shared_quota" }); continue; }
      const nav = { rows: observedPrices, endIndex: days.at(-1).navIndex };
      const core = simulateExtraAllocation("arrival", days, nav, { ...rule, budgetCents: coreCents });
      const initialCents = initialMonths * coreCents;
      const held = initialCents * observedPrices[nav.endIndex].nav / observedPrices[days[0].navIndex].nav;
      const runs = Object.fromEntries(POLICIES.map((key) => {
        const extra = simulateExtraAllocation(key, room.remainingDays, nav,
          { ...rule, budgetCents: extraCents, trackSchedule: true });
        const path = measurePortfolio(days, observedPrices, { ...rule, coreCents, extraCents, initialCents,
          reserveCents: key === "arrival" ? 0 : reserveCents, releaseLags: extra.releaseLags });
        const expected = held + core.endingValueCents + extra.endingValueCents;
        if (path.corePaid !== core.investedCents || path.extraPaid !== extra.investedCents ||
            Math.abs(path.wealth - expected) > expected * EPSILON) {
          throw new Error("Combined mark-to-market path does not reconcile with separate cash-flow sleeves");
        }
        return [key, path];
      }));
      const benchmark = runs.arrival;
      const policies = Object.fromEntries(Object.entries(runs).map(([key, path]) => [key, {
        terminalDeltaBps: (path.wealth - benchmark.wealth) / benchmark.wealth * 10000,
        maxDrawdownPercent: path.maxDrawdownPercent, trough: path.trough,
        drawdownImprovementPoints: path.maxDrawdownPercent - benchmark.maxDrawdownPercent,
        improvementAtBenchmarkTroughPoints: path.drawdowns[benchmark.troughOffset] - benchmark.maxDrawdownPercent,
        corePendingCents: path.corePending, extraPendingCents: path.extraPending
      }]));
      windows.push({ from, until, mark: days.at(-1).date, policies });
    }
    return { years, rolling: summarize(windows), disjoint: summarize(disjoint(windows)), windows, skipped };
  });
  return { version: "top-up-portfolio-risk-v1", researchOnly: true,
    rule: { ...rule, extraPercent, initialMonths, settlementSessions: settlement }, horizons };
}

function acceptableDrawdownPreference(rows) {
  if (!rows.length) return null;
  let min = 0, max = Infinity;
  // Every row must satisfy terminal bps + preference * drawdown points >= 0.
  for (const { terminalDeltaBps: terminal, drawdownImprovementPoints: drawdown } of rows) {
    if (Math.abs(drawdown) <= EPSILON) {
      if (terminal < -EPSILON) return { status: "infeasible" };
      continue;
    }
    const limit = -terminal / drawdown;
    if (drawdown > 0) min = Math.max(min, limit);
    else max = Math.min(max, limit);
    if (min > max) return { status: "infeasible" };
  }
  return { status: "feasible", min, max: Number.isFinite(max) ? Math.max(0, max) : null };
}

function summarizeSplits(windows, keys) {
  const fullyDeployed = windows.filter(({ fullyDeployed }) => fullyDeployed);
  const candidates = Object.fromEntries(keys.map((key) => {
    const rows = fullyDeployed.map(({ strategies }) => strategies[key]);
    const meanTerminalDeltaBps = average(rows.map(({ terminalDeltaBps }) => terminalDeltaBps));
    const meanDrawdownImprovementPoints = average(rows.map(({ drawdownImprovementPoints }) => drawdownImprovementPoints));
    return [key, {
      meanTerminalDeltaBps,
      meanDrawdownImprovementPoints,
      beatEarliestOnBoth: rows.filter(({ terminalDeltaBps, drawdownImprovementPoints }) =>
        terminalDeltaBps > EPSILON && drawdownImprovementPoints > EPSILON).length,
      breakEvenDrawdownPreference: {
        mean: acceptableDrawdownPreference(rows.length ? [{ terminalDeltaBps: meanTerminalDeltaBps,
          drawdownImprovementPoints: meanDrawdownImprovementPoints }] : []),
        everyWindow: acceptableDrawdownPreference(rows)
      }
    }];
  }));
  const points = Object.entries(candidates);
  const nondominated = fullyDeployed.length ? points.filter(([key, a]) => !points.some(([other, b]) =>
    other !== key && b.meanTerminalDeltaBps >= a.meanTerminalDeltaBps - EPSILON &&
    b.meanDrawdownImprovementPoints >= a.meanDrawdownImprovementPoints - EPSILON &&
    (b.meanTerminalDeltaBps > a.meanTerminalDeltaBps + EPSILON ||
      b.meanDrawdownImprovementPoints > a.meanDrawdownImprovementPoints + EPSILON))).map(([key]) => key) : [];
  return { windows: windows.length, matchedFullDeploymentWindows: fullyDeployed.length,
    excludedPendingWindows: windows.length - fullyDeployed.length,
    candidates: Object.fromEntries(points.map(([key, entry]) => [key, { ...entry,
      meanTerminalDeltaBps: round(entry.meanTerminalDeltaBps),
      meanDrawdownImprovementPoints: round(entry.meanDrawdownImprovementPoints) }])),
    nondominated };
}

function buildTopUpSplitSweep(options) {
  const reports = SPLITS.map((reservePercent) => buildTopUpPortfolioRisk({ ...options, reservePercent }));
  const keys = ["arrival", ...SPLITS.slice(1).flatMap((split) => POLICIES.slice(1).map((policy) => `${split}/${policy}`))];
  const base = reports[0];
  const horizons = base.horizons.map(({ years, windows }, i) => {
    if (reports.some((report) => report.horizons[i].windows.length !== windows.length)) {
      throw new Error("Reserve fraction changed the available risk windows");
    }
    const paired = windows.map(({ from, until, mark, policies }, j) => {
      const reference = policies.arrival;
      const same = reports.map((report) => report.horizons[i].windows[j]);
      if (same.some((row) => row.from !== from || row.until !== until || row.mark !== mark ||
          JSON.stringify(row.policies.arrival) !== JSON.stringify(reference))) {
        throw new Error("Reserve fraction changed the common dates or earliest benchmark");
      }
      const strategies = { arrival: reference };
      for (const [k, split] of SPLITS.entries()) {
        for (const policy of POLICIES.slice(1)) {
          const result = same[k].policies[policy];
          if (result.corePendingCents !== reference.corePendingCents) throw new Error("Waiting changed regular DCA");
          if (split) strategies[`${split}/${policy}`] = result;
        }
      }
      const fullyDeployed = reference.corePendingCents === 0 &&
        Object.values(strategies).every(({ extraPendingCents }) => extraPendingCents === 0);
      return { from, mark, fullyDeployed, strategies };
    });
    return { years, rolling: summarizeSplits(paired, keys), disjoint: summarizeSplits(disjoint(paired), keys), windows: paired };
  });
  const { reservePercent: _varied, ...common } = base.rule;
  return { version: "top-up-split-sweep-v1", scope: "matched_historical_full_deployment_no_adoption",
    reservePercents: SPLITS, rule: common, horizons };
}

module.exports = { buildTopUpPortfolioRisk, buildTopUpSplitSweep, measurePortfolio, acceptableDrawdownPreference };
