const assert = require("node:assert/strict");
const test = require("node:test");
const { buildQdiiEntryFrictionStudy, shiftEligibleDates } = require("../lib/qdii-entry-friction-study");

function fixture(dailyLimit, direction = 1) {
  const market = [];
  for (let time = Date.UTC(2028, 0, 1); time < Date.UTC(2042, 0, 1); time += 86_400_000) {
    const d = new Date(time);
    if (![0, 6].includes(d.getUTCDay())) market.push({ date: d.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  return {
    market, nav: market.map(({ date }, i) => ({ date, nav: 2 + direction * i / 3000 })),
    fromYear: 2030, testYear: 2035, confirmationYear: 2039, through: market.at(-1).date,
    cutoffLocal: "15:00", arrivalLocal: "15:01", budgetCents: 16000,
    dealing: { calendarMode: "jointNavProxy", capMode: "constant", limitCents: dailyLimit }
  };
}

test("cutoff at the exact boundary is conservative and rescheduling skips all non-dealing dates", () => {
  const days = [
    { date: "2030-04-01", deposit: true, monthOpen: true, headroom: 0 },
    { date: "2030-04-08", deposit: false, monthOpen: false, headroom: 100 },
    { date: "2030-05-02", deposit: true, monthOpen: true, headroom: 100 },
    { date: "2030-05-03", deposit: false, monthOpen: false, headroom: 100 }
  ];
  const scenario = shiftEligibleDates(days, "15:00", "15:00", { "2030-05": "14:59" });
  assert.deepEqual(scenario.plan.filter((day) => day.deposit).map(({ date }) => date), ["2030-04-08", "2030-05-02"]);
  assert.equal(scenario.delayedDeposits, 1);
  assert.equal(scenario.calendarDaysDelayed, 7);
  assert.deepEqual(scenario.plan.map(({ monthOpen, headroom }) => [monthOpen, headroom]),
    days.map(({ monthOpen, headroom }) => [monthOpen, headroom]));
});

test("without a binding cap, missing cutoff hurts on rising NAV and helps on falling NAV", () => {
  for (const direction of [1, -1]) {
    const { horizons } = buildQdiiEntryFrictionStudy(fixture(20000, direction));
    for (const horizon of horizons) {
      const { contrastsBps, strategies } = horizon.rolling;
      assert.ok(horizon.rolling.windows > 0);
      assert.equal(contrastsBps.quotaWithConfiguredArrival.mean, 0);
      assert.equal(contrastsBps.quotaBeforeCutoff.mean, 0);
      assert.equal(Math.sign(contrastsBps.missedCutoffWithQuota.mean), -direction);
      assert.equal(contrastsBps.missedCutoffWithQuota.mean, contrastsBps.missedCutoffWithoutCap.mean);
      assert.equal(strategies.arrivalShared.meanPendingAtMarkPercent, 0);
    }
  }
});

test("binding shared quota cannot be bypassed by submitting before cutoff; delayed reviews are compared after friction", () => {
  const input = fixture(1000);
  input.dealing.closedDates = input.market.map(({ date }) => date).filter((date) => date.slice(5) >= "12-23");
  const report = buildQdiiEntryFrictionStudy(input);
  for (const horizon of report.horizons) {
    const { contrastsBps, strategies } = horizon.rolling;
    assert.equal(contrastsBps.missedCutoffWithQuota.mean, 0);
    assert.ok(contrastsBps.missedCutoffWithoutCap.mean < 0);
    assert.ok(contrastsBps.quotaBeforeCutoff.mean < 0);
    assert.ok(contrastsBps.waitingForReviewAfterFriction.mean < 0);
    assert.ok(strategies.arrivalShared.meanPendingAtFundingEndPercent > 0);
    assert.equal(strategies.arrivalShared.meanPendingAtMarkPercent, 0);
  }
});

test("flat NAV cannot create terminal outperformance just because principal stays in the queue", () => {
  const report = buildQdiiEntryFrictionStudy(fixture(0, 0));
  for (const horizon of report.horizons) {
    assert.ok(horizon.windows.every((row) => row.corePendingAtMarkCents > 0));
    assert.equal(horizon.rolling.strategies.arrivalShared.meanPendingAtMarkPercent, 100);
    assert.equal(horizon.rolling.strategies.arrivalShared.meanPortfolioDeltaBps, 0);
  }
});

test("missing quota is unknown, never substituted with unlimited or scored as a pause", () => {
  const input = fixture(1000);
  input.dealing = { calendarMode: "jointNavProxy", capMode: "periods", limitPeriods: [
    { from: "2030-01-01", through: "2030-12-31", limitCents: 1000 }
  ] };
  const [five] = buildQdiiEntryFrictionStudy(input).horizons;
  assert.equal(five.rolling.windows, 0);
  assert.ok(five.skipped.length > 0);
  assert.ok(five.skipped.every((row) => row.reason === "unknown_shared_quota"));
  assert.throws(() => buildQdiiEntryFrictionStudy({ ...input, monthOverrides: { "2030-13": "14:00" } }), /YYYY-MM/);
});
