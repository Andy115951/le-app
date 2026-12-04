const { isDate } = require("./drawdown-vxn-study");
const { prepareExtraAllocation, simulateExtraAllocation } = require("./extra-allocation-study");

const DAY = 86400000;
const RATES = [0, 2, 4, 6];
const POLICIES = ["calendarReserve", "review15And20", "review10To20", "monthly10"];
const yearStart = (year) => `${year}-01-01`;
const round = (value) => Number(value.toFixed(4));
const mean = (rows) => rows.length ? rows.reduce((sum, n) => sum + n, 0) / rows.length : null;

function parseDgs3moCsv(csv) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header.replace(/^\uFEFF/, "") !== "observation_date,DGS3MO") throw new Error("Expected the FRED DGS3MO CSV");
  let prior = "";
  const rates = lines.flatMap((line) => {
    const [date, field, ...rest] = line.split(",");
    if (!isDate(date) || date <= prior || rest.length || field === undefined ||
        !/^(?:-?\d+(?:\.\d+)?|\.|)$/.test(field)) throw new Error("Malformed DGS3MO observation");
    prior = date;
    return field === "" || field === "." ? [] : [{ date, annualPercent: Number(field) }];
  });
  if (!rates.length) throw new Error("DGS3MO is empty");
  return rates;
}

function buildCarryClock(rates, first, last) {
  if (!isDate(first) || !isDate(last) || first > last || !Array.isArray(rates) || !rates.length ||
      rates.some((r, i) => !isDate(r?.date) ||
      !Number.isFinite(r.annualPercent) || r.annualPercent <= -100 || r.annualPercent > 100 ||
      (i && rates[i - 1].date >= r.date))) throw new Error("Expected ordered annual yield observations");
  const timestamps = rates.map(({ date }) => Date.parse(date));
  const start = Date.parse(first);
  const end = Date.parse(last);
  const prefix = [0];
  let index = -1;
  for (let day = start; day < end; day += DAY) {
    // Delay the published proxy by two calendar days; do not fill prolonged gaps.
    while (timestamps[index + 1] <= day - 2 * DAY) index++;
    if (index === -1 || day - timestamps[index] > 9 * DAY) throw new Error("DGS3MO does not cover the modeled cash dates");
    prefix.push(prefix.at(-1) + Math.log1p(rates[index].annualPercent / 100) / 365);
  }
  return (from, through) => {
    const a = prefix[(Date.parse(from) - start) / DAY], b = prefix[(Date.parse(through) - start) / DAY];
    if (a === undefined || b === undefined || from > through) {
      throw new Error("Cash dates must fall inside the rate coverage");
    }
    return Math.expm1(b - a);
  };
}

function breakEven(call) {
  if (call(0) >= -1e-8) return { status: "alreadyBreaksEven", annualPercent: 0 };
  if (call(100) < 0) return { status: "above100", annualPercent: null };
  let lo = 0, hi = 100;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    if (call(mid) < 0) lo = mid;
    else hi = mid;
  }
  return { status: "estimated", annualPercent: round(hi) };
}

function withRate(row, percent) {
  return row.zeroBps + row.terms.reduce((sum, t) =>
    sum + t.markedReserveBps * Math.expm1(Math.log1p(percent / 100) * t.years), 0);
}

function summarize(windows, key) {
  const rows = windows.map((row) => row.policies[key]);
  const averageAt = (rate) => mean(rows.map((row) => withRate(row, rate)));
  const zero = rows.filter((row) => row.breakEven.status === "alreadyBreaksEven").length;
  const proxy = rows.filter((row) => row.proxyBps !== null);
  return {
    windows: rows.length, windowsAtOrAboveArrivalAtZero: zero,
    windowsAtOrAboveArrivalAtProxy: proxy.length ? proxy.filter((row) => row.proxyBps >= -1e-8).length : null,
    meanProxyDeltaBps: proxy.length ? round(mean(proxy.map((row) => row.proxyBps))) : null,
    flatYieldDeltaBps: Object.fromEntries(RATES.map((rate) => [rate, rows.length ? round(averageAt(rate)) : null])),
    breakEvenOnMeanDelta: rows.length ? breakEven(averageAt) : { status: "noWindows", annualPercent: null }
  };
}

function buildTopUpCashCarry(options) {
  const { extraPercent = 25, initialMonths = 24, cashCurrency, cashRates } = options;
  const { open, observedPrices, rule } = prepareExtraAllocation(options);
  if (!["USD", "CNY"].includes(cashCurrency) || (cashRates !== undefined && cashCurrency !== "USD") ||
      !Number.isInteger(extraPercent) || extraPercent < 1 || extraPercent > 100 ||
      !Number.isInteger(initialMonths) || initialMonths < 0 || initialMonths > 120) {
    throw new Error("Provide USD or CNY cashCurrency and synthetic funding; DGS3MO only supports USD");
  }
  if (rule.capMode !== "unlimited" || Object.keys(options.dealing?.ordinaryCentsByDate ?? {}).length ||
      rule.cashAnnualYieldPercent !== 0) throw new Error("Requires uncapped purchases and no separately applied cash yield");
  const lot = Math.floor(rule.budgetCents * extraPercent / 100);
  const reserve = Math.floor(lot * rule.reservePercent / 100);
  if (Math.min(reserve, lot - reserve) < rule.minOrderCents) throw new Error("Both tranches must meet the order minimum");
  const firstDay = open.find(({ date }) => date >= yearStart(rule.fromYear))?.date;
  const clock = cashRates !== undefined && firstDay ? buildCarryClock(cashRates, firstDay, open.at(-1).date) : null;
  const horizons = [5, 10].map((years) => {
    const windows = [];
    for (let year = rule.fromYear; yearStart(year + years) <= rule.through; year++) {
      const from = yearStart(year), until = yearStart(year + years);
      const start = open.findIndex(({ date }) => date >= from), end = open.findIndex(({ date }) => date >= until);
      if (start < 0 || end <= start || !open[end - 1 + rule.waitSessions]) continue;
      const days = open.slice(start, end + rule.waitSessions).map((day) => day.date < until ? day : { ...day, deposit: false });
      const deposits = days.flatMap((day, i) => day.deposit ? [i] : []);
      if (deposits.length !== years * 12) continue;
      const nav = { rows: observedPrices, endIndex: days.at(-1).navIndex };
      const prices = days.map(({ navIndex }) => observedPrices[navIndex].nav);
      const mark = prices.at(-1);
      const sim = (policy, budgetCents) => simulateExtraAllocation(policy, days, nav,
        { ...rule, budgetCents, trackSchedule: policy !== "arrival" });
      const arrival = sim("arrival", lot).endingValueCents;
      const baseline = arrival + sim("arrival", rule.budgetCents).endingValueCents +
        initialMonths * rule.budgetCents * mark / prices[0];
      const bps = (cash) => cash / baseline * 10000;
      const policies = Object.fromEntries(POLICIES.map((key) => {
        const replay = sim(key, lot);
        if (replay.investedCents !== replay.contributions || replay.releaseLags.length !== deposits.length) {
          throw new Error("The interest comparison requires fully invested principal and a release for every lot");
        }
        const terms = deposits.flatMap((i, j) => {
          const lag = replay.releaseLags[j];
          if (!Number.isInteger(lag) || lag < 0 || lag > rule.waitSessions || !days[i + lag]) {
            throw new Error("Invalid reserve release");
          }
          if (!lag) return [];
          const release = i + lag, a = days[i].date, b = days[release].date;
          return [{
            years: (Date.parse(b) - Date.parse(a)) / DAY / 365,
            markedReserveBps: bps(reserve / (1 + rule.purchaseFeeBps / 10000) / prices[release] * mark),
            proxyFactor: clock ? clock(a, b) : null
          }];
        });
        const zeroBps = bps(replay.endingValueCents - arrival);
        const row = { terms, zeroBps,
          proxyBps: clock ? zeroBps + terms.reduce((sum, t) => sum + t.markedReserveBps * t.proxyFactor, 0) : null };
        return [key, { ...row, breakEven: breakEven((rate) => withRate(row, rate)) }];
      }));
      windows.push({ from, until, mark: days.at(-1).date, policies });
    }
    let previous = "";
    const disjoint = windows.filter((row) => {
      if (row.from <= previous) return false;
      previous = row.mark;
      return true;
    });
    const describe = (set) => Object.fromEntries(POLICIES.map((key) => [key, summarize(set, key)]));
    const output = windows.map((row) => {
      const policies = Object.fromEntries(Object.entries(row.policies).map(([key, policy]) => {
        const flatYieldDeltaBps = Object.fromEntries(RATES.map((rate) => [rate, round(withRate(policy, rate))]));
        return [key, { flatYieldDeltaBps, proxyBps: policy.proxyBps, breakEven: policy.breakEven }];
      }));
      return { ...row, policies };
    });
    return { years, rolling: describe(windows), disjoint: describe(disjoint), windows: output };
  });
  return { version: "top-up-cash-carry-v1", researchOnly: true, rule: { ...rule, cashCurrency, extraPercent, initialMonths,
    cashProxy: clock ? "FRED DGS3MO, observation delayed by two calendar days" : null }, horizons };
}

module.exports = { buildTopUpCashCarry, parseDgs3moCsv, buildCarryClock, breakEven };
