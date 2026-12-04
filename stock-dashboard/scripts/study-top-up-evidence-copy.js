const { lstatSync, mkdirSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { snapshotPortableEvidence, verifyPortableEvidence } = require("../lib/top-up-portable-evidence");
const feed = require("../research-protocols/top-up-forward-v1.json");
const localDip = require("../research-protocols/top-up-local-forward-v2.json");
const cathay = require("../research-protocols/qdii-forward-shadow-v1.json");
const southern = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

const local = join(__dirname, "..", ".local-research");

try {
  const [action, argument, ...extra] = process.argv.slice(2);
  if (!argument || extra.length || !["snapshot", "verify"].includes(action)) {
    throw new Error("Usage: study:top-up-evidence-copy -- snapshot LOCAL_NAME | verify LOCAL_COPY_DIRECTORY");
  }
  const options = { feed, localDip, asOf: new Date().toISOString(), cohorts: [
    { protocol: cathay, directoryName: "qdii-forward-shadow-v1" },
    { protocol: southern, directoryName: "qdii-southern-i-forward-shadow-v1" }
  ] };
  if (action === "verify") console.log(JSON.stringify(verifyPortableEvidence(resolve(argument), options), null, 2));
  else {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(argument)) throw new Error("Use an ordinary short name for the ignored local copy");
    const parent = join(local, "evidence-copies");
    if (!lstatSync(local).isDirectory()) throw new Error("Use the real local research directory");
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    if (!lstatSync(parent).isDirectory()) throw new Error("Use a real local evidence-copy directory");
    const copy = join(parent, argument);
    console.log(JSON.stringify({ copy, ...snapshotPortableEvidence(local, copy, options) }, null, 2));
  }
} catch (error) {
  console.error("Portable research evidence failed:", error.message);
  process.exitCode = 1;
}
