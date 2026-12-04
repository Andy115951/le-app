const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { auditAccessSelector } = require("../lib/top-up-access-selector");

try {
  const [path, ...rest] = process.argv.slice(2);
  if (!path || rest.length) throw new Error("Usage: study:top-up-access-selector -- ACTIONABLE_BOUND.json");
  const raw = readFileSync(path);
  console.log(JSON.stringify({ ...auditAccessSelector(JSON.parse(raw)),
    inputSha256: createHash("sha256").update(raw).digest("hex") }, null, 2));
} catch (error) {
  console.error("Actionable access selector failed:", error.message);
  process.exitCode = 1;
}
