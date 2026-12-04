const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { parseFredNdxCsv, digest } = require("../lib/top-up-forward");
const { buildTopUpLocalForward } = require("../lib/top-up-local-forward");

const root = join(__dirname, "..");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const files = ["lib/drawdown-vxn-study.js", "lib/drawdown-vxn-top-up-study.js", "lib/extra-allocation-study.js",
  "lib/qdii-top-up-study.js", "lib/top-up-forward.js", "lib/top-up-trend-study.js", "lib/top-up-policy-study.js",
  "lib/top-up-local-forward.js", "scripts/study-top-up-local-forward.js"];
const implementationDigest = () => digest(JSON.stringify(files.map((file) =>
  [file, digest(readFileSync(join(root, file), "utf8").replace(/\r\n/g, "\n"))])));

try {
  const [csvPath, extensionPath, ...extra] = process.argv.slice(2);
  if (!csvPath || extra.length) throw new Error("Usage: npm run study:top-up-local-forward -- <FRED-NASDAQ100.csv> [calendar-extension.json]");
  const protocol = json(join(root, "research-protocols", "top-up-local-forward-v2.json"));
  const feedProtocol = json(join(root, "research-protocols", "top-up-forward-v1.json"));
  if (protocol.implementationSha256 !== implementationDigest()) throw new Error("Implementation differs from the frozen v2 protocol");
  const feedJournal = json(join(root, ".local-research", "top-up-forward-v1.journal.json"));
  const market = parseFredNdxCsv(readFileSync(csvPath, "utf8"));
  const calendarExtension = extensionPath ? json(extensionPath) : undefined;
  console.log(JSON.stringify(buildTopUpLocalForward({ protocol, feedProtocol, feedJournal, market, calendarExtension,
    capturedAt: new Date().toISOString() }), null, 2));
} catch (error) {
  console.error("Forward local-dip check failed:", error.message);
  process.exitCode = 1;
}
