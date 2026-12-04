const { isDate } = require("./drawdown-vxn-study");
const { RULES } = require("./top-up-expected-delay-profile");
const { evaluatePanels, fitRoundProfiles, prepareRoundOptions } = require("./top-up-round-miss-profiles");

const GROUPS = ["15fast", "15slow", "20fast", "20slow"];
const ZERO = Object.fromEntries(RULES.map((rule) => [rule, 0]));

function createEpisodeAge(market) {
  if (!market.length || market.some(({ date }, i) => !isDate(date) || i && date <= market[i - 1].date)) {
    throw new Error("Need strictly ordered market sessions to count episode age");
  }
  const indices = new Map(market.map(({ date }, i) => [date, i]));
  return (episode, date) => {
    if (!indices.has(episode) || !isDate(date) || episode >= date) throw new Error("The episode must be known before dealing");
    let left = 0, right = market.length;
    while (left < right) {
      const mid = (left + right) >>> 1;
      if (market[mid].date < date) left = mid + 1;
      else right = mid;
    }
    return left - indices.get(episode) - 1;
  };
}

function depthGroups(round, age, fastDays) {
  return [15, 20].map((stage) => {
    const i = round.stages.indexOf(stage);
    if (i < 0) return null;
    return `${stage}${age(round.episode, round.entries[i]) <= fastDays ? "fast" : "slow"}`;
  });
}

function speedSupport(calibration, age, fastDays, minimum = 2) {
  const byEra = Object.fromEntries(Object.entries(calibration).map(([era, rows]) =>
    [era, Object.fromEntries(GROUPS.map((name) => [name, new Set(rows.filter((row) =>
      depthGroups(row, age, fastDays).includes(name)).map(({ episode }) => episode)).size]))]));
  return { byEra, allowed: GROUPS.filter((name) => Object.values(byEra).every((counts) => counts[name] >= minimum)) };
}

function routeSpeedPanel(name, rows, age, fastDays, allowed, restore) {
  const panel = prepareRoundOptions(name, rows, 0.1, "tenBps", restore);
  const routing = new Map(rows.map((row) => [row.episode, depthGroups(row, age, fastDays)]));
  const items = panel.items.map((item) => ({ ...item, options: item.options.map((option) => ({
    ...option, gain: GROUPS.map((key) => allowed.includes(key) && routing.get(item.episode).includes(key)
      ? option.gain[routing.get(item.episode).indexOf(key)] : ZERO)
  })) }));
  return { ...panel, items };
}

function auditDepthSpeedProfiles(training, holdout, market, through) {
  const age = createEpisodeAge(market);
  const calibration = { preEtf: training.preEtf.ndxUsd, earlierQqq: training.earlierQqq.qqqCloseUsd };
  const run = (fastDays, minimum) => {
    const support = speedSupport(calibration, age, fastDays, minimum);
    const prepare = (prefix, panels, restore) => Object.fromEntries(Object.entries(panels).map(([id, rows]) =>
      [id, routeSpeedPanel(`${prefix}/${id}`, rows, age, fastDays, support.allowed, restore && id !== "southernAnnounced")]));
    const trials = [false, true].map((restoreInTraining) => {
      const fit = fitRoundProfiles(Object.entries(training).flatMap(([name, rows]) =>
        Object.values(prepare(name, rows, restoreInTraining))));
      const test = (restore) => Object.fromEntries(Object.entries(holdout).map(([name, rows]) =>
        [name, evaluatePanels(prepare(name, rows, restore), fit.weights)]));
      return { restoreInTraining, fit, later: test(false), laterRestored: test(true) };
    });
    return { fastDays, support, trials };
  };
  return { scope: "historical_routed_by_known_elapsed_market_sessions_not_prospective_validation",
    through, groupsInWeightOrder: GROUPS, missRateCap: 0.1, premiumBps: 10,
    minimumEpisodesPerGroupPerEra: 2, modes: [5, 22].map((days) => run(days, 2)),
    minimumThreeSensitivity: [5, 22].map((days) => run(days, 3)) };
}

module.exports = { createEpisodeAge, depthGroups, speedSupport, routeSpeedPanel, auditDepthSpeedProfiles };
