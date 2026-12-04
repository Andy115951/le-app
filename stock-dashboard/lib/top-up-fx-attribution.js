const { isDate } = require("./drawdown-vxn-study");
const { parseFredNdxCsv } = require("./top-up-forward");
const { pairedValuationWindows } = require("./top-up-return-basis");

const DAY = 86400000;
const MAX_FX_AGE = 4;
const POLICIES = ["fixedWait22", "localDip3", "review15And20"];
const BASES = ["usd", "cny", "fund"];
const mean = (values) => values.length ? 0 + Number((values.reduce((sum, n) => sum + n, 0) / values.length).toFixed(4)) : null;

function parseDexchusCsv(data) {
  const header = /^(observation_date|DATE),DEXCHUS\r?\n/;
  const csv = data.replace(/^\uFEFF/, "");
  if (!header.test(csv)) throw new Error("Expected the FRED DEXCHUS CNY-per-USD CSV");
  return parseFredNdxCsv(csv.replace(header, "observation_date,NASDAQ100\n"))
    .map(({ date, adjustedClose }) => ({ date, cnyPerUsd: adjustedClose }));
}

function valueInCny(usd, rates) {
  if (!Array.isArray(rates) || rates.some((r, i) => !isDate(r?.date) || !Number.isFinite(r.cnyPerUsd) || r.cnyPerUsd <= 0 ||
      (i && rates[i - 1].date >= r.date))) throw new Error("FX rates must be positive and strictly ascending");
  let index = -1, carriedMarks = 0, oldestAge = 0;
  const cny = usd.map(({ date, nav }, i) => {
    if (!isDate(date) || !Number.isFinite(nav) || nav <= 0 || (i && usd[i - 1].date >= date)) {
      throw new Error("Valuation dates must be strictly ascending, with positive marks");
    }
    while (rates[index + 1]?.date <= date) index++;
    const rate = rates[index];
    const age = rate ? (Date.parse(date) - Date.parse(rate.date)) / DAY : Infinity;
    if (age > MAX_FX_AGE) throw new Error("Missing recent FX valuation for " + date);
    if (age) carriedMarks++;
    oldestAge = Math.max(oldestAge, age);
    return { date, nav: nav * rate.cnyPerUsd };
  });
  return { cny, carriedMarks, oldestAge };
}

function summarize(windows) {
  const sign = (n) => Math.abs(n) < 1e-8 ? 0 : Math.sign(n);
  return { windows: windows.length, policies: Object.fromEntries(POLICIES.map((key) => {
    const rows = windows.map((row) => row.scores[key]);
    return [key, {
      meanTerminalDeltaBps: Object.fromEntries(BASES.map((basis) => [basis, mean(rows.map((r) => r[basis]))])),
      meanFxContributionBps: mean(rows.map((r) => r.cny - r.usd)),
      meanFundResidualBps: mean(rows.map((r) => r.fund - r.cny)),
      signChangesFromFx: rows.filter((r) => sign(r.usd) !== sign(r.cny)).length,
      signChangesFromFundResidual: rows.filter((r) => sign(r.cny) !== sign(r.fund)).length
    }];
  })) };
}

function buildTopUpFxAttribution({ config, market, gross, rates, fund }) {
  if (config.dealing || config.purchaseFeeBps || config.cashAnnualYieldPercent || config.allCalendarMonths ||
      config.reservePercent !== undefined || config.waitSessions !== undefined) {
    throw new Error("Use the matched fund calendar, no fees or quotas, and the fixed research deadlines");
  }
  const { fromYear, through } = config;
  const priceDates = new Set(market.map(({ date }) => date));
  const grossByDate = new Map(gross.map(({ date, adjustedClose }) => [date, adjustedClose]));
  const before = `${fromYear}-01-01`;
  if (!isDate(before) || !isDate(through) || !Array.isArray(fund) || !fund.length || fund.some((r, i) => !isDate(r?.date) ||
      !Number.isFinite(r.nav) || r.nav <= 0 || (i && fund[i - 1].date >= r.date))) {
    throw new Error("Need ordered fund NAV and valid evaluation dates");
  }
  const shared = fund.filter(({ date }) => date <= through && priceDates.has(date) && grossByDate.has(date));
  const first = shared.findLastIndex(({ date }) => date <= before);
  if (first < 0 || shared.at(-1)?.date !== through) throw new Error("Common market, fund and FX marks must bracket the requested study");
  const fundMarks = shared.slice(first);
  const usd = fundMarks.map(({ date }) => ({ date, nav: grossByDate.get(date) }));
  const fx = valueInCny(usd, rates);
  const horizons = pairedValuationWindows({ ...config, market }, { usd, cny: fx.cny, fund: fundMarks }).map(({ years, windows }) => {
    let mark = "";
    const selected = windows.filter((row) => {
      if (row.from <= mark) return false;
      mark = row.mark;
      return true;
    });
    return { years, rolling: summarize(windows), disjoint: summarize(selected), windows };
  });
  return { version: "top-up-fx-attribution-v1", researchOnly: true, fromYear, through,
    sharedMarks: fundMarks.length, priorFxCarryMarks: fx.carriedMarks, maximumObservedFxAgeDays: fx.oldestAge, horizons };
}

module.exports = { buildTopUpFxAttribution, parseDexchusCsv, valueInCny };
