const { readFileSync } = require("node:fs");
const { buildDrawdownVxnStudy } = require("../lib/drawdown-vxn-study");
const { prepareDrawdownVxnStudy } = require("../lib/drawdown-vxn-import");

try {
  const [inputPath, qqqPath, vxnPath, ...extra] = process.argv.slice(2);
  if (!inputPath || Boolean(qqqPath) !== Boolean(vxnPath) || extra.length) {
    throw new Error("Usage: npm run study:drawdown-vxn -- <local-input.json> [<qqq-export> <vxn.csv>]");
  }
  const input = JSON.parse(readFileSync(inputPath, "utf8"));
  const prepared = qqqPath ? prepareDrawdownVxnStudy(input, readFileSync(qqqPath, "utf8"), readFileSync(vxnPath, "utf8")) : null;
  const report = buildDrawdownVxnStudy(prepared ? prepared.options : input);
  if (prepared) report.inputCoverage = prepared.inputCoverage;
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Drawdown/VXN study failed:", error.message);
  process.exitCode = 1;
}
