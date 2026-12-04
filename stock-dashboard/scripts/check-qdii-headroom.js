const { readFileSync } = require("node:fs");
const { buildQdiiHeadroom } = require("../lib/qdii-headroom");

try {
  const [config, flag, time, ...extra] = process.argv.slice(2);
  if (!config || extra.length || (flag !== undefined && (flag !== "--scenario-as-of" || !time))) {
    throw new Error("Usage: npm run qdii:headroom -- <local-config.json> [--scenario-as-of <ISO-UTC>]");
  }
  const input = JSON.parse(readFileSync(config, "utf8"));
  if (Object.hasOwn(input, "asOf")) throw new Error("Remove asOf from the config; use --scenario-as-of for an explicit replay");
  const asOf = time ?? new Date().toISOString();
  console.log(JSON.stringify({ ...buildQdiiHeadroom({ ...input, asOf }), clock: time ? "scenario" : "system", asOf }, null, 2));
} catch (error) {
  console.error("QDII headroom check failed:", error.message);
  process.exitCode = 1;
}
