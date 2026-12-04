const { isDate } = require("./drawdown-vxn-study");

const REVISED = [
  ["2017-10-02", "2018-05-17"],
  ["2018-08-30", "2018-08-30"],
  ["2018-11-01", "2018-11-01"],
  ["2022-01-01", "2023-06-27"],
  ...[15, 18, 21, 22].map((day) => [`2026-05-${day}`, `2026-05-${day}`])
];

function parseOfrFsiCsv(csv) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const columns = header.replace(/^\uFEFF/, "").split(",");
  const dateColumn = columns.indexOf("Date"), levelColumn = columns.indexOf("OFR FSI");
  if (dateColumn < 0 || levelColumn < 0 || new Set(columns).size !== columns.length) {
    throw new Error("Expected Date and OFR FSI columns in the official download");
  }
  const observations = new Map();
  for (const line of lines) {
    const cells = line.split(",").map((value) => value.trim());
    const date = cells[dateColumn], raw = cells[levelColumn];
    if (cells.length !== columns.length || !isDate(date) || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(raw) ||
        !Number.isFinite(Number(raw)) || observations.has(date)) {
      throw new Error("Invalid or repeated OFR FSI observation");
    }
    observations.set(date, Number(raw));
  }
  if (!observations.size) throw new Error("No OFR FSI observations");
  return observations;
}

function ofrStressFeatureMaps(rows, market, observations) {
  const indices = new Map(market.map(({ date }, i) => [date, i]));
  const publishedHistory = new Map(), excludingKnownRevisions = new Map();
  for (const { date, priorCloseDate } of rows) {
    const index = indices.get(priorCloseDate);
    if (index === undefined || priorCloseDate >= date || market[index + 1]?.date < date) {
      throw new Error("OFR FSI features need the latest strictly prior Nasdaq close");
    }
    // Extra Nasdaq sessions before the prior close are publication proxies, not archived releases.
    const observationDates = [3, 2].map((lag) => market[index - lag]?.date);
    const levels = observationDates.map((day) => observations.get(day) ?? null);
    publishedHistory.set(date, levels);
    excludingKnownRevisions.set(date, levels.map((level, i) =>
      REVISED.some(([from, through]) => from <= observationDates[i] && observationDates[i] <= through) ? null : level));
  }
  return { publishedHistory, excludingKnownRevisions };
}

module.exports = { parseOfrFsiCsv, ofrStressFeatureMaps };
