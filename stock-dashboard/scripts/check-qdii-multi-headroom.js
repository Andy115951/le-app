const { readFileSync } = require("node:fs");
const { buildQdiiMultiHeadroom } = require("../lib/qdii-multi-headroom");

try {
  const [config, flag, time, ...extra] = process.argv.slice(2);
  if (!config || extra.length || (flag !== undefined && (flag !== "--scenario-as-of" || !time))) {
    throw new Error("Usage: npm run qdii:multi-headroom -- <local-config.json> [--scenario-as-of <ISO-UTC>]");
  }
  const input = JSON.parse(readFileSync(config, "utf8"));
  if (Object.hasOwn(input, "asOf")) throw new Error("Use --scenario-as-of for a replay, not asOf in the config");
  const asOf = time ?? new Date().toISOString();
  console.log(JSON.stringify({ ...buildQdiiMultiHeadroom({ ...input, asOf }), clock: time ? "scenario" : "system", asOf }, null, 2));
} catch (error) {
  console.error("Multi-channel QDII check failed:", error.message);
  process.exitCode = 1;
}
