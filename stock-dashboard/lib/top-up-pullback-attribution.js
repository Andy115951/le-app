const { buildPullbackLadder } = require("./top-up-pullback-ladder");
const { valueInCny } = require("./top-up-fx-attribution");
const { isDate } = require("./drawdown-vxn-study");

const KEYS = ["nativeUsdPrice", "alignedUsdPriceUncapped", "alignedUsdPrice", "alignedUsdGross", "alignedCnyGross", "fund"];
const ALIGNED = KEYS.slice(2);
const EPS = 1e-8;
const sameArrivals = (a, b) => Array.isArray(a.nominalDeposits) && Array.isArray(b.nominalDeposits) &&
  JSON.stringify(a.nominalDeposits) === JSON.stringify(b.nominalDeposits) && a.principalCents === b.principalCents;
const sameFills = (a, b) => typeof a?.fillsSha256 === "string" && a.fillsSha256 === b?.fillsSha256;

function attributeLadderLane(lanes, level) {
  const first = lanes.alignedUsdPrice;
  if (!first.months) return { status: "no_complete_months" };
  const rule = (key) => lanes[key].policies?.[level];
  if (KEYS.slice(1).some((key) => !sameArrivals(lanes[key], first) || lanes[key].mark !== first.mark)) {
    throw new Error("Every aligned valuation must share the funded dates, capital and mark");
  }
  if (ALIGNED.some((key) => !sameFills(first.earliest, lanes[key].earliest) || !sameFills(rule("alignedUsdPrice"), rule(key)))) {
    throw new Error("Valuation must not change the simulated execution ledger");
  }
  const matchedNative = sameArrivals(lanes.nativeUsdPrice, first);
  const edges = Object.fromEntries(KEYS.map((key) => [key, rule(key)?.versusEarliestPercent ?? null]));
  const delta = (a, b) => [edges[a], edges[b]].every(Number.isFinite) ? edges[a] - edges[b] : null;
  const parts = {
    calendarPoints: matchedNative ? delta("alignedUsdPriceUncapped", "nativeUsdPrice") : null,
    capacityAndMinimumPoints: delta("alignedUsdPrice", "alignedUsdPriceUncapped"),
    indexDistributionsPoints: delta("alignedUsdGross", "alignedUsdPrice"),
    fxTranslationPoints: delta("alignedCnyGross", "alignedUsdGross"),
    fundResidualPoints: delta("fund", "alignedCnyGross")
  };
  const sum = Object.values(parts);
  if (sum.every(Number.isFinite) && Math.abs(sum.reduce((a, b) => a + b, 0) - (edges.fund - edges.nativeUsdPrice)) > EPS) {
    throw new Error("Attribution does not reconcile to the observed fund-versus-native relative value difference");
  }
  return { status: sum.every(Number.isFinite) ? "attributed" : "partial_attribution",
    matchedNativeNominalDeposits: matchedNative, months: first.months, alignedMark: first.mark,
    capacityOrMinimumChangedFills: !sameFills(lanes.alignedUsdPriceUncapped.earliest, first.earliest) ||
      !sameFills(rule("alignedUsdPriceUncapped"), rule("alignedUsdPrice")),
    versusEarliestPercent: edges, increments: parts };
}

function buildPullbackAttribution({ market, rows, gross, rates, from }) {
  if (!Array.isArray(gross) || !gross.length || gross.some(({ date, adjustedClose }, i) => !isDate(date) ||
    !Number.isFinite(adjustedClose) || adjustedClose <= 0 || (i && gross[i - 1].date >= date))) {
    throw new Error("Require dated and unique total-return marks");
  }
  const endpoint = rates?.at(-1)?.date;
  const aligned = rows.filter(({ date }) => endpoint && date <= endpoint);
  if (!aligned.length) throw new Error("Require published FX coverage on the modeled calendar");
  const through = aligned.at(-1).date;
  const ndx = new Map(market.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const xndx = new Map(gross.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const usdGross = aligned.map(({ date }) => ({ date, nav: xndx.get(date) }));
  const fx = valueInCny(usdGross, rates);
  const noCaps = (row) => ({ ...row, headroom: Infinity, minOrderCents: 100 });
  const setups = {
    nativeUsdPrice: market.filter(({ date }) => date >= from && date <= through)
      .map(({ date, adjustedClose: nav }) => noCaps({ date, nav })),
    alignedUsdPriceUncapped: aligned.map((row) => noCaps({ ...row, nav: ndx.get(row.date) })),
    alignedUsdPrice: aligned.map((row) => ({ ...row, nav: ndx.get(row.date) })),
    alignedUsdGross: aligned.map((row, i) => ({ ...row, nav: usdGross[i].nav })),
    alignedCnyGross: aligned.map((row, i) => ({ ...row, nav: fx.cny[i].nav })),
    fund: aligned
  };
  const replays = Object.fromEntries(Object.entries(setups).map(([key, dealing]) => [key,
    buildPullbackLadder({ market, rows: dealing, from, auditFills: true })]));
  const matrix = (panels) => {
    const ref = panels.fund;
    if (Object.values(panels).some((panel) => panel.from !== ref.from || panel.through !== ref.through)) {
      throw new Error("Backtest attribution requires the same calendar boundaries");
    }
    return { from: ref.from, through: ref.through, paydays: Object.fromEntries(Object.keys(ref.paydays).map((day) => {
      const lanes = Object.fromEntries(KEYS.map((key) => [key, panels[key].paydays[day]]));
      return [day, Object.fromEntries(replays.fund.levels.map((level) => [level, attributeLadderLane(lanes, level)]))];
    })) };
  };
  return { scope: "retrospective_cny_fund_execution_held_constant_fx_valuation_only",
    from, through, latestFxObservation: endpoint, carriedFxMarks: fx.carriedMarks, maxFxAgeDays: fx.oldestAge,
    full: matrix(Object.fromEntries(KEYS.map((key) => [key, replays[key].full]))),
    blocks: replays.fund.blocks.map((_, block) => matrix(Object.fromEntries(KEYS
      .map((key) => [key, replays[key].blocks[block]])))) };
}

module.exports = { buildPullbackAttribution, attributeLadderLane };
