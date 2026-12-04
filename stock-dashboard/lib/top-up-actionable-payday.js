const { fundingSchedule } = require("./top-up-local-reset-review");
const { WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");

const PAYDAYS = Object.freeze(Array.from({ length: 28 }, (_, i) => String(i + 1).padStart(2, "0")));
const monthOf = ({ nominal }) => nominal.slice(0, 7);

function actionablePaydaySchedule(rows, from, through, { payday = "28", matchAllPaydays = false, accessOffset = 0 } = {}) {
  if (!PAYDAYS.includes(payday) || ![0, 1].includes(accessOffset)) throw new Error("Use a fixed nominal payday and a supported access offset");
  const settled = (day) => fundingSchedule(rows, from, through, day)
    .filter(({ index }) => rows[index + accessOffset + WAIT + SETTLEMENT]?.date <= through);
  const chosen = settled(payday);
  if (!matchAllPaydays) return chosen;
  // If both ends of the payday range can settle, all intermediate nominal dates can too.
  const first = new Set(settled("01").map(monthOf));
  const last = new Set(settled("28").map(monthOf));
  return chosen.filter((lot) => first.has(monthOf(lot)) && last.has(monthOf(lot)));
}

function actionablePaydayPanel(rows, from, through, offsets) {
  if (![1, 2].includes(offsets?.length) || offsets[0] !== 0 || (offsets.length === 2 && offsets[1] !== 1)) {
    throw new Error("Pool on-time labels alone or balance them with first-cutoff-missed labels");
  }
  const anchor = actionablePaydaySchedule(rows, from, through, { matchAllPaydays: true });
  const months = anchor.map(monthOf);
  const entries = PAYDAYS.flatMap((payday) => {
    const phase = actionablePaydaySchedule(rows, from, through, { payday, matchAllPaydays: true });
    if (phase.length !== months.length || phase.some((row, i) => monthOf(row) !== months[i])) {
      throw new Error("Pool exactly the same original nominal months at each payday");
    }
    return phase.flatMap(({ index, nominal }) => offsets.map((offset) => {
      if (!(rows[index + offset + WAIT + SETTLEMENT]?.date <= through)) {
        throw new Error("A pooled label would extend past the common training cutoff");
      }
      return { index: index + offset, weightYear: nominal.slice(0, 4) };
    }));
  });
  return { months, entries };
}

module.exports = { PAYDAYS, actionablePaydaySchedule, actionablePaydayPanel };
