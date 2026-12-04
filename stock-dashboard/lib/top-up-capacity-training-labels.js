const { configureCapacity } = require("./qdii-southern-terms-replay");
const { fillTrace } = require("./top-up-burst-study");

const MODELED_CAP_CENTS = 20000;
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function hypotheticalHeadroom(navs, protocol, cap = MODELED_CAP_CENTS) {
  const calendar = navs.map((row, i) => ({
    ...row, grossCents: cap, deposit: !i || row.date.slice(0, 7) !== navs[i - 1].date.slice(0, 7)
  }));
  // Preserve the dated DCA queue once, before constructing separate counterfactual extra lots.
  return configureCapacity(calendar, protocol, "announced");
}

function replayCapacityLabels({ samples, indices, navs, protocol, lot, lags, markDelay }) {
  if (!samples.length || samples.length !== indices.length || !navs.length ||
      lags[0] !== 0 || markDelay < lags.at(-1) || !Number.isSafeInteger(lot) || lot < 2) {
    throw new Error("Use matched, settled receipt prices and a fixed-cap half-lot replay");
  }
  return samples.map((sample, i) => {
    const index = indices[i];
    const outcomes = navs.map((nav) => {
      const plan = nav.slice(index, index + markDelay + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
      if (plan[0]?.date !== sample.date || plan.at(-1)?.date !== sample.mark || plan.length !== markDelay + 1) {
        throw new Error("Modeled capacity cannot change training dates or the settlement mark");
      }
      const trace = lags.map((lag) => fillTrace(plan, lot, protocol, [lag]));
      if (trace.some(({ invested }) => invested !== lot)) {
        throw new Error("Reject a training variant that cannot deploy the same principal: " + sample.date);
      }
      return trace.map(({ markedFundCents }) => 100 * (markedFundCents / trace[0].markedFundCents - 1));
    });
    return { ...sample, y: lags.map((_, lag) => mean(outcomes.map((values) => values[lag]))) };
  });
}

module.exports = { MODELED_CAP_CENTS, hypotheticalHeadroom, replayCapacityLabels };
