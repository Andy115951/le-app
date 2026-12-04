const assert = require("node:assert/strict");
const test = require("node:test");
const { certifyCommonMixture, studyFundedDepthMixTransfer } = require("../lib/qdii-funded-depth-mix");

const keys = ["earliest", "first", "second"];
const certify = (scenarios) => certifyCommonMixture(keys, scenarios, (row, rule) => row[rule]);

test("Common scenario separation keeps shared dates rather than averaging each policy's worst independently", () => {
  const result = certify([[0, 3, -1], [0, -1, 3]]);
  assert.deepEqual(result.weights, { first: 0.5, second: 0.5 });
  assert.equal(result.achievedPercent, 1);
  assert.equal(result.certifiedUpperPercent, 1);
  assert.equal(result.constraintsCheckedBySolver, 2);
});

test("A common adverse scenario can certify no improvement for the full mixture", () => {
  const result = certify([[0, 4, 2], [0, -1, 0], [0, 0, 3]]);
  assert.deepEqual(result.weights, { earliest: 1 });
  assert.deepEqual(result.certificate, [{ index: 1, weight: 1 }]);
  assert.equal(result.certifiedUpperPercent, 0);
});

test("A zero-edge certificate may require more than one shared scenario", () => {
  const result = certify([[0, 1, -2], [0, -2, 1]]);
  assert.deepEqual(result.weights, { earliest: 1 });
  assert.ok(result.certifiedUpperPercent < 1e-10);
  assert.equal(result.certificate.length, 2);
  for (const j of [1, 2]) {
    const edges = j === 1 ? [1, -2] : [-2, 1];
    assert.ok(result.certificate.reduce((sum, { index, weight }) => sum + edges[index] * weight, 0) <= 1e-10);
  }
});

function transferBook(year, timelyGain, lateGain = timelyGain) {
  const episode = year + "-01-03", nominal = year + "-01-28";
  const timelyState = { drop2: true, depth20: true }, lateState = { ...timelyState };
  const mark = year + "-03-15";
  const fills = (gain) => [{ base: 100, gain: 0 }, { base: 100, gain }];
  return { lags: [0, 1], mark, menus: [{ nominal, firstOpening: nominal, labelReady: mark, episode, timelyState, lateState,
    timely: fills(timelyGain), late: fills(lateGain) }], replay: ({ choose, missed, omitted }) =>
    omitted === episode || !choose(missed ? lateState : timelyState) ? 0 : missed ? lateGain : timelyGain };
}

test("Chronological mix locks a winning old rule and reports its later loss without reselection", () => {
  const old = transferBook("2030", 2, 1), later = { index: transferBook("2031", -4, -7), proxy: transferBook("2031", -3, -6) };
  const report = studyFundedDepthMixTransfer(old, later, "2031-01-01");
  assert.equal(report.status, "historical_fixed_mixture_transfer_not_new_forward_evidence");
  assert.equal(report.authorizesChange, false);
  assert.equal(Object.hasOwn(report.locks.onTime.trained.weights, "earliest"), false);
  assert.equal(report.locks.onTime.frozenValidation.onTime.edgePercent, -4);
  assert.equal(report.locks.onTime.frozenValidation.atMostOneMiss.edgePercent, -7);
  assert.deepEqual(report.locks.atMostOneMissAndOneRoundRevert.trained.weights, { earliest: 1 });
});

test("Chronological mix rejects unsettled labels, unmatched funded lanes and a shared market round", () => {
  const early = transferBook("2030", 2), later = { index: transferBook("2031", 4), proxy: transferBook("2031", 3) };
  const split = "2031-01-01";
  later.proxy.menus[0].nominal = "2031-02-28";
  assert.equal(studyFundedDepthMixTransfer(early, later, split).status, "unmatched_validation_receipts");
  for (const lane of Object.values(later)) Object.assign(lane.menus[0], { nominal: "2031-01-28", episode: "2030-01-03" });
  assert.equal(studyFundedDepthMixTransfer(early, later, split).status, "shared_drawdown_rounds");
  early.menus[0].labelReady = split;
  assert.equal(studyFundedDepthMixTransfer(early, later, split).status, "training_and_validation_not_aligned");
});
