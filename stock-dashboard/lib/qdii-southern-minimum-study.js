const { isDate, validateDrawdownVxnInput } = require("./drawdown-vxn-study");
const { dealingSessions } = require("./qdii-top-up-study");
const { evaluateShadowHorizon } = require("./qdii-forward-shadow");

const CAPS = [16000, 17500, 20000];
const MINIMUMS = [100, 1000, 2000, 2500, 4000];
const avg = (xs) => xs.length ? Number((xs.reduce((sum, v) => sum + v, 0) / xs.length).toFixed(4)) : null;
const ratio = (now, baseline) => (now / baseline - 1) * 100;

function reserveModeledDca(rows, ordinaryCents, gross, min) {
  let pending = 0;
  return rows.map((row, index) => {
    if (row.deposit) pending += ordinaryCents;
    const requested = Math.min(gross, pending);
    const ordinary = requested >= min ? requested : 0;
    pending -= ordinary;
    return { ...row, index, netCapacityCents: gross - ordinary, minOrderCents: min };
  });
}

function summarize(windows) {
  return { windows: windows.length, policies: Object.fromEntries(["fixedSplit22", "localDip3"].map((key) => {
    const comparisons = windows.map(({ outcomes }) => ratio(outcomes[key].valueCents, outcomes.earliest.valueCents));
    const positive = comparisons.filter((n) => n > 1e-8).length;
    return [key, { meanRelativeValueEdgePercent: avg(comparisons), betterWindows: positive,
      worseWindows: comparisons.filter((n) => n < -1e-8).length,
      moreUnspentCashWindows: windows.filter(({ outcomes }) =>
        outcomes[key].unspentCashCents > outcomes.earliest.unspentCashCents).length }];
  })) };
}

function prepareSouthernDealing({ market, nav, from, through, closedDates = [], protocol }) {
  if (protocol?.shareCode !== "021000" || !isDate(from) || !isDate(through) || from >= through ||
      from.slice(-2) !== "01" || !Array.isArray(nav) || nav[0]?.date > from || nav.at(-1)?.date < through ||
      nav.some((r, i) => !isDate(r.date) || !Number.isFinite(r.nav) || r.nav <= 0 || (i && nav[i - 1].date >= r.date)) ||
      market[0]?.date >= from || market.at(-1)?.date < through) throw new Error("Need a full starting month, Southern NAV and prior Nasdaq history");
  validateDrawdownVxnInput({ sessions: market, evaluationStart: from, evaluationEnd: through, drawdownPercent: 10 });
  const marks = nav.filter((r) => r.date <= through);
  const open = dealingSessions(market, marks, { calendarMode: "jointNavProxy", capMode: "unlimited", closedDates });
  let i = -1, month = "";
  const rows = open.filter(({ date }) => date >= from).map(({ date, navIndex }, index) => {
    while (market[i + 1]?.date < date) i++;
    if (!market[i]) throw new Error("A dealing date has no preceding public Nasdaq close");
    const deposit = month !== date.slice(0, 7);
    month = date.slice(0, 7);
    return { date, index, nav: marks[navIndex].nav, priorClose: market[i].adjustedClose, deposit };
  });
  const deposits = rows.filter(({ deposit }) => deposit);
  const monthNumber = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
  if (!deposits.length || monthNumber(deposits[0].date) !== monthNumber(from) ||
      deposits.some((row, j) => monthNumber(row.date) !== monthNumber(from) + j) ||
      monthNumber(deposits.at(-1).date) < monthNumber(through) - 1) throw new Error("Input omits a complete dealing month");
  return { rows, deposits };
}

function buildSouthernMinimumStudy(options) {
  const { from, through, protocol } = options;
  const { rows, deposits } = prepareSouthernDealing(options);
  return { version: "southern-i-minimum-sensitivity-v1", scope: "retrospective_hypothetical_quota_and_minimum",
    from, through, pricedDealingDays: rows.length, settings: { ordinaryCents: protocol.ordinaryCents, extraCents: protocol.budgetCents,
      capsCents: CAPS, minimumsCents: MINIMUMS }, horizons: [1, 12].map((months) => {
      const slices = deposits.flatMap((start, j) => {
        const last = deposits[j + months - 1];
        const end = last && rows[last.index + protocol.waitSessions];
        return end ? [{ from: start.date, mark: end.date, rows: rows.slice(start.index, end.index + 1) }] : [];
      });
      const scenarios = CAPS.flatMap((grossLimitCents) => MINIMUMS.map((minOrderCents) => {
        const windows = slices.map((s) => {
          const shadow = evaluateShadowHorizon(
            reserveModeledDca(s.rows, protocol.ordinaryCents, grossLimitCents, minOrderCents), protocol, months);
          if (shadow.status !== "mature" || shadow.markDate !== s.mark ||
              Object.values(shadow.outcomes).some((outcome) => outcome.principalCents !== months * protocol.budgetCents)) {
            throw new Error("Every window must price the same fully funded horizon");
          }
          return { from: s.from, mark: s.mark, outcomes: shadow.outcomes };
        });
        let previousMark = "";
        const disjoint = windows.filter(({ from, mark }) => {
          if (from <= previousMark) return false;
          previousMark = mark;
          return true;
        });
        return { grossLimitCents, minOrderCents, rolling: summarize(windows), disjoint: summarize(disjoint), windows };
      }));
      return { months, scenarios };
    }) };
}

module.exports = { buildSouthernMinimumStudy, prepareSouthernDealing, reserveModeledDca, CAPS, MINIMUMS };
