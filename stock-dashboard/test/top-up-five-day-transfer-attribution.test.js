const assert = require("node:assert/strict");
const test = require("node:test");
const { auditFiveDayTransferMatrix, fixedExtraHeadroom } = require("../lib/top-up-five-day-transfer-attribution");
const { replaySouthernSharedQueue } = require("../lib/qdii-southern-shared-queue");

test("hold dates and ordinary contributions fixed while isolating extra quota and NAV", () => {
  const rows = [1, 2, 1.5].map((nav, index) => ({ date: `2030-01-0${index + 2}`, index, nav, grossCents: 40000,
    headroom: index ? 40000 : 24000, minOrderCents: 100 }));
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
  const deposits = [rows[0]], lags = { earliest: [0], withVxn: [0], withRelative: [1] }, budgetCents = 20000;
  const alternateNav = new Map(rows.map(({ date }, i) => [date, [2, 1, 1.5][i]]));
  const { policies } = replaySouthernSharedQueue({ rows, deposits, budgetCents, protocol, policies: Object.keys(lags),
    resolveLag: (key, i) => lags[key][i] });
  assert.deepEqual(fixedExtraHeadroom(rows).map(({ headroom }) => headroom), [4000, 20000, 20000]);
  const input = { rows, deposits, lags, budgetCents, protocol, alternateNav, comparisons: policies };
  const r = auditFiveDayTransferMatrix(input);
  assert.deepEqual(r.versusEarliest.edgePercent, { announcedSouthern: -25, announcedCathay: 50, fixedSouthern: 0, fixedCathay: 0 });
  assert.deepEqual(r.versusVxn, r.versusEarliest);
  assert.equal(r.quotaChangedFillDays.withRelative, 2);
  const { baselineLogBps, quotaDeltaLogBps, navDeltaLogBps, interactionLogBps } = r.versusEarliest;
  assert.ok(Math.abs(baselineLogBps + quotaDeltaLogBps + navDeltaLogBps + interactionLogBps - 10000 * Math.log(0.75)) < 1e-8);
  alternateNav.delete(rows[2].date);
  assert.deepEqual(auditFiveDayTransferMatrix(input), { status: "missing_paired_nav" });
  assert.throws(() => fixedExtraHeadroom([{ grossCents: 40000, headroom: 10000 }]), /preserving.*ordinary/);
});
