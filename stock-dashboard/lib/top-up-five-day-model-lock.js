const { closeSync, constants, fstatSync, openSync, readFileSync, mkdirSync, mkdtempSync, linkSync, writeFileSync, rmSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { fitRelativeCheckpointYear, waitDecision } = require("./top-up-five-day-relative-fit");
const { prepareAlertProxy } = require("./qdii-alert-long-history");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { digest } = require("./top-up-forward");
const { isDate } = require("./drawdown-vxn-study");

const SHA = /^[a-f0-9]{64}$/;
const modelFiles = ["lib/top-up-five-day-model-lock.js", "lib/top-up-five-day-relative-fit.js", "lib/top-up-entry-payoff.js",
  "lib/top-up-payoff-queue.js", "lib/top-up-relative-volatility.js", "lib/top-up-vxn-five-day.js", "lib/top-up-vxn-short.js",
  "lib/drawdown-vxn-study.js", "lib/vxn-trend.mjs", "lib/qdii-alert-long-history.js", "lib/qdii-nav-basis.js",
  "lib/qdii-southern-terms-replay.js", "lib/top-up-short-wait.js", "lib/top-up-burst-study.js", "lib/top-up-forward.js",
  "scripts/study-top-up-five-day-lock.mjs"];
const hash = (value) => digest(JSON.stringify(value));
const utc = (time) => typeof time === "string" && Number.isFinite(Date.parse(time)) && new Date(time).toISOString() === time;
const shanghai = (time) => new Date(Date.parse(time) + 8 * 3600000).toISOString().slice(0, 10);
const boundary = ({ fundingYear }) => fundingYear + "-01-01";
const finite = (values, size) => Array.isArray(values) && values.length === size && values.every(Number.isFinite);

function modelShape(stats, width, lots) {
  return stats?.trainingLots === lots && finite(stats.center, width) && finite(stats.scale, width) &&
    stats.scale.every((n) => n > 0) && finite(stats.intercepts, 2) &&
    Array.isArray(stats.coefficients) && stats.coefficients.length === 2 &&
    stats.coefficients.every((row) => finite(row, width));
}

function fingerprint(read) {
  return hash(modelFiles.map((file) => [file, digest(read(file).replace(/\r\n/g, "\n"))]));
}

function fitModelBooks({ spec, protocol, nav, market, vxn, vix, through }) {
  const filtered = (rows) => rows.filter(({ date }) => date <= through);
  const { rows, market: sessions } = prepareAlertProxy({
    history: { ...nav, rows: filtered(nav.rows), through, distributions: filtered(nav.distributions) },
    market: filtered(market), from: spec.trainingFrom, through
  });
  const dealing = configureCapacity(rows.map((row, index) => ({ ...row, index })), protocol, spec.trainingCapacity);
  return spec.budgetCents.map((budgetCents) => fitRelativeCheckpointYear({ rows: dealing, market: sessions,
    from: spec.trainingFrom, vxn: filtered(vxn), vix: filtered(vix), protocol, budgetCents, year: spec.fundingYear }));
}

function validate({ record, spec, protocol, implementationSha256, asOf }) {
  const { sha256, ...payload } = record;
  if (!utc(asOf) || !utc(payload.recordedAt) || payload.recordedAt > asOf ||
      shanghai(payload.recordedAt) >= spec.start || payload.recordedAt < protocol.frozenAt ||
      payload.modelId !== spec.id || payload.start !== spec.start || payload.fundingYear !== spec.fundingYear ||
      payload.trainingThrough !== spec.trainingThrough ||
      payload.specSha256 !== hash(spec) || payload.parentSha256 !== hash(protocol) ||
      !SHA.test(implementationSha256) || payload.implementationSha256 !== implementationSha256 ||
      !SHA.test(sha256) || hash(payload) !== sha256 ||
      JSON.stringify(payload.models?.map(({ budgetCents }) => budgetCents)) !== JSON.stringify(spec.budgetCents) ||
      !["market", "nav", "vxn", "vix"].every((key) => SHA.test(payload.inputSha256?.[key]))) {
    throw new Error("Checkpoint lock does not match its original implementation, inputs or pre-start time");
  }
  for (const { initial, checkpoints } of payload.models) {
    if (!Array.isArray(checkpoints) || checkpoints.length !== 4 || checkpoints.some(({ offset }, i) => offset !== i + 1) ||
        [initial, ...checkpoints].some(({ lastAvailable, trainingLots, fitted }, i) =>
          !isDate(lastAvailable) || lastAvailable >= boundary(spec) || !Number.isSafeInteger(trainingLots) || trainingLots < 1 ||
          !modelShape(fitted?.withRelative, 6, trainingLots) || (i > 0 && !modelShape(fitted?.price, 4, trainingLots)))) {
      throw new Error("All checkpoint fits must use settled earlier labels");
    }
  }
  return record;
}

function seal({ spec, protocol, models, inputSha256, implementationSha256, recordedAt }) {
  const payload = { modelId: spec.id, start: spec.start, recordedAt, fundingYear: spec.fundingYear, trainingThrough: spec.trainingThrough,
    specSha256: hash(spec), parentSha256: hash(protocol), implementationSha256, inputSha256, models };
  return validate({ record: { ...payload, sha256: hash(payload) }, spec, protocol, implementationSha256, asOf: recordedAt });
}

function recordOnce(path, record) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(dirname(path), ".checkpoint-lock-"));
  try {
    const temp = join(stage, "record.json");
    writeFileSync(temp, JSON.stringify(record) + "\n", { flag: "wx", mode: 0o600 });
    linkSync(temp, path);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function readLock(path, validators) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 1 || stat.size > 64 * 1024) throw new Error("Expected bounded local checkpoint lock");
    return validate({ record: JSON.parse(readFileSync(fd, "utf8")), ...validators });
  } finally { closeSync(fd); }
}

function scoreLockedDay(record, { fundingDate, budgetCents, offset, price, ranks, policy }) {
  if (!isDate(fundingDate) || fundingDate < record.start || fundingDate.slice(0, 4) !== String(record.fundingYear) ||
      !Number.isInteger(offset) || offset < 0 || offset > 5 || !["price", "withRelative"].includes(policy)) {
    throw new Error("Use a locked funding year, checkpoint offset 0-5 and a paired policy");
  }
  const model = record.models.find((row) => row.budgetCents === budgetCents);
  if (!model) throw new Error("Amount is not one of the locked research lots");
  if (offset === 5) return { keepWaiting: false, reason: "deadline" };
  if (!finite(price, 4) || !finite(ranks, 2) || !ranks.every((r) => r >= 0 && r <= 100)) {
    return { keepWaiting: false, reason: "missing_paired_features" };
  }
  const choice = offset ? policy : "withRelative";
  const fit = offset ? model.checkpoints[offset - 1] : model.initial;
  return { keepWaiting: waitDecision(choice, { price, withRelative: [...price, ...ranks] }, fit) > 0, reason: "locked_fit" };
}

module.exports = { fingerprint, fitModelBooks, seal, recordOnce, readLock, scoreLockedDay };
