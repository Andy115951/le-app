const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { buildFiveDayIncremental } = require("../lib/top-up-five-day-incremental");
const protocol = require("../research-protocols/qdii-southern-five-day-checkpoint-observer-v1.json");

try {
  if (process.argv.length !== 2) throw new Error("This read-only command accepts no arguments");
  const observation = JSON.parse(execFileSync(process.execPath, [join(__dirname, "study-top-up-five-day-runtime.mjs"), "replay"], {
    encoding: "utf8", timeout: 30_000, maxBuffer: 512 * 1024, stdio: ["ignore", "pipe", "pipe"]
  }));
  console.log(JSON.stringify(buildFiveDayIncremental(observation, protocol), null, 2));
} catch (error) {
  console.error("Five-day incremental check failed:", error.message);
  process.exitCode = 1;
}
