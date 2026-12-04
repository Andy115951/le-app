const { priorCloseFeatures } = require("./top-up-entry-payoff");
const { isDate } = require("./drawdown-vxn-study");

const CHANGE = 5, MAX_GAP_DAYS = 7, DAY_MS = 86_400_000;

function parseRealYieldCsv(csv) {
  const [header, ...lines] = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  if (!/^(observation_date|DATE),DFII10$/.test(header)) throw new Error("Expected a daily DFII10 FRED CSV");
  let previous = "";
  return lines.flatMap((line) => {
    const [date, raw, ...extra] = line.split(",");
    if (extra.length || raw === undefined || !isDate(date) || date <= previous) throw new Error("Invalid or unordered DFII10 date");
    previous = date;
    if (!raw || raw === ".") return [];
    const value = Number(raw);
    if (!Number.isFinite(value) || !raw.trim()) throw new Error("Invalid DFII10 percentage yield");
    return [{ date, value }];
  });
}

function withRealYieldChange(market, rates, additionalSessions) {
  if (![1, 2].includes(additionalSessions)) throw new Error("Choose a conservative one- or two-session extra lag");
  const base = priorCloseFeatures(market);
  const index = new Map(market.map(({ date }, i) => [date, i]));
  let nextRate = 0;
  const known = market.map(({ date }) => {
    while (rates[nextRate]?.date <= date) nextRate++;
    return nextRate - 1;
  });
  return (row) => {
    const x = base(row);
    const observedThrough = index.get(row.priorCloseDate) - additionalSessions;
    const latest = known[observedThrough];
    if (!(latest >= CHANGE) ||
        Date.parse(market[observedThrough].date) - Date.parse(rates[latest].date) > MAX_GAP_DAYS * DAY_MS ||
        Date.parse(rates[latest].date) - Date.parse(rates[latest - CHANGE].date) > 2 * MAX_GAP_DAYS * DAY_MS) {
      throw new Error("DFII10 lacks recent matched coverage before the modeled cutoff: " + row.date);
    }
    return [...x, rates[latest].value - rates[latest - CHANGE].value];
  };
}

module.exports = { parseRealYieldCsv, withRealYieldChange };
