const { readFileSync } = require("node:fs");
const { buildNqCutoffStudy } = require("../lib/nq-cutoff-study");

try {
  if (process.argv.length !== 3) throw new Error("Usage: npm run study:nq-cutoff -- <local-input.json>");
  const report = buildNqCutoffStudy(JSON.parse(readFileSync(process.argv[2], "utf8")));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error("NQ cutoff study failed:", error.message);
  process.exitCode = 1;
}
