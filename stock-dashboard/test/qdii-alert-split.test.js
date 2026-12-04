const test = require("node:test");
const assert = require("node:assert/strict");
const { studyQdiiAlertSplit } = require("../lib/qdii-alert-split");

const flat = (n, value) => Array(n).fill(value);
function fixture({ closes, closed = [], cap = 300, floor = 10, lot = 800, normal = 60, fee = 0 }) {
  const market = closes.map((adjustedClose, i) => ({
    date: new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10), adjustedClose
  }));
  const nav = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose / 100 }));
  const rows = nav.flatMap((row, i) => i && !closed.includes(i) ? [{
    ...row, priorCloseDate: market[i - 1].date, grossCents: cap, minOrderCents: floor, deposit: i === 2
  }] : []);
  const protocol = { ordinaryCents: normal, reservePercent: 50, purchaseFeeBps: fee, waitSessions: 22 };
  return { market, nav, rows, protocol, from: market[0].date, lotSizes: [lot] };
}

test("use the latest already seen Nasdaq close on each fund dealing day, not the current close", () => {
  const input = fixture({ closes: [100, 89, 84, 79, 90, ...flat(30, 88)] });
  const [row] = studyQdiiAlertSplit(input).lots[800].events;
  assert.equal(row.firstFillEligible, input.market[2].date);
  assert.equal(row.outcomes.uncapped.policies.wait15.releaseDate, input.market[3].date);
  assert.equal(row.outcomes.uncapped.policies.wait20.releaseDate, input.market[4].date);
  assert.equal(row.outcomes.uncapped.policies.wait20.reason, "depth");
  assert.ok(Math.abs(row.outcomes.uncapped.policies.wait20.relativeEndValuePercent - 50 * (84 / 90 - 1)) < 1e-10);
});

test("both thresholds use the same earliest fill when they cross before the next fund opening", () => {
  const input = fixture({ closes: [100, 89, 83, 79, ...flat(32, 91)], closed: [2, 3] });
  const [row] = studyQdiiAlertSplit(input).lots[800].events;
  assert.equal(row.firstFillEligible, input.market[4].date);
  for (const { policies } of Object.values(row.outcomes)) {
    assert.equal(policies.wait15.releaseDate, row.firstFillEligible);
    assert.equal(policies.wait20.releaseDate, row.firstFillEligible);
    assert.equal(policies.wait15.fillDaysChanged, 0);
    assert.equal(policies.wait20.relativeEndValuePercent, 0);
  }
});

test("take regular DCA before filling extras and carry leftovers across fund dealing days", () => {
  const input = fixture({ closes: [100, 89, ...flat(34, 89)], cap: 300, normal: 60, fee: 12 });
  const [row] = studyQdiiAlertSplit(input).lots[800].events;
  const { announced, uncapped } = row.outcomes;
  assert.equal(announced.policies.earliest.investedCents, 800);
  assert.equal(announced.policies.earliest.lastFill, input.market[4].date);
  assert.equal(announced.policies.fixed22.lastFill, input.market[25].date);
  assert.equal(uncapped.policies.earliest.lastFill, input.market[2].date);
  assert.equal(announced.policies.wait20.reason, "deadline");
  assert.equal(announced.policies.fixed22.relativeEndValuePercent, 0);
});

test("model recovery separately and reject unmatched or unfinished paired outcomes", () => {
  const input = fixture({ closes: [100, 89, 101, ...flat(28, 101), 89, 88], cap: 20, normal: 40 });
  const results = studyQdiiAlertSplit(input);
  const analysis = results.lots[800];
  const [event] = analysis.events;
  assert.equal(event.outcomes.announced.policies.wait20.reason, "recovered");
  assert.equal(event.outcomes.announced.policies.wait20.releaseDate, input.market[3].date);
  assert.equal(event.outcomes.announced.matched, false);
  assert.equal(event.outcomes.announced.policies.wait20.relativeEndValuePercent, null);
  assert.equal(event.outcomes.uncapped.matched, true);
  assert.equal(analysis.uncapped.wait20.relativeEndValuePercent, null);
  assert.equal(analysis.pairedAcrossCapacity, 0);
  assert.equal(analysis.unmatchedAnnounced, 1);
  assert.deepEqual(results.pending, [{ alert: input.market[31].date, firstFillEligible: input.market[32].date }]);
});

test("fail closed on unverified capacity, same-day market inputs or inconsistent NAV marks", () => {
  const input = fixture({ closes: [100, 89, ...flat(30, 88)] });
  for (const changed of [{ grossCents: null }, { priorCloseDate: input.rows[0].date }, { nav: 500 }]) {
    const rows = [{ ...input.rows[0], ...changed }, ...input.rows.slice(1)];
    assert.throws(() => studyQdiiAlertSplit({ ...input, rows }), /checked prior close/);
  }
});
