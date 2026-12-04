const test = require("node:test");
const assert = require("node:assert/strict");
const { planCapture, captureOneQuote } = require("../lib/szse-onshore-cutoff-capture");

const date = "2030-03-14", opensAt = date + "T05:15:00.000Z", cutoff = date + "T05:30:00.000Z";
const mark = (tail) => date + "T" + tail + "Z";
const local = (state, asOf, latestQuoteAt = cutoff, eligibleQuotes = 0) => ({
  state, asOf, date, nextCandidate: { date, opensAt, latestQuoteAt },
  today: { eligibleQuotes, fundReceipt: latestQuoteAt === cutoff ? "missing" : "timely",
    knownFundCutoff: latestQuoteAt === cutoff ? null : latestQuoteAt }
});
const payload = { code: "0", data: { code: "159941", groupId: 8,
  marketTime: date + " 13:16:02", now: "1.010", close: "1.009",
  picupdata: [["13:16", "1.010", "1.010", "0", "0", 50]] } };
const clock = (...times) => () => times.shift();

test("Collection preflight stays offline before the window, at the limit, and once a quote exists", async () => {
  const early = mark("05:14:59.000");
  const collection = local("before_sampling_window", early);
  const capture = await captureOneQuote({ collection, clock: clock(early), fetcher: () => assert.fail("called network before opening") });
  assert.equal(capture.artifact, null);
  assert.equal(capture.plan.status, "before_sampling_window");
  assert.equal(planCapture(collection, opensAt).status, "refresh_local_collection_state");
  const already = local("need_fund_open_receipt", mark("05:16:05.000"), cutoff, 1);
  assert.equal(planCapture(already, already.asOf).status, "eligible_quote_already_retained");
  assert.equal(planCapture(already, already.asOf).canFetch, false);
  const almost = mark("05:16:05.000"), earlier = mark("05:16:05.800");
  const racing = local("need_onshore_quote", almost, earlier);
  assert.equal(planCapture(racing, almost).status, "insufficient_time_before_cutoff");
  assert.equal(planCapture(racing, earlier).canFetch, false);
});

test("Only a valid response received before both windows enters the research archive", async () => {
  const start = mark("05:16:02.500"), earlier = mark("05:16:06.500");
  const collection = local("need_onshore_quote", start, earlier);
  const fetcher = async (url, opts) => {
    assert.match(url, /^https:\/\/www\.szse\.cn\//);
    assert.equal(opts.credentials, "omit");
    return Response.json(payload);
  };
  const valid = await captureOneQuote({ collection, clock: clock(start, mark("05:16:04.000")), fetcher });
  assert.equal(valid.plan.requestTimeoutMs, 3999);
  assert.equal(valid.artifact.folder, "within_research_window");
  assert.equal(valid.createsFundReceipt, false);
  const late = await captureOneQuote({ collection, clock: clock(start, earlier), fetcher });
  assert.equal(late.receipt.status, "within_research_window");
  assert.equal(late.artifact.folder, "diagnostics");
  const diagnostic = await captureOneQuote({ diagnostic: true, clock: clock(start, mark("05:16:04.000")), fetcher });
  assert.equal(diagnostic.artifact.folder, "diagnostics");
  await assert.rejects(captureOneQuote({ collection, clock: clock(start), fetcher: async () =>
    new Response("x".repeat(256 * 1024 + 1)) }), /byte limit/);
});
