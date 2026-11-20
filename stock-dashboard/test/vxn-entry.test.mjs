import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("VXN context links to its sources and distinguishes close from live data", async function () {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /VXN 纳指波动率/);
  assert.match(html, /纳斯达克 100 指数期权/);
  assert.match(html, /每日收盘数据，并非实时行情/);
  assert.match(html, /https:\/\/www\.cboe\.com\/data\/quotes\/_vxn\/dashboard/);
  assert.match(html, /https:\/\/fred\.stlouisfed\.org\/series\/VXNCLS/);
  assert.match(html, /NQ 纳指期货/);
  assert.match(html, /https:\/\/www\.cmegroup\.com\/markets\/equities\/nasdaq\/e-mini-nasdaq-100\.quotes\.html/);
});
