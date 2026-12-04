const assert = require("node:assert/strict");
const test = require("node:test");
const { buildTopUpForward, digest, seriesHash } = require("../lib/top-up-forward");
const { buildTopUpLocalForward, visibleDipLags } = require("../lib/top-up-local-forward");

function weekdays(from, through, quote) {
  const counts = {};
  const rows = [];
  for (let t = Date.parse(from); t <= Date.parse(through); t += 86400000) {
    const date = new Date(t);
    if ([0, 6].includes(date.getUTCDay())) continue;
    const iso = date.toISOString().slice(0, 10), month = iso.slice(0, 7);
    counts[month] = (counts[month] ?? 0) + 1;
    rows.push({ date: iso, adjustedClose: quote(iso, counts[month], rows.length) });
  }
  return rows;
}

function fixture() {
  const market = weekdays("2023-01-01", "2025-12-12", () => 100);
  const feedProtocol = {
    version: 1, id: "synthetic-feed", frozenAt: "2025-12-15T16:00:00.000Z", start: "2026-01-01",
    anchor: { through: market.at(-1).date, sessions: market.length, marketSha256: seriesHash(market) },
    calendar: { verifiedThrough: "2026-12-31", closedDates: [] },
    settings: { budgetCents: 1000, reservePercent: 50, waitSessions: 63, minOrderCents: 1,
      purchaseFeeBps: 0, cashAnnualYieldPercent: 0 },
    horizons: [12, 36, 60, 120], gate: { primaryMonths: 60, minEndValueEdgePercent: 0.5 }
  };
  const protocol = {
    version: 2, id: "synthetic-local", frozenAt: "2025-12-15T17:00:00.000Z", start: feedProtocol.start,
    rule: { reservePercent: 50, discountPercent: 3, waitSessions: 22 },
    horizons: [12, 36, 60, 120], gate: { primaryMonths: 60, minEndValueEdgePercent: 0.5, mustAlsoBeatFixedWait: true },
    feedProtocolSha256: digest(JSON.stringify(feedProtocol))
  };
  const anchor = { market, capturedAt: "2025-12-15T18:00:00.000Z" };
  return { ...anchor, protocol, feedProtocol,
    feedJournal: buildTopUpForward({ ...anchor, protocol: feedProtocol }).journal };
}

function capture(options, through, quote) {
  const market = [...options.market, ...weekdays("2025-12-15", through, quote)];
  const capturedAt = `${through}T22:00:00.000Z`;
  const calendarExtension = through.startsWith("2026") ? undefined : { verifiedThrough: "2031-12-31", closedDates: [] };
  const verified = buildTopUpForward({ protocol: options.feedProtocol, journal: options.feedJournal,
    market, capturedAt, calendarExtension });
  return { ...options, market, capturedAt, calendarExtension, feedJournal: verified.journal };
}

test("the shadow run starts with no samples and does not modify the v1 journal", () => {
  const input = fixture();
  const original = JSON.stringify(input.feedJournal);
  const result = buildTopUpLocalForward(input);
  assert.equal(result.validationSessions, 0);
  assert.ok(result.shadowOnly);
  assert.ok(result.horizons.every((row) => row.status === "awaiting_start"));
  assert.equal(JSON.stringify(input.feedJournal), original);
});

test("v2 rejects uncaptured or revised closes, mutated rules, and mismatched feed pin", () => {
  const anchor = fixture();
  const next = capture(anchor, "2026-01-05", () => 100);
  assert.throws(() => buildTopUpLocalForward({ ...next, feedJournal: anchor.feedJournal }), /Run the v1 collector first/);
  const revised = { ...next, market: next.market.map((row) => row.date === "2026-01-02" ? { ...row, adjustedClose: 1 } : row) };
  assert.throws(() => buildTopUpLocalForward(revised), /Previously captured index closes/);
  assert.throws(() => buildTopUpLocalForward({ ...next, protocol: { ...next.protocol, rule: { ...next.protocol.rule, discountPercent: 2 } } }),
    /Invalid frozen/);
  assert.throws(() => buildTopUpLocalForward({ ...next, feedProtocol: { ...next.feedProtocol, id: "another" } }), /Invalid frozen/);
});

test("a current low cannot fill pending principal until the next observed close, and not at yesterday's quote", () => {
  const anchor = fixture();
  const quote = (date) => date === "2026-01-01" ? 95 : 100;
  const first = buildTopUpLocalForward(capture(anchor, "2026-01-01", quote)).horizons[0].policies;
  assert.equal(first.localDip3.investedCents, 500);
  assert.equal(first.localDip3.earlyReleases, 0);
  const next = buildTopUpLocalForward(capture(anchor, "2026-01-02", quote)).horizons[0].policies;
  assert.equal(next.localDip3.investedCents, 1000);
  assert.equal(next.localDip3.earlyReleases, 1);
  assert.ok(next.localDip3.endingValueCents < next.arrival.endingValueCents);
  assert.deepEqual(visibleDipLags([{ deposit: true }], [100], anchor.protocol.rule), [22]);
});

test("only a settled five-year lead against both controls may enter independent validation", () => {
  const input = fixture();
  const repeatedDip = (date, weekday) => date >= "2026-01-01" && (weekday === 2 || weekday === 3) ? 94 : 100;
  const result = buildTopUpLocalForward(capture(input, "2031-03-19", repeatedDip));
  const [one, three, five, ten] = result.horizons;
  assert.ok(result.primaryTestMature);
  assert.equal(one.policies.localDip3.review, "no_adoption");
  assert.equal(three.policies.localDip3.review, "no_adoption");
  assert.equal(five.policies.localDip3.review, "candidate_for_independent_validation");
  assert.equal(ten.status, "provisional");
  for (const { policies: p, fundedMonths } of result.horizons) {
    assert.ok(Object.values(p).every((row) => row.contributions === 1000 * fundedMonths));
    assert.equal(p.fixedWait22.review, "no_adoption");
  }
  const onlyDelayMatters = (_, day, i) => 100 * 0.99 ** i;
  const control = buildTopUpLocalForward(capture(input, "2031-03-19", onlyDelayMatters)).horizons[2].policies;
  assert.ok(control.localDip3.endValueDeltaPercent >= 0.5);
  assert.ok(control.localDip3.endValueDeltaVsFixedPercent < 0);
  assert.equal(control.localDip3.review, "no_adoption");
});
