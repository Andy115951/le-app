const { readFileSync } = require("node:fs");
const { digest } = require("../lib/top-up-forward");
const { auditQqqQdiiReleaseMix } = require("../lib/qqq-qdii-release-mix");

try {
  const files = process.argv.slice(2);
  if (files.length !== 2) throw new Error("Usage: study:qqq-qdii-release-mix -- QQQ_MIXTURE_REPORT.json SOUTHERN_MIXTURE_REPORT.json");
  const bytes = files.map((file) => readFileSync(file, "utf8"));
  console.log(JSON.stringify({ ...auditQqqQdiiReleaseMix(...bytes.map((input) => JSON.parse(input))),
    inputSha256: bytes.map(digest) }, null, 2));
} catch (error) {
  console.error("QQQ and QDII release mixture audit failed:", error.message);
  process.exitCode = 1;
}
