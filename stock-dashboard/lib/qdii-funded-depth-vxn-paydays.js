const { phaseInputs, fundedPhaseDays } = require("./qdii-funded-depth-phase-sensitivity");
const { buildFundedDepthMenus } = require("./qdii-funded-depth-whole");
const { studyFundedDepthVxn } = require("./qdii-funded-depth-vxn");

const EPS = 1e-8;

function summarizeVxnPaydays(rows) {
  const fields = ["onTime", "oneAccessMiss", "oneSignalOutage", "bothMissAndOutage", "oneAccessMissAndRoundRevert", "matchedPriceUnderMiss"];
  return Object.fromEntries(fields.map((field) => {
    const values = rows.flatMap((row) => Number.isFinite(row[field]) ? [{ payday: row.payday, value: row[field] }] : []);
    return [field, { compared: values.length, ahead: values.filter(({ value }) => value > EPS).length,
      behind: values.filter(({ value }) => value < -EPS).length,
      best: values.reduce((a, b) => !a || b.value > a.value ? b : a, null),
      weakest: values.reduce((a, b) => !a || b.value < a.value ? b : a, null) }];
  }));
}

function studyFundedDepthVxnPaydays(inputs, market, observations) {
  const scope = { authorizesChange: false, highPercentile: 90, waitOpenings: 2 };
  const panel = phaseInputs(inputs);
  if (!panel) return { ...scope, status: "no_matched_inputs" };
  const { lanes, common, mark } = panel, fundingMonths = new Set(common);
  const rows = fundedPhaseDays.map((payday) => {
    const books = Object.fromEntries(Object.entries(lanes).map(([name, options]) => [name, buildFundedDepthMenus({
      ...options, fundingMonths, payday, markAtEnd: true
    }, [0, 2])]));
    if (Object.values(books).some((book) => !book || book.mark !== mark || book.menus.length !== common.length)) {
      return { payday, incomplete: "unmatched_funding_months" };
    }
    const r = studyFundedDepthVxn(books, market, observations, { intersectEpisodes: true, includeExact: false });
    if (!r.sourceOutages) return { payday, incomplete: r.status };
    const mode = "conservativeLag1", gate = "highOnly";
    const level = (panel, outages) => r.sourceOutages[panel][mode][gate][outages].vsEarliestPercent.vsEarliestPercent;
    const samePrice = r.onTime.contrasts[mode][gate].matchedPrice.withRealized;
    const withoutRounds = r.onTimeWithRoundReverted.map((row) => ({ episode: row.omitted,
      remainingInformative: row.contrasts[mode][gate].matchedPrice.withRealized.informativeRounds ?? [] }));
    return { payday, eligible: r.onTime.eligible, covered: r.onTime.covered, receiptsWithoutSharedRound: r.receiptsWithoutSharedRound,
      marketRounds: r.rounds, informativeRounds: samePrice.informativeRounds ?? [], withoutRounds,
      onTime: level("onTime", 0), oneAccessMiss: level("atMostOneMiss", 0), oneSignalOutage: level("onTime", 1),
      bothMissAndOutage: level("atMostOneMiss", 1),
      oneAccessMissAndRoundRevert: r.oneMissAndRoundRevert.weakest[mode][gate].vsEarliestPercent.value,
      matchedPriceUnderMiss: r.oneMiss.matchedPrice[mode][gate].withRealized.weakestInformative?.value ?? null };
  });
  if (rows.some(({ incomplete }) => incomplete)) return { ...scope, status: "incomplete_phase_panel",
    incomplete: rows.filter(({ incomplete }) => incomplete) };
  return { ...scope, status: "historical_vxn_phase_sensitivity_not_independent_tests", mark, fundingMonths: common.length,
    distinctInformativeRounds: [...new Set(rows.flatMap(({ informativeRounds }) => informativeRounds))].sort(),
    paydaysWithMoreThanOneInformativeRound: rows.filter(({ informativeRounds }) => informativeRounds.length > 1).length,
    summary: summarizeVxnPaydays(rows), rows };
}

module.exports = { studyFundedDepthVxnPaydays, summarizeVxnPaydays };
