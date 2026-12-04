const test = require("node:test");
const assert = require("node:assert/strict");
const { buildRecheckLabels, shortenActionableWait } = require("../lib/top-up-actionable-hold-recheck");
const { priceSparseFriction } = require("../lib/top-up-day28-sparse-consensus");

const protocol = { reservePercent: 50, waitSessions: 22, purchaseFeeBps: 0 }, lot = 80000;
const nav = Array.from({ length: 14 }, (_, i) => ({ date: `2024-01-${String(1 + i).padStart(2, "0")}`,
  headroom: 20000, minOrderCents: 100, nav: 1 + i / 20 }));

test("recheck labels compare the original expiry and release now on the same fee and receipt basis", () => {
  const labels = buildRecheckLabels({ navs: [nav], receipts: [{ index: 0, nominal: "2024-01-01" }],
    protocol, lot, markDelay: 12, featureAt: ({ date }) => [Number(date.slice(-2))] });
  assert.deepEqual([...labels.keys()], ["3:1", "3:2", "5:1", "5:2", "5:3", "5:4"]);
  for (const [offset, row] of labels.get("5:2").entries()) {
    assert.deepEqual(row.frozen, [3 + offset]);
    assert.deepEqual(row.updated, [5 + offset]);
    const plan = nav.slice(offset, offset + 13).map((day, i) => ({ ...day, i, deposit: i === 0 }));
    const edge = (lag) => priceSparseFriction(plan, lot, protocol, [lag], false).netAt10BpsPercent;
    assert.deepEqual(row.y, [0, edge(7) - edge(4)]);
  }
});

test("a recheck can only shorten a pending wait and stops reading features when it releases", () => {
  const dates = [];
  const featureAt = ({ date }) => { dates.push(date); return [date]; };
  const args = { days: nav, lot, protocol, mode: "updated", featureAt,
    continueEdge: (horizon, elapsed) => { assert.equal(horizon, 5); return elapsed === 1 ? 0.1 : 0; } };
  assert.equal(shortenActionableWait({ ...args, original: 7 }), 4);
  assert.deepEqual(dates, ["2024-01-04", "2024-01-05"]);
  dates.length = 0;
  assert.equal(shortenActionableWait({ ...args, original: 0 }), 0);
  assert.equal(shortenActionableWait({ ...args, original: 3 }), 3);
  assert.deepEqual(dates, []);
  assert.equal(shortenActionableWait({ ...args, original: 7, mode: "frozen" }), 4);
  assert.deepEqual(dates, ["2024-01-03", "2024-01-03"]);
});
