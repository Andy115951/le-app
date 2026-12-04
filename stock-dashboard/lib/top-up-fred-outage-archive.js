const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { isDate } = require("./drawdown-vxn-study");
const { digest } = require("./top-up-forward");
const { readForwardArchive } = require("./top-up-forward-archive");

function readBoundArtifact(directory, sha256, ext) {
  if (!/^[0-9a-f]{64}$/.test(sha256 ?? "")) throw new Error("Invalid artifact hash in the verified archive");
  const bytes = readFileSync(join(directory, sha256 + ext));
  if (digest(bytes) !== sha256) throw new Error("Verified archive artifact changed after replay");
  return bytes;
}

function readEligibleArchive({ directory, journal, feed, localDip, asOf, through }, exact = false) {
  if (!isDate(through) || typeof asOf !== "string" || !Number.isFinite(Date.parse(asOf)) || new Date(asOf).toISOString() !== asOf) {
    throw new Error("Use a bounded collection date and a canonical capture timestamp");
  }
  const archive = readForwardArchive({ directory, journal, feed, localDip });
  const capture = journal?.captures?.at(-1);
  if (archive.status !== "verified_offline_replay" || capture.capturedAt > asOf || archive.through > through ||
      (exact && archive.through !== through)) return null;
  const record = JSON.parse(readBoundArtifact(join(directory, "validated"), archive.recordSha256, ".json"));
  return { bytes: readBoundArtifact(join(directory, "inputs"), record.csvSha256, ".csv"), through: archive.through,
    capturedAt: capture.capturedAt, archivedEvidenceSha256: archive.recordSha256 };
}

function readVerifiedArchivedCsv(options) {
  const found = readEligibleArchive(options);
  if (!found) throw new Error("No eligible source-verified prior archive for this collection window");
  return found.bytes;
}

const findExactVerifiedArchivedClose = (options) => readEligibleArchive(options, true);

module.exports = { readVerifiedArchivedCsv, findExactVerifiedArchivedClose };
