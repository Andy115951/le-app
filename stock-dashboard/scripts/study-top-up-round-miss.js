const { readFileSync } = require("node:fs");
const { digest, parseFredNdxCsv } = require("../lib/top-up-forward");
const { auditRoundMissProfiles } = require("../lib/top-up-round-miss-profiles");
const { qdiiReviewDelayProfiles, assertFundReviewEpisodes, earlierCathayLocalProfile } = require("../lib/qdii-review-delay-profiles");
const { auditFundDelayWalk, auditEarlierCathayWalk } = require("../lib/qdii-review-delay-walk");
const { auditQueueDelayWalk, auditJointQueueDelayWalk } = require("../lib/qdii-review-delay-queue-walk");
const { auditClosureDelayWalk } = require("../lib/qdii-review-delay-outage");
const { expectationPanels } = require("../lib/top-up-expected-delay-profile");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [qqqPath, southernPath, flag, ...fundFiles] = process.argv.slice(2);
  const fundModes = ["--fund-nav", "--fund-nav-walk", "--fund-nav-local-walk", "--fund-nav-queue-walk",
    "--fund-nav-joint-queue-walk", "--fund-nav-headroom-queue-walk", "--fund-nav-outage-queue-walk"];
  if (!qqqPath || !southernPath || (flag !== undefined && (!fundModes.includes(flag) || fundFiles.length !== 4))) {
    throw new Error(`Usage: study:top-up-round-miss -- QQQ_PROFILE_REPORT.json SOUTHERN_PROFILE_REPORT.json [${fundModes.join("|")} NASDAQ100.csv CATHAY_NAV.json GUANGFA_NAV.json DACHENG_NAV.json]`);
  }
  const files = [qqqPath, southernPath, ...fundFiles];
  const input = files.map((file) => readFileSync(file, "utf8"));
  const [qqq, southern] = input.slice(0, 2).map((file) => JSON.parse(file));
  let result;
  if (!flag) result = auditRoundMissProfiles(qqq, southern);
  else {
    const market = parseFredNdxCsv(input[2]).filter(({ date }) => date <= qqq.through && date !== "2019-04-19");
    const nav = Object.fromEntries(["cathay", "guangfa", "dacheng"].map((name, i) =>
      [name, prepareQdiiNavBasis(JSON.parse(input[i + 3])).series]));
    const funds = qdiiReviewDelayProfiles({ through: qqq.through, protocol, market, funds: nav,
      includeReplayPanels: flag.endsWith("queue-walk") });
    if (flag === "--fund-nav") result = auditRoundMissProfiles(qqq, southern, funds);
    else {
      assertFundReviewEpisodes(funds.profiles, expectationPanels(qqq, southern).lateClose);
      if (flag === "--fund-nav-walk") result = auditFundDelayWalk(funds);
      else if (flag === "--fund-nav-queue-walk") result = auditQueueDelayWalk(funds, protocol);
      else if (flag === "--fund-nav-joint-queue-walk") result = auditJointQueueDelayWalk(funds, protocol);
      else if (flag === "--fund-nav-headroom-queue-walk") result = auditJointQueueDelayWalk(funds, protocol, { routeKnownRoom: true });
      else if (flag === "--fund-nav-outage-queue-walk") result = auditClosureDelayWalk(funds, protocol);
      else result = auditEarlierCathayWalk(funds, earlierCathayLocalProfile(market, nav.cathay, protocol, qqq.through));
    }
  }
  console.log(JSON.stringify({ ...result, inputSha256: input.map(digest) }, null, 2));
} catch (error) {
  console.error("Round-dependent cutoff study failed:", error.message);
  process.exitCode = 1;
}
