const { EPS, mean, group, prepareReplay, priceWindow } = require("./qdii-shallow-alert-ledger");

const OFFSETS = [0, 1, 2, 3, 4, 5];

function profile(events, common, mode) {
  const blocks = group(common);
  const blockMeans = (value) => blocks.map(({ rows }) => mean(rows.map(value)));
  const byOffset = OFFSETS.map((offset) => {
    const scores = blockMeans(({ paths }) => paths[mode][offset].edgePercent);
    return { offset, unmatchedInMode: events.filter(({ paths }) => !paths[mode][offset]).length,
      releaseAlreadyReached: common.filter(({ releaseLag }) => releaseLag <= offset).length,
      changedFills: common.filter(({ paths }) => paths[mode][offset].changedFills).length,
      positiveBlocks: scores.filter((x) => x > EPS).length,
      edgeVsSameArrivalEarliestPercent: mean(scores),
      omitBestBlockPercent: scores.length > 1 ? mean(scores.toSorted((a, b) => a - b).slice(0, -1)) : null,
      arrivalAloneVsOnTimeEarliestPercent: mean(blockMeans(({ paths }) => paths[mode][offset].arrivalAlonePercent)) };
  });
  const values = ({ paths }) => paths[mode].map(({ edgePercent }) => edgePercent);
  const onTime = byOffset[0].edgeVsSameArrivalEarliestPercent;
  const worstOnePenalty = blocks.flatMap(({ rows }) => rows.map((row) => {
    const edges = values(row);
    return (Math.min(...edges) - edges[0]) / rows.length / blocks.length;
  }));
  return { matchedWindows: common.length, blocks: blocks.length, byOffset,
    worstOneDelayedArrivalPercent: blocks.length ? onTime + Math.min(0, ...worstOnePenalty) : null,
    worstArrivalPerAlertPercent: mean(blockMeans((row) => Math.min(...values(row)))) };
}

function studyQdiiShallowAlertArrival({ rows, protocol, report }) {
  const { matched, capacity } = prepareReplay(rows, protocol, report);
  return { scope: "historical_shallow_alert_funding_arrival_stress_not_adoption", offsets: OFFSETS,
    lots: Object.fromEntries(Object.entries(report.lots).map(([size, lot]) => {
      const events = matched(lot).map(({ alert, first, mark, firstOpen, markDate, releaseLag, outcomes }) => {
        const paths = Object.fromEntries(Object.entries(capacity).map(([mode, book]) => {
          const replay = (offset) => priceWindow(book, first + offset, mark, Number(size), protocol,
            Math.max(0, releaseLag - offset), report.shiftPremiumBps);
          const onTime = replay(0);
          if (!onTime || Math.abs(onTime.edgePercent - outcomes[mode].navEdgePercent) > EPS) {
            throw new Error("Arrival stress must reproduce the original on-time candidate ledger");
          }
          return [mode, OFFSETS.map((offset) => {
            const path = offset ? replay(offset) : onTime;
            if (!path) return null;
            return { ...path, arrivalAlonePercent: 100 * (path.earliestUnits / onTime.earliestUnits - 1) };
          })];
        }));
        return { alert, firstOpen, markDate, releaseLag, paths };
      });
      const common = events.filter(({ paths }) => Object.values(paths).every((lanes) => lanes.every(Boolean)));
      return [size, { originalMatched: events.length, droppedForIncompletePaths: events.length - common.length, events,
        summary: Object.fromEntries(Object.keys(capacity).map((mode) => [mode, profile(events, common, mode)])) }];
    })) };
}

module.exports = { OFFSETS, studyQdiiShallowAlertArrival };
