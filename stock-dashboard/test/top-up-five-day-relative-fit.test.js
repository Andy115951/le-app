const assert = require("node:assert/strict");
const test = require("node:test");
const { fitSettledYear, waitDecision, routedWaitDecision, labeledLots, remainingLabels } = require("../lib/top-up-five-day-relative-fit");

const features = { price: [0], withVxn: [0, 50], withRelative: [0, 50, 95], fixedRelative: 5 };

test("an annual fit cannot use a label first available on or after the fit boundary", () => {
  const label = (date, usableOn, edge = 0.02) => ({ date, usableOn, edge, features });
  const inputs = [
    label("2024-02-01", "2024-03-01", -100),
    label("2025-02-01", "2025-03-01"),
    label("2027-02-01", "2027-03-01"),
    label("2029-02-01", "2029-03-01"),
    label("2029-11-01", "2030-01-01", -100),
    label("2029-12-01", "2030-01-02", -100)
  ];
  const fit = fitSettledYear(inputs, 2030);
  assert.equal(fit.trainingLots, 3);
  assert.equal(fit.lastAvailable, "2029-03-01");
  assert.equal(waitDecision("withRelative", features, fit), 5);
  assert.equal(waitDecision("withRelative", null, fit), 0);
  assert.equal(waitDecision("price", null, fit), 0);
  assert.equal(fitSettledYear(inputs.slice(4), 2030), null);
});

test("a fully funded training label is held back for two dealing sessions after its common mark", () => {
  const rows = Array.from({ length: 8 }, (_, index) => ({
    date: `2030-01-0${index + 1}`, index, nav: index === 5 ? 0.5 : 1, headroom: 2000, minOrderCents: 100
  }));
  const months = [{ deposits: [rows[0]], markIndex: 5 }];
  const model = { reservePercent: 50, purchaseFeeBps: 0 };
  const inputs = new Map([[rows[0].date, features]]);
  const [sample] = labeledLots(rows, months, inputs, 1000, model);
  assert.equal(sample.usableOn, rows[7].date);
  assert.equal(sample.edge, 50);
  assert.deepEqual(labeledLots(rows.slice(0, 7), months, inputs, 1000, model), []);
});

test("the quota route changes model only at checked same-day full-lot headroom", () => {
  const book = (edge) => fitSettledYear([2027, 2028, 2029].map((y) =>
    ({ date: y + "-01-04", usableOn: y + "-02-08", features, edge })), 2030);
  const capped = book(0.05), uncapped = book(-0.05);
  assert.equal(routedWaitDecision("quotaAwareFit", features, capped, uncapped, 799, 800), 5);
  assert.equal(routedWaitDecision("quotaAwareFit", features, capped, uncapped, 800, 800), 0);
  assert.equal(routedWaitDecision("uncappedFit", features, capped, uncapped, 799, 800), 0);
  assert.equal(routedWaitDecision("withRelative", features, capped, uncapped, 800, 800), 5);
  assert.equal(routedWaitDecision("quotaAwareFit", null, capped, uncapped, 800, 800), 0);
});

test("the day-three continuation label uses day-three features and release, not the arrival price or model", () => {
  const rows = [1, 1, 1, 2, 0.5, 0.5, 1, 1].map((nav, index) =>
    ({ date: `2030-01-0${index + 1}`, index, nav, headroom: 2000, minOrderCents: 100 }));
  const months = [{ deposits: [rows[0]], markIndex: 5 }];
  const coverage = new Map(rows.map(({ date, index }) => [date, { price: [index] }]));
  const protocol = { reservePercent: 50, purchaseFeeBps: 0 };
  const byDay = remainingLabels(rows, months, coverage, 1000, protocol);
  assert.deepEqual(byDay.get(3), [{ date: rows[0].date, usableOn: rows[7].date, features: { price: [3] }, edge: 100 }]);
  assert.equal(byDay.get(4)[0].edge, 0);
  coverage.delete(rows[2].date);
  assert.ok([...remainingLabels(rows, months, coverage, 1000, protocol).values()].every((samples) => !samples.length));
});
