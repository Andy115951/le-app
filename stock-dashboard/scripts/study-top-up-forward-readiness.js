const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { buildForwardReadiness, buildMarketForwardReadiness } = require("../lib/top-up-forward-readiness");
const { readForwardArchive } = require("../lib/top-up-forward-archive");
const { parseFredNdxCsv, digest } = require("../lib/top-up-forward");

const root = join(__dirname, "..");
const read = (file) => readFileSync(file, "utf8");
const json = (file) => JSON.parse(read(file));
const protocol = (name) => json(join(root, "research-protocols", name + ".json"));
const fingerprint = (file) => digest(read(join(root, file)).replace(/\r\n/g, "\n"));
const fileSet = (files) => digest(JSON.stringify(files.map((file) => [file, fingerprint(file)])));
const shared = ["lib/drawdown-vxn-study.js", "lib/extra-allocation-study.js", "lib/qdii-top-up-study.js",
  "lib/top-up-forward.js", "lib/top-up-trend-study.js"];
const normalizedFiles = ["lib/qdii-southern-normalized-forward.js", "lib/top-up-normalized-signal.js",
  "lib/top-up-short-wait.js", "lib/top-up-burst-study.js"];

function verifyMarketPins(feed, localDip) {
  const v2 = ["lib/drawdown-vxn-study.js", "lib/drawdown-vxn-top-up-study.js", ...shared.slice(1), "lib/top-up-policy-study.js",
    "lib/top-up-local-forward.js", "scripts/study-top-up-local-forward.js"];
  if (feed.implementationSha256 !== fileSet([...shared, "scripts/study-top-up-forward.js"]) ||
      localDip.implementationSha256 !== fileSet(v2) ||
      localDip.feedProtocolSha256 !== digest(JSON.stringify(feed))) {
    throw new Error("A market implementation or feed no longer matches its frozen protocol");
  }
}

function verifyFundPins(feed, cathay, southern, postDrop, normalized, pullback) {
  const { implementationDigest } = require("./study-qdii-forward-shadow");
  const { implementationDigest: postDropImplementation } = require("./study-qdii-southern-post-drop-forward");
  const { implementationDigest: pullbackImplementation } = require("./study-qdii-southern-pullback-forward");
  const base = implementationDigest(), feedSha = digest(JSON.stringify(feed));
  if (cathay.feedProtocolSha256 !== feedSha || southern.feedProtocolSha256 !== feedSha ||
      cathay.implementationSha256 !== base ||
      southern.implementationSha256 !== digest(JSON.stringify([base, fingerprint("lib/qdii-southern-shadow.js")])) ||
      postDrop.implementationSha256 !== postDropImplementation() || postDrop.parentProtocolSha256 !== digest(JSON.stringify(southern)) ||
      normalized.implementationSha256 !== fileSet(normalizedFiles) ||
      normalized.parentProtocolSha256 !== digest(JSON.stringify(southern)) ||
      pullback.implementationSha256 !== pullbackImplementation() || pullback.parentProtocolSha256 !== digest(JSON.stringify(southern))) {
    throw new Error("An implementation or feed no longer matches its frozen protocol");
  }
}

function run(args) {
  const marketOnly = args.length === 1 && args[0] === "--market-only";
  const normalizedDetail = args.length === 1 && args[0] === "--normalized-detail";
  const captureLineage = args.length === 1 && args[0] === "--capture-lineage";
  const captureCutoffTiming = args[0] === "--capture-cutoff-timing" && [3, 4].includes(args.length) &&
    args.slice(1).every((arg) => !arg.startsWith("--"));
  const [csvPath, calendarPath, ...extra] = marketOnly || normalizedDetail || captureLineage || captureCutoffTiming ? [] : args;
  if (extra.length || args.some((arg) => arg.startsWith("--") && !marketOnly && !normalizedDetail && !captureLineage && !captureCutoffTiming)) {
    throw new Error("Usage: study:top-up-forward-readiness -- [FRED-NASDAQ100.csv] [calendar-extension.json], " +
      "--market-only, --normalized-detail, --capture-lineage, or --capture-cutoff-timing FROM THROUGH [HH:MM]");
  }
  const location = join(root, ".local-research");
  const feed = protocol("top-up-forward-v1"), localDip = protocol("top-up-local-forward-v2");
  verifyMarketPins(feed, localDip);
  const asOf = new Date().toISOString();
  let journal;
  try { journal = json(join(location, "top-up-forward-v1.journal.json")); } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const directory = join(location, "forward-evidence");
  const { market: archivedMarket, calendarExtension: archivedCalendar, ...marketArchive } = readForwardArchive({
    directory, journal, feed, localDip
  });
  if (marketOnly && !archivedMarket) {
    throw new Error("Market-only readiness requires a verified archive of the latest capture");
  }
  if (!csvPath && !archivedMarket) {
    throw new Error("No verified archive for the latest capture; pass a local FRED CSV or use the existing refresh command");
  }
  if (marketOnly) {
    const report = buildMarketForwardReadiness({ feed, localDip, journal, market: archivedMarket,
      calendarExtension: archivedCalendar, asOf });
    console.log(JSON.stringify({ ...report, archive: marketArchive }, null, 2));
    return;
  }
  // The offline index replay must work without any of the fund-specific modules.
  const { auditCaptureLineage, auditSavedCaptureInputs } = require("../lib/top-up-capture-lineage-audit");
  const { auditCaptureCutoffTiming } = require("../lib/top-up-capture-cutoff-timing");
  const { auditCathayArchive } = require("../lib/qdii-cathay-close-audit");
  const { priorCloseCalendar } = require("../lib/qdii-prior-close");
  const { readSourcePrefix } = require("../lib/qdii-forward-sources");
  const names = ["qdii-forward-shadow-v1", "qdii-southern-i-forward-shadow-v1"];
  const [cathay, southern] = names.map(protocol);
  const postDrop = protocol("qdii-southern-post-drop-forward-v1");
  const normalized = protocol("qdii-southern-normalized-forward-v1");
  const pullback = protocol("qdii-southern-pullback-forward-v1");
  verifyFundPins(feed, cathay, southern, postDrop, normalized, pullback);
  const qdiiArchives = [cathay, southern].map((p, i) => ({ protocol: p,
    archive: readSourcePrefix({ directory: join(location, names[i]), protocol: p, asOf }) }));
  const market = csvPath ? parseFredNdxCsv(read(csvPath)) : archivedMarket;
  const calendarExtension = csvPath ? json(calendarPath ??
    join(root, "research-protocols", "nasdaq-calendar-extension-2027.json")) : archivedCalendar;
  const verifiedArchive = { ...marketArchive, calendarExtension: archivedCalendar };
  let captureHistory;
  if (!csvPath && marketArchive.status === "verified_offline_replay") {
    try {
      captureHistory = auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive });
    } catch (error) {
      if (captureLineage || captureCutoffTiming) throw error;
      // The optional source-link diagnostic must not convert a replay into a score change.
    }
  }
  const report = buildForwardReadiness({ feed, localDip, journal, market, asOf, calendarExtension, qdiiArchives, captureHistory,
    screen: { postDrop, normalized, pullback, normalizedDetail, archiveVerified: !csvPath && marketArchive.status === "verified_offline_replay" } });
  if (captureLineage || captureCutoffTiming) {
    captureHistory ??= auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive });
    const result = captureCutoffTiming ? auditCaptureCutoffTiming({ from: args[1], through: args[2], hypotheticalCutoff: args[3],
      asOf, market, captures: captureHistory, receipts: qdiiArchives[1].archive.receipts,
      calendar: { calendarVerifiedThrough: report.market.calendarVerifiedThrough,
        closedDates: [...feed.calendar.closedDates, ...(archivedCalendar?.closedDates ?? [])] } }) :
      { asOf, ...auditCaptureLineage({ captureHistory, market, qdiiArchives }) };
    console.log(JSON.stringify(result, null, 2));
  } else if (normalizedDetail) {
    if (!report.normalizedReport) throw new Error("The normalized-drop report needs a complete verified source prefix");
    console.log(JSON.stringify({ ...report.normalizedReport, asOf, feedCaptureSha256: journal.captures.at(-1).hash }, null, 2));
  } else {
    report.market.inputSource = csvPath ? "supplied_csv" : "verified_local_archive";
    report.market.archive = marketArchive;
    if (!csvPath && marketArchive.status === "verified_offline_replay") report.cathayAttachedCloseAudit = auditCathayArchive({
      directory: join(location, names[0]), protocol: cathay, archive: qdiiArchives[0].archive, asOf,
      calendar: priorCloseCalendar(archivedCalendar)
    });
    console.log(JSON.stringify(report, null, 2));
  }
}

try {
  run(process.argv.slice(2));
} catch (error) {
  console.error("Forward readiness check failed:", error.message);
  process.exitCode = 1;
}
