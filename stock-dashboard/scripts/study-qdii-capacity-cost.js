const { readFileSync } = require("node:fs");
const { buildQdiiCapacityCostStudy } = require("../lib/qdii-capacity-cost-study");

try {
  const [configFile, marketFile, ...extra] = process.argv.slice(2);
  if (!configFile || !marketFile || extra.length) {
    throw new Error("Usage: npm run study:qdii-capacity-cost -- <local-config.json> <joint-calendar-nav.json>");
  }
  const json = (file) => JSON.parse(readFileSync(file, "utf8"));
  console.log(JSON.stringify(buildQdiiCapacityCostStudy({ ...json(configFile), days: json(marketFile) }), null, 2));
} catch (error) {
  console.error("QDII capacity and cost study failed:", error.message);
  process.exitCode = 1;
}
