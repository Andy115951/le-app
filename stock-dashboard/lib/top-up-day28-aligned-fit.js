const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { priorCloseFeatures, fitPayoffs, chooseWait, estimatesForWait, bestWaitIndex } = require("./top-up-entry-payoff");
const { fundingSchedule } = require("./top-up-local-reset-review");
const { priorDrawdowns, firstPullbackLag, WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");
const { blendedWait, calibrateDay28Blend } = require("./top-up-day28-blend");
const { withDownsideShare } = require("./top-up-downside-share");
const { fitDiscreteCheckpoints, releaseAtCheckpoint } = require("./top-up-day28-checkpoints");
const { withRealYieldChange } = require("./top-up-real-yield-change");
const { fitMonthlyConsensus, consensusChoices, onePerTwelveMonths, priceSparseFriction } = require("./top-up-day28-sparse-consensus");
const { auditSparseTransfer } = require("./top-up-day28-sparse-transfer");
const { fitHuberPayoffs } = require("./top-up-huber-payoff");
const { MODELED_CAP_CENTS, hypotheticalHeadroom, replayCapacityLabels } = require("./top-up-capacity-training-labels");
const { LOT_CENTS, replayCapacityLabelTransfer } = require("./top-up-capacity-label-transfer");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { withCompositeRelativeStrength } = require("./top-up-composite-relative");
const { AGREED, agreedWaits, compareWaitDates } = require("./top-up-composite-agreement");
const { neighboringLabelIndices, replayNoticeAccess } = require("./top-up-day28-neighbor-labels");
const { checkMixedAccess } = require("./top-up-day28-mixed-access");
const { rankWaitDurations } = require("./top-up-day28-duration-rank");
const { fitDirectionPayoffs, chooseDirectionWait } = require("./top-up-direction-payoff");
const { WAIT_LAGS: SCALE_LAGS, VOL_FLOOR, VARIANTS: SCALE_MODELS,
  fitVolatilityScaledWait, chooseVolatilityScaledWait } = require("./top-up-volatility-scaled-wait");
const { auditVolatilityScaleAttribution } = require("./top-up-volatility-scale-attribution");
const { ACTIONS: CURVE_ACTIONS, HORIZONS: CURVE_LAGS, MARGINS: CURVE_MARGINS,
  curveFiveDayPolicies } = require("./top-up-treasury-curve-five-day");
const { withLaggedNavContrast } = require("./top-up-nav-gap-features");
const { withBufferedNavFx } = require("./top-up-nav-fx-contrast");
const { withSoxRelativeStrength } = require("./top-up-sox-relative");
const { auditMatchedWaitDates } = require("./top-up-actionable-match");
const { selectFundGate } = require("./top-up-actionable-fund-gate");
const { fitPairedAccess, pickPairedAccessRelease } = require("./top-up-paired-access");
const { fitActionableMonthGate, pickMonthGateRelease } = require("./top-up-actionable-month-gate");
const { fitHoldRecheck, decideHoldRecheck } = require("./top-up-actionable-hold-recheck");
const { PAYDAYS, actionablePaydaySchedule, actionablePaydayPanel } = require("./top-up-actionable-payday");
const { previousUsCloseFeatures, agreeOnAvailableWaits } = require("./top-up-stale-close-features");
const { LAGS: ACTION_LAGS, firstActionableDay, postponeFromChoice, buildActionLabels,
  assertIsolatedActionableFills, actionableAnnualBounds, actionableBlockBounds, ACTION_CAPS,
  matchingActionCap, ACTION_SPLITS } = require("./top-up-actionable-payoffs");

const LAGS = [0, 1, 3, 5, 10, WAIT], MARK = WAIT + SETTLEMENT, LATE_MARGIN = 0.1;
const TRANSFER_TRAIN = { from: "2013-01-01", through: "2019-12-31" };
const TRANSFER_TEST = { from: "2020-01-01", through: "2023-08-31" };
const POLICIES = ["earliest", "dynamicOne", "dailyZero", "monthlyZero", "dailyTenBps", "monthlyTenBps", "agreeZero"];
const mean = (values) => values.reduce((sum, n) => sum + n, 0) / values.length;

function labelsFor({ market, calendar, navs, indices, featureAt = priorCloseFeatures(market) }) {
  let known = -1, previousIndex = -1;
  return indices.map((index) => {
    if (index <= previousIndex || !calendar[index + MARK]) throw new Error("Training labels need distinct settled dates");
    const { date } = calendar[index];
    previousIndex = index;
    while (market[known + 1]?.date < date) known++;
    if (known < 251) throw new Error("Training needs 252 strictly prior closes");
    const y = LAGS.map((lag) => mean(navs.map((nav) => 50 * (nav[index].nav / nav[index + lag].nav - 1))));
    return { date, mark: calendar[index + MARK].date, x: featureAt({ date, priorCloseDate: market[known].date }), y };
  });
}

function trainingCalendar({ cathay, guangfa, from, through, payday, matchAllPaydays }) {
  const { calendar, rows } = pairedFundCalendars({ reference: cathay, other: guangfa, from, through });
  if (calendar.at(-1) !== through) throw new Error("Need an exact common training cutoff");
  const daily = Array.from({ length: calendar.length - MARK }, (_, i) => i);
  const monthly = actionablePaydaySchedule(rows[0], from, through, { payday, matchAllPaydays }).map(({ index }) => index);
  return { rows, daily, monthly };
}

function fitFrequencyAlternatives({ market, cathay, guangfa, from, through, featureAt, fitPayoff = fitPayoffs }) {
  const { rows, daily, monthly } = trainingCalendar({ cathay, guangfa, from, through });
  const train = (indices) => fitPayoff(labelsFor({ market, calendar: rows[0], navs: rows, indices, featureAt }), LAGS);
  return { from, through, daily: train(daily), monthly: train(monthly) };
}

function createDecisions(model, features, dynamicLag) {
  const [daily, monthly] = [model.daily, model.monthly].map((fit) => chooseWait(fit, features, 0, false, LAGS));
  return { earliest: 0, dynamicOne: dynamicLag, dailyZero: daily, monthlyZero: monthly,
    dailyTenBps: chooseWait(model.daily, features, LATE_MARGIN, false, LAGS),
    monthlyTenBps: chooseWait(model.monthly, features, LATE_MARGIN, false, LAGS), agreeZero: daily === monthly ? daily : 0 };
}

function evaluateFrequencyAlternatives({ market, model, rows, protocol, from, lots, additionalPolicies = {} }) {
  if (model.through >= from) throw new Error("Training settlements must precede every test receipt");
  if (protocol.waitSessions !== WAIT || protocol.reservePercent !== 50) {
    throw new Error("Use the same half-lot and wait limit as training");
  }
  const depths = priorDrawdowns(rows, market), featureAt = priorCloseFeatures(market);
  const deposits = fundingSchedule(rows, from, rows.at(-1).date, "28")
    .map((row) => ({ ...row, date: rows[row.index].date }));
  if (!deposits.length) return { status: "no_mature_receipts" };
  const policies = [...POLICIES, ...Object.keys(additionalPolicies)];
  if (new Set(policies).size !== policies.length) throw new Error("Additional policy names must be distinct");
  const decisions = deposits.map(({ index }) => {
    const x = featureAt(rows[index]);
    return { ...createDecisions(model, x, firstPullbackLag(depths, index, 1)),
      ...Object.fromEntries(Object.entries(additionalPolicies).map(([name, choose]) => [name, choose(x, rows[index])])) };
  });
  const replay = (capacity, budgetCents) => {
    const queue = replaySouthernSharedQueue({ rows: capacity, deposits, budgetCents, protocol, policies,
      resolveLag: (key, i) => decisions[i][key], comparePairs: policies.slice(1).map((key) => [key, "earliest"]) });
    const base = queue.policies.earliest.queuedInvestedCents;
    const cancelOne = (policy) => {
      const cancellations = decisions.flatMap((decision, i) => {
        if (!decision[policy]) return [];
        const withoutOneWait = replaySouthernSharedQueue({ rows: capacity, deposits, budgetCents, protocol,
          policies: ["earliest", policy], resolveLag: (key, j) => key === policy && j !== i ? decisions[j][key] : 0 });
        return [withoutOneWait.policies[policy].queuedEdgePercent];
      });
      return { testedWaits: cancellations.length,
        worstCasePercent: queue.fullyMatched && cancellations.length && cancellations.every(Number.isFinite) ?
          Math.min(...cancellations) : null };
    };
    return { matched: queue.fullyMatched, principalCents: queue.principalCents, mark: queue.mark, earliestInvestedCents: base,
      monthlyZeroCancellation: cancelOne("monthlyZero"),
      ...(Object.keys(additionalPolicies).length ? { extraCancellations: Object.fromEntries(Object.keys(additionalPolicies)
        .map((key) => [key, cancelOne(key)])) } : {}),
      policies: Object.fromEntries(queue.fillComparisons.map(({ candidate, changedFillDays }) => [candidate, {
        edgePercent: queue.policies[candidate].queuedEdgePercent, changedFillDays,
        investedCents: queue.policies[candidate].queuedInvestedCents
      }])) };
  };
  const announced = configureCapacity(rows, protocol, "announced"), uncapped = configureCapacity(rows, protocol, "uncapped");
  return { from, fundingMonths: deposits.map(({ nominal }) => nominal.slice(0, 7)),
    waits: Object.fromEntries(policies.map((key) => [key, {
      waits: decisions.filter((row) => row[key] > 0).length,
      longWaits: decisions.filter((row) => row[key] > 5).length
    }])),
    lots: Object.fromEntries(lots.map((lot) => [lot, { announced: replay(announced, lot), uncapped: replay(uncapped, lot) }])) };
}

function comparePayoffVariant({ market, cathay, guangfa, model, rows, protocol, featureAt, tag, fitPayoff }) {
  const fit = fitFrequencyAlternatives({ market, cathay, guangfa, from: model.from, through: model.through, featureAt, fitPayoff });
  if (fit.daily.trainingLots !== model.daily.trainingLots || fit.monthly.trainingLots !== model.monthly.trainingLots) {
    throw new Error("Payoff variants must preserve all training receipts");
  }
  const descriptions = [
    [`daily${tag}Zero`, "dailyZero", fit.daily, 0],
    [`monthly${tag}Zero`, "monthlyZero", fit.monthly, 0],
    [`daily${tag}TenBps`, "dailyTenBps", fit.daily, LATE_MARGIN],
    [`monthly${tag}TenBps`, "monthlyTenBps", fit.monthly, LATE_MARGIN]
  ];
  const additionalPolicies = Object.fromEntries(descriptions.map(([key, , fitted, margin]) =>
    [key, (_, row) => chooseWait(fitted, featureAt(row), margin, false, LAGS)]));
  const evaluate = (from) => {
    const replay = evaluateFrequencyAlternatives({ market, model, rows, protocol, from, lots: [4000, 80000], additionalPolicies });
    const incrementalAnnouncedPoints = Object.fromEntries(Object.entries(replay.lots ?? {}).map(([amount, { announced }]) =>
      [amount, Object.fromEntries(descriptions.map(([key, control]) => [key, announced.matched ?
        announced.policies[key].edgePercent - announced.policies[control].edgePercent : null]))]));
    return { ...replay, incrementalAnnouncedPoints };
  };
  return { southernFull: evaluate(rows[0].date), southernTight: evaluate("2026-07-21"),
    ...(fit.daily.huber ? { robustTraining: { daily: fit.daily.huber, monthly: fit.monthly.huber } } : {}) };
}

function compareLongCheckpoints({ market, cathay, guangfa, model, rows, protocol }) {
  const train = trainingCalendar({ cathay, guangfa, from: model.from, through: model.through });
  const featureAt = priorCloseFeatures(market);
  const knownAt = [];
  let cursor = -1;
  for (const { date } of train.rows[0]) {
    while (market[cursor + 1]?.date < date) cursor++;
    knownAt.push(featureAt({ date, priorCloseDate: market[cursor]?.date }));
  }
  const lagsBeforeDeadline = LAGS.slice(0, -1);
  const additionalPolicies = {}, fitted = {};
  for (const frequency of ["daily", "monthly"]) {
    const indices = train[frequency];
    const samples = labelsFor({ market, calendar: train.rows[0], navs: train.rows, indices }).map((row, i) => ({
      ...row, markDate: row.mark, snapshots: lagsBeforeDeadline.map((lag) => knownAt[indices[i] + lag])
    }));
    const { staticFit, rules, ...coverage } = fitDiscreteCheckpoints(samples, LAGS, [0, LATE_MARGIN]);
    fitted[frequency] = coverage;
    const decide = (margin, frozen) => (_, { index }) =>
      releaseAtCheckpoint(rules[margin], lagsBeforeDeadline.map((lag) => featureAt(rows[index + lag])), LAGS, margin, frozen);
    additionalPolicies[frequency + "MatchedStatic"] = (x) => chooseWait(staticFit, x, 0, false, LAGS);
    additionalPolicies[frequency + "UpdatedChecks"] = decide(0, false);
    additionalPolicies[frequency + "FrozenChecks"] = decide(0, true);
    additionalPolicies[frequency + "UpdatedChecksTenBps"] = decide(LATE_MARGIN, false);
  }
  const evaluate = (from) => evaluateFrequencyAlternatives({ market, model, rows, protocol, from,
    lots: [4000, 80000], additionalPolicies });
  return { checkpoints: LAGS, fitted, southernFull: evaluate(rows[0].date), southernTight: evaluate("2026-07-21") };
}

function compareSparseConsensus({ market, cathay, guangfa, model, rows, protocol, includeTransfer = false }) {
  const train = trainingCalendar({ cathay, guangfa, from: model.from, through: model.through });
  const fitted = fitMonthlyConsensus(labelsFor({ market, calendar: train.rows[0], navs: train.rows, indices: train.monthly }), LAGS);
  const featureAt = priorCloseFeatures(market);
  const receipts = fundingSchedule(rows, rows[0].date, rows.at(-1).date, "28");
  const choices = receipts.map(({ index }) => {
    const x = featureAt(rows[index]);
    return { zero: consensusChoices(fitted, x, LAGS), ten: consensusChoices(fitted, x, LAGS, LATE_MARGIN) };
  });
  const capped = onePerTwelveMonths(receipts.map(({ nominal }, i) => ({ nominal, lag: choices[i].zero.maximin })));
  const byIndex = new Map(receipts.map(({ index }, i) => [index, {
    monthlyMatched: choices[i].zero.all, monthlyUnanimous: choices[i].zero.unanimous,
    monthlyMaximin: choices[i].zero.maximin, monthlyMaximinTenBps: choices[i].ten.maximin, monthlyMaximinPaced: capped[i]
  }]));
  const policyNames = Object.keys(byIndex.values().next().value ?? {});
  const additionalPolicies = Object.fromEntries(policyNames.map((key) => [key, (_, { index }) => {
    if (!byIndex.has(index)) throw new Error("All tested receipts must preserve the full dynamic wait budget");
    return byIndex.get(index)[key];
  }]));
  const summarize = (from) => evaluateFrequencyAlternatives({ market, model, rows, protocol, from,
    lots: [4000, 80000], additionalPolicies });
  const southernFull = summarize(rows[0].date), southernTight = summarize("2026-07-21");
  const announced = configureCapacity(rows, protocol, "announced");
  const plan = announced.map((row, i) => ({ ...row, i, deposit: byIndex.has(i) }));
  const simulatedPricePremium = Object.fromEntries(Object.entries(southernFull.lots ?? {}).map(([lot, { announced: replay }]) =>
    [lot, Object.fromEntries(["monthlyUnanimous", "monthlyMaximin", "monthlyMaximinPaced"].map((key) => {
      const sensitivity = priceSparseFriction(plan, Number(lot), protocol, [...byIndex.values()].map((decision) => decision[key]));
      if (replay.matched && (!sensitivity || Math.abs(sensitivity.grossPercent - replay.policies[key].edgePercent) > 1e-8)) {
        throw new Error("Sparse execution cost must use the same modeled queue fills");
      }
      return [key, replay.matched ? sensitivity : null];
    }))]));
  const { years, settledLots, removedCrossYearLots } = fitted;
  return { years, settledLots, removedCrossYearLots, southernFull, southernTight, simulatedPricePremium,
    ...(includeTransfer ? { paydayTransfer: auditSparseTransfer({ rows, protocol,
      choose: (row) => consensusChoices(fitted, featureAt(row), LAGS).unanimous }) } : {}) };
}

function capacityMonthlyTrainer({ market, cathay, guangfa, from, through, protocol }) {
  const training = trainingCalendar({ cathay, guangfa, from, through });
  const { monthly, rows: navs } = training;
  const samples = labelsFor({ market, calendar: navs[0], navs, indices: monthly });
  const capped = navs.map((nav) => hypotheticalHeadroom(nav, protocol));
  return (lot) => {
    const repriced = replayCapacityLabels({ samples, indices: monthly, navs: capped, protocol, lot, lags: LAGS, markDelay: MARK });
    const changedLabels = repriced.filter(({ y }, i) => y.some((value, j) => Math.abs(value - samples[i].y[j]) > 1e-8)).length;
    return { fit: fitPayoffs(repriced, LAGS), changedLabels };
  };
}

function buildTransferReplay({ market, cathay, guangfa, dacheng, protocol, grossCapCents }) {
  const known = new Map(attachShortWaitSignals(cathay.filter(({ date }) => date >= TRANSFER_TEST.from), market)
    .map((row) => [row.date, row]));
  return (choose, includeDurationRank = false) => replayCapacityLabelTransfer({ cathay, guangfa, dacheng, protocol,
    trainingThrough: TRANSFER_TRAIN.through, ...TRANSFER_TEST, grossCapCents,
    choose: (date) => choose(known.get(date)), includeDurationRank });
}

function auditDay28CapacityTransfer({ market, cathay, guangfa, dacheng, protocol }) {
  const { fit } = capacityMonthlyTrainer({ market, cathay, guangfa, ...TRANSFER_TRAIN, protocol })(LOT_CENTS);
  const replay = buildTransferReplay({ market, cathay, guangfa, dacheng, protocol });
  const featureAt = priorCloseFeatures(market);
  return { training: { ...TRANSFER_TRAIN, lots: fit.trainingLots, marginPoints: LATE_MARGIN },
    ...replay((row) => chooseWait(fit, featureAt(row), LATE_MARGIN, false, LAGS)) };
}

function monthlyCompositeChoices({ market, cathay, guangfa, composite, from, through, priceFit }) {
  const { rows, monthly } = trainingCalendar({ cathay, guangfa, from, through });
  const fit = (featureAt) => {
    const train = labelsFor({ market, calendar: rows[0], navs: rows, indices: monthly, featureAt });
    return fitPayoffs(train, LAGS);
  };
  const price = priorCloseFeatures(market), relative = withCompositeRelativeStrength(market, composite);
  const priceModel = priceFit ?? fit(price), compositeModel = fit(relative);
  const choose = (model, featureAt) => (row) => chooseWait(model, featureAt(row), LATE_MARGIN, false, LAGS);
  return { lots: monthly.length, price: choose(priceModel, price), composite: choose(compositeModel, relative) };
}

function auditDay28CompositeTransfer({ market, cathay, guangfa, dacheng, protocol, composite, includeAgreement = false,
  includeDurationRank = false }) {
  const choices = monthlyCompositeChoices({ market, cathay, guangfa, composite, ...TRANSFER_TRAIN });
  const replay = buildTransferReplay({ market, cathay, guangfa, dacheng, protocol });
  const monthlyPriceOnly = replay(choices.price), monthlyWithComposite = replay(choices.composite);
  const agreement = () => {
    const byPolicy = Object.fromEntries(AGREED.map((key) => [key,
      replay((row) => agreedWaits(choices.price(row), choices.composite(row))[key],
        includeDurationRank && key === "agreedCompositeLag")]));
    return Object.fromEntries([0, 1].map((offset) => [offset, {
      overlap: compareWaitDates(monthlyPriceOnly.byMissedCutoff[offset].waits, monthlyWithComposite.byMissedCutoff[offset].waits),
      policies: Object.fromEntries(AGREED.map((key) => [key, byPolicy[key].byMissedCutoff[offset]]))
    }]));
  };
  return { training: { ...TRANSFER_TRAIN, lots: choices.lots, marginPoints: LATE_MARGIN },
    monthlyPriceOnly, monthlyWithComposite, ...(includeAgreement ? { agreement: agreement() } : {}) };
}

function compareCompositeAgreement({ market, cathay, guangfa, composite, model, rows, protocol, includeDurationRank }) {
  const choices = monthlyCompositeChoices({ market, cathay, guangfa, composite,
    from: model.from, through: model.through, priceFit: model.monthly });
  const announced = configureCapacity(rows, protocol, "announced");
  const evaluate = (from) => {
    if (model.through >= from) throw new Error("Training must precede every agreement receipt");
    const receipts = fundingSchedule(rows, from, rows.at(-1).date, "28");
    if (!receipts.length) return { status: "no_mature_receipts" };
    const decisions = receipts.map(({ index }) => {
      const row = rows[index], price = choices.price(row), composite = choices.composite(row);
      return { date: row.date, price, composite, ...agreedWaits(price, composite) };
    });
    const waits = (key) => decisions.flatMap(({ date, [key]: lag }) => lag ? [{ date, lag }] : []);
    const starts = new Set(receipts.map(({ index }) => index));
    const plan = announced.map((row, i) => ({ ...row, i, deposit: starts.has(i) }));
    return { months: receipts.map(({ nominal }) => nominal.slice(0, 7)), mark: plan.at(-1).date,
      overlap: compareWaitDates(waits("price"), waits("composite")),
      policies: Object.fromEntries(["price", "composite", ...AGREED].map((key) => [key, { waits: waits(key),
        byLot: Object.fromEntries([4000, 80000].map((lot) => [lot,
          priceSparseFriction(plan, lot, protocol, decisions.map((row) => row[key]))])) }])),
      ...(includeDurationRank ? { durationRank: Object.fromEntries([4000, 80000].map((lot) => [lot,
        rankWaitDurations({ lags: decisions.map((row) => row.agreedCompositeLag), lot, plan, protocol })])) } : {}) };
  };
  return { southernFull: evaluate(rows[0].date), southernTight: evaluate("2026-07-21") };
}

function fitNeighborLabels({ market, cathay, guangfa, from, through }) {
  const { rows, monthly } = trainingCalendar({ cathay, guangfa, from, through });
  const { centers, neighbors, omittedMonths } = neighboringLabelIndices(monthly, rows[0], MARK);
  const featureAt = priorCloseFeatures(market);
  const fit = (indices) => fitPayoffs(labelsFor({ market, calendar: rows[0], navs: rows, indices, featureAt }), LAGS);
  const centerFit = fit(centers), neighborFit = fit(neighbors);
  const choose = (model) => (row) => chooseWait(model, featureAt(row), LATE_MARGIN, false, LAGS);
  return { training: { from, through, monthlyLots: centers.length, neighborLabels: neighborFit.trainingLots, omittedMonths },
    policies: { centerOnly: choose(centerFit), neighborLabels: choose(neighborFit) } };
}

function auditDay28NeighborTransfer({ market, cathay, guangfa, dacheng, protocol }) {
  const { training, policies } = fitNeighborLabels({ market, cathay, guangfa, ...TRANSFER_TRAIN });
  const replay = buildTransferReplay({ market, cathay, guangfa, dacheng, protocol });
  return { training, ...Object.fromEntries(Object.entries(policies).map(([key, choose]) => [key, replay(choose)])) };
}

function compareNeighborLabels({ market, cathay, guangfa, rows, protocol, from, through }) {
  const { training, policies } = fitNeighborLabels({ market, cathay, guangfa, from, through });
  const evaluate = (start) => replayNoticeAccess({ rows, protocol, trainingThrough: through, from: start, policies,
    lots: [4000, 80000] });
  return { training, southernFull: evaluate(rows[0].date), southernTight: evaluate("2026-07-21") };
}

function compareMixedAccess({ market, cathay, guangfa, rows, protocol, composite, model }) {
  const training = { market, cathay, guangfa, from: model.from, through: model.through };
  const choices = monthlyCompositeChoices({ ...training, composite, priceFit: model.monthly });
  const { policies } = fitNeighborLabels(training);
  return checkMixedAccess({ rows, protocol, trainingThrough: model.through, from: rows[0].date, lots: [4000, 80000],
    policies: { price: choices.price, composite: choices.composite, neighbor: policies.neighborLabels,
      compositeOnTimeOnly: (row, offset) => offset ? 0 : choices.composite(row) } });
}

function monthlyDirectionChoices({ market, cathay, guangfa, from, through, priceFit }) {
  const { rows, monthly } = trainingCalendar({ cathay, guangfa, from, through });
  const featureAt = priorCloseFeatures(market);
  const samples = labelsFor({ market, calendar: rows[0], navs: rows, indices: monthly, featureAt });
  const baseline = priceFit ?? fitPayoffs(samples, LAGS);
  const direction = fitDirectionPayoffs(samples, LAGS, baseline);
  return { training: { from, through, lots: monthly.length, marginPoints: LATE_MARGIN },
    conditionalTrainingMeans: Object.fromEntries(LAGS.slice(1).map((lag, i) => {
      const { rate, gain, nonwin } = direction.components[i + 1];
      return [lag, { rate, gain, nonwin,
        probabilityRequired: gain <= nonwin ? null : (LATE_MARGIN - nonwin) / (gain - nonwin) }];
    })),
    policies: { directPayoff: (row) => chooseWait(baseline, featureAt(row), LATE_MARGIN, false, LAGS),
      directionPayoff: (row) => chooseDirectionWait(direction, featureAt(row), LATE_MARGIN, LAGS),
      directZero: (row) => chooseWait(baseline, featureAt(row), 0, false, LAGS),
      directionZero: (row) => chooseDirectionWait(direction, featureAt(row), 0, LAGS) } };
}

function compareDirectionPayoffs({ market, cathay, guangfa, rows, protocol, model }) {
  const { policies, ...metadata } = monthlyDirectionChoices({ market, cathay, guangfa, from: model.from,
    through: model.through, priceFit: model.monthly });
  const test = (from) => replayNoticeAccess({ rows, protocol, trainingThrough: model.through, from, policies, lots: [4000, 80000] });
  return { ...metadata, southernFull: test(rows[0].date), southernTight: test("2026-07-21") };
}

function auditDay28DirectionTransfer({ market, cathay, guangfa, dacheng, protocol, grossCapCents }) {
  const { policies, ...metadata } = monthlyDirectionChoices({ market, cathay, guangfa, ...TRANSFER_TRAIN });
  const replay = buildTransferReplay({ market, cathay, guangfa, dacheng, protocol, grossCapCents });
  return { ...metadata, ...Object.fromEntries(Object.entries(policies).map(([key, choose]) => [key, replay(choose)])) };
}

function auditDay28VolatilityScale({ market, cathay, guangfa, dacheng, rows, protocol, overlappingNavs }) {
  const { from, through } = TRANSFER_TRAIN;
  const training = trainingCalendar({ cathay, guangfa, from, through });
  const featureAt = priorCloseFeatures(market);
  const samples = labelsFor({ market, calendar: training.rows[0], navs: training.rows, indices: training.monthly, featureAt })
    .map((row) => ({ ...row, y: SCALE_LAGS.map((lag) => row.y[LAGS.indexOf(lag)]) }));
  const fit = fitVolatilityScaledWait(samples);
  const policies = { fixedFive: () => 5, ...Object.fromEntries(SCALE_MODELS.flatMap((key) =>
    [[key + "Zero", (row) => chooseVolatilityScaledWait(fit, featureAt(row), key, 0)],
      [key + "TenBps", (row) => chooseVolatilityScaledWait(fit, featureAt(row), key, LATE_MARGIN)]])) };
  const replay = (from) => replayNoticeAccess({ rows, protocol, trainingThrough: through, from, policies, lots: [4000, 80000] });
  const transfer = dacheng && buildTransferReplay({ market, cathay, guangfa, dacheng, protocol });
  const earlierHoldout = transfer && Object.fromEntries(Object.entries(policies).map(([key, choose]) => [key, transfer(choose)]));
  return { scope: "earlier_only_fit_fixed_five_day_binary_wait_not_prospective", actions: SCALE_LAGS,
    volatilityFloorPoints: VOL_FLOOR, training: { from, through, months: samples.length, latestMark: samples.at(-1).mark },
    southernFull: replay(rows[0].date), southernTight: replay("2026-07-21"),
    ...(earlierHoldout ? { earlierHoldout } : {}),
    ...(overlappingNavs ? { attribution: auditVolatilityScaleAttribution({
      rows, protocol, trainingThrough: through, policies, earlierHoldout, overlappingNavs }) } : {}) };
}

function auditDay28TreasuryCurve({ market, cathay, guangfa, dacheng, rows, protocol, treasuryCurve }) {
  const { from, through } = TRANSFER_TRAIN;
  const { rows: navs, monthly } = trainingCalendar({ cathay, guangfa, from, through });
  const featureAt = priorCloseFeatures(market);
  const samples = labelsFor({ market, calendar: navs[0], navs, indices: monthly, featureAt })
    .map((sample) => ({ ...sample, y: CURVE_ACTIONS.map((lag) => sample.y[LAGS.indexOf(lag)]) }));
  const policies = curveFiveDayPolicies(samples, featureAt, treasuryCurve);
  const replay = (from) => replayNoticeAccess({ rows, protocol, trainingThrough: through, from, policies, lots: [4000, 80000] });
  const transfer = dacheng && buildTransferReplay({ market, cathay, guangfa, dacheng, protocol });
  return { scope: "earlier_only_fit_buffered_nominal_par_curve_not_prospective", actions: CURVE_ACTIONS,
    curveLagMonths: CURVE_LAGS, decisionMarginsPoints: CURVE_MARGINS,
    training: { from, through, months: samples.length, latestMark: samples.at(-1).mark },
    southernFull: replay(rows[0].date), southernTight: replay("2026-07-21"),
    ...(transfer ? { earlierHoldout: Object.fromEntries(Object.entries(policies).map(([key, choose]) =>
      [key, transfer(choose)])) } : {}) };
}

function prepareAnnualVisitSignals({ market, cathay, guangfa, includeAnnualReservation = false, includeAnnualMonthRules = false }) {
  const { from, through } = TRANSFER_TRAIN;
  const { rows: navs, monthly } = trainingCalendar({ cathay, guangfa, from, through });
  const featureAt = priorCloseFeatures(market);
  const samples = labelsFor({ market, calendar: navs[0], navs, indices: monthly, featureAt })
    .map((sample) => ({ ...sample, y: [0, sample.y[LAGS.indexOf(5)]] }));
  const model = fitPayoffs(samples, [0, 5]);
  const closeIndex = new Map(market.map(({ date }, i) => [date, i]));
  const { fitAnnualReservation, compareReservation } = require("./top-up-annual-option-threshold");
  const { annualMonthFlags } = require("./top-up-annual-month-selection");
  const reservation = includeAnnualReservation ? fitAnnualReservation(samples, LATE_MARGIN) : null;
  return { metadata: { from, through, months: samples.length, latestMark: samples.at(-1).mark, predictionMarginPoints: LATE_MARGIN,
    ...(reservation ? { annualReservation: reservation } : {}) }, includeAnnualReservation, includeAnnualMonthRules,
    closeAt({ date }) {
      let lo = 0, hi = market.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (market[mid].date < date) lo = mid + 1;
        else hi = mid;
      }
      return market[lo - 1] ?? null;
    },
    pick(row, nominalMonth) {
      if (row.date <= through) throw new Error("An annual wait decision must be after the settled training period");
      const x = featureAt(row);
      const i = closeIndex.get(row.priorCloseDate);
      const nearHigh = x[3] < 1, drop2 = market[i].adjustedClose <= market[i - 1].adjustedClose * 0.98;
      return { blind: true, nearHigh, drop2,
        fittedPrice: chooseWait(model, x, LATE_MARGIN, false, [0, 5]) === 5,
        ...(includeAnnualMonthRules ? annualMonthFlags(nearHigh, drop2, x[0]) : {}),
        ...(reservation ? compareReservation(estimatesForWait(model, x, false)[1], nominalMonth, reservation) : {}) };
    } };
}

function fitActionablePayoffs({ market, cathay, guangfa, protocol, from, through, lot, netTraining = false,
  unitTraining = false, trainingCap = MODELED_CAP_CENTS, featureAt = priorCloseFeatures(market), includeYearAgreement = false,
  payday, matchAllPaydays, poolOffsets }) {
  const { rows, monthly } = trainingCalendar({ cathay, guangfa, from, through, payday, matchAllPaydays });
  const sources = cathay === guangfa ? rows.slice(0, 1) : rows;
  const navs = sources.map((nav) => hypotheticalHeadroom(attachShortWaitSignals(nav, market), protocol, trainingCap));
  const panel = poolOffsets && actionablePaydayPanel(rows[0], from, through, poolOffsets);
  if (panel && (includeYearAgreement || unitTraining || !netTraining || !matchAllPaydays)) {
    throw new Error("Payday pooling requires matched months and the original per-lot net labels");
  }
  const indices = panel ? panel.entries.map(({ index }) => index) : monthly;
  const labels = buildActionLabels({ navs, indices, lot, protocol, featureAt, markDelay: MARK, netTraining, unitTraining });
  if (panel) for (const samples of Object.values(labels)) samples.forEach((sample, i) => {
    sample.weightYear = panel.entries[i].weightYear;
  });
  const fits = Object.fromEntries(Object.entries(labels).map(([key, samples]) => [key, fitPayoffs(samples, ACTION_LAGS)]));
  const agreement = includeYearAgreement ? Object.fromEntries(["frozen", "updated"].map((key) =>
    [key, fitMonthlyConsensus(labels[key], ACTION_LAGS)])) : null;
  const decideWith = (key, days, knownFeatureAt, pickLag) => {
    const choice = firstActionableDay(days, lot, protocol);
    if (choice === null) return 0;
    const day = key === "updated" ? days[choice] : days[0];
    return postponeFromChoice(choice, pickLag(knownFeatureAt(day)));
  };
  return { trainingLots: panel ? panel.months.length : monthly.length, ...(panel ? { trainingScenarios: indices.length } : {}),
    forecast: (key, row) => estimatesForWait(fits[key], featureAt(row), false),
    decide: (key, days, knownFeatureAt = featureAt, margin = LATE_MARGIN) => {
      if (key === "arrival") return chooseWait(fits.arrival, knownFeatureAt(days[0]), margin, false, ACTION_LAGS);
      return decideWith(key, days, knownFeatureAt, (x) => chooseWait(fits[key], x, margin, false, ACTION_LAGS));
    }, ...(agreement ? { agreementLots: agreement.frozen.settledLots, agreementYears: agreement.frozen.years,
    decideAgreement: (key, variant, days) => decideWith(key, days, featureAt, (x) =>
      consensusChoices(agreement[key], x, ACTION_LAGS, LATE_MARGIN)[variant]) } : {}) };
}

const ACTION_POLICIES = ["arrival", "frozen", "updated"];

function scoreActionableAccess({ rows, protocol, lot, trainingThrough, variants, allowReserveSweep = false, auditFills,
  payday, matchAllPaydays, fullCutoffKeys, includeCutoffFriction, includeCutoffAttribution }) {
  const capacity = configureCapacity(rows, protocol, "announced");
  const index = new Map(capacity.map(({ date }, i) => [date, i]));
  const policies = Object.fromEntries(Object.entries(variants).map(([key, choose]) => [key, ({ date }, offset) => {
    const start = index.get(date);
    return choose(capacity.slice(start, start + MARK + 1), capacity[start - offset]);
  }]));
  return (from) => replayNoticeAccess({ rows, protocol, trainingThrough, from, lots: [lot], policies,
    validatePlan: assertIsolatedActionableFills, allowReserveSweep, auditFills, payday, matchAllPaydays, fullCutoffKeys,
    includeCutoffFriction, includeCutoffAttribution });
}

function actionableAccess({ decide, ...options }) {
  return scoreActionableAccess({ ...options, variants: Object.fromEntries(ACTION_POLICIES.map((key) =>
    [key, (days) => decide(key, days)])) });
}

function compareActionablePayoffs({ market, cathay, guangfa, rows, protocol, model, netTraining = false, unitTraining = false }) {
  return Object.fromEntries([4000, 80000].map((lot) => {
    const { trainingLots, decide } = fitActionablePayoffs({ market, cathay, guangfa, protocol,
      from: model.from, through: model.through, lot, netTraining, unitTraining });
    const score = actionableAccess({ rows, protocol, lot, trainingThrough: model.through, decide });
    return [lot, { trainingLots, southernFull: score(rows[0].date), southernTight: score("2026-07-21") }];
  }));
}

function auditDay28ActionableAnnual({ market, cathay, guangfa, protocol, netTraining = false, unitTraining = false }) {
  const history = pairedFundCalendars({ reference: cathay, other: guangfa,
    from: "2013-01-01", through: "2022-12-31" });
  const funds = ["cathay", "guangfa"], lot = LOT_CENTS;
  const epochs = [2018, 2019, 2020, 2021, 2022].map((year) => {
    const { train, test } = actionableAnnualBounds(history.calendar, year, 5);
    const { trainingLots, decide } = fitActionablePayoffs({ market, cathay, guangfa, ...train, protocol, lot, netTraining, unitTraining });
    const results = Object.fromEntries(funds.map((fund, i) => {
      const nav = history.rows[i].filter(({ date }) => date >= test.from && date <= test.through);
      const rows = hypotheticalHeadroom(attachShortWaitSignals(nav, market), protocol);
      const score = actionableAccess({ rows, protocol, lot, trainingThrough: train.through, decide });
      return [fund, score(test.from)];
    }));
    return { year, train, test, trainingLots, results };
  });
  const epsilon = 1e-8;
  const summarize = (fund, offset, policy) => {
    const traces = epochs.map(({ results }) => results[fund].byMissedCutoff[offset][policy]);
    if (traces.some(({ byLot }) => !byLot[lot])) throw new Error("Compare only fully matched annual action policies");
    const edges = traces.map(({ byLot }) => byLot[lot].netAt10BpsPercent);
    const positive = edges.filter((n) => n > epsilon).length, negative = edges.filter((n) => n < -epsilon).length;
    return { positive, negative, ties: edges.length - positive - negative, meanEdgePercent: mean(edges),
      waits: traces.reduce((n, row) => n + row.waits.length, 0) };
  };
  return { scope: "nonoverlapping_test_years_common_nav_calendar_hypothetical_quota", lotCents: lot, epochs,
    byMissedCutoff: Object.fromEntries([0, 1].map((offset) => [offset, Object.fromEntries(funds.map((fund) =>
      [fund, Object.fromEntries(ACTION_POLICIES.map((key) => [key, summarize(fund, offset, key)]))]))])) };
}

function auditDay28ActionableEarlyIndex({ market, protocol, includeOneDayGate = false }) {
  const lot = LOT_CENTS;
  const index = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose, minOrderCents: 100 }));
  const dates = index.map(({ date }) => date);
  const blocks = [1992, 1997, 2002, 2007].map((year) => {
    const { train, test } = actionableBlockBounds(dates, year, 5, 5);
    const { trainingLots, decide, forecast } = fitActionablePayoffs({ market, cathay: index, guangfa: index, ...train, protocol,
      lot, netTraining: true });
    const nav = index.filter(({ date }) => date >= test.from && date <= test.through);
    const rows = hypotheticalHeadroom(attachShortWaitSignals(nav, market), protocol);
    const variants = Object.fromEntries(ACTION_POLICIES.map((key) => [key, (days) => decide(key, days)]));
    variants.fixedAtChoice = (days) => postponeFromChoice(firstActionableDay(days, lot, protocol), 1);
    const fullCutoffKeys = [];
    if (includeOneDayGate) {
      for (const state of ["frozen", "updated"]) for (const [name, margin] of [["oneZero", 0], ["oneTen", LATE_MARGIN]]) {
        const key = `${state}_${name}`;
        variants[key] = (days) => {
          const choice = firstActionableDay(days, lot, protocol);
          if (choice === null) return 0;
          const row = state === "frozen" ? days[0] : days[choice];
          const estimate = forecast(state, row)[1];
          return postponeFromChoice(choice, bestWaitIndex([0, estimate], margin));
        };
        fullCutoffKeys.push(key);
      }
    }
    const outcomes = scoreActionableAccess({ rows, protocol, lot, trainingThrough: train.through, variants, fullCutoffKeys,
      includeCutoffFriction: includeOneDayGate })(test.from);
    return { train, test, trainingLots, outcomes };
  });
  return { scope: "early_us_index_price_proxy_not_fund_nav_or_historical_quota", lotCents: lot,
    hypotheticalDailyCapCents: MODELED_CAP_CENTS, blocks };
}

function auditDay28ActionableTransfer({ market, cathay, guangfa, dacheng, protocol, netTraining = false, unitTraining = false,
  grossCapCents }) {
  const { trainingLots, decide } = fitActionablePayoffs({ market, cathay, guangfa, protocol,
    ...TRANSFER_TRAIN, lot: LOT_CENTS, netTraining, unitTraining });
  const known = new Map(attachShortWaitSignals(cathay.filter(({ date }) => date >= TRANSFER_TEST.from), market)
    .map(({ date, priorCloseDate }) => [date, priorCloseDate]));
  return { trainingLots, ...Object.fromEntries(ACTION_POLICIES.map((key) => [key,
    replayCapacityLabelTransfer({ cathay, guangfa, dacheng, protocol, trainingThrough: TRANSFER_TRAIN.through,
      ...TRANSFER_TEST, grossCapCents, validatePlan: assertIsolatedActionableFills,
      choose: (_, capacity, i) => decide(key, capacity.slice(i, i + MARK + 1).map((row) =>
        ({ ...row, priorCloseDate: known.get(row.date) }))) })])) };
}

function actionableCapFits({ market, cathay, guangfa, protocol, from, through }) {
  return Object.fromEntries(ACTION_CAPS.map((trainingCap) => [trainingCap, fitActionablePayoffs({ market, cathay, guangfa,
    protocol, from, through, lot: LOT_CENTS, netTraining: true, trainingCap })]));
}

function compareActionableCaps({ market, cathay, guangfa, rows, protocol, model }) {
  const fits = actionableCapFits({ market, cathay, guangfa, protocol, from: model.from, through: model.through });
  const variants = {
    fixed200: (days) => fits[MODELED_CAP_CENTS].decide("frozen", days),
    matchedCap: (days) => {
      const cap = matchingActionCap(days[0].grossCents, LOT_CENTS, protocol.ordinaryCents);
      return fits[cap]?.decide("frozen", days) ?? 0;
    }
  };
  const score = scoreActionableAccess({ rows, protocol, lot: LOT_CENTS, trainingThrough: model.through, variants });
  return { trainingCapsCents: ACTION_CAPS, lotCents: LOT_CENTS, southernFull: score(rows[0].date),
    southernTight: score("2026-07-21") };
}

function auditDay28ActionableCapTransfer({ market, cathay, guangfa, dacheng, protocol }) {
  const fits = actionableCapFits({ market, cathay, guangfa, protocol, ...TRANSFER_TRAIN });
  const known = new Map(attachShortWaitSignals(cathay.filter(({ date }) => date >= TRANSFER_TEST.from), market)
    .map(({ date, priorCloseDate }) => [date, priorCloseDate]));
  const byCap = Object.fromEntries(ACTION_CAPS.map((grossCapCents) => {
    const score = (trainingCap) => replayCapacityLabelTransfer({ cathay, guangfa, dacheng, protocol,
      trainingThrough: TRANSFER_TRAIN.through, ...TRANSFER_TEST, grossCapCents, validatePlan: assertIsolatedActionableFills,
      choose: (_, capacity, i) => fits[trainingCap].decide("frozen", capacity.slice(i, i + MARK + 1).map((row) =>
        ({ ...row, priorCloseDate: known.get(row.date) }))) });
    const fixed200 = score(MODELED_CAP_CENTS);
    return [grossCapCents, { fixed200, matchedCap: grossCapCents === MODELED_CAP_CENTS ? fixed200 : score(grossCapCents) }];
  }));
  return { training: { ...TRANSFER_TRAIN, lots: fits[MODELED_CAP_CENTS].trainingLots }, byCap };
}

function staleActionableVariants(options, includeStaleAgreement = false) {
  const olderFeatures = previousUsCloseFeatures(options.market);
  const fresh = fitActionablePayoffs({ ...options, netTraining: true });
  const aligned = fitActionablePayoffs({ ...options, netTraining: true, featureAt: olderFeatures });
  const variants = Object.fromEntries(ACTION_POLICIES.flatMap((key) => [
    [`${key}Fresh`, (days) => fresh.decide(key, days)],
    [`${key}Stale`, (days) => fresh.decide(key, days, olderFeatures)],
    [`${key}LagFit`, (days) => aligned.decide(key, days)]
  ]));
  if (includeStaleAgreement) for (const key of ["frozen", "updated"]) {
    for (const availability of ["fresh", "stale"]) for (const exact of [true, false]) {
      const label = `${key}${availability === "fresh" ? "Fresh" : "Stale"}Agree${exact ? "Exact" : "Shorter"}`;
      variants[label] = (days) => agreeOnAvailableWaits({ fresh: () => variants[`${key}Fresh`](days),
        stale: () => variants[`${key}Stale`](days), matched: () => variants[`${key}LagFit`](days) }, availability, exact);
    }
  }
  return { variants, trainingLots: fresh.trainingLots };
}

function compareStaleActionable({ market, cathay, guangfa, rows, protocol, model, includeStaleAgreement }) {
  const lot = LOT_CENTS;
  const { variants, trainingLots } = staleActionableVariants({ market, cathay, guangfa, protocol, lot,
    from: model.from, through: model.through }, includeStaleAgreement);
  const score = scoreActionableAccess({ rows, protocol, lot, trainingThrough: model.through, variants });
  return { lotCents: lot, trainingLots, southernFull: score(rows[0].date), southernTight: score("2026-07-21") };
}

function replayActionableTransferVariants({ market, cathay, guangfa, dacheng, protocol, grossCapCents }, variants,
  { allowReserveSweep = false, auditFills, payday, matchAllPaydays, fullCutoffKeys = [], includeCutoffFriction = false,
    includeCutoffOracle = false, includeCutoffAttribution = false } = {}) {
  const known = new Map(attachShortWaitSignals(cathay.filter(({ date }) => date >= TRANSFER_TEST.from), market)
    .map(({ date, priorCloseDate }) => [date, priorCloseDate]));
  return Object.fromEntries(Object.entries(variants).map(([key, choose]) => [key,
    replayCapacityLabelTransfer({ cathay, guangfa, dacheng, protocol, trainingThrough: TRANSFER_TRAIN.through,
      ...TRANSFER_TEST, grossCapCents, validatePlan: assertIsolatedActionableFills, allowReserveSweep, payday, matchAllPaydays,
      includeFullCutoff: fullCutoffKeys.includes(key), includeCutoffFriction, includeCutoffOracle,
      includeCutoffAttribution: Array.isArray(includeCutoffAttribution) ? includeCutoffAttribution.includes(key) : includeCutoffAttribution,
      auditFills: auditFills ? (inputs) => auditFills(key, inputs) : undefined,
      choose: (_, capacity, i, offset) => {
        const annotate = (row) => ({ ...row, priorCloseDate: known.get(row.date) });
        return choose(capacity.slice(i, i + MARK + 1).map(annotate), annotate(capacity[i - offset]));
      } })]));
}

function actionableSplitFits(options, score) {
  return Object.fromEntries(ACTION_SPLITS.map((reservePercent) => {
    const protocol = { ...options.protocol, reservePercent };
    const lot = LOT_CENTS;
    const { trainingLots, decide } = fitActionablePayoffs({ ...options, protocol, lot, netTraining: true });
    const variants = Object.fromEntries(ACTION_POLICIES.map((key) => [key, (days) => decide(key, days)]));
    variants.fixedAtChoice = (days) => postponeFromChoice(firstActionableDay(days, lot, protocol), 1);
    return [reservePercent, { trainingLots, ...score(protocol, variants) }];
  }));
}

const auditChoiceWaits = (key, inputs) => ["frozen", "updated"].includes(key) ? auditMatchedWaitDates(inputs) : null;

function compareActionableSplits({ market, cathay, guangfa, rows, protocol, model, includeActionableMatch }) {
  return actionableSplitFits({ market, cathay, guangfa, protocol, from: model.from, through: model.through },
    (splitProtocol, variants) => {
      const score = scoreActionableAccess({ rows, protocol: splitProtocol, lot: LOT_CENTS, trainingThrough: model.through,
        variants, allowReserveSweep: true, auditFills: includeActionableMatch ? auditChoiceWaits : undefined });
      return { southernFull: score(rows[0].date), southernTight: score("2026-07-21") };
    });
}

function auditDay28ActionableSplitTransfer(options) {
  return actionableSplitFits({ ...options, ...TRANSFER_TRAIN }, (protocol, variants) =>
    replayActionableTransferVariants({ ...options, protocol }, variants, {
      allowReserveSweep: true, auditFills: options.includeActionableMatch ? auditChoiceWaits : undefined
    }));
}

function actionableSoxVariants({ market, sox, ...options }) {
  const menu = { price: priorCloseFeatures(market), sox: withSoxRelativeStrength(market, sox),
    soxLagged: withSoxRelativeStrength(market, sox, 1) };
  const fits = Object.fromEntries(Object.entries(menu).map(([key, featureAt]) => [key,
    fitActionablePayoffs({ ...options, market, lot: LOT_CENTS, netTraining: true, featureAt })]));
  const trainingLots = fits.price.trainingLots;
  if (Object.values(fits).some((fit) => fit.trainingLots !== trainingLots)) {
    throw new Error("SOX alternatives must use the same training lots");
  }
  const variants = Object.fromEntries(Object.entries(fits).flatMap(([key, { decide }]) => ["frozen", "updated"].map((state) =>
    [`${key}_${state}`, (days) => decide(state, days)])));
  return { trainingLots, variants };
}

function compareActionableSox({ market, cathay, guangfa, rows, protocol, model, sox }) {
  const { trainingLots, variants } = actionableSoxVariants({ market, sox, cathay, guangfa, protocol,
    from: model.from, through: model.through });
  const score = scoreActionableAccess({ rows, protocol, lot: LOT_CENTS, trainingThrough: model.through, variants });
  return { trainingLots, southernFull: score(rows[0].date), southernTight: score("2026-07-21") };
}

function auditDay28ActionableSoxTransfer(options) {
  const { trainingLots, variants } = actionableSoxVariants({ ...options, ...TRANSFER_TRAIN });
  return { trainingLots, ...replayActionableTransferVariants(options, variants) };
}

function actionablePaydayFits(options, score) {
  const train = (payday) => fitActionablePayoffs({ ...options, lot: LOT_CENTS, netTraining: true, payday, matchAllPaydays: true });
  const anchor = train("28");
  const pooled = options.includeActionablePooling ? Object.fromEntries(Object.entries({ pooled: [0], pooledAccess: [0, 1] })
    .map(([key, poolOffsets]) => [key, fitActionablePayoffs({ ...options, lot: LOT_CENTS,
      netTraining: true, matchAllPaydays: true, poolOffsets })])) : {};
  if (Object.values(pooled).some(({ trainingLots }) => trainingLots !== anchor.trainingLots)) {
    throw new Error("Pooled payoff fits must use the benchmark's original nominal months");
  }
  return Object.fromEntries(PAYDAYS.map((payday) => {
    const sameDate = payday === "28" ? anchor : train(payday);
    if (sameDate.trainingLots !== anchor.trainingLots) throw new Error("Payday models must train on the same months");
    const variants = Object.fromEntries(Object.entries({ day28: anchor, aligned: sameDate, ...pooled }).flatMap(([key, { decide }]) =>
      ["frozen", "updated"].map((state) => [`${key}_${state}`, (days) => decide(state, days)])));
    for (const [key, { decide }] of Object.entries(pooled)) {
      for (const state of ["frozen", "updated"]) variants[`${key}Zero_${state}`] = (days) => decide(state, days, undefined, 0);
    }
    return [payday, { trainingLots: anchor.trainingLots,
      ...(options.includeActionablePooling ? { pooledTrainingScenarios: Object.fromEntries(Object.entries(pooled)
        .map(([key, { trainingScenarios }]) => [key, trainingScenarios])) } : {}), ...score(payday, variants) }];
  }));
}

function compareActionablePaydays({ market, cathay, guangfa, rows, protocol, model, includeActionablePooling }) {
  return actionablePaydayFits({ market, cathay, guangfa, protocol, from: model.from, through: model.through, includeActionablePooling },
    (payday, variants) => ({ southernFull: scoreActionableAccess({ rows, protocol, lot: LOT_CENTS,
      trainingThrough: model.through, variants, payday, matchAllPaydays: true })(rows[0].date) }));
}

function auditDay28ActionablePaydayTransfer(options) {
  return actionablePaydayFits({ ...options, ...TRANSFER_TRAIN }, (payday, variants) =>
    replayActionableTransferVariants(options, variants, { payday, matchAllPaydays: true }));
}

function actionableFundGateVariants({ cathay, guangfa, protocol, ...options }) {
  const lot = LOT_CENTS;
  const train = (a, b) => fitActionablePayoffs({ ...options, cathay: a, guangfa: b, protocol, lot, netTraining: true });
  const { rows: [left, right] } = pairedFundCalendars({ reference: cathay, other: guangfa,
    from: options.from, through: options.through });
  const joint = train(left, right), funds = [train(left, left), train(right, right)];
  if (funds.some(({ trainingLots }) => trainingLots !== joint.trainingLots)) {
    throw new Error("Fund gates must use the same dated training lots");
  }
  const variants = Object.fromEntries(["frozen", "updated"].flatMap((state) => {
    const cache = new Map();
    const pick = (days, mode) => {
      const start = days[0].date;
      if (!cache.has(start)) {
        const choice = firstActionableDay(days, lot, protocol);
        if (choice === null) cache.set(start, { choice });
        else {
          const row = state === "frozen" ? days[0] : days[choice];
          const pooled = joint.forecast(state, row), individual = funds.map((fund) => fund.forecast(state, row));
          if (pooled.some((value, i) => Math.abs(value - (individual[0][i] + individual[1][i]) / 2) > 1e-8)) {
            throw new Error("Separate fund forecasts must reconcile to their pooled mean before screening");
          }
          const rules = selectFundGate({ joint: pooled, funds: individual, margin: LATE_MARGIN });
          const diagnostic = selectFundGate({ joint: pooled, funds: individual, margin: 0 });
          cache.set(start, { choice, rules: { ...rules, oneMeanZero: diagnostic.oneMean, oneBothZero: diagnostic.oneBoth } });
        }
      }
      const { choice, rules } = cache.get(start);
      return postponeFromChoice(choice, rules?.[mode] ?? 0);
    };
    return ["reference", "oneMean", "oneBoth", "confirm", "maximin", "oneMeanZero", "oneBothZero"]
      .map((mode) => [`${state}_${mode}`, (days) => pick(days, mode)]);
  }));
  return { trainingLots: joint.trainingLots, variants };
}

const FULL_CUTOFF_KEYS = ["frozen_oneBothZero", "updated_oneBothZero", "updated_confirm"];

function compareActionableFundGate({ market, cathay, guangfa, rows, protocol, model, includeFullCutoff, includeCutoffFriction }) {
  const { trainingLots, variants } = actionableFundGateVariants({ market, cathay, guangfa, protocol,
    from: model.from, through: model.through });
  const score = scoreActionableAccess({ rows, protocol, lot: LOT_CENTS, trainingThrough: model.through, variants,
    fullCutoffKeys: includeFullCutoff ? FULL_CUTOFF_KEYS : undefined, includeCutoffFriction });
  return { trainingLots, southernFull: score(rows[0].date), southernTight: score("2026-07-21") };
}

function auditDay28ActionableFundGateTransfer(options) {
  const { trainingLots, variants } = actionableFundGateVariants({ ...options, ...TRANSFER_TRAIN });
  return { trainingLots, ...replayActionableTransferVariants(options, variants,
    { fullCutoffKeys: options.includeFullCutoff ? FULL_CUTOFF_KEYS : undefined,
      includeCutoffFriction: options.includeCutoffFriction }) };
}

function auditDay28RobustCutoffOracle({ rows, protocol, transfer = null }) {
  const policies = { earliest: () => 0 };
  const southern = replayNoticeAccess({ rows, protocol, trainingThrough: TRANSFER_TRAIN.through,
    from: rows[0].date, lots: [LOT_CENTS], policies, includeCutoffOracle: true });
  const earlier = transfer && replayActionableTransferVariants(transfer, policies, { includeCutoffOracle: true });
  return { southern: southern.cutoffOracle[LOT_CENTS], ...(earlier ? { transfer: earlier.earliest.cutoffOracle } : {}) };
}

const PAIRED_ACCESS_KEYS = ["onTimeZero", "meanZero", "worstZero", "worstTen"];
const MONTH_GATE_SPECS = { gateFixed: ["fixed"], gateDynamic: ["dynamic"], gatePositive: ["positive"],
  gateRankFixed: ["fixed", true], gateRankDynamic: ["dynamic", true] };
const MONTH_GATE_KEYS = Object.keys(MONTH_GATE_SPECS);
const RECHECK_BASES = ["meanZero", "gateRankFixed"], RECHECK_MODES = ["frozen", "updated"];
const recheckKey = (key, mode) => `${key}_recheck_${mode}`;
function pairedAccessAuditOptions({ includeMonthGate, includeHoldRecheck, includeCutoffAttribution }) {
  const chosen = includeMonthGate ? [...PAIRED_ACCESS_KEYS, ...MONTH_GATE_KEYS] : PAIRED_ACCESS_KEYS;
  const added = includeHoldRecheck ? RECHECK_BASES.flatMap((key) => RECHECK_MODES.map((mode) => recheckKey(key, mode))) : [];
  return { fullCutoffKeys: [...chosen, ...added], includeCutoffFriction: true,
    includeCutoffAttribution: includeCutoffAttribution ? chosen : false };
}

function pairedAccessVariants({ market, cathay, guangfa, protocol, from, through, includeMonthGate, includeHoldRecheck }) {
  const { rows } = trainingCalendar({ cathay, guangfa, from, through });
  const lot = LOT_CENTS, featureAt = priorCloseFeatures(market);
  const navs = rows.map((nav) => hypotheticalHeadroom(attachShortWaitSignals(nav, market), protocol));
  const receipts = actionablePaydaySchedule(rows[0], from, through, { accessOffset: 1 });
  const labels = [0, 1].map((offset) => buildActionLabels({ navs, featureAt, lot, protocol, markDelay: MARK,
    netTraining: true, indices: receipts.map(({ index }) => index + offset) }).frozen);
  const fits = fitPairedAccess(...labels);
  const variants = Object.fromEntries(Object.entries(fits).flatMap(([key, fit]) => [[0, "Zero"], [LATE_MARGIN, "Ten"]]
    .map(([margin, suffix]) => [key + suffix, (days, anchor) =>
      pickPairedAccessRelease({ days, anchor, protocol, lot, fit, featureAt, margin })])));
  const gate = includeMonthGate ? fitActionableMonthGate(...labels) : null;
  if (gate) for (const [key, [mode, relativeRank]] of Object.entries(MONTH_GATE_SPECS)) {
    variants[key] = (days, anchor) =>
      pickMonthGateRelease({ days, anchor, protocol, lot, fit: gate, featureAt, mode, relativeRank });
  }
  if (includeHoldRecheck) {
    if (!gate) throw new Error("The recheck needs both the broad and the sparse entry rules");
    const recheck = fitHoldRecheck({ navs, receipts, protocol, lot, markDelay: MARK, featureAt });
    for (const key of RECHECK_BASES) for (const mode of RECHECK_MODES) {
      variants[recheckKey(key, mode)] = (days, anchor) =>
        decideHoldRecheck({ days, lot, protocol, original: variants[key](days, anchor), mode, featureAt }, recheck);
    }
  }
  const { choose, ...monthGate } = gate ?? {};
  return { trainingLots: receipts.length, trainingLastMark: labels[1].at(-1).mark,
    ...(gate ? { monthGate } : {}), variants };
}

function comparePairedAccess({ market, cathay, guangfa, rows, protocol, model, includeCutoffAttribution, includeMonthGate, includeHoldRecheck }) {
  const { variants, ...metadata } = pairedAccessVariants({ market, cathay, guangfa, protocol,
    from: model.from, through: model.through, includeMonthGate, includeHoldRecheck });
  const score = scoreActionableAccess({ rows, protocol, lot: LOT_CENTS, trainingThrough: model.through, variants,
    ...pairedAccessAuditOptions({ includeCutoffAttribution, includeMonthGate, includeHoldRecheck }) });
  return { ...metadata, southernFull: score(rows[0].date) };
}

function auditDay28PairedAccessTransfer(options) {
  const { variants, ...metadata } = pairedAccessVariants({ ...options, ...TRANSFER_TRAIN });
  return { ...metadata, ...replayActionableTransferVariants(options, variants, pairedAccessAuditOptions(options)) };
}

function quotaSpecificTransferReports(report, transfer, { includeStaleAgreement, includeMonthGate, includeHoldRecheck }) {
  return Object.fromEntries(ACTION_CAPS.filter((cap) => cap !== MODELED_CAP_CENTS).map((grossCapCents) => {
    const options = { ...transfer, grossCapCents };
    return [grossCapCents, { ...report,
      actionableTransfer: auditDay28ActionableTransfer(options),
      actionableNetTransfer: auditDay28ActionableTransfer({ ...options, netTraining: true }),
      actionableUnitsTransfer: auditDay28ActionableTransfer({ ...options, netTraining: true, unitTraining: true }),
      directionTransfer: auditDay28DirectionTransfer(options),
      actionableSplitTransfer: auditDay28ActionableSplitTransfer(options),
      staleActionableTransfer: auditDay28StaleActionableTransfer({ ...options, includeStaleAgreement }),
      actionableYearTransfer: auditDay28ActionableYearTransfer(options),
      actionableSoxTransfer: auditDay28ActionableSoxTransfer(options),
      actionableFundGateTransfer: auditDay28ActionableFundGateTransfer(options),
      actionablePairedAccessTransfer: auditDay28PairedAccessTransfer({ ...options, includeMonthGate, includeHoldRecheck }) }];
  }));
}

function auditDay28StaleActionableTransfer(options) {
  const { variants, trainingLots } = staleActionableVariants({ ...options, lot: LOT_CENTS, ...TRANSFER_TRAIN },
    options.includeStaleAgreement);
  return { trainingLots, ...replayActionableTransferVariants(options, variants) };
}

function actionableYearAgreementVariants(options) {
  const { trainingLots, agreementLots, agreementYears, decide, decideAgreement } = fitActionablePayoffs({
    ...options, lot: LOT_CENTS, netTraining: true, includeYearAgreement: true });
  const variants = Object.fromEntries(["frozen", "updated"].flatMap((key) => [
    [`${key}Full`, (days) => decide(key, days)],
    [`${key}Purged`, (days) => decideAgreement(key, "all", days)],
    [`${key}Unanimous`, (days) => decideAgreement(key, "unanimous", days)],
    [`${key}Maximin`, (days) => decideAgreement(key, "maximin", days)]
  ]));
  return { trainingLots, agreementLots, agreementYears, variants };
}

function compareActionableYearAgreement({ market, cathay, guangfa, rows, protocol, model }) {
  const { variants, ...metadata } = actionableYearAgreementVariants({ market, cathay, guangfa, protocol,
    from: model.from, through: model.through });
  const score = scoreActionableAccess({ rows, protocol, lot: LOT_CENTS, trainingThrough: model.through, variants });
  return { ...metadata, southernFull: score(rows[0].date), southernTight: score("2026-07-21") };
}

function auditDay28ActionableYearTransfer(options) {
  const { variants, ...metadata } = actionableYearAgreementVariants({ ...options, ...TRANSFER_TRAIN });
  return { ...metadata, ...replayActionableTransferVariants(options, variants) };
}

function fitNavFeatureVariants({ market, source, target, protocol, from, through }, features) {
  const base = fitActionablePayoffs({ market, cathay: source, guangfa: source, protocol, from, through,
    lot: LOT_CENTS, netTraining: true });
  const variants = { price: (days) => base.decide("frozen", days) };
  for (const [key, featureFor] of Object.entries(features)) {
    const fit = fitActionablePayoffs({ market, cathay: source, guangfa: source, protocol, from, through,
      lot: LOT_CENTS, netTraining: true, featureAt: featureFor(source) });
    if (fit.trainingLots !== base.trainingLots) throw new Error("NAV gap alternatives must preserve the same training lots");
    const query = featureFor(target);
    variants[key] = (days) => fit.decide("frozen", days, query);
  }
  return { trainingLots: base.trainingLots, variants };
}

function fitNavGapVariants(options) {
  return fitNavFeatureVariants(options, Object.fromEntries([3, 2].flatMap((lag) => ["sameAge", "gap"].map((mode) =>
    [`${mode}${lag}`, (nav) => withLaggedNavContrast(options.market, nav, lag, mode)]))));
}

function fitNavFxVariants(options, rates) {
  const from = options.from === "2013-01-01" ? "2013-02-01" : options.from;
  return fitNavFeatureVariants({ ...options, from }, Object.fromEntries([14, 21].flatMap((buffer) =>
    ["sameAge", "raw", "fx", "adjusted"].map((mode) =>
      [`${mode}${buffer}`, (nav) => withBufferedNavFx(options.market, nav, rates, buffer, mode)]))));
}

function compareActionableNavGap({ market, cathay, guangfa, rows, protocol, from, through }) {
  return Object.fromEntries(Object.entries({ cathay, guangfa }).map(([fund, source]) => {
    const { trainingLots, variants } = fitNavGapVariants({ market, source, target: rows, protocol, from, through });
    const score = scoreActionableAccess({ rows, protocol, trainingThrough: through, lot: LOT_CENTS, variants });
    return [fund, { trainingLots, southernFull: score(rows[0].date), southernTight: score("2026-07-21") }];
  }));
}

function auditDay28ActionableNavGapTransfer({ market, cathay, guangfa, protocol, navFx = null }) {
  const { calendar, rows: paired } = pairedFundCalendars({ reference: cathay, other: guangfa, ...TRANSFER_TEST });
  if (calendar.at(-1) !== TRANSFER_TEST.through) throw new Error("NAV gap transfer needs the common holdout cutoff");
  return Object.fromEntries(Object.entries({ cathay, guangfa }).map(([fund, source], i) => {
    const rows = hypotheticalHeadroom(attachShortWaitSignals(paired[i], market), protocol);
    const options = { market, source, target: source, protocol, ...TRANSFER_TRAIN };
    const { trainingLots, variants } = navFx ? fitNavFxVariants(options, navFx) : fitNavGapVariants(options);
    return [fund, { trainingLots, holdout: scoreActionableAccess({ rows, protocol, trainingThrough: TRANSFER_TRAIN.through,
      lot: LOT_CENTS, variants })(TRANSFER_TEST.from) }];
  }));
}

function compareActionableNavFx({ market, cathay, guangfa, rows, protocol, from, through, navFx }) {
  return Object.fromEntries(Object.entries({ cathay, guangfa }).map(([fund, source]) => {
    const { trainingLots, variants } = fitNavFxVariants({ market, source, target: rows, protocol, from, through }, navFx);
    const score = scoreActionableAccess({ rows, protocol, trainingThrough: through, lot: LOT_CENTS, variants });
    return [fund, { trainingLots, southernFull: score("2024-05-01"), southernTight: score("2026-07-21") }];
  }));
}

function compareCapacityLabels({ market, cathay, guangfa, model, rows, protocol }) {
  const train = capacityMonthlyTrainer({ market, cathay, guangfa, from: model.from, through: model.through, protocol });
  const lots = [4000, 80000], policyKeys = ["monthlyCapZero", "monthlyCapTenBps", "monthlyCapWhenTight"];
  const byAmount = Object.fromEntries(lots.map((lot) => {
    const { fit, changedLabels } = train(lot);
    const decide = (model, x, margin = 0) => chooseWait(model, x, margin, false, LAGS);
    const additionalPolicies = { monthlyCapZero: (x) => decide(fit, x),
      monthlyCapTenBps: (x) => decide(fit, x, LATE_MARGIN),
      monthlyCapWhenTight: (x, row) => decide(row.grossCents <= MODELED_CAP_CENTS ? fit : model.monthly, x) };
    const evaluate = (from) => {
      const replay = evaluateFrequencyAlternatives({ market, model, rows, protocol, from, lots: [lot], additionalPolicies });
      const announced = replay.lots?.[lot].announced;
      if (!announced) return replay;
      return { fundingMonths: replay.fundingMonths, mark: announced.mark, matched: announced.matched,
        uncappedTrainingReferencePercent: { zero: announced.policies.monthlyZero.edgePercent,
          tenBps: announced.policies.monthlyTenBps.edgePercent },
        policies: Object.fromEntries(policyKeys.map((key) => [key, {
          ...replay.waits[key], edgePercent: announced.policies[key].edgePercent,
          worstCancelOnePercent: announced.extraCancellations[key].worstCasePercent
        }])) };
    };
    return [lot, { trainingLots: fit.trainingLots, changedLabels, southernFull: evaluate(rows[0].date),
      southernTight: evaluate("2026-07-21") }];
  }));
  return { scope: "hypothetical_training_limit_real_test_nav_dated_announcement_proxy", assumedTrainingCapCents: MODELED_CAP_CENTS,
    ordinaryCents: protocol.ordinaryCents, byAmount };
}

function auditAlignedDay28({ market, cathay, guangfa, rows, protocol, includeBlend = false, includeDownside = false,
  includeCheckpoints = false, includeSparseConsensus = false, includeSparseTransfer = false, includeHuber = false,
  includeCapacityLabels = false, realYield = null, composite = null, includeAgreement = false, includeNeighbors = false,
  includeMixedAccess = false, includeDurationRank = false, includeDirectionPayoffs = false, includeActionablePayoffs = false,
  includeActionableNet = false, includeActionableCaps = false, includeActionableUnits = false,
  includeStaleActionable = false, includeStaleAgreement = false, includeActionableYearAgreement = false,
  includeActionableNavGap = false, navFx = null, includeActionableSplits = false, includeActionableMatch = false, sox = null,
  includeActionablePaydays = false, includeActionablePooling = false, includeActionableFundGate = false, includeFullCutoff = false,
  includeCutoffFriction = false, includePairedAccess = false, includeCutoffAttribution = false, includeMonthGate = false,
  includeHoldRecheck = false }) {
  const fits = [
    { from: "2013-01-01", through: "2019-12-31" },
    { from: "2015-01-01", through: "2023-08-31" }
  ];
  let blend;
  const out = { scope: "historical_fit_frequency_comparison_no_prospective_orders", lags: LAGS, marginPoints: LATE_MARGIN,
    fits: fits.map(({ from, through }) => {
      const model = fitFrequencyAlternatives({ market, cathay, guangfa, from, through });
      if (includeBlend && through === "2019-12-31") {
        const calibration = calibrateDay28Blend({ model, market, cathay, guangfa, lags: LAGS, markDelay: MARK });
        if (calibration.windows.some(({ mark }) => mark >= rows[0].date)) throw new Error("Calibration must settle before Southern I evaluation");
        const choose = (fit) => (x) => fit ? blendedWait(model, x, LAGS, fit.monthlyWeight, fit.margin) : 0;
        const additionalPolicies = { meanBlend: choose(calibration.meanChoice), robustBlend: choose(calibration.robustChoice),
          equalBlend: choose({ monthlyWeight: 0.5, margin: 0 }) };
        const evaluate = (from) => evaluateFrequencyAlternatives({ market, model, rows, protocol, from,
          lots: [4000, 80000], additionalPolicies });
        blend = { calibration, southernFull: evaluate(rows[0].date), southernTight: evaluate("2026-07-21") };
      }
      const test = (from) => evaluateFrequencyAlternatives({ market, model, rows, protocol, from, lots: [4000, 80000] });
      const compare = (tag, featureAt, fitPayoff) => comparePayoffVariant({ market, cathay, guangfa, model, rows,
        protocol, tag, featureAt, fitPayoff });
      return { training: { from, through, dailyLots: model.daily.trainingLots, monthlyLots: model.monthly.trainingLots },
        southernFull: test(rows[0].date), southernTight: test("2026-07-21"),
        ...(includeDownside ? { downsideShare: compare("Downside", withDownsideShare(market)) } : {}),
        ...(includeHuber ? { huber: compare("Huber", priorCloseFeatures(market), fitHuberPayoffs) } : {}),
        ...(composite ? { compositeRelative: compare("Composite", withCompositeRelativeStrength(market, composite)) } : {}),
        ...(includeAgreement && composite ? { compositeAgreement: compareCompositeAgreement({ market, cathay, guangfa,
          composite, model, rows, protocol, includeDurationRank }) } : {}),
        ...(includeNeighbors ? { neighborLabels: compareNeighborLabels({ market, cathay, guangfa, rows, protocol, from, through }) } : {}),
        ...(includeMixedAccess && composite ? { mixedAccess: compareMixedAccess({ market, cathay, guangfa, rows,
          protocol, composite, model }) } : {}),
        ...(includeDirectionPayoffs ? { directionPayoffs: compareDirectionPayoffs({ market, cathay, guangfa, rows,
          protocol, model }) } : {}),
        ...(includeActionablePayoffs ? { actionablePayoffs: compareActionablePayoffs({ market, cathay, guangfa, rows,
          protocol, model }) } : {}),
        ...(includeActionableNet ? { actionableNet: compareActionablePayoffs({ market, cathay, guangfa, rows,
          protocol, model, netTraining: true }) } : {}),
        ...(includeActionableCaps ? { actionableCaps: compareActionableCaps({ market, cathay, guangfa, rows, protocol, model }) } : {}),
        ...(includeActionableUnits ? { actionableUnits: compareActionablePayoffs({ market, cathay, guangfa, rows,
          protocol, model, netTraining: true, unitTraining: true }) } : {}),
        ...(includeStaleActionable ? { staleActionable: compareStaleActionable({ market, cathay, guangfa, rows,
          protocol, model, includeStaleAgreement }) } : {}),
        ...(includeActionableYearAgreement ? { actionableYearAgreement: compareActionableYearAgreement({ market,
          cathay, guangfa, rows, protocol, model }) } : {}),
        ...(includeActionableNavGap ? { actionableNavGap: compareActionableNavGap({ market, cathay, guangfa,
          rows, protocol, from, through }) } : {}),
        ...(navFx ? { actionableNavFx: compareActionableNavFx({ market, cathay, guangfa,
          rows, protocol, from, through, navFx }) } : {}),
        ...(includeActionableSplits ? { actionableSplits: compareActionableSplits({ market, cathay, guangfa,
          rows, protocol, model, includeActionableMatch }) } : {}),
        ...(sox ? { actionableSox: compareActionableSox({ market, cathay, guangfa, rows, protocol, model, sox }) } : {}),
        ...(includeActionablePaydays ? { actionablePaydays: compareActionablePaydays({ market, cathay, guangfa,
          rows, protocol, model, includeActionablePooling }) } : {}),
        ...(includeActionableFundGate ? { actionableFundGate: compareActionableFundGate({ market, cathay, guangfa,
          rows, protocol, model, includeFullCutoff, includeCutoffFriction }) } : {}),
        ...(includePairedAccess ? { actionablePairedAccess: comparePairedAccess({ market, cathay, guangfa, rows, protocol, model,
          includeCutoffAttribution, includeMonthGate, includeHoldRecheck }) } : {}),
        ...(includeCapacityLabels ? { capacityLabels: compareCapacityLabels({ market, cathay, guangfa, model, rows, protocol }) } : {}),
        ...(includeCheckpoints ? { longCheckpoints: compareLongCheckpoints({ market, cathay, guangfa, model, rows, protocol }) } : {}),
        ...(includeSparseConsensus || (includeSparseTransfer && through === "2023-08-31") ? {
          sparseConsensus: compareSparseConsensus({ market, cathay, guangfa, model, rows, protocol,
            includeTransfer: includeSparseTransfer && through === "2023-08-31" })
        } : {}),
        ...(realYield ? { realYield: Object.fromEntries([1, 2].map((lag) =>
          [lag, compare("RealYield", withRealYieldChange(market, realYield, lag))])) } : {}) };
    }) };
  return blend ? { ...out, blend } : out;
}

module.exports = { labelsFor, fitFrequencyAlternatives, createDecisions, evaluateFrequencyAlternatives, auditAlignedDay28,
  auditDay28VolatilityScale, auditDay28TreasuryCurve, prepareAnnualVisitSignals,
  auditDay28CapacityTransfer, auditDay28CompositeTransfer, auditDay28NeighborTransfer, auditDay28DirectionTransfer,
  auditDay28ActionableTransfer, auditDay28ActionableAnnual, auditDay28ActionableCapTransfer, auditDay28ActionableEarlyIndex,
  auditDay28StaleActionableTransfer, auditDay28ActionableYearTransfer, auditDay28ActionableNavGapTransfer,
  auditDay28ActionableSplitTransfer, auditDay28ActionableSoxTransfer, auditDay28ActionablePaydayTransfer,
  auditDay28ActionableFundGateTransfer, auditDay28RobustCutoffOracle, auditDay28PairedAccessTransfer,
  quotaSpecificTransferReports };
