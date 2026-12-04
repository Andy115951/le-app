const { EPS, mean, group, prepareReplay, priceWindow } = require("./qdii-shallow-alert-ledger");
const { OFFSETS } = require("./qdii-shallow-alert-arrival");

const FRACTIONS = Array.from({ length: 101 }, (_, i) => i);
const maximum = (rows, key) => rows.reduce((best, row) => row[key] !== null &&
  (!best || row[key] > best[key] + EPS) ? row : best, null);

function reserveAtArrival({ principal, reservePercent, minOrderCents, lag }) {
  const tail = Math.floor(principal * reservePercent / 100);
  const head = principal - tail;
  if (lag && ((tail && tail < minOrderCents) || (head && head < minOrderCents))) return 0;
  return reservePercent;
}

function summarize(events, common, mode, guarded) {
  const blocks = group(common);
  const blockMeans = (value) => blocks.map(({ rows }) => mean(rows.map(value)));
  const byFraction = FRACTIONS.map((reservePercent) => {
    const byOffset = OFFSETS.map((offset) => {
      const scores = blockMeans(({ edges }) => edges[mode][reservePercent][offset]);
      return { offset, meanEdgePercent: mean(scores), omitBestBlockPercent: scores.length > 1 ?
        mean(scores.toSorted((a, b) => a - b).slice(0, -1)) : null };
    });
    return { reservePercent, onTimePercent: byOffset[0].meanEdgePercent,
      weakestOffsetPercent: blocks.length ? Math.min(...byOffset.map(({ meanEdgePercent }) => meanEdgePercent)) : null,
      weakestOffsetOmitBestPercent: blocks.length > 1 ?
        Math.min(...byOffset.map(({ omitBestBlockPercent }) => omitBestBlockPercent)) : null,
      ...(guarded ? { pathsUsingEarliestFallback: events.reduce((count, { fallback }) => count + fallback[reservePercent], 0) } : {}),
      unmatchedWindows: events.filter(({ edges }) => edges[mode][reservePercent].some((x) => x === null)).length,
      byOffset };
  });
  // A separate hindsight ceiling can choose one fraction per alert before its worst offset is scored.
  const adaptiveHindsightWorstArrivalPercent = mean(blockMeans(({ edges }) =>
    Math.max(...edges[mode].map((paths) => Math.min(...paths)))));
  return { commonWindows: common.length, blocks: blocks.length,
    bestOnTime: maximum(byFraction, "onTimePercent")?.reservePercent ?? null,
    bestAllOffsets: maximum(byFraction, "weakestOffsetPercent")?.reservePercent ?? null,
    bestAllOffsetsOmitBest: maximum(byFraction, "weakestOffsetOmitBestPercent")?.reservePercent ?? null,
    adaptiveHindsightWorstArrivalPercent, byFraction };
}

function studyQdiiShallowAlertFractions({ rows, protocol, report, includeGuardedCases = false }) {
  const { matched, capacity } = prepareReplay(rows, protocol, report);
  return { scope: "historical_shallow_alert_one_point_fraction_grid_not_adoption", offsets: OFFSETS,
    lots: Object.fromEntries(Object.entries(report.lots).map(([size, lot]) => {
      const events = matched(lot).map(({ alert, first, mark, markDate, releaseLag, outcomes }) => {
        const principal = Number(size);
        const guarded = FRACTIONS.map((reservePercent) => OFFSETS.map((offset) => reserveAtArrival({ principal,
          reservePercent, minOrderCents: rows[first + offset].minOrderCents, lag: Math.max(0, releaseLag - offset) })));
        const edges = Object.fromEntries(Object.entries(capacity).map(([mode, book]) => {
          const surface = FRACTIONS.map((reservePercent) => OFFSETS.map((offset) => priceWindow(book, first + offset, mark,
            principal, { ...protocol, reservePercent }, Math.max(0, releaseLag - offset), report.shiftPremiumBps)?.edgePercent ?? null));
          if (surface[50][0] === null || Math.abs(surface[50][0] - outcomes[mode].navEdgePercent) > EPS) {
            throw new Error("A 50% on-time replay must reproduce the original candidate ledger");
          }
          return [mode, surface];
        }));
        const protectedEdges = Object.fromEntries(Object.entries(edges).map(([mode, surface]) => [mode,
          guarded.map((reserves) => reserves.map((reserve, offset) => surface[reserve][offset]))]));
        const fallback = guarded.map((reserves, requested) => reserves.filter((reserve) => reserve !== requested).length);
        return { alert, markDate, edges, protectedEdges, fallback,
          ...(includeGuardedCases ? { availableDate: rows[mark + 2]?.date ?? null } : {}) };
      });
      const settled = ({ edges }) => Object.values(edges).every((surface) =>
        surface.every((paths) => paths.every((x) => x !== null)));
      const screen = (selected, guarded) => {
        const common = selected.filter(settled);
        return { droppedForIncompleteGrid: selected.length - common.length,
          byCapacity: Object.fromEntries(Object.keys(capacity).map((mode) => [mode, summarize(selected, common, mode, guarded)])) };
      };
      const guarded = events.map(({ protectedEdges, ...event }) => ({ ...event, edges: protectedEdges }));
      return [size, { originalMatched: events.length, unguarded: screen(events, false),
        minimumAware: screen(guarded, true), ...(includeGuardedCases ? { guardedCases: guarded.filter(settled) } : {}) }];
    })) };
}

module.exports = { reserveAtArrival, studyQdiiShallowAlertFractions };
