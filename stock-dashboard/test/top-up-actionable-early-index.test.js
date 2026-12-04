const test = require("node:test");
const assert = require("node:assert/strict");
const { auditDay28ActionableEarlyIndex } = require("../lib/top-up-day28-aligned-fit");

test("the older one-day gate uses the same four chronological blocks and does not wait on flat prices", () => {
  const market = [];
  for (const day = new Date("1986-01-01"); day < new Date("2012-01-01"); day.setUTCDate(day.getUTCDate() + 1)) {
    if (day.getUTCDay() % 6 !== 0) market.push({ date: day.toISOString().slice(0, 10), adjustedClose: 100 });
  }
  const protocol = { ordinaryCents: 16000, reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 };
  const withGate = auditDay28ActionableEarlyIndex({ market, protocol, includeOneDayGate: true });
  const keys = ["frozen_oneZero", "frozen_oneTen", "updated_oneZero", "updated_oneTen"];
  assert.deepEqual(withGate.blocks.map(({ test }) => test.from), ["1992-01-01", "1997-01-01", "2002-01-01", "2007-01-01"]);
  for (const { train, test: holdout, outcomes, trainingLots } of withGate.blocks) {
    assert.ok(train.through < holdout.from);
    assert.equal(trainingLots, 58);
    assert.equal(outcomes.months.length, 58);
    for (const key of keys) {
      for (const offset of [0, 1]) {
        assert.deepEqual(outcomes.byMissedCutoff[offset][key].waits, []);
        assert.equal(outcomes.byMissedCutoff[offset][key].byLot[80000].netAt10BpsPercent, 0);
        delete outcomes.byMissedCutoff[offset][key];
      }
      const cutoff = outcomes.allCutoffPatterns[key][80000];
      assert.equal(cutoff.patternsCovered, (2n ** 58n).toString());
      assert.equal(cutoff.jointFriction.byPremiumBps[10].cancelUpToOne.edgePercent, 0);
    }
    delete outcomes.allCutoffPatterns;
  }
  assert.deepEqual(withGate, auditDay28ActionableEarlyIndex({ market, protocol }));
});
