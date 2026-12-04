const { fillTrace } = require("./top-up-burst-study");
const { oneDayHoldEnvelope } = require("./qdii-southern-hold-envelope");

const EPS = 1e-8;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function replaySingleCutoff({ rows, deposits, budgetCents, protocol, holdEnvelope = false }) {
  if (!deposits.length) return { status: "no_funding_arrivals" };
  const first = deposits[0].index, locations = new Set(deposits.map(({ index }) => index));
  if (!Number.isSafeInteger(budgetCents) || budgetCents <= 0 || protocol.reservePercent !== 50 ||
      deposits.some(({ index, date }, i) => !Number.isInteger(index) || index < 0 ||
        rows[index]?.date !== date || (i && index <= deposits[i - 1].index) || !rows[index + 1])) {
    throw new Error("Use settled, ordered distinct monthly lots and the fixed half-lot protocol");
  }
  const principal = deposits.length * budgetCents, plan = rows.slice(first).map((row, i) => ({
    ...row, i, deposit: locations.has(row.index)
  }));
  const fee = 1 + protocol.purchaseFeeBps / 10000;
  if (!(Number.isFinite(fee) && fee >= 1) || plan.some(({ index, i, nav, headroom, minOrderCents }) =>
    index !== first + i || !(nav > 0 && Number.isFinite(nav)) ||
    !(headroom === Infinity || Number.isSafeInteger(headroom) && headroom >= 0) ||
    !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0)) throw new Error("Use a verified priced capacity queue");
  const half = Math.floor(budgetCents / 2);
  const permitted = (cash, row) => {
    const capacity = Math.min(cash, row.headroom);
    return capacity >= row.minOrderCents ? capacity : 0;
  };
  const execute = (blocked = -2, held = 0) => {
    let ready = 0, deployed = 0, units = 0, cashDays = 0;
    const fills = [], beforeDeposit = [];
    for (const day of plan) {
      if (day.i === blocked + 1) ready += held;
      beforeDeposit.push(ready);
      if (day.deposit) ready += budgetCents - (day.i === blocked ? held : 0);
      const bought = permitted(ready, day);
      ready -= bought;
      deployed += bought;
      units += bought / fee / day.nav;
      fills.push(bought);
      if (day.i + 1 < plan.length) cashDays += ready + (day.i === blocked ? held : 0);
    }
    if (ready !== principal - deployed) throw new Error("All originally funded cash must reconcile at the mark");
    return { fills, beforeDeposit, deployed, units, cashDays };
  };
  const base = execute();
  const traced = fillTrace(plan, budgetCents, protocol);
  if (traced.invested !== base.deployed || traced.amounts.some((x, i) => x !== base.fills[i]) ||
      Math.abs(traced.markedFundCents - base.units * plan.at(-1).nav) > EPS * principal) {
    throw new Error("The unchanged monthly baseline must match the original shared queue");
  }
  const replays = deposits.map(({ index, date, bucket }) => {
    const anchor = index - first, day = plan[anchor], ready = base.beforeDeposit[anchor];
    const compare = (held) => {
      const replay = execute(anchor, held);
      const matched = base.deployed === principal && replay.deployed === principal;
      const changedFillDays = base.fills.filter((v, i) => v !== replay.fills[i]).length;
      const firstFillReducedCents = permitted(ready + budgetCents, day) - permitted(ready + budgetCents - held, day);
      // If today's fill is unchanged, both queues have exactly the same cash when the hold expires.
      if (firstFillReducedCents !== base.fills[anchor] - replay.fills[anchor] ||
          (firstFillReducedCents > 0) !== (changedFillDays > 0)) throw new Error("The one-day capacity check must reproduce the whole queue");
      return { firstFillReducedCents, changedFillDays, matched,
        shiftedPrincipalCents: matched ? sum(base.fills.map((v, i) => Math.max(0, v - replay.fills[i]))) : null,
        addedCashDaysPerLot: matched ? (replay.cashDays - base.cashDays) / budgetCents : null,
        edgeVsEarliestPercent: matched ? (replay.units / base.units - 1) * 100 : null };
    };
    const halfWait = compare(half), missedCutoff = compare(budgetCents);
    if (halfWait.firstFillReducedCents > missedCutoff.firstFillReducedCents) throw new Error("Holding more cannot increase the first fill");
    const verify = (held, premiumBps) => {
      const copy = execute(anchor, held);
      if (copy.deployed !== principal) return null;
      const movedUnits = sum(copy.fills.map((cents, i) => Math.max(0, cents - base.fills[i]) / fee / plan[i].nav));
      return 100 * (copy.units - base.units - movedUnits * premiumBps / (10000 + premiumBps)) / base.units;
    };
    const envelope = holdEnvelope && base.deployed === principal ? oneDayHoldEnvelope({
      plan, anchor, lot: budgetCents, fee, carry: ready, baseFills: base.fills, baseUnits: base.units, verify
    }) : null;
    return { date, priorDrop: bucket === "drop", halfWait, missedCutoff, ...(holdEnvelope ? { holdEnvelope: envelope } : {}) };
  });
  const count = (predicate) => replays.filter(predicate).length;
  return { status: "replayed", principalCents: principal, mark: plan.at(-1).date, fundingDates: deposits.length,
    counts: { bothChange: count(({ halfWait, missedCutoff }) => halfWait.changedFillDays && missedCutoff.changedFillDays),
      missedCutoffOnly: count(({ halfWait, missedCutoff }) => !halfWait.changedFillDays && missedCutoff.changedFillDays),
      neitherChanges: count(({ halfWait, missedCutoff }) => !halfWait.changedFillDays && !missedCutoff.changedFillDays) }, replays };
}

function buildSingleCutoffActionability({ rows, budgetCents, protocol, minimumTrailingSessions, holdEnvelope = false }) {
  if (!Number.isInteger(minimumTrailingSessions) || minimumTrailingSessions < 1) throw new Error("Use a fixed settlement tail");
  return { scope: "one_original_cutoff_miss_or_half_wait_full_shared_queue_not_a_return_signal",
    paydays: Array.from({ length: 28 }, (_, i) => {
      const payday = i + 1, deposits = [];
      let cursor = 0;
      for (const { date } of rows.filter(({ deposit }) => deposit)) {
        const nominal = date.slice(0, 7) + "-" + String(payday).padStart(2, "0");
        while (rows[cursor]?.date < nominal) cursor++;
        if (!rows[cursor + minimumTrailingSessions]) break;
        deposits.push(rows[cursor]);
      }
      return { payday, ...replaySingleCutoff({ rows, deposits, budgetCents, protocol, holdEnvelope }) };
    }) };
}

module.exports = { replaySingleCutoff, buildSingleCutoffActionability };
