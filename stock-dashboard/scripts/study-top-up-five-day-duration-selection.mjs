import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import forward from "../lib/top-up-forward.js";
import selection from "../lib/top-up-five-day-duration-selection.js";
import cathayHistory from "../lib/qdii-alert-long-history.js";
import southernNav from "../lib/qdii-southern-nav-check.js";
import southernReplay from "../lib/qdii-southern-terms-replay.js";
import volatility from "../lib/top-up-relative-volatility.js";
import { parseVxnCsv } from "../lib/vxn-trend.mjs";

const require = createRequire(import.meta.url);
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
try {
  const args = process.argv.slice(2, 7), options = process.argv.slice(7);
  const includeChronological = options.includes("--chronological-control"), includeFriction = options.includes("--fill-friction");
  const includeRisk = options.includes("--path-risk");
  const includeEarlierCathay = options.includes("--earlier-cathay-control");
  const includeCeiling = options.includes("--opportunity-ceiling");
  const includeDirectEntry = options.includes("--direct-entry");
  const includeDirectCalibration = options.includes("--direct-entry-calibration");
  const includeAccessStress = options.includes("--access-stress");
  const includeRobustCeiling = options.includes("--robust-ceiling");
  const includeFiveYear = options.includes("--five-year-cathay");
  const includeTailSizing = options.includes("--tail-sizing");
  const includeStressTrained = options.includes("--stress-trained");
  if (args.length !== 5 || new Set(options).size !== options.length ||
      (includeDirectCalibration && !includeDirectEntry) ||
      ((includeTailSizing || includeStressTrained) && !includeFiveYear) ||
      options.some((flag) => !["--chronological-control", "--fill-friction", "--path-risk", "--earlier-cathay-control",
        "--opportunity-ceiling", "--direct-entry", "--direct-entry-calibration", "--access-stress", "--robust-ceiling",
        "--five-year-cathay", "--tail-sizing", "--stress-trained"].includes(flag))) {
    throw new Error("Usage: study:top-up-five-day-duration -- NDX.csv cathay.json southern-i.json VXNCLS.csv VIXCLS.csv [--chronological-control] [--fill-friction] [--path-risk] [--earlier-cathay-control] [--opportunity-ceiling] [--direct-entry [--direct-entry-calibration]] [--access-stress] [--robust-ceiling] [--five-year-cathay [--tail-sizing] [--stress-trained]]");
  }
  const bytes = args.map((path) => readFileSync(path));
  const [ndx, cathayJson, southernJson, vxnCsv, vixCsv] = bytes.map((data) => data.toString("utf8"));
  const market = forward.parseFredNdxCsv(ndx), history = JSON.parse(cathayJson), southernRaw = southernNav.extractSouthernNav(JSON.parse(southernJson));
  const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));
  const through = terms.at(-1).through;
  const anchor = southernRaw.find(({ date }) => date === southernNav.ANCHOR.date);
  if (anchor?.unitNav !== southernNav.ANCHOR.unitNav || anchor?.cumulativeNav !== southernNav.ANCHOR.cumulativeNav ||
      southernRaw.some(({ date, unitNav, cumulativeNav }) => date <= through && Math.abs(unitNav - cumulativeNav) > 1e-5)) {
    throw new Error("Use the checked Southern I history with matching anchor and distribution basis");
  }
  const from = "2011-01-01", prepared = cathayHistory.prepareAlertProxy({ history, market, from, through });
  const training = { from, market: prepared.market, rows:
    southernReplay.configureCapacity(prepared.rows.map((row, index) => ({ ...row, index })), protocol, "constant200") };
  const nav = southernRaw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const { rows } = southernReplay.continuousReplayRows(terms, protocol, market, nav);
  const transfer = { from: terms[0].from, market, rows: southernReplay.configureCapacity(rows, protocol, "announced") };
  const result = selection.auditFiveDayDurationSelection({ training, transfer, protocol, vxn: parseVxnCsv(vxnCsv),
    vix: volatility.parseVixCsv(vixCsv), includeChronological, includeFriction, includeRisk, includeEarlierCathay,
    includeCeiling, includeDirectEntry, includeDirectCalibration, includeAccessStress, includeRobustCeiling, includeFiveYear,
    includeTailSizing, includeStressTrained });
  console.log(JSON.stringify({ ...result, through, sources: Object.fromEntries(["market", "cathayNav", "southernNav", "vxn", "vix"]
    .map((key, i) => [key, forward.digest(bytes[i])])) }, null, 2));
} catch (error) {
  console.error("Five-day duration audit failed:", error.message);
  process.exitCode = 1;
}
