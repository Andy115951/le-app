const { parseFredNdxCsv } = require("./top-up-forward");
const { isDate } = require("./drawdown-vxn-study");
const { buildTopUpLocalDip } = require("./top-up-local-dip");
const { buildTopUpPortfolioRisk } = require("./top-up-portfolio-risk");

const BASIS = { gross: "NASDAQXNDX", notionalNet: "NASDAQXNDXNNR" };
const MODELS = ["fixedWait22", "localDip3", "review15And20"];
const EPSILON = 1e-8;
const mean = (values) => values.length ? 0 + Number((values.reduce((sum, x) => sum + x, 0) / values.length).toFixed(4)) : null;

function parseReturnBasisCsv(data, key) {
  const expected = BASIS[key];
  const csv = data.replace(/^\uFEFF/, "");
  const header = new RegExp(`^(observation_date|DATE),${expected}\\r?\\n`);
  if (!Object.hasOwn(BASIS, key) || !header.test(csv)) throw new Error(`Expected the FRED ${expected ?? "total-return"} CSV`);
  return parseFredNdxCsv(csv.replace(header, "observation_date,NASDAQ100\n"));
}

function toNav(rows) {
  return rows.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
}

function alignMarketCalendar(market, valuation, fromYear, through) {
  const from = `${fromYear}-01-01`;
  const dates = (rows) => rows.filter((r) => from <= r.date && r.date <= through).map(({ date }) => date);
  const needed = dates(market), supplied = dates(valuation);
  if (!valuation.length || valuation[0].date > from || !needed.length || needed.at(-1) !== through ||
      needed.length !== supplied.length || needed.some((date, i) => date !== supplied[i])) {
    throw new Error("Price and total-return series must have identical sessions over the full evaluation calendar");
  }
  return toNav(valuation);
}

function omitKnownMismatches(series, excluded, fromYear, through) {
  const from = `${fromYear}-01-01`;
  if (!Array.isArray(excluded) || new Set(excluded).size !== excluded.length ||
      excluded.some((date) => !isDate(date) || date < from || date >= through)) {
    throw new Error("Excluded dates must be unique and within the paired history, before the final close");
  }
  const calendars = Object.values(series).map((rows) =>
    new Set(rows.filter((row) => row.date >= from && row.date <= through).map(({ date }) => date)));
  const mismatches = [...new Set(calendars.flatMap((days) => [...days]))]
    .filter((date) => !calendars.every((days) => days.has(date)));
  const allowed = new Set(excluded);
  if (mismatches.length !== excluded.length || mismatches.some((date) => !allowed.has(date))) {
    throw new Error("Historical sessions disagree: explicitly review these dates before pairing: " +
      mismatches.slice(0, 12).sort().join(", "));
  }
  return Object.fromEntries(Object.entries(series).map(([key, rows]) =>
    [key, rows.filter(({ date }) => !allowed.has(date))]));
}

function scoredWindows(config, nav) {
  const options = { ...config, nav, waitSessions: 22 };
  const shorter = buildTopUpLocalDip(options);
  const older = buildTopUpPortfolioRisk({ ...options, waitSessions: 63 });
  return shorter.horizons.map((horizon, i) => {
    const risk = older.horizons[i];
    if (risk.years !== horizon.years || risk.windows.length !== horizon.windows.length) {
      throw new Error("Different policies did not use the same evaluation windows");
    }
    return { years: horizon.years, windows: horizon.windows.map((a, j) => {
      const b = risk.windows[j];
      if (a.from !== b.from || a.until !== b.until || a.mark !== b.mark) throw new Error("Evaluation dates did not match");
      return { from: a.from, until: a.until, mark: a.mark, earlyReleasePercent: a.earlyReleasePercent, scores: {
        fixedWait22: a.policies.fixedWait.deltaWholeBps, localDip3: a.policies.localDip.deltaWholeBps,
        review15And20: b.policies.review15And20.terminalDeltaBps
      } };
    }) };
  });
}

function disjoint(windows) {
  let mark = "";
  return windows.filter((row) => {
    if (row.from <= mark) return false;
    mark = row.mark;
    return true;
  });
}

function summarize(windows, keys) {
  const sign = (v) => Math.abs(v) <= EPSILON ? 0 : Math.sign(v);
  return { windows: windows.length, policies: Object.fromEntries(MODELS.map((key) => {
    const rowScores = windows.map((row) => row.scores[key]);
    return [key, {
      meanWholeBps: Object.fromEntries(keys.map((basis) => [basis, mean(rowScores.map((row) => row[basis]))])),
      meanChangeFromPriceBps: Object.fromEntries(keys.slice(1).map((basis) => [basis, mean(rowScores.map((row) => row[basis] - row.price))])),
      signChangesVsPriceWindows: Object.fromEntries(keys.slice(1).map((basis) =>
        [basis, rowScores.filter((row) => sign(row[basis]) !== sign(row.price)).length]))
    }];
  })) };
}

function pairedValuationWindows(config, navs) {
  const keys = Object.keys(navs);
  const traces = Object.fromEntries(keys.map((key) => [key, scoredWindows(config, navs[key])]));
  return traces[keys[0]].map(({ years, windows: priceRows }, i) => {
    if (keys.some((key) => traces[key][i].years !== years || traces[key][i].windows.length !== priceRows.length)) {
      throw new Error("All valuation bases must use the same set of cohorts");
    }
    const windows = priceRows.map((first, j) => {
      const same = keys.map((key) => traces[key][i].windows[j]);
      if (same.some((row) => row.from !== first.from || row.until !== first.until || row.mark !== first.mark ||
          row.earlyReleasePercent !== first.earlyReleasePercent)) throw new Error("Valuation changed the evaluation dates or signal coverage");
      return { from: first.from, mark: first.mark, scores: Object.fromEntries(MODELS.map((name) =>
        [name, Object.fromEntries(keys.map((key, k) => [key, same[k].scores[name]]))])) };
    });
    return { years, windows };
  });
}

function buildTopUpReturnBasis({ market, gross, notionalNet, config }) {
  if ((config.dealing && config.dealing.capMode !== "unlimited") ||
      config.purchaseFeeBps || config.cashAnnualYieldPercent || config.allCalendarMonths || config.waitSessions !== undefined ||
      (config.reservePercent !== undefined && config.reservePercent !== 50)) {
    throw new Error("The paired study fixes January cohorts, the 50% reserve and its deadlines; no fee, cash yield or quota");
  }
  const { fromYear, through } = config;
  const excluded = config.excludedSessionDates ?? [];
  const paired = omitKnownMismatches({ price: market, gross, ...(notionalNet ? { notionalNet } : {}) },
    excluded, fromYear, through);
  const navs = { price: toNav(paired.price), gross: alignMarketCalendar(paired.price, paired.gross, fromYear, through),
    ...(notionalNet ? { notionalNet: alignMarketCalendar(paired.price, paired.notionalNet, fromYear, through) } : {}) };
  const keys = Object.keys(navs);
  const horizons = pairedValuationWindows({ ...config, market: paired.price }, navs).map(({ years, windows }) =>
    ({ years, rolling: summarize(windows, keys), disjoint: summarize(disjoint(windows), keys), windows }));
  return { version: "top-up-return-basis-v1", researchOnly: true, bases: keys, fromYear, through,
    rule: { reservePercent: 50, localDeadline: 22, reviewDeadline: 63, settlementSessions: 63 },
    excludedSessionDates: [...excluded].sort(), horizons };
}

module.exports = { alignMarketCalendar, buildTopUpReturnBasis, omitKnownMismatches, parseReturnBasisCsv, pairedValuationWindows };
