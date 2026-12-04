const { prepareExtraAllocation } = require("./extra-allocation-study");
const { allocateCoreHeadroom } = require("./top-up-portfolio-impact");
const { scanDrawdown } = require("./top-up-trend-study");
const { labelPriorYear } = require("./top-up-regime-attribution");

const DEADLINE = 22, MARK = 63, EPS = 1e-8;
const BANDS = ["under10", "10to15", "15to20", "atLeast20"];
const bandFor = (depth) => depth >= 20 - EPS ? BANDS[3] : depth >= 15 - EPS ? BANDS[2] : depth >= 10 - EPS ? BANDS[1] : BANDS[0];
const avg = (xs) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
const quantile = (values, p) => values.length ? [...values].sort((a, b) => a - b)[Math.ceil(p * values.length) - 1] : null;

function replayEntryPath({ days, prices, principal, initial, lag, feeBps, minimum }) {
  let ready = initial, cash = principal, units = 0, cursor = 0, worst = 0;
  let terminalValue = principal;
  const first = days[0].navIndex, last = days.at(-1).navIndex;
  const earlyMark = days[DEADLINE].navIndex;
  for (let i = first; i <= last; i++) {
    const value = prices[i].nav;
    if (days[cursor]?.navIndex === i) {
      if (cursor === lag) ready += principal - initial;
      const order = Math.min(ready, days[cursor++].headroom);
      if (order >= minimum) {
        cash -= order;
        ready -= order;
        units += order / (1 + feeBps / 10000) / value;
      }
    }
    terminalValue = cash + units * value;
    if (i <= earlyMark) worst = Math.min(worst, (terminalValue / principal - 1) * 100);
  }
  return { worstLossFromPrincipalPercent: worst, terminalValue, units, pendingCents: cash };
}

function summarize(lots) {
  const pairs = lots.filter(({ outcomes }) => outcomes);
  const loss = (p, key) => p.outcomes[key].worstLossFromPrincipalPercent;
  const groups = new Map();
  for (const { episode, shareEdgePercent } of pairs) {
    if (!episode) continue;
    const sample = groups.get(episode) ?? [];
    sample.push(shareEdgePercent);
    groups.set(episode, sample);
  }
  return { windows: lots.length, paired: pairs.length,
    unknownQuota: lots.filter(({ excluded }) => excluded === "unknown_quota").length,
    pending: lots.filter(({ excluded }) => excluded === "pending").length,
    episodes: groups.size, episodeLabeledPairs: pairs.filter(({ episode }) => Boolean(episode)).length,
    earliestMedianWorstLossPercent: quantile(pairs.map((row) => loss(row, "earliest")), 0.5),
    earliestP10WorstLossPercent: quantile(pairs.map((row) => loss(row, "earliest")), 0.10),
    splitP10WorstLossPercent: quantile(pairs.map((row) => loss(row, "split")), 0.10),
    meanLossReductionPoints: avg(pairs.map((row) => loss(row, "split") - loss(row, "earliest"))),
    meanSplitShareEdgePercent: avg(pairs.map(({ shareEdgePercent }) => shareEdgePercent)),
    meanSplitShareEdgeEqualEpisodePercent: avg([...groups.values()].map(avg)),
    splitImprovedBoth: pairs.filter((row) => row.shareEdgePercent > EPS && loss(row, "split") > loss(row, "earliest") + EPS).length };
}

function buildTopUpEntryRisk(options) {
  const { open: modeled, observedPrices, rule } = prepareExtraAllocation(options);
  if (rule.cashAnnualYieldPercent !== 0 || Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length ||
      (options.waitSessions !== undefined && options.waitSessions !== DEADLINE)) {
    throw new Error("Use the fixed day-22 release, no modeled cash yield or pre-subtracted DCA");
  }
  const open = labelPriorYear(modeled.filter(({ date }) => date >= `${rule.fromYear}-01-01`), options.market);
  const principal = Math.floor(rule.budgetCents / 4);
  const firstHalf = Math.ceil(principal / 2);
  if (principal - firstHalf < rule.minOrderCents) throw new Error("Both halves must meet the modeled order minimum");
  const episode = scanDrawdown(options.market, "rolling252");
  const unknown = open.findIndex(({ headroom }) => headroom === null);
  const verifiedPrefix = unknown < 0 ? open : open.slice(0, unknown);
  const rooms = allocateCoreHeadroom(verifiedPrefix, rule.budgetCents, rule.minOrderCents);
  let prior = -1;
  const lots = open.flatMap(({ date, deposit, attributionDrawdown }, i) => {
    const mark = open[i + MARK]?.date;
    if (!deposit || !mark) return [];
    if (!Number.isFinite(attributionDrawdown)) throw new Error("Entry labels require 252 previously observed closes");
    while (options.market[prior + 1]?.date < date) prior++;
    const row = { date, mark, band: bandFor(attributionDrawdown),
      episode: attributionDrawdown >= 10 - EPS ? episode[prior]?.episode ?? null : null };
    if (i + MARK >= rooms.remainingDays.length) return [{ ...row, excluded: "unknown_quota" }];
    const days = rooms.remainingDays.slice(i, i + MARK + 1);
    const run = (initial, lag) => replayEntryPath({ days, prices: observedPrices, principal, initial, lag,
      feeBps: rule.purchaseFeeBps, minimum: rule.minOrderCents });
    const earliest = run(principal, 0), split = run(firstHalf, DEADLINE);
    if (earliest.pendingCents || split.pendingCents) return [{ ...row, excluded: "pending" }];
    return [{ ...row, outcomes: { earliest, split }, shareEdgePercent: (split.units / earliest.units - 1) * 100 }];
  });
  return { version: "top-up-entry-risk-v1", scope: "retrospective_single_lot_not_full_portfolio_risk",
    fromYear: rule.fromYear, through: rule.through, releaseAfterDealingDays: DEADLINE, commonMarkDealingDays: MARK,
    all: summarize(lots), depthBands: Object.fromEntries(BANDS.map((band) => [band, summarize(lots.filter((row) => row.band === band))])),
    lots };
}

module.exports = { buildTopUpEntryRisk, replayEntryPath, bandFor };
