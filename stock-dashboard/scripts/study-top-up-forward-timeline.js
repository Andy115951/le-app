const { execFileSync } = require("node:child_process");
const { join } = require("node:path");
const { buildForwardTimeline } = require("../lib/top-up-forward-timeline");
const feed = require("../research-protocols/top-up-forward-v1.json");
const localDip = require("../research-protocols/top-up-local-forward-v2.json");
const cathay = require("../research-protocols/qdii-forward-shadow-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const postDrop = require("../research-protocols/qdii-southern-post-drop-forward-v1.json");
const normalized = require("../research-protocols/qdii-southern-normalized-forward-v1.json");
const pullback = require("../research-protocols/qdii-southern-pullback-forward-v1.json");

const spec = ({ id, start, gate, primaryMonths }, tailSessions, lastPayday = 1) =>
  ({ id, start, months: gate?.primaryMonths ?? primaryMonths, tailSessions, lastPayday });

try {
  if (process.argv.length !== 2) throw new Error("This read-only command accepts no arguments");
  const { asOf, evidenceGate } = JSON.parse(execFileSync(process.execPath, [join(__dirname, "study-top-up-forward-readiness.js")], {
    encoding: "utf8", timeout: 30_000, maxBuffer: 512 * 1024, stdio: ["ignore", "pipe", "pipe"]
  }));
  const result = buildForwardTimeline(evidenceGate, {
    indexReview: spec(feed, feed.settings.waitSessions),
    indexDip: spec(localDip, localDip.rule.waitSessions),
    cathay: spec(cathay, cathay.waitSessions),
    southern: spec(southern, southern.waitSessions),
    southernPostDrop: spec(postDrop, postDrop.markAfterSessions),
    southernNormalized: spec(normalized, normalized.markAfterSessions, normalized.fundingDayShanghai),
    southernPullback: spec(pullback, pullback.tailWait + pullback.settlementBuffer, Math.max(...pullback.paydays))
  });
  console.log(JSON.stringify({ asOf, ...result }, null, 2));
} catch (error) {
  console.error("Forward timeline check failed:", error.message);
  process.exitCode = 1;
}
