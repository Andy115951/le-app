const assert = require("node:assert/strict");
const test = require("node:test");
const { buildDatabentoRequests, importDatabentoTrades } = require("../lib/nq-databento-import");
const { latestInWindow } = require("../lib/nq-southern-sample-plan");

const cutoff = "2030-03-14T05:30:00.000Z";
const plans = [{ date: "2030-03-14", contract: "NQH30",
  reference: { observedFrom: "2030-03-13T19:45:00.000Z", observedThrough: "2030-03-13T20:00:00.000Z", availableThrough: cutoff },
  snapshot: { observedFrom: "2030-03-14T05:15:00.000Z", observedThrough: cutoff, availableThrough: cutoff }
}];
const epoch = (time) => BigInt(Date.parse(time)) * 1000000n;
const header = "ts_recv,ts_event,action,price,sequence,flags,symbol";
const row = (event, receive, { price = 100, sequence = 1, flags = 0, symbol = "NQH0" } = {}) =>
  [receive, event, "T", price, sequence, flags, symbol].join(",");

test("the request plan is bounded, uses an individual raw symbol, and preserves the exclusive endpoint", () => {
  const [reference, snapshot] = buildDatabentoRequests(plans);
  assert.equal(reference.dataset, "GLBX.MDP3");
  assert.deepEqual(reference.symbols, ["NQH0"]);
  assert.equal(reference.end, "2030-03-13T20:00:01.000000001Z");
  assert.equal(snapshot.end, "2030-03-14T05:30:00.000000001Z");
  assert.equal(snapshot.lastAcceptedEventAt, "2030-03-14T05:30:00.000000000Z");
});

test("import keeps exact nanoseconds and rows received one nanosecond after the cutoff cannot score", async () => {
  const same = epoch(cutoff), previous = epoch(plans[0].reference.observedThrough);
  const report = await importDatabentoTrades(plans, [[header,
    row(same - 1n, same + 1n, { price: 91 }),
    row(same, same, { price: 92, flags: 8 }),
    row(same, same, { price: 93, symbol: "NQM0" }),
    row(same - 25n, same - 1n, { price: 98 }),
    row(previous - 1n, previous + 1n, { price: 100 })
  ]]);
  assert.equal(report.audit.selectedWindows, 2);
  assert.equal(report.audit.rejectedQuality, 1);
  assert.equal(report.audit.otherContracts, 1);
  assert.equal(report.audit.outsideWindows, 1);
  assert.equal(report.quotes[1].price, 98);
  assert.equal(report.quotes[1].availableAt, "2030-03-14T05:29:59.999999999Z");
  const after = { price: 91, observedAt: "2030-03-14T05:30:00.000000000Z", availableAt: "2030-03-14T05:30:00.000000001Z" };
  assert.equal(latestInWindow([...report.quotes, after], plans[0].snapshot).price, 98);
});

test("ambiguous last prints are not replaced with hand-picked prices, and missing columns fail", async () => {
  const same = epoch(cutoff);
  const unresolved = await importDatabentoTrades(plans, [[header, row(same - 4n, same - 3n), row(same, same, { price: 96 })],
    [header, row(same, same, { price: 97 })]]);
  assert.equal(unresolved.audit.ambiguousWindows, 1);
  assert.equal(unresolved.quotes.length, 0);
  const resolved = await importDatabentoTrades(plans, [[header, row(same, same, { price: 96 }), row(same, same, { price: 97 })],
    [header, row(same, same, { price: 98, sequence: 2 })]]);
  assert.equal(resolved.quotes[0].price, 98);
  await assert.rejects(importDatabentoTrades(plans, [["ts_event,price,symbol"]]), /raw nanoseconds/);
});
