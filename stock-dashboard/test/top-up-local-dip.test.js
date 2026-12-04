const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpLocalDip, priorCloses, localDipPlan, seasonalRotations,
  summarizeCalendarPhases, omitFiveYearBlocks, attributeUncappedTail } = require("../lib/top-up-local-dip");

function fixture(limit) {
  const market = [];
  for (let time = Date.UTC(2028, 0, 1); time < Date.UTC(2042, 0, 1); time += 86400000) {
    const date = new Date(time);
    if (![0, 6].includes(date.getUTCDay())) market.push({ date: date.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  return { market, nav: market.map(({ date }, i) => ({ date, nav: 1.1 + i / 5000 })),
    fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date,
    ...(limit === undefined ? {} : { dealing: { calendarMode: "jointNavProxy", capMode: "constant", limitCents: limit } }) };
}

test("only strictly prior closes are observable and a stale dip does not survive a rebound", () => {
  const market = ["2030-01-02", "2030-01-03", "2030-01-04", "2030-01-07"].map((date, index) =>
    ({ date, adjustedClose: [100, 90, 105, 80][index] }));
  assert.deepEqual(priorCloses([{ date: "2030-01-03" }, { date: "2030-01-07" }, { date: "2030-01-08" }], market),
    [100, 105, 80]);
});

test("anchor is the funded day's prior close, not a moving high, and the deadline releases regardless", () => {
  const days = Array.from({ length: 25 }, (_, i) => ({ deposit: i === 0 }));
  assert.deepEqual(localDipPlan(days, [100, 107, 97.01, 97, ...Array(21).fill(92)]), [3]);
  assert.deepEqual(localDipPlan(days, Array(25).fill(100)), [22]);
  assert.throws(() => localDipPlan(days.slice(0, 22), Array(22).fill(100)), /full dealing window/);
});

test("time matching preserves the waiting time for each calendar month without repeating the original schedule", () => {
  const lags = Array.from({ length: 36 }, (_, i) => i % 22 + 1);
  const controls = seasonalRotations(lags);
  assert.equal(controls.length, 2);
  for (const rotated of controls) {
    assert.notDeepEqual(rotated, lags);
    for (let i = 0; i < 12; i++) {
      const waits = (rows) => [rows[i], rows[i + 12], rows[i + 24]].sort((a, b) => a - b);
      assert.deepEqual(waits(rotated), waits(lags));
    }
  }
});

test("when no dip is visible the candidate equals fixed wait, including all settled principal", () => {
  for (const cap of [undefined, 0]) for (const horizon of buildTopUpLocalDip(fixture(cap)).horizons) {
    const { disjoint } = horizon;
    assert.ok(disjoint.windows > 0);
    assert.equal(disjoint.meanEarlyReleasePercent, 0);
    assert.equal(disjoint.meanReleaseLag, 22);
    assert.equal(disjoint.meanLocalVersusFixedWholeBps, 0);
    assert.equal(disjoint.meanCheaperNavAmongEarlyReleasesPercent, null);
    assert.equal(disjoint.meanLocalVersusRotatedWholeBps, cap === 0 ? null : 0);
    assert.equal(disjoint.policies.localDip.meanUninvestedPercent, cap === 0 ? 100 : 0);
    if (cap === 0) {
      assert.equal(disjoint.policies.localDip.meanWholeBps, 0);
      assert.equal(disjoint.uncappedTailAttribution, null);
    } else {
      assert.deepEqual(disjoint.uncappedTailAttribution.triggered, { meanVsArrivalBps: 0, meanVsFixedWaitBps: 0 });
      assert.equal(disjoint.uncappedTailAttribution.deadline.meanVsFixedWaitBps, 0);
      assert.equal(disjoint.uncappedTailAttribution.deadline.meanVsArrivalBps, disjoint.policies.localDip.meanExtraBps);
    }
  }
});

test("profitable early triggers do not outweigh a more expensive deadline by definition", () => {
  const deals = Array(63).fill(100);
  deals[2] = 90;
  deals[22] = 95;
  deals[62] = 140;
  const { triggered, deadline } = attributeUncappedTail({ deals, deposits: [0, 40], lags: [2, 22], lot: 100 });
  assert.equal(triggered.lots, 1);
  assert.equal(triggered.cheaperThanArrival, 1);
  assert.ok(triggered.vsArrivalBps > 0);
  assert.ok(triggered.vsFixedWaitBps > 0);
  assert.equal(deadline.lots, 1);
  assert.equal(deadline.cheaperThanArrival, 0);
  assert.equal(deadline.vsFixedWaitBps, 0);
  const total = 50 / 100 + 50 / 90 + 50 / 100 + 50 / 140;
  const expected = (total / 2 - 1) * 10000;
  assert.ok(expected < 0);
  assert.ok(Math.abs(triggered.vsArrivalBps + deadline.vsArrivalBps - expected) < 1e-9);
});

test("the uncapped replay reconciles both groups with settlement even with fees and odd-cent lots", () => {
  const input = fixture();
  for (const row of input.market) {
    if (Number(row.date.slice(5, 7)) % 2 && Number(row.date.slice(8)) === 10) row.adjustedClose = 93;
  }
  const { windows } = buildTopUpLocalDip({ ...input, budgetCents: 16004, purchaseFeeBps: 12 }).horizons[0];
  const { uncappedTailAttribution: { triggered, deadline }, policies } = windows[0];
  assert.ok(triggered.lots > 0 && deadline.lots > 0);
  assert.equal(triggered.lots + deadline.lots, 60);
  assert.equal(policies.localDip.uninvestedPercent, 0);
  assert.ok(Math.abs(triggered.vsArrivalBps + deadline.vsArrivalBps - policies.localDip.deltaExtraBps) < 1e-7);
  assert.ok(Math.abs(triggered.vsFixedWaitBps -
    (policies.localDip.deltaExtraBps - policies.fixedWait.deltaExtraBps)) < 1e-7);
});

test("parametric changes and unknown quotas are not silently scored", () => {
  const input = fixture();
  assert.throws(() => buildTopUpLocalDip({ ...input, waitSessions: 63 }), /fixes 50% reserve/);
  assert.throws(() => buildTopUpLocalDip({ ...input, reservePercent: 25 }), /fixes 50% reserve/);
  const result = buildTopUpLocalDip({ ...input,
    dealing: { calendarMode: "jointNavProxy", capMode: "periods", limitPeriods: [] } });
  assert.equal(result.horizons[0].rolling.windows, 0);
  assert.ok(result.horizons[0].skipped.length > 0);
});

test("every calendar anchor is checked with identical complete start years; later partial years are not pooled", () => {
  const mk = (year, month) => {
    const from = `${year}-${String(month).padStart(2, "0")}-01`;
    const sample = { deltaWholeBps: 0, deltaExtraBps: 0, uninvestedPercent: 0 };
    return { from, mark: `${year + 5}-${String(month).padStart(2, "0")}-10`, earlyReleasePercent: 0,
      meanReleaseLag: 22, policies: { fixedWait: sample, oldPeakReview: sample, localDip: sample } };
  };
  const rows = [2030, 2031, 2036].flatMap((y) => Array.from({ length: 12 }, (_, i) => mk(y, i + 1)));
  const phases = summarizeCalendarPhases([...rows, mk(2040, 1)]);
  assert.deepEqual(phases.commonFromYears, [2030, 2031, 2036]);
  assert.equal(phases.excludedPartialYears, 1);
  assert.equal(phases.matchedRolling.windows, 36);
  assert.equal(phases.rangeByAnchorMonth.rolling.localDip.anchorMonthsAboveArrival, 0);
  for (const { rolling, disjoint } of Object.values(phases.byStartMonth)) {
    assert.equal(rolling.windows, 3);
    assert.equal(disjoint.windows, 2);
  }
});

test("all-month mode preserves the original January results and shifts end dates by the same phase", () => {
  const input = fixture();
  const original = buildTopUpLocalDip(input);
  const expanded = buildTopUpLocalDip({ ...input, allCalendarMonths: true });
  assert.throws(() => buildTopUpLocalDip({ ...input, allCalendarMonths: "true" }), /must be boolean/);
  for (const [i, horizon] of expanded.horizons.entries()) {
    assert.deepEqual(horizon.windows.filter((row) => row.from.endsWith("-01-01")), original.horizons[i].windows);
    assert.ok(horizon.calendarPhases.commonFromYears.length > 0);
    assert.ok(horizon.windows.some((row) => row.from.endsWith("-12-01") && row.until.endsWith("-12-01")));
    assert.equal(horizon.calendarPhases.matchedRolling.windows, horizon.calendarPhases.commonFromYears.length * 12);
    assert.equal(horizon.calendarPhases.fiveYearOmissions.blockYears, 5);
  }
});

test("leaving out a block drops terminal settlement on its first day but keeps the exclusive end", () => {
  const row = (from, mark, deltaWholeBps) => {
    const value = { deltaWholeBps };
    return { from, mark, policies: { localDip: value, oldPeakReview: value, fixedWait: value } };
  };
  const windows = [row("2025-01-01", "2029-12-31", -2), row("2026-01-01", "2030-01-01", 3),
    row("2034-01-01", "2039-03-01", 4), row("2035-01-01", "2040-03-01", -1)];
  const result = omitFiveYearBlocks(windows, 2030, "2036-12-31");
  const [omission] = result.blocks;
  assert.equal(result.blocks.length, 1);
  assert.equal(omission.omittedUntil, "2035-01-01");
  assert.equal(omission.omittedWindows, 2);
  assert.equal(omission.rolling.windows, 2);
  assert.equal(omission.rolling.meanWholeBps.localDip, -1.5);
  assert.equal(omission.disjoint.windows, 2);
});

test("an omission with no retained windows is unscored rather than a tie or a win", () => {
  const outcome = omitFiveYearBlocks([{ from: "2030-02-01", mark: "2035-03-01" }], 2030, "2036-12-31");
  assert.equal(outcome.blocks[0].disjoint.windows, 0);
  assert.equal(outcome.blocks[0].disjoint.meanWholeBps.localDip, null);
  assert.equal(outcome.ranges.rolling.localDip.scoredBlocks, 0);
  assert.equal(outcome.ranges.rolling.localDip.blocksAboveArrival, 0);
});
