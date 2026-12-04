const { delayProfileInput } = require("./top-up-release-delay-profile");
const { prepareSouthernDealing } = require("./qdii-southern-minimum-study");
const { stageCases, MENU } = require("./top-up-review-stage-fit");
const { firstReviewSignals } = require("./top-up-trend-study");
const { scanLocalReviews } = require("./top-up-local-reset-review");

const FUND_NAMES = ["cathay", "guangfa", "dacheng"];
const SMALL_LOT = 4000;
const START = "2015-01-01";

function stageDelayCasePanel(prices, market, protocol, from, signals) {
  const rows = prices.map((row) => ({ ...row, headroom: Infinity, minOrderCents: 1 }));
  const cases = stageCases(rows, market, protocol, SMALL_LOT, from, false,
    [{ ...MENU[0], id: "fixed:0:0:0:0" }], false, null, false, signals);
  return { rows, cases };
}

function earlierCathayLocalProfile(market, nav, protocol, through) {
  const from = "2011-01-01";
  const safeMarket = market.filter(({ date }) => date <= through);
  const earlier = safeMarket.filter(({ date }) => date < START);
  const end = earlier.at(-1)?.date;
  const prices = prepareSouthernDealing({ market: earlier, nav, from, through: end, protocol }).rows;
  const local = scanLocalReviews(earlier).filter(({ episode }) => episode >= from);
  const observedLater = (rows) => {
    const before = new Set(rows.filter(({ date }) => date < START).map(({ episode }) => episode));
    return JSON.stringify(rows.filter(({ date, episode }) => date >= START && !before.has(episode))
      .map(({ date, episode, level }) => [date, episode, level]));
  };
  const laterTriggersEqual = observedLater(firstReviewSignals(safeMarket, "history")) === observedLater(scanLocalReviews(safeMarket));
  const panel = stageDelayCasePanel(prices, earlier, protocol, from, local);
  const { cathay } = delayProfileInput({ cathay: panel }, SMALL_LOT, protocol);
  if (!cathay.length || cathay.some(({ mark }) => mark >= START)) throw new Error("Need earlier settled local Cathay reviews");
  return { cathay, laterTriggersEqual, from, through: end };
}

function pairedFundCalendars(native, through) {
  const rosters = Object.values(native).map((rows) => new Set(rows.map(({ date }) => date)));
  if (!rosters.length) throw new Error("At least one fund calendar is required");
  const shared = [...rosters[0]].filter((date) => rosters.every((dates) => dates.has(date)));
  if (!shared.length || shared.at(-1) !== through) throw new Error("Fund calendars must share the valuation endpoint");
  const dates = new Set(shared);
  return Object.fromEntries(Object.entries(native).map(([name, rows]) => [name, rows.filter(({ date }) => dates.has(date))]));
}

function assertFundReviewEpisodes(profiles, qqq) {
  const episodes = (rows) => JSON.stringify(rows?.map(({ episode }) => episode));
  if (!qqq?.length || Object.entries(profiles).filter(([key]) => key.startsWith("common/")).length !== FUND_NAMES.length ||
    FUND_NAMES.some((name) => episodes(profiles[`common/${name}`]) !== episodes(qqq))) {
    throw new Error("Common fund and QQQ profiles must have the same mature market episodes");
  }
}

function qdiiReviewDelayProfiles({ market, funds, through, protocol, includeReplayPanels = false }) {
  if (Object.keys(funds).length !== FUND_NAMES.length || !FUND_NAMES.every((name) => funds[name]?.length)) {
    throw new Error("Provide Cathay, Guangfa and Dacheng NAV series");
  }
  const native = Object.fromEntries(FUND_NAMES.map((name) => [name,
    prepareSouthernDealing({ market, nav: funds[name], from: START, through, protocol }).rows]));
  const earlier = new Set(firstReviewSignals(market.filter(({ date }) => date < START), "history").map(({ episode }) => episode));
  const signals = firstReviewSignals(market.filter(({ date }) => date <= through), "history")
    .filter(({ episode, date }) => date >= START && !earlier.has(episode));
  const calendars = { common: pairedFundCalendars(native, through), native };
  const panels = Object.fromEntries(Object.entries(calendars).flatMap(([calendar, series]) =>
    Object.entries(series).map(([name, prices]) =>
      [`${calendar}/${name}`, stageDelayCasePanel(prices, market, protocol, START, signals)])));
  const roster = (rows) => JSON.stringify(rows.map(({ episode, stages, entries, mark, status }) =>
    [episode, stages, entries, mark ?? null, status]));
  if (new Set(FUND_NAMES.map((name) => roster(panels[`common/${name}`].cases))).size !== 1) {
    throw new Error("Changing only the fund NAV changed the common review roster");
  }
  const profiles = delayProfileInput(panels, SMALL_LOT, protocol);
  if (Object.values(profiles).some((rows) => !rows.length)) throw new Error("Every fund calendar needs settled review rounds");
  return { scope: "retrospective_rmb_nav_with_nonbinding_capacity_and_proxy_dealing_calendar",
    through, fundingCentsPerStage: SMALL_LOT,
    calendars: Object.fromEntries(Object.entries(panels).map(([name, { rows, cases }]) => [name, {
      sessions: rows.length,
      matchedEpisodes: cases.filter(({ status }) => status === "matched").map(({ episode }) => episode),
      excluded: cases.filter(({ status }) => status !== "matched").map(({ episode, status }) => ({ episode, status }))
    }])), profiles, ...(includeReplayPanels ? { panels } : {}) };
}

module.exports = { stageDelayCasePanel, pairedFundCalendars, assertFundReviewEpisodes, qdiiReviewDelayProfiles, earlierCathayLocalProfile };
