const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { auditActionableFamilyBound } = require("../lib/top-up-actionable-family-bound");
const { auditWideBound } = require("../lib/top-up-actionable-wide-bound");

try {
  const [path, ...rest] = process.argv.slice(2);
  const expanded = rest.length === 1 && rest[0] === "--expanded";
  if (!path || (rest.length && !expanded)) throw new Error("Usage: study:top-up-actionable-bound -- ALIGNED_REPORT.json [--expanded]");
  const raw = readFileSync(path);
  const out = (expanded ? auditWideBound : auditActionableFamilyBound)(JSON.parse(raw));
  console.log(JSON.stringify({ ...out, inputSha256: createHash("sha256").update(raw).digest("hex") }, null, 2));
} catch (error) {
  console.error("Actionable family bound failed:", error.message);
  process.exitCode = 1;
}
