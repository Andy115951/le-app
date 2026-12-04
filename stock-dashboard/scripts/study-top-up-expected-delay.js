const { readFileSync } = require("node:fs");
const { digest } = require("../lib/top-up-forward");
const { auditExpectedDelayProfiles } = require("../lib/top-up-expected-delay-profile");

try {
  const files = process.argv.slice(2);
  if (files.length !== 2) throw new Error("Usage: study:top-up-expected-delay -- QQQ_PROFILE_REPORT.json SOUTHERN_PROFILE_REPORT.json");
  const input = files.map((file) => readFileSync(file, "utf8"));
  console.log(JSON.stringify({ ...auditExpectedDelayProfiles(...input.map((file) => JSON.parse(file))),
    inputSha256: input.map(digest) }, null, 2));
} catch (error) {
  console.error("Expected release profile study failed:", error.message);
  process.exitCode = 1;
}
