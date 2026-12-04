const { EPS, mean, group } = require("./qdii-shallow-alert-ledger");
const { OFFSETS } = require("./qdii-shallow-alert-arrival");

const RESERVES = [0, 25, 50, 75, 100];
const HISTORY = 504, MIN_VXN = 454, MIN_BLOCKS = 3;
const POLICIES = ["pastFixed", "priceOnly", "priceVxn"];

function priorOnlyFeatures(market, volatility) {
  const perDate = new Map(volatility.map(({ date, value }) => [date, value]));
  const positions = new Map(market.map(({ date }, i) => [date, i]));
  const priceReturns = market.map(({ adjustedClose }, i) => i >= 5 ? Math.log(adjustedClose / market[i - 5].adjustedClose) : null);
  const rank = (history, score) => history.filter((x) => x < score).length / history.length * 100;
  return (alert) => {
    const at = positions.get(alert), previous = at - 1;
    if (!Number.isInteger(at) || at < HISTORY + 5) return null;
    const priceRank = rank(priceReturns.slice(at - HISTORY, at), priceReturns[at]);
    const vxnDay = market[previous].date, vxnClose = perDate.get(vxnDay);
    const old = market.slice(previous - HISTORY, previous).map(({ date }) => perDate.get(date)).filter(Number.isFinite);
    if (!Number.isFinite(vxnClose) || old.length < MIN_VXN) return null;
    const vxnRank = rank(old, vxnClose);
    return { priceRank, vxnRank, vxnDay, rapid: priceRank <= 20, highVxn: vxnRank >= 80 };
  };
}

function fitReserve(rows, mode) {
  const blocks = group(rows);
  if (blocks.length < MIN_BLOCKS) return null;
  const score = (n) => mean(blocks.map(({ rows: block }) => mean(block.map(({ edges }) => Math.min(...edges[mode][n])))));
  let reserve = 0, edge = 0;
  for (const n of RESERVES.slice(1)) {
    const performance = score(n);
    if (performance > edge + EPS) { reserve = n; edge = performance; }
  }
  return { reserve, blocks: blocks.length };
}

function chooseHistoricalReserves(training, target, mode) {
  const eligible = training.filter(({ availableDate, features }) => features && availableDate && availableDate < target.alert);
  const fixed = fitReserve(eligible, mode);
  if (!fixed) return null;
  const samePrice = eligible.filter(({ features }) => features.rapid === target.features.rapid);
  const price = fitReserve(samePrice, mode);
  const combined = fitReserve(samePrice.filter(({ features }) => features.highVxn === target.features.highVxn), mode);
  return { pastFixed: { ...fixed, fit: "all" }, priceOnly: price ? { ...price, fit: "price" } : { ...fixed, fit: "all" },
    priceVxn: combined ? { ...combined, fit: "price_and_vxn" } : price ? { ...price, fit: "price" } : { ...fixed, fit: "all" } };
}

function compare(rows, mode, rule, baseline = null) {
  const blocks = group(rows);
  const scores = (offset) => blocks.map(({ rows: block }) => mean(block.map(({ edges, decisions }) =>
    edges[mode][decisions[rule].reserve][offset] - (baseline ? edges[mode][decisions[baseline].reserve][offset] : 0))));
  const byOffset = OFFSETS.map((offset) => {
    const values = scores(offset);
    return { offset, meanPercent: mean(values), omitBestPercent: values.length > 1 ?
      mean(values.toSorted((a, b) => a - b).slice(0, -1)) : null };
  });
  return { blocks: blocks.length, windows: rows.length,
    nonzeroDecisions: rows.filter(({ decisions }) => decisions[rule].reserve > 0).length,
    decisionsDifferentFromControl: baseline ? rows.filter(({ decisions }) => decisions[rule].reserve !== decisions[baseline].reserve).length : null,
    weakestOffsetPercent: blocks.length ? Math.min(...byOffset.map(({ meanPercent }) => meanPercent)) : null,
    weakestOffsetOmitBestPercent: blocks.length > 1 ? Math.min(...byOffset.map(({ omitBestPercent }) => omitBestPercent)) : null,
    byOffset };
}

function studyQdiiShallowAlertSignals({ studyByFund, market, volatility }) {
  const feature = priorOnlyFeatures(market, volatility);
  const add = (row) => ({ ...row, features: feature(row.alert) });
  return { scope: "historical_alert_conditional_tail_transfer_not_adoption", reserves: RESERVES, minBlocks: MIN_BLOCKS,
    source: "cathay_constant200", byFund: Object.fromEntries(Object.entries(studyByFund).map(([fund, data]) => {
      const mode = fund === "southern" ? "announced" : "constant200";
      return [fund, Object.fromEntries(Object.entries(data.lots).map(([size, lot]) => {
        const training = studyByFund.cathay.lots[size].guardedCases.map(add);
        const available = lot.guardedCases.map(add), covered = available.filter(({ features }) => features);
        const results = covered.map((row) => ({ ...row, decisions: chooseHistoricalReserves(training, row, "constant200") }));
        const matched = results.filter(({ decisions }) => decisions);
        return [size, { availableWindows: available.length, missingFeatureWindows: available.length - covered.length,
          insufficientTrainingWindows: covered.length - matched.length,
          decisions: matched.map(({ alert, features, decisions }) => ({ alert, features, decisions })),
          outcomes: Object.fromEntries(POLICIES.map((rule) => [rule, compare(matched, mode, rule)])),
          priceVsFixed: compare(matched, mode, "priceOnly", "pastFixed"),
          vxnVsPrice: compare(matched, mode, "priceVxn", "priceOnly") }];
      }))];
    })) };
}

module.exports = { priorOnlyFeatures, chooseHistoricalReserves, studyQdiiShallowAlertSignals };
