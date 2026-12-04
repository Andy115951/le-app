const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { readSourcePrefix } = require("../lib/qdii-forward-sources");
const { checkSouthernNav, southernDistributionsAsOf, fetchSouthernNav } = require("../lib/qdii-southern-nav-check");
const { prepareSouthernNavQueue } = require("../lib/qdii-southern-nav-queue");

const root = join(__dirname, "..");
const cohort = "qdii-southern-i-forward-shadow-v1";
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

async function main() {
  const [action, path, targetDate, distributionsPath, ...extra] = process.argv.slice(2);
  const asOf = new Date().toISOString();
  if (action === "fetch" && path && !targetDate) {
    process.stdout.write(await fetchSouthernNav(path, asOf));
    return;
  }
  const directory = join(root, ".local-research", cohort);
  if (action === "backlog" && !targetDate) {
    const protocol = json(join(root, "research-protocols", cohort + ".json"));
    const report = await prepareSouthernNavQueue({ directory, protocol, asOf, localNav: path ? readFileSync(path) : undefined });
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  if (action !== "draft" || !path || !targetDate || extra.length) {
    throw new Error("Usage: study:qdii-southern-nav -- fetch <through> | draft <public-nav.json> <target-date> [distributions.json] | backlog [public-nav.json]");
  }
  const protocol = json(join(root, "research-protocols", cohort + ".json"));
  const { receipts, southernDistributions } = readSourcePrefix({ directory, protocol, asOf });
  const report = checkSouthernNav({ protocol, snapshot: json(path), receipts, asOf, targetDate,
    distributions: southernDistributionsAsOf(southernDistributions, targetDate, distributionsPath ? json(distributionsPath) : []) });
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error("Southern NAV preflight failed:", error.message);
  process.exitCode = 1;
});
