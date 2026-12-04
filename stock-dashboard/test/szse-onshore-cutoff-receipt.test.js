const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectSzseOnshoreReceipt, buildSzseOnshoreArchive, inspectSzseOnshoreArchive } = require("../lib/szse-onshore-cutoff-receipt");

function fixture() {
  const row = (time, volume) => [time, "1.010", "1.010", "0", "0", volume];
  return { requestStartedAt: "2030-03-14T05:29:49.000Z", receivedAt: "2030-03-14T05:29:50.000Z",
    payload: { code: "0", data: { code: "159941", groupId: 8, marketTime: "2030-03-14 13:29:45", now: "1.010", close: "1.009",
      picupdata: [row("09:30", 0), row("10:31", 25), row("13:28", 10), row("13:30", 8)] } } };
}

test("SZSE receipt ignores zero volume and a not-yet-completed minute label", () => {
  const actual = inspectSzseOnshoreReceipt(fixture());
  assert.equal(actual.status, "within_research_window");
  assert.equal(actual.firstCompletedTradeBarEnd, "2030-03-14T02:31:00.000Z");
  assert.equal(actual.lastCompletedTradeBarEnd, "2030-03-14T05:28:00.000Z");
  assert.equal(actual.cutoffAt, "2030-03-14T05:30:00.000Z");
});

test("SZSE research cutoff requires the whole local request before the cutoff and after the window opens", () => {
  const input = fixture();
  input.receivedAt = "2030-03-14T05:30:00.000Z";
  assert.equal(inspectSzseOnshoreReceipt(input).status, "within_research_window");
  input.receivedAt = "2030-03-14T05:30:00.001Z";
  assert.equal(inspectSzseOnshoreReceipt(input).status, "outside_research_window");
  input.requestStartedAt = "2030-03-14T05:14:59.999Z";
  input.receivedAt = "2030-03-14T05:15:02.000Z";
  input.payload.data.marketTime = "2030-03-14 13:15:01";
  input.payload.data.picupdata[2][0] = "13:15";
  assert.equal(inspectSzseOnshoreReceipt(input).status, "outside_research_window");
});

test("SZSE stale, future and no-trade responses are not eligible observations", () => {
  const input = fixture();
  input.payload.data.marketTime = "2030-03-14 13:29:51";
  assert.equal(inspectSzseOnshoreReceipt(input).status, "stale_or_future_quote");
  input.payload.data.marketTime = "2030-03-14 13:27:49";
  assert.equal(inspectSzseOnshoreReceipt(input).status, "stale_or_future_quote");
  input.payload.data.marketTime = "2030-03-14 13:29:45";
  input.payload.data.picupdata[2][5] = 0;
  assert.equal(inspectSzseOnshoreReceipt(input).status, "no_recent_completed_trade_bar");
});

test("SZSE capture fails closed when schema or local clock is invalid", () => {
  const wrongSymbol = fixture();
  wrongSymbol.payload.data.code = "159696";
  assert.throws(() => inspectSzseOnshoreReceipt(wrongSymbol), /Unexpected SZSE/);
  const badClock = fixture();
  badClock.receivedAt = "2030-03-14T05:29:48.999Z";
  assert.throws(() => inspectSzseOnshoreReceipt(badClock), /Invalid local request/);
});

test("SZSE archive reinspection checks source and response digest, then reclassifies the timestamps", () => {
  const { requestStartedAt, receivedAt, payload } = fixture();
  const archive = buildSzseOnshoreArchive({ requestStartedAt, receivedAt, body: JSON.stringify(payload) });
  assert.equal(inspectSzseOnshoreArchive(archive).status, "within_research_window");
  assert.throws(() => inspectSzseOnshoreArchive({ ...archive, body: archive.body + " " }), /response digest/);
  assert.throws(() => inspectSzseOnshoreArchive({ ...archive, source: "https://example.com" }), /response digest/);
  assert.equal(inspectSzseOnshoreArchive({ ...archive, receivedAt: "2030-03-14T05:30:00.001Z" }).status, "outside_research_window");
});
