const { evaluateShortWait } = require("./qdii-southern-post-drop-forward");
const study = require("../research-protocols/qdii-southern-post-drop-forward-v1.json");

const EPS = 1e-8;
const summarize = (values) => ({
  count: values.length,
  mean: values.length ? values.reduce((sum, n) => sum + n, 0) / values.length : null,
  range: values.length ? [Math.min(...values), Math.max(...values)] : null,
  positive: values.filter((n) => n > EPS).length
});

function buildSouthernPostDropHistory({ capacity, from, model }) {
  const starts = capacity.flatMap(({ date, deposit }, index) =>
    deposit && (from.endsWith("-01") || date.slice(0, 7) !== from.slice(0, 7)) ? [index] : []);
  return { scope: "retrospective_reuse_not_forward_validation", protocolId: study.id,
    budgetCents: model.budgetCents, through: capacity.at(-1)?.date ?? null,
    horizons: [...study.horizons, 24].sort((a, b) => a - b).map((months) => {
      const windows = [];
      for (let j = 0; j + months <= starts.length; j++) {
        const start = starts[j], end = starts[j + months - 1] + study.markAfterSessions;
        if (!capacity[end]) break;
        const days = capacity.slice(start, end + 1).map((day, i) => ({
          ...day, i, priorReturnPercent: day.previousReturnPercent
        }));
        // Keep the original ordinary-DCA headroom even when the extra-funding window ends.
        const result = evaluateShortWait(days, study, model, months);
        const omissions = result.status === "mature" ? result.triggeredFundingDates.map((omitted) => {
          const trial = evaluateShortWait(days.map((day) =>
            day.date === omitted ? { ...day, priorReturnPercent: 0 } : day), study, model, months);
          return { omitted, edgeVsEarliestPercent: trial.edgeVsEarliestPercent };
        }) : [];
        const { review, ...historicalResult } = result;
        windows.push({ ...historicalResult, from: days[0].date, omissions });
      }
      let lastMark = "";
      const disjoint = windows.filter(({ from: start, markDate }) => {
        if (start <= lastMark) return false;
        lastMark = markDate;
        return true;
      });
      const matched = windows.filter(({ status }) => status === "mature");
      const uniqueTriggerDates = [...new Set(matched.flatMap(({ triggeredFundingDates }) => triggeredFundingDates))].sort();
      const challenged = matched.filter(({ omissions }) => omissions.length);
      return { months, supplemental: months === 24, rollingWindows: windows.length, matchedWindows: matched.length,
        disjointWindows: disjoint.length, disjointMatched: disjoint.filter(({ status }) => status === "mature").length,
        disjointStarts: disjoint.map(({ from }) => from),
        uniqueTriggerDates, rollingVsEarliestPercent: summarize(matched.map(({ edgeVsEarliestPercent }) => edgeVsEarliestPercent)),
        rollingVsFixedPercent: summarize(matched.map(({ edgeVsFixedPercent }) => edgeVsFixedPercent)),
        singleTriggerOmissionVsEarliestPercent: summarize(challenged.flatMap(({ omissions }) => omissions
          .map(({ edgeVsEarliestPercent }) => edgeVsEarliestPercent).filter(Number.isFinite))),
        omissionsWithoutComparablePrincipal: challenged.flatMap(({ omissions }) => omissions)
          .filter(({ edgeVsEarliestPercent }) => edgeVsEarliestPercent === null).length,
        positiveAfterEveryOmission: challenged.filter(({ omissions }) =>
          omissions.every(({ edgeVsEarliestPercent }) => edgeVsEarliestPercent > EPS)).length, windows };
    }) };
}

module.exports = { buildSouthernPostDropHistory };
