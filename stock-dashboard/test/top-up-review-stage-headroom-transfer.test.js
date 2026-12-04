const test = require("node:test");
const assert = require("node:assert/strict");
const { commonHeadroomTransfer, HEADROOM_TRANSFER_MENU } = require("../lib/top-up-review-stage-headroom-transfer");

const id = "all:rise1:50:strict";
function round(episode, edges, amounts = [2, 4], unsettledCents = 0) {
  return { episode, reviewIdentity: "15:synthetic", status: "matched", entries: ["2000-01-04"], mark: "2000-02-07",
    fillSignalPaths: edges.map((edgePercent) => Object.fromEntries(HEADROOM_TRANSFER_MENU.map(({ id: key }) =>
      [key, { edgePercent: key === id ? edgePercent : 0, amounts, overdueDays: 0,
        unsettledCents: key === id ? unsettledCents : 0 }]))) };
}

test("compare weakest fund NAVs on the same trades and remove the same strongest episode jointly", () => {
  const index = [round("a", [1, 4]), round("b", [-1, 1])];
  const left = [round("a", [3, 2]), round("b", [-1, 2])];
  const right = [round("a", [2, 3]), round("b", [-2, 2])];
  const report = commonHeadroomTransfer(index, { left, right }).policies[id];
  assert.equal(report.matchedRounds, 2);
  assert.equal(report.weakestAcrossFunds.meanPercent, 0);
  assert.equal(report.weakestAcrossFunds.meanWithBestRevertedPercent, -1);
  assert.equal(report.valuations.left.weakestSamePathVsIndex.meanPercent, -1);
});

test("reject any NAV-only replay that moves an order or changes a review set", () => {
  const index = [round("a", [1, 4])];
  assert.throws(() => commonHeadroomTransfer(index, { fund: [round("a", [1, 4], [3, 3])] }), /dated purchase/);
  assert.throws(() => commonHeadroomTransfer(index, { fund: [round("b", [1, 4])] }), /review sets/);
});

test("do not report a return for a hold that could not invest the same principal", () => {
  const index = [round("a", [null, null], [2, 3], 1)];
  const report = commonHeadroomTransfer(index, { fund: index }).policies[id];
  assert.equal(report.unsettledRounds, 1);
  assert.equal(report.matchedRounds, 0);
  assert.equal(report.valuations.fund.weakest, null);
});
