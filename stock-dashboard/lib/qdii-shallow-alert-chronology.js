const { EPS, mean, group, prepareReplay, priceWindow } = require("./qdii-shallow-alert-ledger");

const PUBLICATION_BUFFER = 2;
const MIN_TRAINING_BLOCKS = 3;

function lagBeforeAlert(rows, alert) {
  const blocks = group(rows.filter(({ availableDate }) => availableDate && availableDate < alert));
  if (blocks.length < MIN_TRAINING_BLOCKS) return { trainingBlocks: blocks.length, fixedLag: null };
  const target = mean(blocks.map(({ rows: block }) => mean(block.map(({ releaseLag }) => releaseLag))));
  const floor = Math.floor(target);
  return { trainingBlocks: blocks.length, fixedLag: target - floor > 0.5 + EPS ? floor + 1 : floor };
}

function summarize(rows) {
  const blocks = group(rows);
  const measures = ["candidateEdgePercent", "fixedEdgePercent", "versusFixedPoints"];
  return { matchedWindows: rows.length, blocks: blocks.length,
    ...Object.fromEntries(measures.map((key) => {
      const scores = blocks.map(({ rows: block }) => mean(block.map((row) => row[key])));
      return [key, { mean: mean(scores), positiveBlocks: scores.filter((x) => x > EPS).length,
        omitBest: scores.length > 1 ? mean(scores.toSorted((a, b) => a - b).slice(0, -1)) : null }];
    })) };
}

function studyQdiiShallowAlertChronology({ rows, protocol, report }) {
  const { matched, capacity } = prepareReplay(rows, protocol, report);
  return { scope: "historical_prior_only_blind_control_not_adoption", minTrainingBlocks: MIN_TRAINING_BLOCKS,
    publicationBufferDealingDays: PUBLICATION_BUFFER, lots: Object.fromEntries(Object.entries(report.lots).map(([size, lot]) => {
      const principal = Number(size);
      const events = matched(lot).map((event) => ({ ...event,
        availableDate: rows[event.mark + PUBLICATION_BUFFER]?.date ?? null }));
      const comparisons = events.map(({ alert, firstOpen, markDate, first, mark, releaseLag, outcomes }) => {
        const rule = lagBeforeAlert(events, alert);
        return { alert, firstOpen, markDate, releaseLag, ...rule, comparisons: rule.fixedLag === null ? null :
          Object.fromEntries(Object.entries(capacity).map(([mode, book]) => {
            const replay = (lag) => priceWindow(book, first, mark, principal, protocol, lag, report.shiftPremiumBps)?.edgePercent ?? null;
            const candidate = replay(releaseLag);
            if (candidate === null || Math.abs(candidate - outcomes[mode].navEdgePercent) > EPS) {
              throw new Error("Prior-only control must reproduce the original candidate ledger");
            }
            const fixed = replay(rule.fixedLag);
            return [mode, fixed === null ? null : { candidateEdgePercent: candidate, fixedEdgePercent: fixed,
              versusFixedPoints: candidate - fixed }];
          })) };
      });
      const ready = comparisons.filter(({ comparisons: result }) => result);
      const common = ready.filter(({ comparisons: result }) => Object.values(result).every(Boolean));
      return [size, { originalMatched: events.length, insufficientHistory: events.length - ready.length,
        unmatchedControl: ready.length - common.length, events: comparisons,
        summary: Object.fromEntries(Object.keys(capacity).map((mode) => [mode, summarize(common.map((row) =>
          ({ ...row, ...row.comparisons[mode] })))])) }];
    })) };
}

module.exports = { lagBeforeAlert, studyQdiiShallowAlertChronology };
