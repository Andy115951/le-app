const { readFileSync } = require("node:fs");
const { digest, parseFredNdxCsv } = require("../lib/top-up-forward");
const { parseDexchusCsv } = require("../lib/top-up-fx-attribution");
const { qdiiReviewDelayProfiles } = require("../lib/qdii-review-delay-profiles");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { buildPreQqqProfiles, auditPreQqqTransfer, auditJointHistoricalEras } = require("../lib/top-up-pre-qqq-transfer");
const { southernReplayNav } = require("../lib/top-up-depth-speed-southern");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const args = process.argv.slice(2);
  const modes = ["--two-era", "--state-gate", "--depth-speed", "--depth-speed-queue", "--depth-speed-placebo",
    "--depth-speed-quota-shock", "--depth-speed-quota-frontier", "--depth-speed-quota-reliability",
    "--depth-speed-quota-settlement", "--depth-speed-quota-friction", "--depth-speed-quota-nav-band"];
  const rawSouthern = args.length === 9 && ["--depth-speed-southern", "--depth-speed-merge-guard"].includes(args[7]);
  const mode = rawSouthern ? args[7] : args.length === 8 && modes.includes(args.at(-1)) ? args.at(-1) : null;
  if (args.length !== 7 && !mode) throw new Error(`Usage: study:top-up-pre-qqq -- NASDAQ100.csv DEXCHUS.csv QQQ_PROFILE_REPORT.json SOUTHERN_PROFILE_REPORT.json CATHAY_NAV.json GUANGFA_NAV.json DACHENG_NAV.json [${modes.join("|")}|--depth-speed-southern SOUTHERN_RAW_NAV.json|--depth-speed-merge-guard SOUTHERN_RAW_NAV.json]`);
  const files = args.slice(0, 7);
  const input = files.map((file) => readFileSync(file, "utf8"));
  const market = parseFredNdxCsv(input[0]).filter(({ date }) => date !== "2019-04-19");
  const rates = parseDexchusCsv(input[1]);
  const [qqq, southern] = input.slice(2, 4).map((bytes) => JSON.parse(bytes));
  if (qqq.fxInputSha256 !== digest(input[1])) throw new Error("QQQ and the pre-ETF fit must use the same frozen FX snapshot");
  const nav = Object.fromEntries(["cathay", "guangfa", "dacheng"].map((name, i) =>
    [name, prepareQdiiNavBasis(JSON.parse(input[i + 4])).series]));
  const speedPlacebo = mode === "--depth-speed-placebo";
  const quotaShock = mode?.startsWith("--depth-speed-quota-") ? mode.slice("--depth-speed-quota-".length) : false;
  const queueProtocol = mode === "--depth-speed-queue" || speedPlacebo || quotaShock ? protocol : undefined;
  const calendarGuard = mode === "--depth-speed-merge-guard";
  const raw = rawSouthern ? readFileSync(args[8], "utf8") : null;
  const southernExecution = raw === null ? undefined : { nav: southernReplayNav(JSON.parse(raw)), protocol,
    terms: [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`)) };
  if (southernExecution && (southern.inputSha256?.nav !== digest(JSON.stringify(southernExecution.nav)) ||
    southern.inputSha256?.terms !== digest(JSON.stringify(southernExecution.terms)))) {
    throw new Error("Southern raw NAV and terms must match the original priced profile");
  }
  const funds = qdiiReviewDelayProfiles({ through: qqq.through, protocol, market: market.filter(({ date }) => date <= qqq.through),
    funds: nav, includeReplayPanels: Boolean(queueProtocol) || calendarGuard });
  const older = buildPreQqqProfiles(market, rates, protocol);
  const audit = mode ? auditJointHistoricalEras : auditPreQqqTransfer;
  console.log(JSON.stringify({ ...audit(older, qqq, southern, funds, { marketForGate: mode === "--state-gate" ? market : null,
    marketForSpeed: mode?.startsWith("--depth-speed") ? market : null, queueProtocol, southernExecution, calendarGuard, speedPlacebo, quotaShock }),
    inputSha256: input.map(digest), ...(southernExecution ? { southernRawSha256: digest(raw),
      southernTermsSha256: digest(JSON.stringify(southernExecution.terms)) } : {}) }, null, 2));
} catch (error) {
  console.error("Pre-QQQ transfer failed:", error.message);
  process.exitCode = 1;
}
