const { isDate } = require("./drawdown-vxn-study");
const { scanShallowEpisodes, groupDecisionWindows } = require("./top-up-alert-split");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { fillTrace } = require("./top-up-burst-study");
const { costExposure, netEdge } = require("./top-up-joint-friction");

const WAIT = 22, BUFFER = 5, PREMIUM = 10, EPS = 1e-8;
const CUTOFFS = { onTime: [0, 0], entryLate: [1, 0], tailLate: [0, 1], bothLate: [1, 1] };
const mean = (xs) => xs.length ? xs.reduce((sum, n) => sum + n, 0) / xs.length : null;
const ordered = (rows, field) => rows.length && rows.every((row, i) => isDate(row.date)
  && Number.isFinite(row[field]) && row[field] > 0 && (!i || row.date > rows[i - 1].date));

function compareDatedFills(plan, earliest, delay) {
  const ledger = plan.map(({ date, nav }, i) =>
    ({ date, nav, earliestCents: earliest.amounts[i], candidateCents: delay.amounts[i] }));
  const { earliestUnits, candidateUnits, movedUnits } = costExposure(ledger);
  return netEdge(100 * (candidateUnits / earliestUnits - 1), movedUnits / earliestUnits, 0, PREMIUM, 0);
}

function replayPair(plan, size, protocol, lag, market) {
  const earliest = fillTrace(plan, size, protocol);
  const delayed = fillTrace(plan, size, protocol, [lag]);
  if (earliest.invested !== size || delayed.invested !== size) return null;
  const repriced = plan.map((row) => ({ ...row, nav: market.get(row.date) }));
  const hasSameDateIndex = repriced.every(({ nav }) => Number.isFinite(nav) && nav > 0);
  return {
    navEdgePercent: compareDatedFills(plan, earliest, delayed),
    indexOnFundCalendarEdgePercent: hasSameDateIndex ? compareDatedFills(repriced, earliest, delayed) : null,
    changedFills: earliest.amounts.some((n, i) => n !== delayed.amounts[i])
  };
}

function summarize(rows, edge) {
  const blocks = groupDecisionWindows(rows);
  const values = blocks.map((block) => mean(block.rows.map(edge)));
  return { matched: rows.length, blocks: blocks.length, meanEdgePercent: mean(values),
    worstDropOneBlockPercent: values.length >= 2 ? mean(values.toSorted((a, b) => a - b).slice(0, -1)) : null };
}

function stressSummary(rows, mode) {
  const scored = rows.filter(({ cutoffPaths }) => Object.keys(CUTOFFS).every((key) => cutoffPaths[mode][key]));
  const blocks = groupDecisionWindows(scored);
  const value = (row, key) => row.cutoffPaths[mode][key].navEdgePercent;
  const means = Object.fromEntries(Object.keys(CUTOFFS).map((key) => [key, summarize(scored, (row) => value(row, key))]));
  const baseline = means.onTime.meanEdgePercent;
  const pathPenalty = (key) => blocks.flatMap(({ rows: block }) => block.map((row) =>
    (value(row, key) - value(row, "onTime")) / block.length / blocks.length));
  const single = (keys) => blocks.length ? baseline + Math.min(0, ...keys.flatMap(pathPenalty)) : null;
  return { checkedWindows: rows.length, unmatchedAnyPath: rows.length - scored.length, paths: means,
    worstOneEntryMissPercent: single(["entryLate"]), worstOneTailMissPercent: single(["tailLate"]),
    worstOneAlertAnyMissPercent: single(["entryLate", "tailLate", "bothLate"]) };
}

function studyQdiiShallowAlertTransfer({ market, rows, protocol, from, capacityMode, lotSizes = [4000, 80000], includeCutoffs = false }) {
  if (!ordered(market, "adjustedClose") || !ordered(rows, "nav") || !isDate(from) || rows[0].date < from ||
      rows.at(-1).date > market.at(-1).date || !["announced", "constant200"].includes(capacityMode) ||
      protocol.reservePercent !== 50 || protocol.waitSessions !== WAIT ||
      !lotSizes.length || lotSizes.some((n) => !Number.isSafeInteger(n) || n <= 1)) {
    throw new Error("Need verified histories and unchanged first-alert half-lot rules");
  }
  const indexPrices = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  let observed = -1;
  const prior = rows.map(({ date, priorCloseDate, grossCents, minOrderCents }) => {
    while (market[observed + 1]?.date < date) observed++;
    if (observed < 0 || (priorCloseDate !== undefined && priorCloseDate !== market[observed].date) ||
        !Number.isSafeInteger(grossCents) || grossCents < 0 || !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0) {
      throw new Error("Each modeled opening needs the exact preceding index close and checked dealing terms");
    }
    return observed;
  });
  const pending = [];
  const windows = scanShallowEpisodes(market).flatMap(({ hits, recoveredAt }) => {
    const signal = hits.get(7.5);
    if (signal === undefined || market[signal].date < from) return [];
    const alert = market[signal].date;
    const start = prior.findIndex((i) => i >= signal);
    const mark = start + WAIT + BUFFER;
    if (start < 0 || !rows[mark] || !market[signal + 1 + WAIT]) {
      pending.push({ alert, firstOpen: rows[start]?.date ?? null });
      return [];
    }
    const nextSignal = Math.min(hits.get(10) ?? Infinity, recoveredAt ?? Infinity);
    const lagAt = (funding) => {
      const lag = prior.slice(funding, funding + WAIT).findIndex((i) => i >= nextSignal);
      return lag < 0 ? WAIT : lag;
    };
    const firstIndexFill = signal + 1, indexRelease = Math.min(nextSignal, signal + WAIT) + 1;
    const indexNativeEdgePercent = indexRelease === firstIndexFill ? 0 : 50 *
      (market[firstIndexFill].adjustedClose / market[indexRelease].adjustedClose / (1 + PREMIUM / 10000) - 1);
    return [{ alert, start, mark, lag: lagAt(start), lateEntryLag: lagAt(start + 1), indexNativeEdgePercent }];
  });
  const capacity = { [capacityMode]: configureCapacity(rows, protocol, capacityMode),
    uncapped: configureCapacity(rows, protocol, "uncapped") };
  return { scope: "rmb_fund_shallow_alert_same_fills_valuation_transfer_not_orders",
    from, through: rows.at(-1).date, threshold: 7.5, targetThreshold: 10,
    waitDays: WAIT, settlementBuffer: BUFFER, shiftPremiumBps: PREMIUM, pending,
    lots: Object.fromEntries(lotSizes.map((size) => {
      const repricing = new Map();
      const events = windows.map(({ alert, start, mark, lag, lateEntryLag, indexNativeEdgePercent }) => {
        const cutoffPaths = {};
        const outcomes = Object.fromEntries(Object.entries(capacity).map(([mode, source]) => {
          const plan = source.slice(start, mark + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
          const cache = new Map();
          const price = (delay) => {
            if (!cache.has(delay)) cache.set(delay, replayPair(plan, size, protocol, delay, indexPrices));
            return cache.get(delay);
          };
          repricing.set(alert + ":" + mode, price);
          if (includeCutoffs) {
            cutoffPaths[mode] = Object.fromEntries(Object.entries(CUTOFFS).map(([key, [entryShift, tailShift]]) => {
              const requested = entryShift ? lateEntryLag : lag;
              const actual = requested > 0 ? requested + tailShift : 0;
              const execution = entryShift ? source.slice(start + entryShift, mark + 1)
                .map((row, i) => ({ ...row, i, deposit: i === 0 })) : plan;
              const priced = entryShift ? replayPair(execution, size, protocol, actual, indexPrices) : price(actual);
              return [key, priced && { ...priced, entryDate: execution[0].date, releaseDate: execution[actual].date, releaseLag: actual }];
            }));
          }
          return [mode, price(lag)];
        }));
        return { alert, markDate: rows[mark].date, firstOpen: rows[start].date, releaseLag: lag, indexNativeEdgePercent,
          outcomes, ...(includeCutoffs ? { cutoffPaths } : {}) };
      });
      // Group on actual dates, because US-session and fund-session indices are different units.
      const settled = events.filter(({ outcomes }) => Object.values(outcomes).every(Boolean));
      const common = settled.filter(({ outcomes }) =>
        Object.values(outcomes).every(({ indexOnFundCalendarEdgePercent }) => Number.isFinite(indexOnFundCalendarEdgePercent)))
        .map((row) => ({ ...row, signal: Date.parse(row.alert), mark: Date.parse(row.markDate) }));
      const summary = Object.fromEntries(Object.keys(capacity).map((mode) => [mode, {
        changedWindows: common.filter(({ outcomes }) => outcomes[mode].changedFills).length,
        fundNav: summarize(common, (row) => row.outcomes[mode].navEdgePercent),
        indexOnFundCalendar: summarize(common, (row) => row.outcomes[mode].indexOnFundCalendarEdgePercent),
        ...(includeCutoffs ? { cutoffStress: stressSummary(common, mode) } : {}),
        controls: (() => {
          const delays = common.map(({ releaseLag }) => releaseLag);
          const fixedRows = [], mixedRows = [];
          for (const row of common) {
            const price = repricing.get(row.alert + ":" + mode);
            const fixed = price(WAIT);
            if (fixed) fixedRows.push({ ...row, reference: fixed.navEdgePercent });
            const mixed = delays.map(price);
            if (mixed.every(Boolean)) mixedRows.push({ ...row, reference: mean(mixed.map((result) => result.navEdgePercent)) });
          }
          const score = (rows) => ({ reference: summarize(rows, ({ reference }) => reference),
            versusReference: summarize(rows, (row) => row.outcomes[mode].navEdgePercent - row.reference) });
          return { fixed22: score(fixedRows), sameDelayMix: score(mixedRows) };
        })()
      }]));
      return [size, { pairedAcrossCapacity: common.length, completedWindows: events.length,
        settledAcrossCapacity: settled.length, nativeIndex: summarize(common, (row) => row.indexNativeEdgePercent), summary, events }];
    })) };
}

module.exports = { studyQdiiShallowAlertTransfer };
