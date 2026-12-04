const { readFileSync } = require("node:fs");
const { digest } = require("../lib/top-up-forward");
const { auditReleaseDelayProfiles } = require("../lib/top-up-release-delay-profile");

try {
  const files = process.argv.slice(2);
  if (files.length !== 2) throw new Error("Usage: study:top-up-release-delay-profile -- QQQ_PROFILE_REPORT.json SOUTHERN_PROFILE_REPORT.json");
  const input = files.map((file) => readFileSync(file, "utf8"));
  console.log(JSON.stringify({ ...auditReleaseDelayProfiles(...input.map((file) => JSON.parse(file))),
    inputSha256: input.map(digest) }, null, 2));
} catch (error) {
  console.error("Release profile study failed:", error.message);
  process.exitCode = 1;
}
