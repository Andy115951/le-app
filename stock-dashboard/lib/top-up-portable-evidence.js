const { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync,
  writeFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");
const { digest } = require("./top-up-forward");
const { readForwardArchive } = require("./top-up-forward-archive");
const { auditCaptureLineage, auditSavedCaptureInputs } = require("./top-up-capture-lineage");
const { readSourcePrefix } = require("./qdii-forward-sources");

const JOURNAL = "top-up-forward-v1.journal.json";
const MARKET = "forward-evidence";
const MANIFEST = "manifest.json";
const SHA = /^[a-f0-9]{64}$/;
const MAX_BYTES = 20 * 1024 * 1024;
const encoded = (value) => Buffer.from(JSON.stringify(value) + "\n");

function assertDirectory(path) {
  if (!lstatSync(path).isDirectory()) throw new Error("Evidence paths must use real directories, not symbolic links");
}

function readRegular(root, path) {
  let directory = root;
  const parts = path.split("/");
  if (parts.some((part) => !/^[a-zA-Z0-9_.-]+$/.test(part) || part === "." || part === "..")) {
    throw new Error("Unexpected portable evidence path");
  }
  assertDirectory(directory);
  for (const part of parts.slice(0, -1)) {
    directory = join(directory, part);
    assertDirectory(directory);
  }
  const fd = openSync(join(directory, parts.at(-1)), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size < 1 || info.size > MAX_BYTES) throw new Error("Evidence must be a bounded regular file");
    const bytes = readFileSync(fd);
    if (bytes.length !== info.size) throw new Error("Evidence size changed while reading");
    return bytes;
  } finally { closeSync(fd); }
}

function inspectEvidence(root, { feed, localDip, cohorts, asOf }) {
  const files = new Map();
  const include = (path, expected) => {
    if (!files.has(path)) files.set(path, readRegular(root, path));
    const bytes = files.get(path);
    if (expected !== undefined && (!SHA.test(expected ?? "") || digest(bytes) !== expected)) {
      throw new Error("Portable evidence does not match its content hash");
    }
    return bytes;
  };
  const journal = JSON.parse(include(JOURNAL));
  const directory = join(root, MARKET);
  assertDirectory(directory);
  assertDirectory(join(directory, "validated"));
  for (const name of readdirSync(join(directory, "validated")).filter((name) => name.endsWith(".json")).sort()) {
    const row = JSON.parse(include(MARKET + "/validated/" + name, name.slice(0, -5)));
    for (const [sha, ext] of [[row.csvSha256, "csv"], [row.calendarSha256, "json"]]) {
      if (!SHA.test(sha ?? "")) throw new Error("Invalid original market archive reference");
      include(MARKET + "/inputs/" + sha + "." + ext, sha);
    }
  }
  const verified = readForwardArchive({ directory, journal, feed, localDip });
  if (verified.status !== "verified_offline_replay" || journal.captures.at(-1)?.capturedAt > asOf) {
    throw new Error("Portable market evidence requires a verified and already captured journal");
  }
  const captureHistory = auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive: verified });
  if (captureHistory.some(({ status, unusableRecords }) => status !== "verified_saved_inputs" || unusableRecords)) {
    throw new Error("One or more historical captures do not have their original verified files");
  }
  const archived = cohorts.map(({ protocol, directoryName: name }) => {
    if (!/^[a-z][a-z0-9-]+$/.test(name)) throw new Error("Use a known evidence cohort directory name");
    const fundDir = join(root, name);
    try { assertDirectory(fundDir); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const archive = readSourcePrefix({ directory: fundDir, protocol, asOf });
    if (archive.firstUnarchived) throw new Error("A fund receipt is missing its verified source packet");
    for (const [i, { hash }] of archive.receipts.entries()) {
      include(name + "/" + String(i + 1).padStart(8, "0") + ".json");
      const packet = JSON.parse(include(name + "/source-receipts/" + hash + ".json"));
      for (const { sha256 } of packet.sources) {
        if (!SHA.test(sha256 ?? "")) throw new Error("Invalid fund source reference");
        include(name + "/source-objects/" + sha256, sha256);
      }
    }
    return { protocol, archive };
  });
  const lineage = auditCaptureLineage({ captureHistory, market: verified.market, qdiiArchives: archived });
  const report = { marketThrough: verified.through, captureCount: captureHistory.length,
    cohorts: archived.map(({ protocol, archive }, i) => ({ id: protocol.id, receipts: archive.archivedReceipts,
      openReceipts: lineage.cohorts[i].openReceipts, linkedMarketCaptures: lineage.cohorts[i].linked,
      lineageStatus: lineage.cohorts[i].status })) };
  const inventory = [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([path, bytes]) => ({ path, sha256: digest(bytes), bytes: bytes.length }));
  return { files, report, inventory };
}

function verifyPortableEvidence(root, options) {
  const manifest = JSON.parse(readRegular(root, MANIFEST));
  const observed = inspectEvidence(root, options);
  if (!encoded(manifest).equals(encoded({ version: 1, inventory: observed.inventory, ...observed.report }))) {
    throw new Error("Portable evidence manifest does not match the complete verified inventory");
  }
  const expected = new Set([MANIFEST, ...observed.files.keys()]);
  const expectedDirs = new Set([...expected].flatMap((path) => {
    const parts = path.split("/");
    return parts.slice(1).map((_, i) => parts.slice(0, i + 1).join("/"));
  }));
  const requireOnlyExpected = (directory, prefix = "") => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isDirectory() && expectedDirs.has(path)) requireOnlyExpected(join(directory, entry.name), path + "/");
      else if (!entry.isFile() || !expected.has(path)) throw new Error("Unexpected extra entry in portable evidence copy");
    }
  };
  requireOnlyExpected(root);
  return { status: "verified_portable_copy_not_a_third_party_timestamp", files: observed.inventory.length, ...observed.report };
}

function snapshotPortableEvidence(source, destination, options) {
  if (resolve(source) === resolve(destination)) throw new Error("Snapshot must never replace the original ledger");
  const before = inspectEvidence(source, options);
  mkdirSync(destination, { mode: 0o700 });
  try {
    for (const [path, bytes] of before.files) {
      const target = join(destination, path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, bytes, { flag: "wx", mode: 0o600 });
    }
    writeFileSync(join(destination, MANIFEST), encoded({ version: 1, inventory: before.inventory, ...before.report }),
      { flag: "wx", mode: 0o600 });
    const result = verifyPortableEvidence(destination, options);
    if (!encoded(inspectEvidence(source, options).inventory).equals(encoded(before.inventory))) {
      throw new Error("Original evidence changed during the snapshot; retry after capture completes");
    }
    return result;
  } catch (error) {
    rmSync(destination, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { snapshotPortableEvidence, verifyPortableEvidence };
