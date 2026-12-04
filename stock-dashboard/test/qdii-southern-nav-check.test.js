const assert = require("node:assert/strict");
const test = require("node:test");
const { ANCHOR, SOURCE, extractSouthernNav, checkSouthernNav, fetchSouthernNav } = require("../lib/qdii-southern-nav-check");

const day = "2026-12-02";
const protocol = { shareCode: "021000", start: "2026-12-01" };
const asOf = "2026-12-03T03:00:00.000Z";
const snap = (rows = [[20261125, ANCHOR.unitNav, ANCHOR.cumulativeNav], ["20261202", 2.31, 2.31]]) => ({
  code: "ETS-5BP00000", data: { startDate: Number(rows[0][0]), endDate: Number(rows.at(-1)[0]),
    dtlist: rows.map(([d]) => String(d)), navList: rows.map((r) => r[1]), navLJList: rows.map((r) => r[2]) }
});
const receipt = (kind, date, values) => ({ entry: { kind, date, shareCode: "021000", ...values } });
const check = (opts = {}) => checkSouthernNav({ snapshot: snap(), receipts: [receipt("open", day)], asOf,
  targetDate: day, protocol, ...opts });

test("numeric source bounds and string dates reconcile against the exact share anchor", () => {
  assert.equal(check().status, "draft_only");
  assert.ok(Math.abs(check().candidateNavEntry.reinvestedNav - 2.31) < 1e-10);
  assert.equal(check().writesReceipt, false);
  assert.throws(() => check({ snapshot: snap([[20261125, 2.1, 2.1], [20261202, 2.31, 2.31]]) }), /does not match/);
  const wrong = snap();
  wrong.data.navLJList.pop();
  assert.throws(() => extractSouthernNav(wrong), /Invalid Southern/);
});

test("published NAV never establishes open status or repairs a missing earlier mark", () => {
  assert.equal(check({ receipts: [receipt("closed", day)] }).status, "closed_not_a_dealing_day");
  const missingOpen = check({ receipts: [] });
  assert.equal(missingOpen.status, "missing_open_receipt");
  assert.equal(missingOpen.candidateNavEntry, null);
  const gap = check({ receipts: [receipt("open", "2026-12-01"), receipt("open", day)] });
  assert.equal(gap.status, "missing_prior_dealing_nav");
  assert.equal(gap.missingPriorDealingNav, "2026-12-01");
  assert.equal(check({ targetDate: "2026-12-01" }).status, "target_nav_unpublished");
  assert.throws(() => check({ asOf: "2026-12-02T03:00:00.000Z" }), /completed Shanghai/);
});

test("reinvestment needs declared cash and cannot silently overwrite a preserved valuation", () => {
  const unchanged = snap([[20261125, ANCHOR.unitNav, ANCHOR.unitNav], [20261202, 2.4, 2.4005]]);
  assert.throws(() => check({ snapshot: unchanged }), /matching declared distribution/);
  const result = check({ snapshot: unchanged, distributions: [{ date: day, cashPerUnit: 0.0005 }] });
  assert.ok(Math.abs(result.reinvestedNav - 2.4005) < 1e-10);
  const established = [receipt("open", day), receipt("nav", day, { reinvestedNav: result.reinvestedNav })];
  assert.throws(() => check({ receipts: established }), /preserved Southern NAV/);
  assert.equal(check({ snapshot: unchanged, distributions: [{ date: day, cashPerUnit: 0.0005 }],
    receipts: established }).status, "already_recorded");
});

test("the bounded public fetch sends only the fixed share and dates without credentials", async () => {
  const raw = JSON.stringify(snap());
  const bytes = await fetchSouthernNav(day, asOf, async (url, options) => {
    assert.equal(url, SOURCE);
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "error");
    assert.deepEqual(Object.fromEntries(options.body), { fundCode: "021000", startDate: "20261125", endDate: "20261202" });
    return new Response(raw);
  });
  assert.equal(bytes.toString(), raw);
  await assert.rejects(() => fetchSouthernNav("2026-12-01", asOf, async () => new Response(raw)), /requested range/);
});
