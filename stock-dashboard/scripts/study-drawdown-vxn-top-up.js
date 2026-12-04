const { readFileSync } = require("node:fs");
const { prepareDrawdownVxnStudy } = require("../lib/drawdown-vxn-import");
const { buildTopUpVxnStudy } = require("../lib/drawdown-vxn-top-up-study");

try {
  const [inputPath, qqqPath, vxnPath, ...extra] = process.argv.slice(2);
  if (!inputPath || Boolean(qqqPath) !== Boolean(vxnPath) || extra.length) {
    throw new Error("Usage: npm run study:top-up-vxn -- <local-input.json> [<qqq-export> <vxn.csv>]");
  }
  const input = JSON.parse(readFileSync(inputPath, "utf8"));
  const prepared = qqqPath ? prepareDrawdownVxnStudy({ ...input, evaluationStart: input.trainingStart },
    readFileSync(qqqPath, "utf8"), readFileSync(vxnPath, "utf8")) : null;
  const report = buildTopUpVxnStudy(prepared ? prepared.options : input);
  if (prepared) report.inputCoverage = prepared.inputCoverage;
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("Top-up/VXN study failed:", error.message);
  process.exitCode = 1;
}
