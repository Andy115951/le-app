const assert = require("node:assert/strict");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const test = require("node:test");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const cathay = require("../research-protocols/qdii-forward-shadow-v1.json");
const { makeReceipt, buildSouthernShadow } = require("../lib/qdii-southern-shadow");
const { recordWithSources, readSourcePrefix } = require("../lib/qdii-forward-sources");

const first = "2026-12-01", second = "2026-12-02";
const morning = (date) => date + "T05:00:00.000Z";
const open = (date, limitCents, priorCloseDate, priorClose) => ({
  kind: "open", date, shareCode: "021000", cutoffLocal: "15:00", limitCents, minOrderCents: 1000, priorCloseDate, priorClose
});
const nav = (date) => ({ kind: "nav", date, shareCode: "021000", reinvestedNav: 1.3 });
const add = (receipts, entry, time) => makeReceipt({ protocol, receipts, entry, recordedAt: time });
const market = [{ date: "2026-11-30", adjustedClose: 100 }, { date: first, adjustedClose: 103 }];
const report = (receipts, asOf = morning("2026-12-03"), extra = {}) => buildSouthernShadow({
  protocol, receipts, asOf, market, marketCalendarThrough: "2027-12-31", ...extra
});

test("a public gross limit is reduced by the modeled ordinary subscription before the shared extra comparison", () => {
  const captured = add([], open(first, 20_000, "2026-11-30", 100), morning(first));
  const marked = add([captured], nav(first), morning(second));
  const result = report([captured, marked], morning(second));
  assert.equal(result.validationDealingDays, 1);
  assert.deepEqual(result.ordinaryDcaModel, { fundedMonths: 1, fundedCents: 16000, investedCents: 16000, queuedCents: 0 });
  const { outcomes } = result.horizons[0];
  assert.equal(outcomes.earliest.principalCents, 4000);
  assert.equal(outcomes.earliest.investedCents, 4000);
  assert.equal(outcomes.fixedSplit22.investedCents, 2000);
  assert.equal(result.horizons[0].review, "no_adoption");
});

test("ordinary cash keeps priority across dealing days without changing the funded extra amount", () => {
  const receipts = [];
  receipts.push(add(receipts, open(first, 5000, "2026-11-30", 100), morning(first)));
  receipts.push(add(receipts, nav(first), morning(second)));
  receipts.push(add(receipts, open(second, 12000, first, 103), morning(second)));
  receipts.push(add(receipts, nav(second), morning("2026-12-03")));
  const result = report(receipts);
  assert.equal(result.validationDealingDays, 2);
  assert.equal(result.ordinaryDcaModel.investedCents, 16000);
  for (const policy of Object.values(result.horizons[0].outcomes)) {
    assert.equal(policy.principalCents, 4000);
    assert.equal(policy.investedCents, 1000);
    assert.equal(policy.unspentCashCents, 3000);
  }
  assert.equal(report(receipts, morning("2026-12-03"), { missingMarketCloses: [first] }).validationDealingDays, 1);
  assert.throws(() => add([], open(first, 20000, "2026-11-30", 100), first + "T07:00:00.000Z"), /pre-cutoff/);
});

test("Southern artifacts use a separate protocol hash, share identity and source allowlist", (t) => {
  const root = mkdtempSync(join(tmpdir(), "southern-proof-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const artifact = join(root, "announcement");
  writeFileSync(artifact, "fixture public closure");
  const directory = join(root, "ledger");
  const asOf = "2026-11-30T05:00:00.000Z";
  const entry = { kind: "closed", date: "2026-12-25", shareCode: "021000" };
  const source = (url) => ({ items: [{ role: "dealing", url, file: artifact }] });
  assert.throws(() => recordWithSources({ directory, protocol, asOf, entry,
    manifest: source("https://www.gtfund.com/example") }), /official endpoint/);
  recordWithSources({ directory, protocol, asOf, entry, manifest: source("https://www.nffund.com/example") });
  assert.equal(readSourcePrefix({ directory, protocol, asOf }).archivedReceipts, 1);
  assert.throws(() => readSourcePrefix({ directory, protocol: cathay, asOf }), /share class/);
  assert.equal(report(readSourcePrefix({ directory, protocol, asOf }).receipts, asOf).status, "awaiting_start");
});
