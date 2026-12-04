const test = require("node:test");
const assert = require("node:assert/strict");
const { MENU } = require("../lib/top-up-review-stage-fit");
const { makeStageSplitMenu, chooseStageSplit } = require("../lib/top-up-review-stage-splits");

test("stage split menu preserves the baseline and every original half-wait configuration", () => {
  const menu = makeStageSplitMenu(MENU);
  assert.equal(menu.length, 1321);
  assert.equal(new Set(menu.map(({ id }) => id)).size, menu.length);
  assert.equal(menu[0].legacyId, MENU[0].id);
  for (const rule of MENU) {
    assert.equal(menu.filter(({ legacyId, reserve }) => legacyId === rule.id &&
      reserve[15] === (rule.shallow ? 50 : 0) && reserve[20] === (rule.deep ? 50 : 0)).length, 1);
  }
  assert.equal(menu.find(({ id }) => id === "fixed:1:2:25:100").reserve[20], 100);
});

test("a split cannot beat earliest on the maximin criterion by winning only one round or cohort", () => {
  const earliest = { id: "now" }, delayed = { id: "split" };
  const make = (xs) => xs.map((weakest) => ({ choices: {
    now: { timely: 0, weakest: 0 }, split: { timely: weakest + 2, weakest }
  } }));
  const candidate = [earliest, delayed], fit = make([8, -1, -1, -1]), poor = make([-1, -1]);
  assert.equal(chooseStageSplit(candidate, [fit], "weakestPercent").rule, delayed);
  assert.equal(chooseStageSplit(candidate, [fit, poor], "weakestPercent").rule, earliest);
  assert.equal(chooseStageSplit(candidate, [fit], "weakestLeaveOneRoundOutPercent").rule, earliest);
  assert.equal(chooseStageSplit(candidate, [poor], "timelyPercent", 4), null);
});
