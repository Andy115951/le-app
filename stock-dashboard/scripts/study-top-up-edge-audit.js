const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { buildTopUpEdgeAudit } = require("../lib/top-up-edge-audit");
const { buildTopUpFamilyAudit } = require("../lib/top-up-family-audit");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const args = process.argv.slice(2);
  const acrossSchedules = args.at(-1) === "--across-schedules";
  if (acrossSchedules) args.pop();
  const [configPath, marketPath, navPath, ...extra] = args;
  if (!configPath || !marketPath || extra.length || args.some((arg) => arg.startsWith("--"))) {
    throw new Error("Usage: study:top-up-edge-audit -- <config.json> <NASDAQ100.csv> [southern-i-nav.json] [--across-schedules]");
  }
  const json = (path) => JSON.parse(readFileSync(path, "utf8"));
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8"));
  const run = acrossSchedules ? buildTopUpFamilyAudit : buildTopUpEdgeAudit;
  console.log(JSON.stringify(run({ ...json(configPath), protocol, market, nav: navPath ? json(navPath) : null }), null, 2));
} catch (error) {
  console.error("Top-up edge audit failed:", error.message);
  process.exitCode = 1;
}
