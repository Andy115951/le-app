const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { inspectSzseOnshoreArchive } = require("../lib/szse-onshore-cutoff-receipt");
const { planCapture, captureOneQuote } = require("../lib/szse-onshore-cutoff-capture");
const { buildOnshoreCollection } = require("../lib/qdii-southern-onshore-collection");
const { readLocalOnshoreEvidence } = require("./study-qdii-southern-onshore-observer");

async function main() {
  const args = process.argv.slice(2);
  if (args.length === 2 && args[0] === "--inspect") {
    console.log(JSON.stringify(inspectSzseOnshoreArchive(JSON.parse(readFileSync(args[1], "utf8"))), null, 2));
    return;
  }
  const check = args.length === 1 && args[0] === "--check", diagnostic = args.length === 1 && args[0] === "--diagnostic";
  if (args.length && !check && !diagnostic) {
    throw new Error("Usage: node scripts/capture-szse-onshore-cutoff.js [--check | --diagnostic | --inspect local-file.json]");
  }
  const collection = diagnostic ? null : buildOnshoreCollection(readLocalOnshoreEvidence());
  if (check) {
    console.log(JSON.stringify(planCapture(collection, collection.asOf), null, 2));
    return;
  }
  const { artifact, ...observation } = await captureOneQuote({ collection, diagnostic });
  if (!artifact) {
    console.log(JSON.stringify(observation, null, 2));
    return;
  }
  const folder = join(__dirname, "..", ".local-research", "szse-onshore-cutoff", artifact.folder);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const name = `${artifact.archive.receivedAt.replaceAll(":", "-")}.json`;
  writeFileSync(join(folder, name), JSON.stringify(artifact.archive) + "\n", { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify({ ...observation, category: artifact.folder, file: name }, null, 2));
}

main().catch((error) => {
  console.error("SZSE research capture failed:", error.message);
  process.exitCode = 1;
});
