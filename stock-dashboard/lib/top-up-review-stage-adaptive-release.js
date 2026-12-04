const { traceReviewAccess } = require("./top-up-review-round-access");
const { exactMissBudget } = require("./top-up-review-stage-cutoff-reliability");

const DEADLINE = 5, EPS = 1e-8;
const ADAPTIVE_RELEASES = ["dip1", "dip2", "twoUp"];

function traceAdaptiveRelease({ span, receiptIndices }, entries, lot, protocol, closes, rule) {
  if (!ADAPTIVE_RELEASES.includes(rule) || receiptIndices.length !== entries.length) throw new Error("Invalid adaptive receipt rule");
  const observed = (i) => {
    const row = span[i];
    if (!row?.priorCloseDate || row.priorCloseDate >= row.date) throw new Error("Adaptive release needs a strictly prior close");
    const close = closes.get(row.priorCloseDate);
    if (!close) throw new Error("Adaptive release needs a priced prior close");
    return close;
  };
  const lags = receiptIndices.map((at, i) => {
    if (!span[at] || span[at].date < entries[i]) throw new Error("Receipt arrived before its scheduled opening");
    if (span[at].date !== entries[i]) return 0;
    const reference = observed(at);
    for (let lag = 1; lag < DEADLINE && span[at + lag]; lag++) {
      const close = observed(at + lag);
      if (close.index <= reference.index) continue;
      const fires = rule === "twoUp" ? close.upTwice && close.index - reference.index >= 2 :
        close.price <= reference.price * (1 - Number(rule.at(-1)) / 100) + EPS;
      if (fires) return lag;
    }
    return DEADLINE;
  });
  const arrivals = receiptIndices.map((index) => ({ index }));
  return { ...traceReviewAccess(span, arrivals, lot, protocol, lags, lags.map(() => 50)),
    releasedEarly: lags.some((lag) => lag > 0 && lag < DEADLINE) };
}

function prepareReleaseCloses(market) {
  return new Map(market.map(({ date, adjustedClose: price }, index) => {
    if (!(Number.isFinite(price) && price > 0) || (index && date <= market[index - 1].date)) {
      throw new Error("Adaptive release market dates must be strictly ordered with positive closes");
    }
    const prior = market[index - 1]?.adjustedClose, before = market[index - 2]?.adjustedClose;
    return [date, { index, price, upTwice: index >= 2 && price > prior && prior > before }];
  }));
}

function auditAdaptiveRelease(panels) {
  const training = panels["pre2015/index"];
  const rules = ["wait:5", ...ADAPTIVE_RELEASES];
  const outcomes = (rows, id) => Object.fromEntries([0, 1, 2].map((n) => [n, exactMissBudget(rows, id, n)]));
  const reports = Object.fromEntries(Object.entries(panels).map(([name, rows]) => [name,
    Object.fromEntries(ADAPTIVE_RELEASES.map((id) => {
      const lanes = rows.flatMap(({ lanes }) => lanes);
      return [id, { outcomes: outcomes(rows, id), versusFixedFive: outcomes(rows, `relative:${id}`),
        paths: lanes.length, earlyReleasePaths: lanes.filter((lane) => lane[`release:${id}`]).length,
        changedFillPaths: lanes.filter((lane) => lane[`changed:${id}`]).length }];
    })) ]));
  const fits = Object.fromEntries([false, true].map((guarded) => {
    const pick = { rule: "earliest", percent: 0 };
    for (const rule of rules) {
      const score = exactMissBudget(training ?? [], rule, guarded ? 1 : 0);
      if (score?.status !== "matched") continue;
      const edge = score[guarded ? "oneRoundRestoredPercent" : "percent"];
      if (edge > pick.percent + EPS) Object.assign(pick, { rule, percent: edge });
    }
    return [guarded ? "guarded" : "timely", training?.length ? { ...pick,
      transfers: pick.rule === "earliest" ? null : Object.fromEntries(Object.entries(panels).filter(([name]) => name !== "pre2015/index")
        .map(([name, rows]) => [name, outcomes(rows, pick.rule)])) } : null];
  }));
  return { deadline: DEADLINE, trainedOnIndexOnly: fits, reports };
}

module.exports = { ADAPTIVE_RELEASES, prepareReleaseCloses, traceAdaptiveRelease, auditAdaptiveRelease };
