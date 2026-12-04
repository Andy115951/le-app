const { readFileSync } = require("node:fs");
const { replayQdiiExtra } = require("../lib/qdii-realized-replay");

try {
  const [path, ...extra] = process.argv.slice(2);
  if (!path || extra.length) throw new Error("Usage: npm run study:qdii-realized -- <local-replay.json>");
  let config;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new Error("Could not read a valid UTF-8 JSON replay file");
  }
  console.log(JSON.stringify(replayQdiiExtra(config), null, 2));
} catch (error) {
  console.error("QDII extra-cash replay failed:", error.message);
  process.exitCode = 1;
}
