const { fillTrace } = require("./top-up-burst-study");
const { fitPayoffs, chooseWait, priorCloseFeatures } = require("./top-up-entry-payoff");
const { matureQueuePlans } = require("./top-up-payoff-queue");
const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");
const { relativeVolatilityRanks, HIGH } = require("./top-up-relative-volatility");
const { chronologicalDisjoint } = require("./top-up-relative-volatility-queue");
const { isolateBothLags } = require("./top-up-relative-volatility-bound");
const { attributeWaitChoice } = require("./top-up-wait-frequency-attribution");
const { auditFiveDayTransferMatrix } = require("./top-up-five-day-transfer-attribution");
const { recheckWaits, rotateWaitLengths } = require("./top-up-five-day-wait-recheck");
const { latencyRange } = require("./top-up-five-day-latency");
const { auditVxnVintages } = require("./top-up-vxn-vintage");

const LAGS = [0, 5], PAYDAYS = [1, 14, 28], EPS = 1e-8;
const LEARNED = ["intercept", "price", "withVxn", "withRelative"];
const POLICIES = ["earliest", "fixedWait", "fixedRelative", ...LEARNED];
const QUOTA_POLICIES = ["uncappedFit", "quotaAwareFit"];
const RECHECK_POLICIES = ["rankVeto", "fitVeto"];
const REMAINING_POLICIES = ["remainingPrice", "remainingVol"];
const CHECKPOINTS = [1, 2, 3, 4];

function makeFeatures(rows, market, vxn, vix) {
  const rank = relativeVolatilityRanks(rows, market, vxn, vix, rows.at(-1).date);
  const price = priorCloseFeatures(market);
  const valid = (pair) => pair?.length === 2 && pair.every((v) => Number.isFinite(v));
  return new Map(rows.map((row) => {
    const { date } = row, raw = rank.raw.get(date), relative = rank.relative.get(date);
    if (!valid(raw) || !valid(relative)) return [date, null];
    const x = price(row);
    return [date, { price: x, withVxn: [...x, raw[0]], withRelative: [...x, raw[0], relative[0]],
      fastRelative: [...x, raw[1], relative[1]], fixedRelative: relative[0] >= HIGH ? 5 : 0 }];
  }));
}

function fitSettledYear(labels, year) {
  const from = `${year - 5}-01-01`, boundary = `${year}-01-01`;
  const training = labels.filter(({ date, usableOn }) => date >= from && date < boundary && usableOn < boundary);
  if (new Set(training.map(({ date }) => date.slice(0, 4))).size < 3) return null;
  const fitted = Object.fromEntries(LEARNED.filter((name) => name !== "intercept").map((name) => [name,
    fitPayoffs(training.map(({ date, features, edge }) => ({ date, x: features[name], y: [0, edge] })), LAGS)]));
  return { trainingLots: training.length, lastAvailable: training.map(({ usableOn }) => usableOn).sort().at(-1), fitted };
}

function labeledLots(rows, months, features, budgetCents, protocol) {
  const result = [];
  for (const { deposits, markIndex } of months) {
    const usableOn = rows[markIndex + 2]?.date;
    if (!usableOn) continue;
    for (const { date, index } of deposits) {
      const x = features.get(date);
      if (!x) continue;
      const plan = rows.slice(index, markIndex + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
      const [a, b] = LAGS.map((lag) => fillTrace(plan, budgetCents, protocol, [lag]));
      if ([a, b].some(({ invested }) => invested !== budgetCents)) continue;
      result.push({ date, usableOn, features: x, edge: (b.markedFundCents / a.markedFundCents - 1) * 100 });
    }
  }
  return result;
}

function remainingLabels(rows, months, features, budgetCents, protocol) {
  const labels = new Map(CHECKPOINTS.map((day) => [day, []]));
  for (const { deposits, markIndex } of months) {
    const usableOn = rows[markIndex + 2]?.date;
    if (!usableOn) continue;
    for (const { date, index } of deposits) {
      const checkpoints = CHECKPOINTS.map((day) => rows[index + day]);
      if (!features.get(date) || checkpoints.some((row) => !features.get(row?.date))) continue;
      const plan = rows.slice(index, markIndex + 1).map((row, i) => ({ ...row, i, deposit: i === 0 }));
      const [deadline, ...release] = [5, ...CHECKPOINTS].map((lag) => fillTrace(plan, budgetCents, protocol, [lag]));
      if ([deadline, ...release].some(({ invested }) => invested !== budgetCents)) continue;
      for (const [i, day] of CHECKPOINTS.entries()) {
        labels.get(day).push({ date, usableOn, features: features.get(checkpoints[i].date),
          edge: (deadline.markedFundCents / release[i].markedFundCents - 1) * 100 });
      }
    }
  }
  return labels;
}

function waitDecision(policy, features, fit) {
  if (policy === "earliest") return 0;
  if (policy === "fixedWait") return 5;
  if (!features || !fit) return 0;
  if (policy === "fixedRelative") return features.fixedRelative;
  return chooseWait(fit.fitted[policy === "intercept" ? "price" : policy],
    features[policy === "intercept" ? "price" : policy], 0, policy === "intercept", LAGS);
}

function routedWaitDecision(policy, features, fit, uncappedFit, headroom, budgetCents) {
  if (policy === "uncappedFit") return waitDecision("withRelative", features, uncappedFit);
  if (policy === "quotaAwareFit") {
    return waitDecision("withRelative", features, headroom >= budgetCents ? uncappedFit : fit);
  }
  return waitDecision(policy, features, fit);
}

function scorePrograms({ rows, months, features, fitByYear, uncappedByYear, budgetCents, protocol, windows, includeFull = false,
  alternateNav = null, includeRecheck = false, remainingBooks = null, includeLatencyAudit = false, includeFillRobustness = false,
  vintageFeatures = null }) {
  const checkedPolicies = [...(includeRecheck ? RECHECK_POLICIES : []), ...(remainingBooks ? REMAINING_POLICIES : [])];
  const policies = [...POLICIES, ...(uncappedByYear ? QUOTA_POLICIES : []), ...checkedPolicies];
  const fitAt = (date) => fitByYear.get(Number(date.slice(0, 4)));
  const remainingDecision = (policy, { date }, original, offset, fast = false) => {
    const x = features.get(date), fit = remainingBooks.get(offset).get(Number(original.date.slice(0, 4)));
    if (!x || !fit) return null;
    return waitDecision(policy, fast ? { ...x, withRelative: x.fastRelative } : x, fit) > 0;
  };
  const vintageDecision = (day, original, offset) => {
    const probed = vintageFeatures(day.date), x = features.get(day.date);
    const fit = remainingBooks.get(offset).get(Number(original.date.slice(0, 4)));
    if (!probed || !x || !fit) return null;
    return { observedOn: probed.observedOn, keep: waitDecision("withRelative",
      { withRelative: [...x.price, ...probed.ranks] }, fit) > 0 };
  };
  const trained = ({ deposits }) => deposits.every(({ date }) => fitByYear.get(Number(date.slice(0, 4))));
  const first = months.findIndex(trained);
  const scored = first < 0 ? [] : months.slice(first);
  if (scored.some((month) => !trained(month))) throw new Error("Do not drop an untrained month inside a funded queue");
  const price = (block, includeOmissions = false) => {
    const markIndex = block.at(-1).markIndex, end = rows[markIndex].date;
    return { from: block[0].start, mark: end, months: block.length,
      paydays: Object.fromEntries(PAYDAYS.map((day, j) => {
        const deposits = block.map((month) => month.deposits[j]);
        if (new Set(deposits.map(({ index }) => index)).size !== deposits.length) throw new Error("Require distinct monthly funding dates");
        const lags = Object.fromEntries(policies.filter((name) => !checkedPolicies.includes(name)).map((policy) =>
          [policy, deposits.map(({ date, headroom }) => {
            const year = Number(date.slice(0, 4));
            return routedWaitDecision(policy, features.get(date), fitByYear.get(year), uncappedByYear?.get(year), headroom, budgetCents);
          })]));
        const rotations = {}, rechecks = {};
        if (includeRecheck) {
          rechecks.rankVeto = recheckWaits(rows, deposits, lags.withRelative, ({ date }) => {
            const x = features.get(date);
            return x ? x.fixedRelative > 0 : null;
          });
          rechecks.fitVeto = recheckWaits(rows, deposits, lags.withRelative, ({ date }, original) => {
            const x = features.get(date);
            return x ? waitDecision("withRelative", x, fitAt(original.date)) > 0 : null;
          });
        }
        if (remainingBooks) for (const [name, policy] of [["remainingPrice", "price"], ["remainingVol", "withRelative"]]) {
          rechecks[name] = recheckWaits(rows, deposits, lags.withRelative, (...args) => remainingDecision(policy, ...args));
        }
        for (const [name, recheck] of Object.entries(rechecks)) {
          lags[name] = recheck.lags;
          rotations[name] = rotateWaitLengths(lags[name]).map((delays, i) => {
            const key = name + "Rotation" + (i + 1);
            lags[key] = delays;
            return key;
          });
        }
        const comparison = replaySouthernSharedQueue({ rows: rows.slice(0, markIndex + 1), deposits, budgetCents, protocol,
          trackIsolation: false, policies: Object.keys(lags), resolveLag: (policy, i) => lags[policy][i],
          comparePairs: [...LEARNED, ...(uncappedByYear ? QUOTA_POLICIES : []), ...checkedPolicies]
            .map((name) => [name, "earliest"]) });
        const edge = (key) => comparison.policies[key].queuedEdgePercent;
        const covered = deposits.map(({ date }) => Boolean(features.get(date)));
        const value = (key) => comparison.policies[key].queuedValueCents;
        const relativeFrequency = comparison.fullyMatched ? attributeWaitChoice({
          separated: isolateBothLags({ rows, deposits, end: markIndex, budgetCents, protocol, waitDays: LAGS[1] }),
          covered, control: lags.withVxn, candidate: lags.withRelative, waitDays: LAGS[1],
          baseline: value("earliest"), controlValue: value("withVxn"), candidateValue: value("withRelative")
        }) : { status: "unmatched_principal" };
        const omitOne = (key) => lags[key].flatMap((lag, index) => {
          if (!lag) return [];
          const run = replaySouthernSharedQueue({ rows: rows.slice(0, markIndex + 1), deposits, budgetCents, protocol,
            trackIsolation: false, policies: ["earliest", key],
            resolveLag: (policy, i) => policy === key && i !== index ? lags[key][i] : 0 });
          return [run.policies[key].queuedEdgePercent];
        });
        const reportOmissions = (values) => ({ tested: values.length, matched: values.filter(Number.isFinite).length,
          worstEdgePercent: values.length && values.every(Number.isFinite) ? Math.min(...values) : null });
        return [day, { fullyMatched: comparison.fullyMatched,
          coveredMonths: covered.filter(Boolean).length, relativeFrequency,
          ...(includeLatencyAudit ? { latency: comparison.fullyMatched ? latencyRange({
            rows, deposits, originalLags: lags.withRelative, end: markIndex, budgetCents, protocol,
            known: (...args) => remainingDecision("withRelative", ...args),
            earliestValue: value("earliest"), conservativeValue: value("remainingVol"), includeFillRobustness,
            vintageDecision: includeOmissions && vintageFeatures ? vintageDecision : null
          }) : { status: "unmatched_principal" } } : {}),
          ...(checkedPolicies.length ? { rechecks: Object.fromEntries(checkedPolicies.map((name) => {
            const { earlyReleases, missingStops } = rechecks[name];
            const alternatives = rotations[name];
            return [name, { earlyReleases, missingStops, rotations: alternatives.length,
              versusBestRotationPoints: comparison.fullyMatched && alternatives.length ?
                edge(name) - Math.max(...alternatives.map(edge)) : null }];
          })) } : {}),
          ...(uncappedByYear ? { quotaFit: { fullHeadroomArrivals: deposits.filter(({ headroom }) => headroom >= budgetCents).length,
            changedWaitsVsCapped: lags.quotaAwareFit.filter((lag, i) => lag !== lags.withRelative[i]).length,
            ...(includeOmissions ? { omitOne: reportOmissions(omitOne("quotaAwareFit")) } : {}) } } : {}),
          ...(includeOmissions && alternateNav ? { transferAttribution: auditFiveDayTransferMatrix({
            rows: rows.slice(0, markIndex + 1), deposits, lags, budgetCents, protocol, alternateNav, comparisons: comparison.policies
          }) } : {}),
          ...(includeOmissions ? { relativeOmitOne: reportOmissions(omitOne("withRelative")) } : {}),
          policy: Object.fromEntries(policies.map((name) => [name, {
            waits: lags[name].filter(Boolean).length, edgePercent: edge(name),
            changedFillDays: comparison.fillComparisons?.find(({ candidate }) => candidate === name)?.changedFillDays ?? null
          }])) }];
      })) };
  };
  const summarize = (blocks) => {
    const groups = blocks.map((row) => Object.values(row.paydays)).filter((phases) => phases.every((row) => row.fullyMatched));
    const attributed = groups.filter((phases) =>
      phases.every(({ relativeFrequency }) => relativeFrequency.status === "exact_count_and_selection_attribution"));
    const wins = (name, baseline) => groups.filter((phases) =>
      phases.every(({ policy }) => policy[name].edgePercent - policy[baseline].edgePercent > EPS)).length;
    const latencyGroups = includeLatencyAudit ? groups.filter((phases) =>
      phases.every(({ latency }) => latency.status === "exact_per_lane_lag_sensitivity")) : null;
    return { windows: blocks.length, fullyMatched: groups.length,
      ...(latencyGroups ? { latency: { matchedWindows: latencyGroups.length,
        allLaneLowerBoundsPositive: latencyGroups.filter((lanes) => lanes.every(({ latency }) => latency.lowerPercent > EPS)).length,
        allLaneUpperBoundsPositive: latencyGroups.filter((lanes) => lanes.every(({ latency }) => latency.upperPercent > EPS)).length,
        allLaneUpperBoundsMeetHurdle: latencyGroups.filter((lanes) =>
          lanes.every(({ latency }) => latency.upperPercent + EPS >= protocol.minRelativeEdgePercent)).length,
        ...(includeFillRobustness ? { fillRobustness: {
          positiveAfterOneReversion: latencyGroups.filter((lanes) =>
            lanes.every(({ latency }) => latency.fillRobustness.lowerAfterOneReversionPercent > EPS)).length,
          positiveAfterTwoReversions: latencyGroups.filter((lanes) =>
            lanes.every(({ latency }) => latency.fillRobustness.lowerAfterTwoReversionsPercent > EPS)).length
        } } : {}) } } : {}),
      relativeFrequency: { matchedWindows: attributed.length,
        allPhasesSelectionPositive: attributed.filter((phases) =>
          phases.every(({ relativeFrequency }) => relativeFrequency.selectionIncrementPoints > EPS)).length,
        allPhasesSelectionPositiveWithoutBestQuarter: attributed.filter((phases) =>
          phases.every(({ relativeFrequency }) => relativeFrequency.selectionWithoutBestQuarterPoints > EPS)).length },
      policy: Object.fromEntries(policies.slice(1).map((name) => {
        const worst = groups.map((phases) => Math.min(...phases.map(({ policy }) => policy[name].edgePercent)));
        return [name, { allPhasesAheadOfEarliest: wins(name, "earliest"), allPhasesAheadOfPrice: wins(name, "price"),
          allPhasesAheadOfVxn: wins(name, "withVxn"), bestWeakestPhasePercent: worst.length ? Math.max(...worst) : null,
          ...(QUOTA_POLICIES.includes(name) ? { allPhasesAheadOfCappedFit: wins(name, "withRelative") } : {}),
          ...(checkedPolicies.includes(name) ? { allPhasesAheadOfOriginalWait: wins(name, "withRelative"),
            allPhasesAheadOfBestRotation: groups.filter((phases) =>
              phases.every(({ rechecks }) => rechecks[name].versusBestRotationPoints > EPS)).length } : {}),
          ...(name === "remainingVol" ? { allPhasesAheadOfRemainingPrice: wins(name, "remainingPrice") } : {}),
          allPhasesMeetHurdle: worst.filter((n) => n + EPS >= protocol.minRelativeEdgePercent).length }];
      })) };
  };
  return { full: includeFull && scored.length ? price(scored, true) : null, windows: windows.map((months) => {
    const blocks = scored.flatMap((_, i) => i + months <= scored.length ? [price(scored.slice(i, i + months))] : []);
    const disjoint = chronologicalDisjoint(blocks);
    return { months, rolling: summarize(blocks), nonoverlapping: summarize(disjoint), nonoverlappingWindows: disjoint };
  }) };
}

function auditFiveDayRelativeFit({ training, transfer, alternateNav, vxn, vix, protocol, budgets = [4000, 80000],
  includeQuotaFit = false, includeRecheck = false, includeRemainingFit = false, includeLatencyAudit = false,
  includeFillRobustness = false, vintageBook = null }) {
  if (includeLatencyAudit && !includeRemainingFit) throw new Error("The lag sensitivity requires the remaining-payoff checkpoint model");
  if (includeFillRobustness && !includeLatencyAudit) throw new Error("The fill robustness needs the checkpoint latency audit");
  if (vintageBook && !includeLatencyAudit) throw new Error("Historical date versions need the checkpoint latency audit");
  const prep = ({ rows, market, from }) => ({ rows, months: matureQueuePlans(rows, from, protocol.waitSessions),
    features: makeFeatures(rows, market, vxn, vix) });
  const train = prep(training), evaluate = prep(transfer);
  const cache = new Map();
  const vintageFeatures = vintageBook && ((date) => {
    if (!vintageBook.size) return null;
    if (cache.has(date)) return cache.get(date);
    const { priorCalendarVintage: { pairedVxn, relativeVxnVix } } = auditVxnVintages(transfer.market, vintageBook, [date]).checkpoints[0];
    const result = [pairedVxn?.latestSession, pairedVxn?.bufferedSession].map((raw, i) => {
      const relative = i === 0 ? relativeVxnVix?.latestSession : relativeVxnVix?.bufferedSession;
      return raw?.present && relative?.present ? { observedOn: raw.observedOn, ranks: [raw.rank?.percentile, relative.rank?.percentile] } : null;
    }).find(Boolean);
    const qualified = result?.ranks.every(Number.isFinite) ? result : null;
    cache.set(date, qualified);
    return qualified;
  });
  const unrestricted = includeQuotaFit ? train.rows.map((row) => ({ ...row, headroom: Infinity })) : null;
  const lastYear = Number(training.rows.at(-1).date.slice(0, 4));
  return { scope: "historical_annual_five_day_ridge_queue_no_forward_samples", startTestYear: 2016, latestTrainingNavBuffer: 2,
    outcomes: budgets.map((budgetCents) => {
      const labels = labeledLots(train.rows, train.months, train.features, budgetCents, protocol);
      const years = Array.from({ length: lastYear - 2015 }, (_, i) => 2016 + i);
      const book = (samples) => new Map(years.map((year) => [year, fitSettledYear(samples, year)]));
      const fitByYear = book(labels);
      const alternative = unrestricted ? labeledLots(unrestricted, train.months, train.features, budgetCents, protocol) : null;
      if (alternative && (alternative.length !== labels.length || alternative.some((row, i) =>
        row.date !== labels[i].date || row.usableOn !== labels[i].usableOn))) {
        throw new Error("Quota-specific fits need identical settled dates in both training books");
      }
      const uncappedByYear = alternative ? book(alternative) : null;
      const remainingBooks = includeRemainingFit ? new Map([...remainingLabels(train.rows, train.months, train.features, budgetCents, protocol)]
        .map(([day, samples]) => [day, book(samples)])) : null;
      const evaluateWith = (input, windows, includeFull) => scorePrograms({
        ...input, fitByYear, uncappedByYear, budgetCents, protocol, windows, includeFull, alternateNav,
        includeRecheck, remainingBooks, includeLatencyAudit, includeFillRobustness, vintageFeatures: includeFull ? vintageFeatures : null
      });
      return { budgetCents, years: [...fitByYear].map(([year, fit]) => ({ year, trainingLots: fit?.trainingLots ?? 0,
        lastAvailable: fit?.lastAvailable ?? null })),
        cathay: evaluateWith(train, [60], false), southern: evaluateWith(evaluate, [12, 24], true) };
    }) };
}

function fitRelativeCheckpointYear({ rows, market, from, vxn, vix, protocol, budgetCents, year }) {
  const months = matureQueuePlans(rows, from, protocol.waitSessions);
  const features = makeFeatures(rows, market, vxn, vix);
  const initial = fitSettledYear(labeledLots(rows, months, features, budgetCents, protocol), year);
  const checkpoints = [...remainingLabels(rows, months, features, budgetCents, protocol)].map(([offset, labels]) =>
    ({ offset, fit: fitSettledYear(labels, year) }));
  if (!initial || checkpoints.some(({ fit }) => !fit)) throw new Error("No settled fit for every checkpoint in the requested year");
  const select = ({ trainingLots, lastAvailable, fitted }, keys) => ({
    trainingLots, lastAvailable, fitted: Object.fromEntries(keys.map((key) => [key, fitted[key]]))
  });
  return { budgetCents, initial: select(initial, ["withRelative"]),
    checkpoints: checkpoints.map(({ offset, fit }) => ({ offset, ...select(fit, ["price", "withRelative"]) })) };
}

module.exports = { auditFiveDayRelativeFit, fitSettledYear, waitDecision, routedWaitDecision, labeledLots, remainingLabels, fitRelativeCheckpointYear };
