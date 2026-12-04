const test = require("node:test");
const assert = require("node:assert/strict");
const { tailVisitDetails } = require("../lib/nq-southern-fill-forecast");
const { scoreVisitSensitivity, auditTailOperationCosts } = require("../lib/nq-tail-operation-cost");

const protocol = { budgetCents: 50, purchaseFeeBps: 0 };
const plan = [25, 25, 25].map((headroom, i) => ({
  date: `2030-01-0${i + 1}`, nav: i === 2 ? 5 : 10,
  minOrderCents: 1, headroom, deposit: i === 0
}));
const tail = (amount) => [{ date: plan[1].date, amount, lag: 1 }];

test("Moving part of a tail adds a trade date; moving all of it can just swap dates", () => {
  const partial = tailVisitDetails(plan, protocol, tail(10));
  assert.deepEqual(partial, { added: 1, removed: 0, netVisits: 1,
    addedDatePointsPerCent: 4, bothBooksPointsPerCent: 4 });
  const all = tailVisitDetails(plan, protocol, tail(25));
  assert.deepEqual(all, { added: 1, removed: 1, netVisits: 0,
    addedDatePointsPerCent: 4, bothBooksPointsPerCent: 2 });
  const score = scoreVisitSensitivity(25, all);
  assert.equal(score.addedDateBreakEvenCents, 6.25);
  assert.deepEqual(score.addedDateOnly[1], { costCents: 10, edgePercent: -15 });
  assert.deepEqual(score.bothBooksPerDate[1], { costCents: 10, edgePercent: 5 });
});

test("A missing replay and an unchanged funded replay are not counted as active", () => {
  const unchanged = scoreVisitSensitivity(0, tailVisitDetails(plan, protocol, []));
  const active = scoreVisitSensitivity(25, tailVisitDetails(plan, protocol, tail(10)));
  const lanes = [{}, { models: { model: unchanged } }, { models: { model: active } }];
  const output = auditTailOperationCosts({ price: lanes }, ["model"]).variants.price.model;
  assert.equal(output.settledLanes, 2);
  assert.equal(output.unscoredLanes, 1);
  assert.equal(output.activeLanes, 1);
  assert.equal(output.addedDateOnly[1].negative, 1);
});
