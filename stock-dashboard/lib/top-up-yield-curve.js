const { isDate } = require("./drawdown-vxn-study");
const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { replaySingleRelease } = require("./qdii-southern-entry-attribution");
const { labelPriorYear } = require("./top-up-regime-attribution");
const { fundingDates } = require("./top-up-short-wait");

const PAYDAYS = [1, 7, 14, 21, 28];
const month = (date) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const monthName = (i) => `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, "0")}`;
const mean = (values) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;

function parseCurveCsv(text) {
  const [header, ...lines] = text.trim().split(/\r?\n/);
  if (!/^(?:observation_date|DATE),T10Y3M$/.test(header?.replace(/^\uFEFF/, ""))) {
    throw new Error("Expected the FRED daily T10Y3M CSV");
  }
  let prior = "";
  return lines.flatMap((line) => {
    const [date, value, ...extra] = line.trim().split(",");
    if (extra.length || value === undefined || !isDate(date) || date <= prior ||
        (value !== "" && value !== "." && !/^-?\d+(?:\.\d+)?$/.test(value))) {
      throw new Error("Invalid, duplicate or unsorted T10Y3M observation");
    }
    prior = date;
    return value === "" || value === "." ? [] : [{ date, spread: Number(value) }];
  });
}

function curveMonths(rows) {
  const byMonth = new Map();
  let prior = "";
  for (const { date, spread } of rows) {
    if (!isDate(date) || date <= prior || !Number.isFinite(spread) || Math.abs(spread) > 30 ||
        [0, 6].includes(new Date(date).getUTCDay())) throw new Error("Invalid daily curve history");
    prior = date;
    const id = month(date), values = byMonth.get(id) ?? [];
    values.push(spread);
    byMonth.set(id, values);
  }
  const known = new Map();
  for (const [id, values] of byMonth) {
    if (values.length < 15) continue;
    const spread = mean(values), inverted = spread < -1e-9;
    known.set(id, { spread, inverted, spell: inverted ? (known.get(id - 1)?.spell ?? monthName(id)) : null });
  }
  return known;
}

function summarize(lots) {
  const scored = lots.filter(({ scored }) => scored);
  const deep = scored.filter(({ drawdown }) => drawdown);
  const triggered = deep.filter(({ inverted }) => inverted);
  const spells = new Map();
  for (const { spell, fixedEdge } of triggered) {
    const rows = spells.get(spell) ?? [];
    rows.push(fixedEdge);
    spells.set(spell, rows);
  }
  const bySpell = [...spells].map(([spell, rows]) => ({ spell, lots: rows.length, meanEdgePercent: mean(rows) }));
  const withoutOne = bySpell.length > 1 ? bySpell.map(({ spell }) =>
    mean(triggered.filter((row) => row.spell !== spell).map(({ fixedEdge }) => fixedEdge))) : [];
  return {
    planned: lots.length, scored: scored.length, missingCurve: lots.filter(({ reason }) => reason === "missing_curve").length,
    unequalDeployment: lots.filter(({ reason }) => reason === "unequal_deployment").length,
    drawdownLots: deep.length, triggeredLots: triggered.length, invertedSpells: bySpell.length,
    meanEdgeVsEarliestPercent: {
      fixedWait: mean(scored.map(({ fixedEdge }) => fixedEdge)),
      drawdownOnly: mean(scored.map(({ fixedEdge, drawdown }) => drawdown ? fixedEdge : 0)),
      drawdownAndInversion: mean(scored.map(({ fixedEdge, drawdown, inverted }) => drawdown && inverted ? fixedEdge : 0))
    },
    incrementalVsDrawdownOnlyPoints: mean(scored.map(({ fixedEdge, drawdown, inverted }) => drawdown && !inverted ? -fixedEdge : 0)),
    triggeredMeanEdgePercent: mean(triggered.map(({ fixedEdge }) => fixedEdge)),
    triggeredSpellEqualMeanEdgePercent: mean(bySpell.map(({ meanEdgePercent }) => meanEdgePercent)),
    triggeredLeaveOneSpellOutRangePercent: withoutOne.length ? [Math.min(...withoutOne), Math.max(...withoutOne)] : null,
    bySpell
  };
}

function buildYieldCurveStudy(options) {
  const { from, through, market, nav, protocol, curve } = options;
  if (protocol?.waitSessions !== 22 || protocol.reservePercent !== 50) {
    throw new Error("Use the shared 50 percent lot and day-22 mark");
  }
  const months = curveMonths(curve);
  const { rows } = prepareSouthernDealing({ ...options, nav: nav ?? market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose })) });
  const daily = labelPriorYear(reserveModeledDca(rows, protocol.ordinaryCents, 20000, 100), market);
  if (daily[0]?.attributionDrawdown === null) throw new Error("The drawdown baseline needs 252 prior Nasdaq closes");
  const run = (days, monthLag) => {
    const lots = days.flatMap(({ index, date, attributionDrawdown }) => {
      const mark = daily[index + 22]?.date;
      if (!mark) return [];
      const curveMonth = month(date) - monthLag;
      const macro = months.get(curveMonth);
      const row = { date, mark, curveMonth: monthName(curveMonth), drawdown: attributionDrawdown >= 10 - 1e-8 };
      if (!macro) return [{ ...row, reason: "missing_curve" }];
      const window = daily.slice(index, index + 23);
      const earliest = replaySingleRelease(window, 0, protocol);
      const fixed = replaySingleRelease(window, 22, protocol);
      if (earliest.investedCents !== protocol.budgetCents || fixed.investedCents !== protocol.budgetCents) {
        return [{ ...row, reason: "unequal_deployment" }];
      }
      return [{ ...row, scored: true, inverted: macro.inverted, spell: macro.spell,
        fixedEdge: (fixed.valueCents / earliest.valueCents - 1) * 100 }];
    });
    return { all: summarize(lots), before2015: summarize(lots.filter(({ mark }) => mark < "2015-01-01")),
      since2015: summarize(lots.filter(({ date }) => date >= "2015-01-01")) };
  };
  return { version: "top-up-yield-curve-v1", scope: "retrospective_revised_data_no_adoption", from, through,
    basis: nav ? "southern_i_rmb_nav" : "ndx_close_proxy", drawdownPercent: 10, waitSessions: 22,
    coverage: { usableCurveMonths: months.size, mainMonthsBack: 2, sensitivityMonthsBack: 3 },
    paydays: Object.fromEntries(PAYDAYS.map((payday) => {
      const days = fundingDates(daily, payday);
      return [payday, { main: run(days, 2), extraMonthLag: run(days, 3) }];
    })) };
}

module.exports = { parseCurveCsv, curveMonths, buildYieldCurveStudy };
