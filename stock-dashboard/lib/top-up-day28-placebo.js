const { fundingSchedule } = require("./top-up-local-reset-review");
const { firstPullbackLag, priorDrawdowns, WAIT, SETTLEMENT } = require("./top-up-pullback-ladder");
const { calibrateCashMix } = require("./top-up-cash-duration-control");

const TRIALS = 12000, EPS = 1e-9, DAY_MS = 86_400_000;
const sum = (values) => values.reduce((total, value) => total + value, 0);

function grouping(months, delayedOnly) {
  const years = new Map();
  for (const [i, month] of months.entries()) {
    if (delayedOnly && !month.lag) continue;
    const year = month.nominal.slice(0, 4);
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(i);
  }
  return [...years.values()];
}

function random(seed) {
  let value = seed;
  return () => {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    return (value >>> 0) / 4294967296;
  };
}

function analyze(months, navs, delaysOnly, trials) {
  const n = months.length;
  const groups = grouping(months, delaysOnly);
  const start = months.map(({ index }) => index);
  const lags = months.map(({ lag }) => lag);
  const table = navs.map((nav) => {
    const baseline = sum(start.map((i) => 1 / nav[i].nav));
    return start.map((i) => Array.from({ length: WAIT + 1 }, (_, lag) =>
      50 * (1 / nav[i + lag].nav - 1 / nav[i].nav) / baseline));
  });
  const durations = start.map((i) => Array.from({ length: WAIT + 1 }, (_, lag) =>
    (Date.parse(navs[0][i + lag].date) - Date.parse(navs[0][i].date)) / DAY_MS));
  const score = (data, waits) => sum(waits.map((lag, i) => data[i][lag]));
  const expectedByRow = (data) => {
    const values = lags.map((lag, i) => data[i][lag]);
    for (const group of groups) for (const i of group) {
      values[i] = sum(group.map((k) => data[i][lags[k]])) / group.length;
    }
    return values;
  };
  const actual = table.map((data) => score(data, lags));
  const expected = table.map((data) => sum(expectedByRow(data)));
  const fixedMix = groups.map((group) => ({
    group,
    mix: calibrateCashMix(sum(group.map((i) => durations[i][lags[i]])),
      Array.from({ length: WAIT + 1 }, (_, lag) => ({ lag, cashDays: sum(group.map((i) => durations[i][lag])) })))
  }));
  if (fixedMix.some(({ mix }) => !mix)) throw new Error("The calendar-duration control needs a feasible fixed mixture");
  const exactDurationControl = (data) => sum(fixedMix.map(({ group, mix }) =>
    sum(mix.map(({ lag, weight }) => weight * sum(group.map((i) => data[i][lag]))))));
  const actualDuration = score(durations, lags), exactDuration = exactDurationControl(durations);
  if (Math.abs(actualDuration - exactDuration) > EPS) throw new Error("The fixed control must match calendar duration");
  const samples = table.map(() => []);
  const rng = random(delaysOnly ? 0xad6836ba : 0xbb41d92c);
  let allAtLeastActual = 0;
  for (let trial = 0; trial < trials; trial++) {
    const shuffled = [...lags];
    for (const group of groups) {
      for (let i = group.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [shuffled[group[i]], shuffled[group[j]]] = [shuffled[group[j]], shuffled[group[i]]];
      }
    }
    const values = table.map((data) => score(data, shuffled));
    if (values.every((value, i) => value + EPS >= actual[i])) allAtLeastActual++;
    values.forEach((value, i) => samples[i].push(value));
  }
  return { trials, allAtLeastActual,
    movableLots: groups.filter((indices) => new Set(indices.map((i) => lags[i])).size > 1)
      .reduce((total, indices) => total + indices.length, 0),
    halfLotCalendarDaysPerContribution: { actual: actualDuration / (2 * n),
      expected: sum(expectedByRow(durations)) / (2 * n), fixedMix: exactDuration / (2 * n) },
    byFund: samples.map((values, i) => {
      const sorted = values.toSorted((a, b) => a - b);
      const fixed = exactDurationControl(table[i]);
      return { actualPercent: actual[i], expectedBlindPercent: expected[i],
        actualMinusBlindPoints: actual[i] - expected[i], fixedMixPercent: fixed, actualMinusFixedMixPoints: actual[i] - fixed,
        atLeastActual: values.filter((value) => value + EPS >= actual[i]).length,
        central90PercentRange: [0.05, 0.95].map((q) => sorted[Math.floor(q * (trials - 1))]) };
    }) };
}

function auditDay28Placebo({ market, navs, from, through, payday, thresholdBps, trials = TRIALS }) {
  const rows = navs[0];
  if (!rows?.length || navs.some((nav) => nav.length !== rows.length ||
      nav.some(({ date, nav }, i) => date !== rows[i].date || !Number.isFinite(nav) || nav <= 0)) ||
      !Number.isSafeInteger(trials) || trials < 1) throw new Error("Placebos require matched positive daily NAV and a fixed number of trials");
  const depths = priorDrawdowns(rows, market);
  const schedule = fundingSchedule(rows, from, through, String(payday)).map((row) => ({
    ...row, lag: firstPullbackLag(depths, row.index, thresholdBps / 100)
  }));
  if (!schedule.length) throw new Error("No fully mature fixed-payday contributions");
  return { fundingMonths: schedule.map(({ nominal }) => nominal.slice(0, 7)),
    mark: rows[schedule.at(-1).index + WAIT + SETTLEMENT].date,
    delayedLots: schedule.filter(({ lag }) => lag > 0).length,
    reassignAllWithinYear: analyze(schedule, navs, false, trials),
    sameDelayedMonthsWithinYear: analyze(schedule, navs, true, trials) };
}

module.exports = { auditDay28Placebo };
