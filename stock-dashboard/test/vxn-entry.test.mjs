import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createVxnCloudReader, parseAuthorizedVxnCsv, parseVxnCsv, readAccountVxn, summarizeVxnTrend } from "../lib/vxn-trend.mjs";

test("VXN context links to its sources and distinguishes close from live data", async function () {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /VXN 纳指波动率/);
  assert.match(html, /纳斯达克 100 指数期权/);
  assert.match(html, /日收盘数据，并非实时行情/);
  assert.match(html, /https:\/\/www\.cboe\.com\/data\/quotes\/_vxn\/dashboard/);
  assert.match(html, /https:\/\/fred\.stlouisfed\.org\/series\/VXNCLS/);
  assert.match(html, /https:\/\/www\.tradingview\.com\/symbols\/CBOE-VXN\//);
  assert.match(html, /NQ 纳指期货/);
  assert.match(html, /https:\/\/www\.cmegroup\.com\/markets\/equities\/nasdaq\/e-mini-nasdaq-100\.quotes\.html/);
});

test("an account read scopes the query and accepts only the authorized format", async function () {
  const steps = [];
  const client = {
    from(table) { steps.push(table); return this; },
    select(fields) { steps.push(fields); return this; },
    eq(field, value) { steps.push([field, value]); return this; },
    async maybeSingle() {
      return { data: { source_name: "Example Market Data", series_csv: "date,close\n2025-02-03,20" } };
    }
  };
  const result = await readAccountVxn(client, "synthetic-user");
  assert.deepEqual(steps, ["stock_vxn_history", "series_csv,source_name", ["user_id", "synthetic-user"]]);
  assert.equal(result.kind, "ready");
  assert.equal(result.observations[0].value, 20);
  assert.throws(() => parseAuthorizedVxnCsv("DATE,VXNCLS\n2025-02-03,20"), /date,close/);
  client.maybeSingle = async () => ({ error: { code: "PGRST205" } });
  assert.deepEqual(await readAccountVxn(client, "synthetic-user"), { kind: "unconfigured" });
  client.maybeSingle = async () => ({ error: { code: "42501" } });
  await assert.rejects(readAccountVxn(client, "synthetic-user"), /read failed/);
});

test("account changes clear the chart and discard an old in-flight response", async function () {
  const messages = [];
  let unblockA;
  let startA;
  const started = new Promise((resolve) => { startA = resolve; });
  const client = {};
  const reader = createVxnCloudReader(async (_, userId) => {
    if (userId === "first") {
      startA();
      await new Promise((resolve) => { unblockA = resolve; });
    }
    return { kind: "ready", source: userId };
  }, (message) => messages.push(message));

  const pending = reader.setAccount(client, "first");
  await started;
  await reader.setAccount(client, "second");
  unblockA();
  await pending;
  assert.deepEqual(messages, [{ kind: "loading" }, { kind: "loading" }, { kind: "ready", source: "second" }]);
  await reader.setAccount(client, null);
  assert.deepEqual(messages.at(-1), { kind: "offline" });
});

test("VXN importer sorts dates, preserves closes and skips missing observations", function () {
  const data = parseVxnCsv('\uFEFF"observation_date","VXNCLS"\r\n2025-02-05,25.00\r\n2025-02-04,.\r\n2025-02-03,"21.25"\r\n2025-02-05,25\r\n2025-02-06,\r\n');
  assert.deepEqual(data.map(({ date, value }) => [date, value]), [["2025-02-03", 21.25], ["2025-02-05", 25]]);
});

test("VXN importer rejects unrelated series, invalid dates, malformed rows and conflicting duplicates", function () {
  assert.throws(() => parseVxnCsv("DATE,VIXCLS\n2025-02-03,22"), /VXNCLS/);
  assert.throws(() => parseVxnCsv("DATE,VXNCLS\n2025-02-29,22"), /第 2 行/);
  assert.throws(() => parseVxnCsv("DATE,VXNCLS\n2025-02-03,0"), /第 2 行/);
  assert.throws(() => parseVxnCsv("DATE,VXNCLS\n2025-02-03,21,ignored"), /第 2 行/);
  assert.throws(() => parseVxnCsv("DATE,VXNCLS\n2025-02-03,22\n2025-02-03,23"), /冲突/);
  assert.throws(() => parseVxnCsv("DATE,VXNCLS\n2025-02-03,."), /没有有效/);
  assert.throws(() => parseVxnCsv(" ".repeat(512 * 1024 + 1)), /512 KB/);
});

test("trend windows use the file's latest date and actual calendar spacing", function () {
  const rows = parseVxnCsv("DATE,VXNCLS\n2025-01-01,40\n2025-01-02,30\n2025-01-20,15\n2025-01-31,24");
  const month = summarizeVxnTrend(rows, 30);
  assert.equal(month.points.length, 3);
  assert.equal(month.points[0].date, "2025-01-02");
  assert.equal(month.latest.date, "2025-01-31");
  assert.equal(month.previous.value, 15);
  assert.equal(month.low, 15);
  assert.equal(month.high, 30);
  assert.equal(month.coordinates[0][0], 0);
  assert.equal(month.coordinates[1][0], 1000 * 18 / 29);
  assert.equal(month.coordinates.at(-1)[0], 1000);
  assert.equal(summarizeVxnTrend(rows, 90).high, 40);
});

test("empty, single and flat VXN data do not create invalid plot coordinates", function () {
  assert.equal(summarizeVxnTrend([], 90), null);
  const rows = parseVxnCsv("DATE,VXNCLS\n2025-01-01,23.75\n2025-03-03,23.75");
  assert.equal(summarizeVxnTrend(rows, 30).points.length, 1);
  const flat = summarizeVxnTrend(rows, 90);
  assert.ok(flat.bottom < flat.top);
  assert.equal(flat.coordinates[0][1], flat.coordinates[1][1]);
  assert.ok(Number.isFinite(flat.coordinates[0][1]));
});
