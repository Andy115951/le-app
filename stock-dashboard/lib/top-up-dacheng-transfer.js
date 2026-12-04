const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { auditShallowOneHistory } = require("./top-up-shallow-one-history");

const REGIMES = [
  { name: "original_index_fund", from: "2015-01-01", through: "2023-08-31" },
  { name: "etf_feeder", from: "2023-09-01", through: "2026-11-25" }
];

function auditDachengTransfer({ market, cathay, dacheng, model, protocol }) {
  return { scope: "third_rmb_instrument_shared_underlying_model_dealing_only", shareCode: "000834",
    regimes: REGIMES.map(({ name, from, through }) => {
      const paired = pairedFundCalendars({ reference: cathay, other: dacheng, from, through });
      if (paired.calendar.at(-1) !== through) throw new Error("Each legal regime needs its checked common NAV endpoint");
      const standalone = dacheng.filter(({ date }) => date >= from && date <= through);
      const [reference, matchedDacheng, standaloneDacheng] = [...paired.rows, standalone].map((rows) =>
        auditShallowOneHistory({ rows, market, from, model, protocol, horizons: [12, 60] }));
      const dates = ({ horizons }) => JSON.stringify(horizons.map(({ windows }) => windows.map(({ from, mark }) => [from, mark])));
      if (dates(reference) !== dates(matchedDacheng)) throw new Error("Changing a matched fund valuation must not change its sample");
      const brief = ({ horizons }) => horizons.map(({ months, rolling, disjoint }) => ({ months, rolling, disjoint }));
      return { name, from, through, commonDealingDays: paired.calendar.length, excludedByFund: paired.unmatchedDates,
        cathayCommon: brief(reference), dachengCommon: brief(matchedDacheng), dachengOwnCalendar: brief(standaloneDacheng) };
    }) };
}

module.exports = { auditDachengTransfer };
