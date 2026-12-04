const { isDate } = require("./drawdown-vxn-study");

function reviewCalendarFlags(rows, signals) {
  if (rows.some(({ date }, i) => !isDate(date) || i && date <= rows[i - 1].date) ||
      signals.some(({ date }, i) => !isDate(date) || i && date < signals[i - 1].date)) {
    throw new Error("Calendar merge classification needs ordered closes and dealing days");
  }
  const result = new Map();
  let cursor = 0;
  for (const [i, { date }] of rows.entries()) {
    const start = cursor;
    while (signals[cursor]?.date < date) cursor++;
    if (!i || start === cursor) continue;
    const known = signals.slice(start, cursor);
    const selected = known.reduce((best, item) => item.level >= best.level ? item : best);
    const lower = known.find(({ episode, level, date: signalDate }) =>
      episode === selected.episode && level === 15 && signalDate < selected.date);
    const sameClose = selected.level === 20 && selected.combined === true;
    result.set(date, { episode: selected.episode, stage: selected.level, trigger: selected.date,
      kind: sameClose ? "same_market_close" : selected.level === 20 && lower ? "calendar_merge" : null,
      lowerTrigger: lower?.date ?? null });
  }
  return result;
}

function calendarMergeVeto(row, weights, flags) {
  const reviewClasses = row.entries.map((date, i) => {
    const rule = flags.get(date);
    if (!rule || rule.episode !== row.episode || rule.stage !== row.stages[i]) {
      throw new Error("Calendar classification does not match the funded review");
    }
    return { date, ...rule };
  });
  return { reviewClasses, weights: [15, 20].map((stage, i) =>
    reviewClasses.some((row) => row.stage === stage && row.kind === "calendar_merge") ? { earliest: 1 } : weights[i]) };
}

module.exports = { reviewCalendarFlags, calendarMergeVeto };
