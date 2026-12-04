const { isDate, rankVxn } = require("./drawdown-vxn-study");

const SERIES = new Set(["VXNCLS", "VIXCLS"]);
const dateFromCompact = (day) => day.slice(0, 4) + "-" + day.slice(4, 6) + "-" + day.slice(6);
const previousDay = (day) => new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10);

function parseAlfredVolatilityVintages(csv) {
  const lines = csv.replace(/^\uFEFF/, "").trimEnd().split(/\r?\n/);
  const [dateColumn, ...columns] = lines.shift().split(",");
  if (!["observation_date", "DATE"].includes(dateColumn) || !columns.length) {
    throw new Error("Expected ALFRED CSV with dated volatility vintage columns");
  }
  const book = new Map();
  const fields = columns.map((name) => {
    const match = /^(VXNCLS|VIXCLS)_(\d{8})$/.exec(name);
    const vintage = match && dateFromCompact(match[2]);
    if (!vintage || !isDate(vintage)) throw new Error("Invalid ALFRED vintage column");
    const bySeries = book.get(vintage) ?? new Map();
    if (bySeries.has(match[1])) throw new Error("Duplicate ALFRED vintage column");
    const values = new Map();
    bySeries.set(match[1], values);
    book.set(vintage, bySeries);
    return { vintage, values };
  });
  let last = "";
  for (const line of lines) {
    const [date, ...values] = line.split(",");
    if (!isDate(date) || date <= last || values.length !== fields.length) {
      throw new Error("ALFRED observations must be rectangular with unique ascending dates");
    }
    for (const [i, cell] of values.entries()) {
      if (cell === "." || cell === "") continue;
      const { vintage, values: series } = fields[i], value = Number(cell);
      if (date > vintage || !/^\d+(?:\.\d+)?$/.test(cell) || !Number.isFinite(value) || value <= 0) {
        throw new Error("Invalid volatility value or observation after the column's vintage date");
      }
      series.set(date, value);
    }
    last = date;
  }
  if (!last) throw new Error("Missing ALFRED observations");
  return book;
}

function mergeAlfredVintages(books) {
  const result = new Map();
  for (const book of books) for (const [vintage, series] of book) {
    const saved = result.get(vintage) ?? new Map();
    for (const [name, values] of series) {
      if (saved.has(name)) throw new Error("Duplicate ALFRED series and date across inputs");
      saved.set(name, values);
    }
    result.set(vintage, saved);
  }
  return result;
}

function auditVxnVintages(market, book, decisionDates) {
  if (!decisionDates.length || new Set(decisionDates).size !== decisionDates.length ||
      decisionDates.some((date) => !isDate(date))) throw new Error("Use unique Shanghai decision dates");
  const observations = (values, latest, older) => {
    if (!values) return null;
    // Do not carry forward an older quote, or use a close on the Shanghai decision date.
    const at = (i) => {
      const observedOn = market[i].date, value = values.get(observedOn);
      if (value === undefined) return { observedOn, present: false, rank: null, atLeast90: null };
      const rank = rankVxn(market, values, i, { observedOn, value });
      return { observedOn, present: true, rank, atLeast90: rank ? rank.percentile >= 90 : null };
    };
    const latestSession = at(latest), bufferedSession = at(older);
    const selected = latestSession.present ? latestSession : bufferedSession.present ? bufferedSession : null;
    return { latestSession, bufferedSession, selectedObservationDay: selected?.observedOn ?? null,
      availability: selected === latestSession ? "latest_session_in_vintage" :
        selected === bufferedSession ? "only_buffered_session_in_vintage" : "neither_session_in_vintage" };
  };
  function read(vintage, latest, older) {
    const values = book.get(vintage);
    if (!values) return { vintage, status: "missing_vintage" };
    const [vxn, vix] = [...SERIES].map((series) => values.get(series));
    const paired = vxn && vix && new Map([...vxn].filter(([date]) => vix.has(date)).map(([date, value]) =>
      [date, value / vix.get(date)]));
    const commonVxn = paired && new Map([...paired.keys()].map((date) => [date, vxn.get(date)]));
    return { vintage, status: "dated_version_not_cutoff_timestamp", vxn: observations(vxn, latest, older),
      pairedVxn: observations(commonVxn, latest, older), relativeVxnVix: observations(paired, latest, older) };
  }
  return { scope: "historical_alfred_calendar_versions_not_proof_of_cutoff_availability",
    checkpoints: [...decisionDates].sort().map((decisionDay) => {
      const latest = market.findLastIndex(({ date }) => date < decisionDay);
      if (latest < 505 || !market.some(({ date }) => date >= decisionDay)) {
        throw new Error("Need 506 preceding Nasdaq closes and coverage through each decision date");
      }
      return { decisionDay, latestNasdaqSession: market[latest].date, bufferedNasdaqSession: market[latest - 1].date,
        priorCalendarVintage: read(previousDay(decisionDay), latest, latest - 1),
        sameCalendarVintage: read(decisionDay, latest, latest - 1) };
    }) };
}

module.exports = { parseAlfredVolatilityVintages, auditVxnVintages, mergeAlfredVintages };
