import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import forward from "./top-up-forward.js";

const SHA = /^[a-f0-9]{64}$/;
const utc = (time) => typeof time === "string" && Number.isFinite(Date.parse(time)) && new Date(time).toISOString() === time;
const localDay = (time) => new Date(Date.parse(time) + 8 * 3600000).toISOString().slice(0, 10);
const hash = (input) => forward.digest(JSON.stringify(input));

export function executionManifest({ root, modules, fixedFiles, read = (file) => readFileSync(file, "utf8") }) {
  const files = new Set(fixedFiles);
  const visited = new Set();
  const visit = (module) => {
    if (!module?.filename) throw new Error("Cannot identify a required observer dependency");
    if (visited.has(module.filename)) return;
    visited.add(module.filename);
    files.add(relative(root, module.filename).split(sep).join("/"));
    for (const child of module.children) visit(child);
  };
  modules.forEach(visit);
  return [...files].sort().map((name) => {
    if (!/^[a-zA-Z0-9_./-]+$/.test(name) || isAbsolute(name) || name.split("/").some((part) => ["", ".", ".."].includes(part)) ||
        !/^(?:lib|scripts|research-protocols)\//.test(name)) throw new Error("Observer dependencies must be public project files");
    return [name, forward.digest(read(join(root, name)).replace(/\r\n/g, "\n"))];
  });
}

export function createExecutionLock({ model, manifest, recordedAt, runtimeMajor }) {
  const payload = { version: 1, modelSha256: model.sha256, start: model.start, recordedAt, runtimeMajor,
    executionSha256: hash(manifest), fileCount: manifest.length };
  return verifyExecutionLock({ record: { ...payload, sha256: hash(payload) }, model, manifest, asOf: recordedAt, runtimeMajor });
}

export function verifyExecutionLock({ record, model, manifest, asOf, runtimeMajor }) {
  const { sha256, ...payload } = record ?? {};
  if (!utc(asOf) || !utc(payload.recordedAt) || payload.recordedAt > asOf ||
      payload.recordedAt < model.recordedAt || localDay(payload.recordedAt) >= model.start ||
      payload.version !== 1 || payload.start !== model.start || !SHA.test(model.sha256) || payload.modelSha256 !== model.sha256 ||
      !Number.isSafeInteger(runtimeMajor) || payload.runtimeMajor !== runtimeMajor ||
      !Array.isArray(manifest) || !manifest.length || payload.fileCount !== manifest.length ||
      payload.executionSha256 !== hash(manifest) || !SHA.test(sha256) || hash(payload) !== sha256) {
    throw new Error("Scoring implementation or runtime is not the one registered before the observation window");
  }
  return record;
}

export function readExecutionLock(path, validation) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > 4096) throw new Error("Expected a bounded local scoring lock");
    return verifyExecutionLock({ ...validation, record: JSON.parse(readFileSync(fd, "utf8")) });
  } finally { closeSync(fd); }
}
