const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { auditDay28ActionableEarlyIndex } = require("../lib/top-up-day28-aligned-fit");
const { auditEarlyFixedRules } = require("../lib/top-up-early-fixed-rules");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [path, ...rest] = process.argv.slice(2);
  const includeOneDayGate = rest.length === 1 && rest[0] === "--one-day-gate";
  const fixedRules = rest.length === 1 && rest[0] === "--fixed-rules-1987";
  if (!path || (rest.length && !includeOneDayGate && !fixedRules)) {
    throw new Error("Usage: study:top-up-actionable-early-index -- NASDAQ100.csv [--one-day-gate | --fixed-rules-1987]");
  }
  const market = parseFredNdxCsv(readFileSync(path, "utf8")).filter(({ date }) => date <= (fixedRules ? "1989-12-31" : "2011-12-31"));
  const report = fixedRules ? auditEarlyFixedRules({ market, protocol }) : auditDay28ActionableEarlyIndex({ market, protocol, includeOneDayGate });
  console.log(JSON.stringify({ ...report,
    marketSha256: createHash("sha256").update(JSON.stringify(market)).digest("hex") }, null, 2));
} catch (error) {
  console.error("Early Nasdaq index study failed:", error.message);
  process.exitCode = 1;
}
