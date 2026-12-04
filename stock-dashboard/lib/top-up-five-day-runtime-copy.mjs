import { closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync,
  rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { readExecutionLock } from "./top-up-five-day-execution-lock.mjs";
import forward from "./top-up-forward.js";

const SHA = /^[a-f0-9]{64}$/;
const FILE_LIMIT = 512 * 1024;
const MANIFEST = "runtime-manifest.json";
const OBSERVER = "scripts/study-top-up-five-day-observe.mjs";
const runtimeMajor = () => Number(process.versions.node.split(".")[0]);
const hash = (value) => forward.digest(JSON.stringify(value));
const digestText = (bytes) => forward.digest(bytes.toString("utf8").replace(/\r\n/g, "\n"));
const validPath = (path) => /^(?:lib|scripts|research-protocols)\/[a-zA-Z0-9_./-]+$/.test(path) &&
  !path.split("/").some((part) => ["", ".", ".."].includes(part)) && /\.(?:js|mjs|json)$/.test(path);

function readRegular(file, max = FILE_LIMIT) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > max) throw new Error("Runtime files must be bounded regular files without symbolic links");
    const bytes = readFileSync(fd);
    if (bytes.length !== stat.size) throw new Error("Runtime file size changed during verification");
    return bytes;
  } finally { closeSync(fd); }
}

function validateManifest(entries) {
  if (!Array.isArray(entries) || !entries.length || entries.length > 250 ||
      entries.some((row, i) => !Array.isArray(row) || row.length !== 2 || !validPath(row[0]) || !SHA.test(row[1]) ||
        (i > 0 && entries[i - 1][0] >= row[0])) || !entries.some(([name]) => name === OBSERVER)) {
    throw new Error("Invalid observer runtime manifest");
  }
}

function checkedRegistration({ evidenceDir, id, entries, asOf }) {
  if (!/^[a-z0-9-]+$/.test(id) || !lstatSync(evidenceDir).isDirectory()) throw new Error("Use a real local evidence directory");
  const model = JSON.parse(readRegular(join(evidenceDir, id + ".model.json"), 64 * 1024));
  const { sha256, ...payload } = model;
  if (!SHA.test(sha256) || hash(payload) !== sha256 || model.modelId !== id) throw new Error("The original model record no longer matches");
  return readExecutionLock(join(evidenceDir, id + ".scoring.json"), { model, manifest: entries, asOf, runtimeMajor: runtimeMajor() });
}

function inventory(path, prefix = "") {
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name;
    if (entry.isFile()) return [name];
    if (entry.isDirectory()) return inventory(join(path, entry.name), name + "/");
    throw new Error("The runtime copy must not contain symbolic links or special files");
  });
}

function readSourceSet(base, entries) {
  const contents = new Map();
  for (const [name, expected] of entries) {
    const bytes = readRegular(join(base, name));
    if (digestText(bytes) !== expected) throw new Error("A runtime file no longer matches the registered implementation: " + name);
    contents.set(name, bytes);
  }
  return contents;
}

function install(target, contents) {
  for (const [name, bytes] of contents) {
    const dest = join(target, name);
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
    writeFileSync(dest, bytes, { flag: "wx", mode: 0o600 });
  }
}

function verifyCopy({ copy, evidenceDir, id, asOf }) {
  if (!lstatSync(copy).isDirectory()) throw new Error("Use a real runtime copy directory");
  const packet = JSON.parse(readRegular(join(copy, MANIFEST), 64 * 1024));
  const { version, files, scoringLockSha256 } = packet;
  validateManifest(files);
  const expected = [MANIFEST, ...files.map(([name]) => name)].sort();
  if (version !== 1 || !SHA.test(scoringLockSha256) || JSON.stringify(inventory(copy).sort()) !== JSON.stringify(expected)) {
    throw new Error("Unexpected local files in the source-only runtime copy");
  }
  const registration = checkedRegistration({ evidenceDir, id, entries: files, asOf });
  if (registration.sha256 !== scoringLockSha256) throw new Error("The runtime copy does not match the active scoring registration");
  return { registration, contents: readSourceSet(copy, files) };
}

export function snapshotRuntime({ project, copy, evidenceDir, id, entries, asOf }) {
  validateManifest(entries);
  const registration = checkedRegistration({ evidenceDir, id, entries, asOf });
  const contents = readSourceSet(project, entries);
  mkdirSync(copy, { mode: 0o700 });
  try {
    install(copy, contents);
    install(copy, [[MANIFEST, Buffer.from(JSON.stringify({ version: 1, scoringLockSha256: registration.sha256, files: entries }) + "\n")]]);
    verifyCopy({ copy, evidenceDir, id, asOf });
  } catch (error) {
    rmSync(copy, { force: true, recursive: true });
    throw error;
  }
  return { status: "verified_source_only_snapshot", files: entries.length, writesEvidence: false };
}

export function replayRuntime({ copy, evidenceDir, id, asOf }) {
  const { registration, contents } = verifyCopy({ copy, evidenceDir, id, asOf });
  const scratch = mkdtempSync(join(tmpdir(), "checkpoint-runtime-"));
  try {
    install(scratch, contents);
    symlinkSync(evidenceDir, join(scratch, ".local-research"), "junction");
    const report = JSON.parse(execFileSync(process.execPath, [join(scratch, OBSERVER)], { encoding: "utf8", timeout: 20000,
      maxBuffer: 512 * 1024, env: { TZ: "UTC" }, cwd: scratch }));
    if (report.scoringRegistration?.scoringLockSha256 !== registration.sha256 || report.authorizesChange !== false) {
      throw new Error("Isolated observer did not reproduce the original scoring registration");
    }
    return report;
  } finally {
    rmSync(scratch, { force: true, recursive: true });
  }
}
