const { isDate } = require("./drawdown-vxn-study");
const { delayProfileInput } = require("./top-up-release-delay-profile");

const DAY_MS = 86_400_000;
const MAX_FX_AGE = 4;

function reviewFxMarker(rates) {
  if (!Array.isArray(rates) || !rates.length || rates.some((row, i) => !isDate(row?.date) ||
    !Number.isFinite(row.cnyPerUsd) || row.cnyPerUsd <= 0 || (i && row.date <= rates[i - 1].date))) {
    throw new Error("Expected sorted unique positive FX marks");
  }
  const used = new Map();
  const valueMark = ({ date, nav }) => {
    if (!isDate(date) || !Number.isFinite(nav) || nav <= 0) throw new Error("Invalid QQQ price mark");
    let lo = 0, hi = rates.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rates[mid].date <= date) lo = mid + 1;
      else hi = mid;
    }
    const rate = rates[lo - 1];
    const age = rate ? (Date.parse(date) - Date.parse(rate.date)) / DAY_MS : Infinity;
    if (age > MAX_FX_AGE) throw new Error("No recent FX mark for possible QQQ execution on " + date);
    used.set(date, age);
    return nav * rate.cnyPerUsd;
  };
  return { valueMark, coverage: () => ({
    distinctPriceDates: used.size,
    carriedPriceDates: Array.from(used.values()).filter(Boolean).length,
    maxAgeDays: Math.max(0, ...used.values()),
    fxThrough: rates.at(-1).date
  }) };
}

function qqqCnyDelayProfile(panels, lot, protocol, rates) {
  const marker = reviewFxMarker(rates);
  const delayProfileInputCny = delayProfileInput(panels, lot, protocol, marker.valueMark);
  return { scope: "historical_cny_valuation_on_same_qqq_dates_not_fund_fills_or_signal_input",
    coverage: marker.coverage(), delayProfileInput: delayProfileInputCny };
}

module.exports = { reviewFxMarker, qqqCnyDelayProfile };
