const { buildJointRulePanel, walkPanel, settledAnnualTraining, NAMES } = require("./top-up-joint-rule-screen");
const { selectByTerminal, terminalEdges } = require("./top-up-joint-terminal");
const { pairedBlockBands } = require("./top-up-paired-block-bands");
const { gapEvents } = require("./top-up-calendar-gap");
const { expectedTurnAfter } = require("./top-up-month-turn");
const { profileJointFriction } = require("./top-up-joint-friction");
const { auditChronologicalSouthernTransfer } = require("./top-up-chronological-southern-transfer");

const PAYDAYS = Array.from({ length: 28 }, (_, i) => i + 1);
const FUNDS = ["cathay", "guangfa"];
const EPS = 1e-9;
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;

function chooseAfterTrainingOmissions(years, mode, menu, laneCount, method) {
  if (years.length !== 5 || years.some(({ year }, i) => year !== years[0].year + i) ||
      !["mean", "weakest"].includes(mode) || !["unanimous", "maximin"].includes(method) ||
      !menu.includes("earliest") || new Set(menu).size !== menu.length) {
    throw new Error("Use five settled consecutive years with an earliest baseline");
  }
  const score = (edges) => mode === "weakest" ? Math.min(...edges) : mean(edges);
  const training = [years, ...years.map((_, omitted) => years.filter((_, i) => i !== omitted))];
  const estimates = menu.map((rule) => ({ rule, scores: training.map((sample) =>
    score(terminalEdges(sample, () => rule, laneCount, { allowYearGaps: true }))) }));
  const pick = (scoring) => estimates.reduce((best, entry) => {
    const value = scoring(entry.scores);
    return value > best.score + EPS ? { rule: entry.rule, score: value } : best;
  }, { rule: "earliest", score: 0 });
  const winners = training.map((_, i) => pick((scores) => scores[i]).rule);
  const stable = winners.every((rule) => rule === winners[0]);
  const chosen = method === "maximin" ? pick((scores) => Math.min(...scores)) :
    stable ? { rule: winners[0], score: Math.min(...estimates.find(({ rule }) => rule === winners[0]).scores) } :
      { rule: "earliest", score: 0 };
  return { ...chosen, fullTrainingWinner: winners[0], omittedYearWinners: Object.fromEntries(years
    .map(({ year }, i) => [year, winners[i + 1]])), unanimous: stable };
}

function lockedRanks(annual, walk, menu, laneCount) {
  const modes = ["mean", "weakest"];
  const score = (edges, mode) => mode === "weakest" ? Math.min(...edges) : mean(edges);
  return Object.fromEntries([2, 3].map((testYears) => {
    const folds = walk.flatMap((step) => {
      const held = annual.filter(({ year }) => year >= step.year && year < step.year + testYears);
      if (held.length < testYears) return [];
      if (step.latestTrainingMark >= held[0].from) throw new Error("The locked choice must precede the return window");
      const candidates = menu.map((rule) => ({ rule, edges: terminalEdges(held, () => rule, laneCount) }));
      return [{ testFrom: held[0].from, testMark: held.at(-1).mark, testFundingYears: held.map(({ year }) => year),
        trainedYears: step.trainedYears, latestTrainingMark: step.latestTrainingMark,
        scores: Object.fromEntries(modes.map((mode) => {
          const picked = step[mode];
          const edges = candidates.find(({ rule }) => rule === picked.rule).edges;
          const heldEdge = score(edges, mode);
          const scores = candidates.map(({ edges: candidate }) => score(candidate, mode));
          const better = scores.filter((x) => x > heldEdge + EPS).length;
          const tied = scores.filter((x) => Math.abs(x - heldEdge) <= EPS).length;
          return [mode, { chosen: picked.rule, trainingEdgePercent: picked.score, heldEdgePercent: heldEdge,
            weakestHeldLanePercent: Math.min(...edges), heldRank: [better + 1, better + tied], menuSize: menu.length }];
        })) }];
    });
    let through = "";
    const disjoint = folds.filter(({ testFrom, testMark }) => {
      if (testFrom <= through) return false;
      through = testMark;
      return true;
    });
    const summarize = (rows, mode) => {
      const switches = rows.map(({ scores }) => scores[mode]).filter(({ chosen }) => chosen !== "earliest");
      return { windows: rows.length, switches: switches.length, aboveEarliest: switches.filter(({ heldEdgePercent }) =>
        heldEdgePercent > EPS).length, allLanesAboveEarliest: switches.filter(({ weakestHeldLanePercent }) =>
        weakestHeldLanePercent > EPS).length, inLowerHalf: switches.filter(({ heldRank, menuSize }) =>
        heldRank[0] > Math.ceil(menuSize / 2)).length };
    };
    return [testYears, { folds, disjointStarts: disjoint.map(({ testFrom }) => testFrom), summary: Object.fromEntries(modes.map((mode) =>
      [mode, { rolling: summarize(folds, mode), disjoint: summarize(disjoint, mode) }])) }];
  }));
}

function calendarActions(market, calendar, union) {
  const gaps = new Map(gapEvents(market, calendar, union).map((event) => [event.i, event.direction]));
  const turns = calendar.map(expectedTurnAfter);
  return {
    gapAny: (i) => Number(gaps.has(i)),
    gapUp: (i) => Number(gaps.get(i) === 1),
    gapDown: (i) => Number(gaps.get(i) === -1),
    monthTurnOutside: (i) => Number(!turns[i]),
    monthTurnInside: (i) => Number(turns[i])
  };
}

function auditPolicyRanking(annual, keys, paydays, blockYears = 3) {
  const lanes = FUNDS.flatMap((fund) => paydays.map((day) => ({ fund, day })));
  const points = keys.filter((rule) => rule !== "earliest").flatMap((rule) => lanes.map(({ fund, day }, lane) =>
    ({ rule, fund, day, lane, key: `${rule}:${fund}:${day}` })));
  if (!keys.includes("earliest") || new Set(keys).size !== keys.length || !annual.length || annual.some((row, i) =>
      (i && annual[i - 1].year !== row.year - 1) ||
      row.months !== 12 || keys.some((key) => row.rules[key]?.length !== lanes.length))) {
    throw new Error("Require consecutive fully funded years in both funds for all paydays");
  }
  const cols = points.map(({ key }) => key);
  const table = annual.map(({ rules }) => Object.fromEntries(points.map(({ key, rule, lane }) => [key, rules[rule][lane]])));
  const { policies, ...resampling } = pairedBlockBands(table, blockYears, cols);
  const bestSeen = [...points].sort((a, b) => policies[b.key].meanEdgePercent - policies[a.key].meanEdgePercent)[0];
  const bestScores = table.map((row) => row[bestSeen.key]);
  const positiveSimultaneous = points.filter(({ key }) => policies[key].simultaneousBandPercent?.[0] > EPS);
  const split = Math.floor(annual.length / 2);
  const selectedDates = new Map(positiveSimultaneous.map(({ rule, day }) => [`${rule}:${day}`, { rule, day }]));
  const highlightedDates = [...selectedDates.values()]
    .map(({ rule, day }) => {
      return { rule, day, intervals: [annual.slice(0, split), annual.slice(split)].map((years) => {
        const edges = terminalEdges(years, () => rule, lanes.length);
        return { years: [years[0].year, years.at(-1).year], funds: Object.fromEntries(FUNDS.map((fund, i) =>
          [fund, edges[i * paydays.length + paydays.indexOf(day)]])) };
      }) };
    });
  const historical = {
    comparisons: points.length,
    positivePointwiseLowerBounds: Object.values(policies).filter(({ pointwiseBandPercent }) => pointwiseBandPercent?.[0] > EPS).length,
    positiveSimultaneous: positiveSimultaneous.map(({ rule, fund, day, key }) => ({ rule, fund, day, ...policies[key] })),
    highlightedDates,
    maxObserved: { ...bestSeen, ...policies[bestSeen.key],
      leaveBestYearOutPercent: (bestScores.reduce((sum, value) => sum + value, 0) - Math.max(...bestScores)) / (annual.length - 1) }
  };
  const replay = (menu, method) => {
    const walk = walkPanel(annual, (settled, mode) => method ?
      chooseAfterTrainingOmissions(settled, mode, menu, lanes.length, method) : selectByTerminal(settled, mode, menu, lanes.length));
    if (!walk.length) throw new Error("The selector must use preceding settled history");
    const testYears = annual.filter(({ year }) => walk.some((step) => step.year === year));
    const annualSelection = Object.fromEntries(["mean", "weakest"].map((mode) => {
      const selected = new Map(walk.map((step) => [step.year, step[mode].rule]));
      const edges = terminalEdges(testYears, (year) => selected.get(year), lanes.length);
      return [mode, { choices: Object.fromEntries(selected), meanTerminalPercent: mean(edges),
        worstTerminalPercent: Math.min(...edges),
        jointlyPositivePaydays: paydays.filter((_, i) => edges[i] > EPS && edges[i + paydays.length] > EPS).length }];
    }));
    return { ...annualSelection, lockedRankStability: lockedRanks(annual, walk, menu, lanes.length),
      ...(method ? { trainingSensitivity: walk.map(({ year, trainedYears, mean: meanChoice, weakest }) =>
        ({ year, trainedYears, mean: meanChoice, weakest })) } : {}) };
  };
  return { years: annual.map(({ year }) => year), paydays, resampling: { blockYears, ...resampling }, historical,
    historicalMaximin: Object.fromEntries(keys.map((rule) => {
      const edges = terminalEdges(annual, () => rule, lanes.length);
      return [rule, { meanTerminalPercent: mean(edges), weakestTerminalPercent: Math.min(...edges) }];
    })),
    rolling: { original: replay(NAMES.filter((name) => keys.includes(name))), expanded: replay(keys),
      omission: { unanimous: replay(keys, "unanimous"), maximin: replay(keys, "maximin") } } };
}

function auditOmissionCosts({ annual, paydays, rolling }) {
  const selections = {
    unfiltered: rolling.expanded.mean,
    unanimous: rolling.omission.unanimous.mean,
    maximin: rolling.omission.maximin.mean
  };
  const years = Object.keys(selections.unfiltered.choices).map(Number);
  const evaluated = annual.filter(({ year }) => years.includes(year));
  const laneCount = paydays.length * FUNDS.length;
  const scorePaydays = ({ phasesPercent }) => paydays.filter((_, i) =>
    phasesPercent[i] > EPS && phasesPercent[i + paydays.length] > EPS).length;
  const summarize = ({ meanPercent, weakestPercent }) => ({ meanPercent, weakestPercent });
  return { scope: "fixed_chronological_choices_on_same_dated_fills_not_actual_fees",
    firstYear: years[0], lastYear: years.at(-1), mark: evaluated.at(-1).mark,
    fundingMonths: evaluated.length * 12, paydays,
    policies: Object.fromEntries(Object.entries(selections).map(([name, { choices, meanTerminalPercent, worstTerminalPercent }]) => {
      if (Object.keys(choices).length !== years.length || !years.every((year) => Object.hasOwn(choices, year))) {
        throw new Error("Friction comparisons require identical evaluated years and capital");
      }
      const result = profileJointFriction(evaluated, (year) => choices[year], laneCount);
      if (Math.abs(result.gross.meanPercent - meanTerminalPercent) > EPS ||
          Math.abs(result.gross.weakestPercent - worstTerminalPercent) > EPS) {
        throw new Error("Unchanged choices and zero fee must reproduce the selection report");
      }
      const activeYears = years.filter((year) => choices[year] !== "earliest");
      const restoreOneYear = activeYears.map((year) => {
        const reverted = profileJointFriction(evaluated, (value) => value === year ? "earliest" : choices[value], laneCount);
        return { year, pricePremiumOnly: Object.fromEntries(Object.entries(reverted.pricePremiumOnly)
          .map(([bps, priced]) => [bps, summarize(priced)])) };
      });
      return [name, { activeYears, ...result,
        commonPositivePremiumLimitBps: result.gross.weakestPercent > EPS ? result.breakEvenPremiumBps.allPhases : null,
        positivePaydaysWithPremiumBps: Object.fromEntries(Object.entries(result.pricePremiumOnly)
          .map(([bps, priced]) => [bps, scorePaydays(priced)])), restoreOneYear }];
    })) };
}

function auditMultipleComparisons({ market, cathay, guangfa, includeOmissionCosts = false, southern = null }) {
  const union = [...new Set([...cathay, ...guangfa].map(({ date }) => date))].sort();
  const { annual, through } = buildJointRulePanel({ market, cathay, guangfa, paydays: PAYDAYS,
    includeCosts: includeOmissionCosts, additionalRules: (calendar) => calendarActions(market, calendar, union) });
  const menu = Object.keys(annual[0].rules);
  const report = auditPolicyRanking(annual, menu, PAYDAYS);
  let southernTransfer;
  if (southern) {
    const year = annual.at(-1).year + 1, decisionDate = year + "-01-01";
    const settled = settledAnnualTraining(annual, year, decisionDate);
    const projection = settled.length ? { year, decisionDate, latestTrainingMark: settled.at(-1).mark,
      trainingYears: settled.map((row) => row.year), ...chooseAfterTrainingOmissions(settled, "mean", menu, PAYDAYS.length * 2, "maximin") } : null;
    southernTransfer = auditChronologicalSouthernTransfer({ ...southern, projection,
      choices: report.rolling.omission.maximin.mean.choices });
  }
  return { scope: "historical_finite_annual_rule_fund_payday_family_not_prospective", through, ...report,
    ...(includeOmissionCosts ? { omissionCosts: auditOmissionCosts({ annual, paydays: PAYDAYS, rolling: report.rolling }) } : {}),
    ...(southernTransfer ? { southernTransfer } : {}) };
}

module.exports = { auditMultipleComparisons, auditPolicyRanking, calendarActions, chooseAfterTrainingOmissions, auditOmissionCosts };
