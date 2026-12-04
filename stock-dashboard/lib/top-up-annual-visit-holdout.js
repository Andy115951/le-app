const { buildTransferCohort, FUNDS } = require("./top-up-capacity-label-transfer");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");
const { startAnnualVisitAudit } = require("./top-up-once-yearly-wait");
const { pairedFundCalendars } = require("./top-up-fund-nav-transfer");
const { actionablePaydaySchedule } = require("./top-up-actionable-payday");
const { hypotheticalHeadroom } = require("./top-up-capacity-training-labels");
const { annualMonthSignal } = require("./top-up-annual-month-selection");

const FROM = "2020-01-01", THROUGH = "2023-08-31", QUOTAS = [20000, 100000], LOTS = [4000, 80000];

function settledHoldoutYears(calendar, receipts) {
  const years = new Map();
  let previous = -1;
  for (const receipt of receipts) {
    const { index, nominal } = receipt, year = nominal.slice(0, 4);
    const last = index + 1 + WAIT + SETTLEMENT;
    if (!Number.isInteger(index) || index <= previous || !calendar[index] || !calendar[last] ||
        calendar[index].date < nominal || calendar[index].date <= (calendar[previous]?.date ?? "")) {
      throw new Error("Holdout receipts require distinct ordered access dates and settlement marks");
    }
    previous = index;
    if (calendar[last].date.slice(0, 4) !== year) continue;
    const group = years.get(year) ?? { receipts: [], start: index, end: last };
    group.receipts.push(receipt);
    group.end = last;
    years.set(year, group);
  }
  let last = -1;
  for (const { start, end } of years.values()) {
    if (start <= last) throw new Error("The held-out calendar years must not share settlement observations");
    last = end;
  }
  return years;
}

function replayAnnualVisitCohort({ market, calendar, receipts, capacity, fundKeys, protocol, signals, lots }) {
  const features = new Map(attachShortWaitSignals(calendar, market).map((row) => [row.date, row]));
  const memo = new Map();
  const decisions = { pick: ({ date }, month) => {
    const key = signals.includeAnnualReservation ? date + ":" + month : date;
    if (!memo.has(key)) {
      const row = features.get(date);
      if (!row) throw new Error("Need known closes on the common fund date");
      memo.set(key, signals.pick(row, month));
    }
    return memo.get(key);
  }, closeAt: signals.closeAt, compareTailReleases: signals.compareTailReleases,
  includeAnnualReservation: signals.includeAnnualReservation, includeAnnualChoiceCeiling: signals.includeAnnualChoiceCeiling,
  includeAnnualCutoffSensitivity: signals.includeAnnualCutoffSensitivity,
  includeAnnualMonthRules: signals.includeAnnualMonthRules, onlyMonthRules: signals.onlyMonthRules };
  const years = settledHoldoutYears(calendar, receipts);
  if (!years.size) throw new Error("Need matured proxy months that settle inside their funding year");
  const byYear = Object.fromEntries([...years].map(([year, group]) => {
    const months = group.receipts.map(({ nominal }) => nominal.slice(0, 7));
    const paths = 2 ** months.length;
    const funds = Object.fromEntries(fundKeys.map((key, j) => {
      const lanes = capacity[j].slice(group.start, group.end + 1).map((row, i) => ({ ...row, i }));
      if (lanes.at(-1)?.date !== calendar[group.end].date) throw new Error("Need the common holdout settlement mark");
      const audits = lots.map((lot) => [lot, startAnnualVisitAudit(months, lot, protocol, decisions)]);
      for (let mask = 0; mask < paths; mask++) {
        const starts = new Set(group.receipts.map(({ index }, i) => index + ((mask >> i) & 1) - group.start));
        if (starts.size !== months.length) throw new Error("Two held-out receipts must not share one dealing date");
        const plan = lanes.map((row, i) => ({ ...row, deposit: starts.has(i) }));
        for (const [, audit] of audits) audit.add(mask, plan);
      }
      return [key, Object.fromEntries(audits.map(([lot, audit]) => [lot, audit.report()]))];
    }));
    return [year, { months, mark: calendar[group.end].date, paths, funds }];
  }));
  return byYear;
}

function annualMonthTraining({ market, cathay, guangfa, protocol, from, through }) {
  const { rows } = pairedFundCalendars({ reference: cathay, other: guangfa, from, through });
  const [calendar] = rows;
  if (calendar.at(-1)?.date !== through) throw new Error("Need exact annual-rule training cutoff");
  const receipts = actionablePaydaySchedule(calendar, from, through, { payday: "28", matchAllPaydays: true, accessOffset: 1 });
  const capacity = rows.map((series) => hypotheticalHeadroom(series, protocol, 100000));
  return replayAnnualVisitCohort({ market, calendar, receipts, capacity, fundKeys: FUNDS.slice(0, 2), protocol,
    signals: { pick: annualMonthSignal(market), onlyMonthRules: true }, lots: [80000] });
}

function auditEarlierAnnualVisits({ market, cathay, guangfa, dacheng, protocol, signals }) {
  if (!(signals?.metadata?.through < FROM)) throw new Error("Fit the decision model before the older holdout starts");
  const byGrossCapCents = Object.fromEntries(QUOTAS.map((grossCapCents) => {
    const cohort = buildTransferCohort({ cathay, guangfa, dacheng, protocol, grossCapCents,
      from: FROM, through: THROUGH, payday: "28", matchAllPaydays: true });
    return [grossCapCents, replayAnnualVisitCohort({ ...cohort, market, fundKeys: FUNDS, protocol, signals, lots: LOTS })];
  }));
  return { scope: "earlier_calendar_transfer_shared_market_hypothetical_caps_not_prospective", from: FROM, through: THROUGH,
    training: signals.metadata, byGrossCapCents };
}

module.exports = { settledHoldoutYears, auditEarlierAnnualVisits, annualMonthTraining };
