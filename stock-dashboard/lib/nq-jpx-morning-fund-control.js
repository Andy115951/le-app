const { isDate } = require("./drawdown-vxn-study");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { fundingDates } = require("./top-up-short-wait");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");
const { scoreActionControl } = require("./nq-price-only-action-control");

const CODES = ["1545", "2845"], PAYDAYS = [1, 14, 28], DROP = -1;
const RECENT_START = "2026-01-01";
const TOKYO_RULES = ["tokyoUnhedged", "tokyoYenHedged", "tokyoBoth"];

function parseJpxMorningReport(text, expectedDate) {
  if (!isDate(expectedDate)) throw new Error("Need a fixed report date");
  const datePattern = /\b(\d{4})\u5e74\s*(\d{1,2})\u6708\s*(\d{1,2})\u65e5/;
  const rows = new Map();
  for (const page of text.split("\f")) {
    if (!page.includes("The morning trading session") || !page.includes("The afternoon trading session")) continue;
    const date = datePattern.exec(page);
    if (!date || `${date[1]}-${date[2].padStart(2, "0")}-${date[3].padStart(2, "0")}` !== expectedDate) {
      throw new Error("JPX report date does not match its archive day");
    }
    for (const line of page.split("\n")) {
      const code = /^[ \t]*(1545|2845)[ \t]{2,}/.exec(line)?.[1];
      if (!code) continue;
      if (rows.has(code)) throw new Error("Multiple JPX auction rows for ETF");
      const columns = line.trim().split(/[ \t]{2,}/);
      const [rawOpen, rawHigh, rawLow, rawClose] = columns.slice(2, 6);
      if (columns.length !== 15 || columns[0] !== code || !/^\d+\s+\S/.test(columns[1])) throw new Error("Unrecognized JPX ETF auction layout");
      const morning = [rawOpen, rawHigh, rawLow, rawClose];
      const dash = (value) => /^[-\u2014\uff0d]$/.test(value);
      if (morning.every(dash)) { rows.set(code, null); continue; }
      const price = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/;
      if (!morning.every((value) => price.test(value))) throw new Error("Invalid JPX morning prices");
      const [open, high, low, close] = morning.map((v) => Number(v.replaceAll(",", "")));
      if (![open, high, low, close].every((v) => v > 0 && Number.isFinite(v)) || low > Math.min(open, close) || high < Math.max(open, close)) {
        throw new Error("Inconsistent JPX morning range");
      }
      rows.set(code, 100 * Math.log(close / open));
    }
  }
  if (CODES.some((code) => !rows.has(code))) throw new Error("Both JPX ETF rows must be present in the auction report");
  return { date: expectedDate, unhedged: rows.get("1545"), yenHedged: rows.get("2845") };
}

function jpxFundingDates(rows, protocol) {
  return Object.fromEntries(PAYDAYS.map((day) => [day, fundingDates(rows, day)
    .filter(({ scheduledDate, index }) => scheduledDate >= RECENT_START && rows[index + protocol.waitSessions])]));
}

function compareSingleWait(paired, matrix, observed) {
  if (observed.waits !== 1) return null;
  const alternatives = paired.flatMap((quote, i) => quote ? [
    matrix.score(paired.map((_, j) => Number(i === j))).edgeVsEarliestPercent
  ] : []);
  return {
    placements: alternatives.length,
    atLeastAsGood: alternatives.filter((edge) => edge >= observed.edgeVsEarliestPercent - 1e-8).length,
    betterThanEarliest: alternatives.filter((edge) => edge > 1e-8).length
  };
}

function replayJpxMorningFundControl({ rows, protocol, reports }) {
  const prepared = configureCapacity(rows, protocol, "announced");
  const planned = jpxFundingDates(prepared, protocol);
  const uniqueDates = new Set(Object.values(planned).flat().map(({ date }) => date));
  const local = reports.filter(({ date }) => uniqueDates.has(date));
  const reference = new Map(local.map((row) => [row.date, row]));
  if (reference.size !== local.length) throw new Error("Multiple JPX reports for one funding date");
  const lanes = Object.entries(planned).map(([day, lots]) => {
    if (!lots.length) return [day, { status: "no_mature_funding_dates" }];
    const dates = new Set(lots.map(({ date }) => date));
    const plan = prepared.slice(lots[0].index, lots.at(-1).index + protocol.waitSessions + 1).map((row, i) =>
      ({ ...row, i, deposit: dates.has(row.date) }));
    const matrix = releaseMatrix(plan, lots.map(() => false), protocol, 1);
    if (matrix.failure) return [day, matrix.failure];
    const paired = lots.map(({ date }) => {
      const r = reference.get(date);
      return Number.isFinite(r?.unhedged) && Number.isFinite(r?.yenHedged) ? r : null;
    });
    const covered = paired.filter(Boolean).length;
    const choose = (predicate) => paired.map((r, i) => Number(Boolean(r && predicate(r, lots[i]))));
    const decisions = covered ? { fixedOneOnCovered: choose(() => true), knownNasdaqDropOnCovered: choose((_, { bucket }) => bucket === "drop"),
      tokyoUnhedged: choose(({ unhedged }) => unhedged <= DROP), tokyoYenHedged: choose(({ yenHedged }) => yenHedged <= DROP),
      tokyoBoth: choose(({ unhedged, yenHedged }) => unhedged <= DROP && yenHedged <= DROP) } : null;
    const controls = decisions && Object.fromEntries(Object.entries(decisions).map(([key, lags]) => [key, scoreActionControl(matrix, lags)]));
    const execution = decisions && Object.fromEntries(Object.entries(decisions).map(([key, lags]) => [key, matrix.executionImpact(lags)]));
    const atEqualWaitCount = covered ? Object.fromEntries(TOKYO_RULES.map((key) => {
      const expectation = controls.fixedOneOnCovered.edgeVsEarliestPercent * controls[key].waits / covered;
      return [key, { blindExpectedEdgePercent: expectation, edgeVsBlindPoints: controls[key].edgeVsEarliestPercent - expectation,
        singleWaitPlacements: compareSingleWait(paired, matrix, controls[key]) }];
    })) : null;
    return [day, { status: covered ? "archive_reconstruction_not_received_live" : "no_paired_jpx_quotes", funded: lots.length,
      covered, mark: matrix.mark, controls, execution, atEqualWaitCount }];
  });
  return { scope: "jpx_morning_session_archive_not_cutoff_receipt_or_nq_score", dropLogPercent: DROP, uniqueFundingDates: uniqueDates.size,
    uniquePairedArchiveDates: [...reference.values()].filter((r) => Number.isFinite(r.unhedged) && Number.isFinite(r.yenHedged)).length,
    bySchedule: Object.fromEntries(lanes) };
}

module.exports = { parseJpxMorningReport, jpxFundingDates, replayJpxMorningFundControl, compareSingleWait };
