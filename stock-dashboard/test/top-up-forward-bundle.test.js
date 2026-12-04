const assert = require("node:assert/strict");
const test = require("node:test");
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join } = require("node:path");
const { buildForwardBundle } = require("../scripts/study-top-up-forward-bundle");
const calendar2027 = require("../research-protocols/nasdaq-calendar-extension-2027.json");

function inputs(t) {
  const temp = mkdtempSync(join(tmpdir(), "ndx-bundle-test-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const csv = join(temp, "prices.csv");
  const calendar = join(temp, "closures.json");
  writeFileSync(csv, "observation_date,NASDAQ100\n2030-01-02,100\n");
  writeFileSync(calendar, "{}");
  return { csv, calendar };
}

function report({ v2, ...changes } = {}) {
  return { start: "2030-01-01", through: "2030-01-02", validationSessions: 1, calendarVerifiedThrough: "2030-12-31",
    calendarNeedsExtension: false, waitingForConfirmedCloses: [], horizons: [],
    ...(v2 ? { feedProtocolSha256: "test-protocol", feedCaptureSha256: "test-capture" } : { protocolSha256: "test-protocol" }),
    ...changes };
}

test("both studies receive one private snapshot even when the originals change between invocations", (t) => {
  const { csv, calendar } = inputs(t);
  const inputsRead = [];
  let staging;
  const result = buildForwardBundle(csv, calendar, (script, args) => {
    staging = dirname(args[0]);
    inputsRead.push({ script, args, csv: readFileSync(args[0], "utf8"), calendar: readFileSync(args[1], "utf8") });
    writeFileSync(csv, "changed");
    writeFileSync(calendar, "changed");
    return report({ v2: inputsRead.length === 2 });
  });
  assert.deepEqual(inputsRead.map((r) => r.script), ["study-top-up-forward.js", "study-top-up-local-forward.js"]);
  assert.equal(inputsRead[0].csv, inputsRead[1].csv);
  assert.equal(inputsRead[0].calendar, inputsRead[1].calendar);
  assert.notEqual(inputsRead[0].args[0], csv);
  assert.equal(existsSync(staging), false);
  assert.equal(result.status, "captured");
  assert.match(result.inputSha256.csv, /^[a-f0-9]{64}$/);
});

test("the internal bundle cannot fall back to running a collector against the live journal", (t) => {
  const { csv, calendar } = inputs(t);
  assert.throws(() => buildForwardBundle(csv, calendar), /staged journal/);
});

test("bundle output distinguishes clearing both controls from merely beating earliest", (t) => {
  const { csv, calendar } = inputs(t);
  const review = "candidate_for_independent_validation";
  const arm = (endingValueCents, months) => ({ endingValueCents, contributions: months * 100, investedCents: months * 100, review });
  for (const [signalValue, expected] of [[10060, "no_adoption"], [10100, review]]) {
    let count = 0;
    const result = buildForwardBundle(csv, calendar, () => {
      const v2 = ++count === 2;
      return report({ v2, through: "2035-03-01", horizons: [12, 60].map((months) => {
        const baseline = arm(10000, months), fixed = arm(10075, months), signal = arm(signalValue, months);
        const policies = v2 ? { arrival: baseline, fixedWait22: fixed, localDip3: signal }
          : { arrival: baseline, calendarReserve: fixed, review15And20: signal };
        return { months, fundedMonths: months, asOfMark: "2035-03-01", status: "mature", policies };
      }) });
    });
    assert.equal(result.v1.horizons[0].policies.review15And20.review, "no_adoption");
    assert.equal(result.v2.horizons[0].policies.localDip3.review, "no_adoption");
    assert.equal(result.v1.horizons[1].policies.review15And20.review, expected);
    assert.equal(result.v2.horizons[1].policies.localDip3.review, expected);
    assert.equal(result.v1.horizons[1].policies.calendarReserve.review, review);
  }
});

test("missing confirmed dates and calendar expiry are surfaced separately from scored data", (t) => {
  const { csv, calendar } = inputs(t);
  for (const [overrides, status] of [
    [{ waitingForConfirmedCloses: ["2030-01-03"] }, "waiting_for_official_closes"],
    [{ calendarNeedsExtension: true }, "calendar_extension_required"],
    [{ validationSessions: 0 }, "awaiting_start"]
  ]) {
    let count = 0;
    const output = buildForwardBundle(csv, calendar, () => report({ ...overrides, v2: ++count === 2 }));
    assert.equal(output.status, status);
  }
});

test("disagreement or a child error fails the bundle and still removes the snapshot", (t) => {
  const { csv, calendar } = inputs(t);
  for (const childFails of [false, true]) {
    let calls = 0, stage;
    assert.throws(() => buildForwardBundle(csv, calendar, (_, args) => {
      stage = dirname(args[0]);
      if (++calls === 1) return report();
      if (childFails) throw new Error("invalid feed");
      return report({ v2: true, through: "2030-01-03" });
    }), childFails ? /invalid feed/ : /reports disagree/);
    assert.equal(existsSync(stage), false);
  }
});

test("the official Nasdaq extension leaves the shortened session open", () => {
  const { closedDates, earlyCloseDates, verifiedThrough } = calendar2027;
  assert.equal(new Set(closedDates).size, 10);
  assert.equal(verifiedThrough, "2027-12-31");
  assert.ok(closedDates.includes("2027-01-01") && closedDates.includes("2027-12-24"));
  assert.deepEqual(earlyCloseDates, ["2027-11-26"]);
  const dates = [];
  for (let t = Date.UTC(2027, 0, 1); t <= Date.parse(verifiedThrough); t += 86400000) {
    const day = new Date(t);
    if ([0, 6].includes(day.getUTCDay())) continue;
    dates.push(day.toISOString().slice(0, 10));
  }
  assert.ok(closedDates.every((date) => dates.includes(date)));
  const scheduled = dates.filter((date) => !closedDates.includes(date));
  assert.equal(scheduled.length, 251);
  assert.ok(earlyCloseDates.every((date) => scheduled.includes(date)));
});
