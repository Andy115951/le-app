const { evaluateHorizon } = require("./qdii-southern-capacity-forward");
const { replaySizing, scheduledPlan } = require("./qdii-southern-capacity-sizing");

const EPS = 1e-8;
const CAPS = [20000, 40000, null];
const SHARES = ["cathay", "guangfa"];

function commonValuationDays(funds, protocol, grossCents) {
  const alt = new Map(funds.guangfa.map((row) => [row.date, row]));
  const combined = funds.cathay.filter(({ date }) => alt.has(date));
  return Object.fromEntries(SHARES.map((name) => {
    let pending = 0, lastMonth = "";
    const rows = combined.map((row) => {
      const pair = alt.get(row.date);
      if (row.priorCloseDate !== pair.priorCloseDate || row.bucket !== pair.bucket || row.minOrderCents !== pair.minOrderCents) {
        throw new Error("The matched fund dates must have the same observable price state and modeled minimum");
      }
      const month = row.date.slice(0, 7), deposit = month !== lastMonth, cap = grossCents ?? Infinity;
      if (deposit) pending += protocol.ordinaryCents;
      lastMonth = month;
      const order = Math.min(pending, cap), ordinary = order >= row.minOrderCents ? order : 0;
      pending -= ordinary;
      return { ...row, nav: name === "cathay" ? row.nav : pair.nav, deposit, headroom: cap - ordinary };
    });
    return [name, rows];
  }));
}

function stressFirstCutoff(plan, funded, model, premium) {
  const anchors = plan.flatMap(({ deposit }, i) => deposit ? [i] : []);
  const principal = anchors.length * funded, fee = 1 + model.purchaseFeeBps / 10000;
  if (!anchors.length || anchors.at(-1) >= plan.length - 1) throw new Error("The stressed queue needs funding and a next eligible opening");
  const cases = [-1, ...anchors].map((missed) => {
    const base = replaySizing(plan, funded, model, {}, missed);
    const signal = replaySizing(plan, funded, model, { gated: true, percent: 50 }, missed);
    const moved = signal.fills.reduce((sum, amount, i) => sum + Math.max(0, amount - base.fills[i]) / (fee * plan[i].nav), 0);
    const edge = [base, signal].every(({ deployed }) => deployed === principal) ?
      100 * (signal.units - base.units - moved * premium / (10000 + premium)) / base.units : null;
    return { missed: plan[missed]?.date ?? null, edge };
  });
  const matched = cases.filter(({ edge }) => Number.isFinite(edge));
  return { scenarios: cases.length, matched: matched.length, onTime: cases[0].edge,
    worst: matched.length === cases.length ? matched.reduce((a, b) => a.edge <= b.edge ? a : b) : null };
}

function capacityTransfer({ cohorts, protocol, model }) {
  const rehearsals = cohorts.map(({ from, through, funds }) => ({ from, through,
    caps: CAPS.map((grossCents) => {
      const aligned = commonValuationDays(funds, model, grossCents);
      const rows = aligned.cathay;
      if (rows[0]?.date < from || rows.at(-1)?.date !== through ||
          SHARES.some((name) => aligned[name].some(({ nav }) => !Number.isFinite(nav) || nav <= 0))) {
        throw new Error("Use common historical valuation endpoints and positive reinvested NAVs");
      }
      const expectedMonths = rows.filter(({ deposit }) => deposit).length;
      const months = Math.min(...protocol.paydays.map((day) =>
        scheduledPlan(rows, day, protocol.markAfterSessions).filter(({ deposit }) => deposit).length));
      const periods = 1 + (Number(through.slice(0, 4)) - Number(from.slice(0, 4))) * 12 +
        Number(through.slice(5, 7)) - Number(from.slice(5, 7));
      if (months < 1 || expectedMonths !== periods) throw new Error("The jointly priced historical calendar must cover every funding month");
      const valuations = Object.fromEntries(SHARES.map((name) => {
        const valuation = aligned[name], replay = evaluateHorizon(valuation, { ...protocol, start: from }, model, months);
        if (!replay.mark || replay.status !== "ended") throw new Error("The same replay must reach its common mark in both valuations");
        const span = valuation.slice(0, valuation.findIndex(({ date }) => date === replay.mark) + 1);
        const full = Object.fromEntries(protocol.paydays.map((payday) => {
          const scheduled = scheduledPlan(valuation, payday, protocol.markAfterSessions);
          const indices = new Set(scheduled.flatMap(({ deposit }, i) => deposit ? [i] : []).slice(0, months));
          const plan = span.map((row, i) => ({ ...row, deposit: indices.has(i) }));
          const cutoff = stressFirstCutoff(plan, protocol.lotCents, model, protocol.premiumBps);
          const priced = replay.paydays[payday];
          if (priced.versusEarliestPercent !== null && (!Number.isFinite(cutoff.onTime) ||
              Math.abs(cutoff.onTime - priced.versusEarliestPercent) > EPS)) {
            throw new Error("Historical cutoff replay must reproduce the unchanged prospective scorer");
          }
          return [payday, { ...priced, cutoff }];
        }));
        return [name, { mark: replay.mark, paydays: full }];
      }));
      if (new Set(SHARES.map((name) => valuations[name].mark)).size !== 1) throw new Error("Use one common valuation mark across funds");
      return { grossCents, months, commonModeledDays: rows.length, valuations };
    })
  }));
  return { scope: "older_historical_fund_nav_transfer_hypothetical_caps_not_prospective", authorizesChange: false, rehearsals };
}

module.exports = { capacityTransfer, commonValuationDays, stressFirstCutoff };
