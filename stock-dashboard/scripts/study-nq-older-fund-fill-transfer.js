const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { parseVxnCsv } = require("../lib/vxn-trend.mjs");
const { auditOlderFundFillTransfer } = require("../lib/nq-older-fund-fill-transfer");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const read = (file) => readFileSync(file, "utf8");
const nav = (file) => prepareQdiiNavBasis(JSON.parse(read(file))).series;

try {
  const [index, cathay, guangfa, vxn, ...extra] = process.argv.slice(2);
  const tailFlags = ["--tail-only", "--tail-date-placebo", "--tail-feature-contrast", "--tail-operation-cost"];
  if (!vxn || extra.length > 1 || (extra.length && !["--stress-windows", "--analogues", ...tailFlags].includes(extra[0]))) {
    throw new Error("Usage: study-nq-older-fund-fill-transfer.js NDX.csv CATHAY_NAV.json GUANGFA_NAV.json VXN.csv [--stress-windows|--analogues|" + tailFlags.join("|") + "]");
  }
  const market = parseFredNdxCsv(read(index)).filter(({ date }) => date !== "2019-04-19");
  console.log(JSON.stringify(auditOlderFundFillTransfer({
    market, cathayNav: nav(cathay), targetNav: nav(guangfa), observations: parseVxnCsv(read(vxn)), protocol,
    extend: extra.length > 0, analogues: extra[0] === "--analogues",
    tailOnly: tailFlags.includes(extra[0]), tailDatePlacebo: extra[0] === "--tail-date-placebo",
    tailFeatureContrast: extra[0] === "--tail-feature-contrast", tailOperationCost: extra[0] === "--tail-operation-cost"
  }), null, 2));
} catch (error) {
  console.error("Older QDII fill transfer failed:", error.message);
  process.exitCode = 1;
}
