const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { prepareSouthernDailyPacket } = require("../lib/qdii-southern-daily-packet");
const { findObservedNasdaqEod } = require("../lib/top-up-public-observation");
const { readVerifiedArchivedCsv, findExactVerifiedArchivedClose } = require("../lib/top-up-fred-outage-archive");
const { archiveDownloadedForward } = require("./study-top-up-forward-refresh");

const root = join(__dirname, "..");
const cohort = "qdii-southern-i-forward-shadow-v1";
const json = (p) => JSON.parse(readFileSync(p, "utf8"));
const names = new Set(["--review", "--market", "--calendar", "--nav-date", "--distributions"]);
const flags = new Set(["--nasdaq-eod-fallback", "--save-open-draft", "--archive-fred-before-open", "--prefer-verified-fred",
  "--prefer-observed-nasdaq-eod"]);

async function main() {
  const args = process.argv.slice(2), options = new Map();
  for (let i = 0; i < args.length;) {
    if (flags.has(args[i]) && !options.has(args[i])) {
      options.set(args[i++], true);
      continue;
    }
    if (!names.has(args[i]) || options.has(args[i]) || !args[i + 1] || args[i + 1].startsWith("--")) {
      throw new Error("Usage: study:qdii-southern-daily -- [--review file] [--market CSV] [--calendar file] [--nav-date YYYY-MM-DD] [--distributions file] [--nasdaq-eod-fallback [--prefer-observed-nasdaq-eod]] [--save-open-draft] [--archive-fred-before-open [--prefer-verified-fred]]");
    }
    options.set(args[i], args[i + 1]);
    i += 2;
  }
  if (options.has("--distributions") && !options.has("--nav-date")) throw new Error("Declare --nav-date when checking distributions");
  if (options.has("--save-open-draft") && !options.has("--review")) throw new Error("Supply the same-day --review to save an open draft");
  if (options.has("--prefer-observed-nasdaq-eod") && (!options.has("--nasdaq-eod-fallback") || !options.has("--save-open-draft"))) {
    throw new Error("--prefer-observed-nasdaq-eod needs --review, --save-open-draft and --nasdaq-eod-fallback");
  }
  if (options.has("--archive-fred-before-open") && (!options.has("--save-open-draft") || options.has("--market"))) {
    throw new Error("--archive-fred-before-open needs --review and --save-open-draft and cannot use a local --market file");
  }
  const protocol = json(join(root, "research-protocols", cohort + ".json"));
  const feed = json(join(root, "research-protocols", "top-up-forward-v1.json"));
  if (options.has("--prefer-verified-fred") && !options.has("--archive-fred-before-open")) {
    throw new Error("--prefer-verified-fred needs --archive-fred-before-open");
  }
  const archiveInputs = (bounds) => {
    let journal;
    try { journal = json(join(root, ".local-research", "top-up-forward-v1.journal.json")); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    return { ...bounds, journal, directory: join(root, ".local-research", "forward-evidence"), feed,
      localDip: json(join(root, "research-protocols", "top-up-local-forward-v2.json")) };
  };
  const report = await prepareSouthernDailyPacket({
    ledgerDir: join(root, ".local-research", cohort), protocol, feed,
    calendarBytes: readFileSync(options.get("--calendar") ?? join(root, "research-protocols", "nasdaq-calendar-extension-2027.json")),
    review: options.has("--review") ? json(options.get("--review")) : undefined,
    localMarket: options.has("--market") ? readFileSync(options.get("--market")) : undefined,
    readArchivedMarket: (bounds) => readVerifiedArchivedCsv(archiveInputs(bounds)),
    findCurrentMarket: options.has("--prefer-verified-fred") ? (bounds) => findExactVerifiedArchivedClose(archiveInputs(bounds)) : undefined,
    findObservedEod: options.has("--prefer-observed-nasdaq-eod") ? (bounds) =>
      findObservedNasdaqEod({ ...bounds, directory: join(root, ".local-research", "forward-source-observations") }) : undefined,
    archiveFreshMarket: options.has("--archive-fred-before-open") ? archiveDownloadedForward : undefined,
    navDate: options.get("--nav-date"), distributions: options.has("--distributions") ? json(options.get("--distributions")) : undefined,
    permitNasdaqEod: options.has("--nasdaq-eod-fallback"), saveOpenDraft: options.has("--save-open-draft")
  });
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error("Southern daily source packet failed:", error.message);
  process.exitCode = 1;
});
