const { isDate } = require("./drawdown-vxn-study");
const { prepareQdiiNavBasis } = require("./qdii-nav-basis");
const { buildNormalizedDropStudy } = require("./top-up-normalized-drop");

const EPS = 1e-8;
const sign = (x) => Math.abs(x) <= EPS ? 0 : Math.sign(x);
const serial = (x) => JSON.stringify(x);
const validSeries = (rows) => Array.isArray(rows) && rows.length > 1 && rows.every(({ date, adjustedClose }, i) =>
  isDate(date) && Number.isFinite(adjustedClose) && adjustedClose > 0 && (!i || date > rows[i - 1].date));

function prepareNormalizedDropBases({ from, through, market, gross, rawNav, exclude = [] }) {
  if (!isDate(from) || !from.endsWith("-01") || !isDate(through) || through <= from || !validSeries(market) || !validSeries(gross)) {
    throw new Error("Require a full starting month, an exact terminal mark, and ordered price and total-return histories");
  }
  const { series: fund, audit } = prepareQdiiNavBasis(rawNav);
  const grossByDate = new Map(gross.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const fundByDate = new Map(fund.map(({ date, nav }) => [date, nav]));
  const shared = market.filter(({ date }) => date <= through && fundByDate.has(date));
  const start = shared.findLastIndex(({ date }) => date <= from);
  if (start < 0 || shared.at(-1)?.date !== through || !grossByDate.has(through)) {
    throw new Error("Common NDX, total-return and fund marks must bracket the full requested period");
  }
  const seen = new Set(exclude);
  const missing = shared.slice(start).filter(({ date }) => !grossByDate.has(date)).map(({ date }) => date);
  if (seen.size !== exclude.length || missing.length !== seen.size || missing.some((date) => !seen.has(date))) {
    throw new Error("Review and explicitly name any absent aligned total-return closes: " + missing.join(", "));
  }
  const common = shared.slice(start).filter(({ date }) => !seen.has(date));
  if (common[0]?.date > from) throw new Error("Exclusions cannot remove the common start anchor");
  const month = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  const months = new Set(common.filter(({ date }) => date >= from).map(({ date }) => month(date)));
  for (let m = month(from); m <= month(through); m++) {
    if (!months.has(m)) throw new Error("At least one modeled month has no common pricing date");
  }
  return { audit, cleanMarket: market.filter(({ date }) => !seen.has(date)), pairedDates: common.length,
    valuations: { priceSameDates: common.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })),
      totalReturnSameDates: common.map(({ date }) => ({ date, nav: grossByDate.get(date) })),
      fundSameDates: common.map(({ date }) => ({ date, nav: fundByDate.get(date) })) } };
}

function contrast(row) {
  const { edgeVsEarliestPercent, edgeVsFrequencyMatchedPoints, triggers } = row.all.policies.normalizedDrop;
  return { pairedLots: row.all.pairedLots, triggers, edgeVsEarliestPercent, edgeVsFrequencyMatchedPoints,
    ...(row.fiveDayRegime ? { fiveDayRegime: row.fiveDayRegime } : {}),
    fiveYearBlocks: row.pieces.map((piece) => piece && ({
      lots: piece.lots, principalCents: piece.principalCents, mark: piece.mark, matched: piece.matched,
      omissions: piece.normalizedTriggerOmissions, ...(piece.quarterControls ? { quarterControls: piece.quarterControls } : {}),
      ...(Object.hasOwn(piece, "wholePortfolio") ? { wholePortfolio: piece.wholePortfolio } : {}),
      ...(Object.hasOwn(piece, "fundingOffsets") ? { fundingOffsets: piece.fundingOffsets } : {}),
      ...(Object.hasOwn(piece, "oneDayCeiling") ? { oneDayCeiling: piece.oneDayCeiling } : {}),
      ...(Object.hasOwn(piece, "shortSpanCeiling") ? { shortSpanCeiling: piece.shortSpanCeiling } : {}),
      ...(Object.hasOwn(piece, "vxnShortSpan") ? { vxnShortSpan: piece.vxnShortSpan } : {}),
      ...piece.policies.normalizedDrop
    })) };
}

function compareNormalizedDropBases(inputs) {
  const { from, through, protocol } = inputs;
  const { audit, cleanMarket, pairedDates, valuations } = prepareNormalizedDropBases(inputs);
  const run = (nav) => buildNormalizedDropStudy({ from, through, protocol, market: cleanMarket, nav, auditBlockTriggers: true,
    auditQuarterControls: inputs.auditQuarterControls, auditWholePortfolio: inputs.auditWholePortfolio,
    auditFundingOffsets: inputs.auditFundingOffsets, auditOneDayCeiling: inputs.auditOneDayCeiling,
    auditShortSpanCeiling: inputs.auditShortSpanCeiling, auditFiveDayRegime: inputs.auditFiveDayRegime, vxn: inputs.vxn });
  const results = { priceAllDates: run(), ...Object.fromEntries(Object.entries(valuations).map(([key, nav]) => [key, run(nav)])) };
  const entries = Object.keys(results.priceAllDates.paydays).map((day) => {
    const same = Object.keys(valuations).map((key) => results[key].paydays[day]);
    const alignment = (row) => ({ calibration: row.calibration, matchedLots: row.all.pairedLots,
      triggers: Object.values(row.all.policies).map((p) => p.triggerDates),
      blocks: row.pieces.map((p) => p && [p.lots, p.principalCents, p.mark, p.matched,
        p.normalizedTriggerOmissions.map(({ date }) => date), p.fundingOffsets && [p.fundingOffsets.mark,
          p.fundingOffsets.lots, p.fundingOffsets.matched, p.fundingOffsets.scenarios.map(({ triggers }) => triggers)],
        p.vxnShortSpan && [p.vxnShortSpan.status, p.vxnShortSpan.coveredLots, p.vxnShortSpan.spans?.map(({ conservativeLag1, sensitivityLag0 }) =>
          [conservativeLag1.triggerDates, sensitivityLag0.triggerDates])]]) });
    if (same.some((row) => serial(alignment(row)) !== serial(alignment(same[0]))) ||
        serial(results.priceAllDates.paydays[day].calibration) !== serial(same[0].calibration)) {
      throw new Error("Prices must not change the normalized signal, calibration, or paired execution calendar");
    }
    const bases = Object.fromEntries(Object.entries(results).map(([key, report]) => [key, contrast(report.paydays[day])]));
    const blockDirections = bases.priceSameDates.fiveYearBlocks.map((base, i) => {
      const rows = Object.keys(valuations).map((name) => bases[name].fiveYearBlocks[i]);
      if (!base?.matched || rows.some((x) => !x?.matched)) return null;
      const edges = rows.map(({ edgeVsEarliestPercent }) => edgeVsEarliestPercent);
      return { totalReturnChangesSign: sign(edges[0]) !== sign(edges[1]),
        fundChangesSign: sign(edges[1]) !== sign(edges[2]) };
    });
    return [day, { cutoffs: same[0].calibration, bases, blockDirections }];
  });
  return { scope: "retrospective_price_calendar_and_valuation_attribution_not_forward_validation", from, through,
    matchedCalendar: "fund_nav_and_ndx_sessions_not_verified_subscription_calendar",
    pairedDates, excludedSessionDates: inputs.exclude ?? [], navAudit: audit, paydays: Object.fromEntries(entries) };
}

module.exports = { compareNormalizedDropBases, prepareNormalizedDropBases };
