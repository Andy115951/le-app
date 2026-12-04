import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import locked from "../lib/top-up-five-day-model-lock.js";
import forward from "../lib/top-up-forward.js";
import volatility from "../lib/top-up-relative-volatility.js";
import { parseVxnCsv } from "../lib/vxn-trend.mjs";

const require = createRequire(import.meta.url);
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const spec = require("../research-protocols/qdii-southern-five-day-checkpoint-observer-v1.json");
const path = fileURLToPath(new URL(`../.local-research/${spec.id}.model.json`, import.meta.url));
const usage = "Usage: study:top-up-five-day-lock -- status | preview|record NDX.csv CATHAY.json VXNCLS.csv VIXCLS.csv";
const describe = (record, status) => ({
  status, modelId: spec.id, fundingYear: spec.fundingYear, start: spec.start, authorizesChange: false,
  ...(record ? { recordedAt: record.recordedAt, modelSha256: record.sha256, trainingThrough: record.trainingThrough,
    fits: record.models.map(({ budgetCents, initial, checkpoints }) => ({ budgetCents,
      trainingLots: [initial, ...checkpoints].map(({ trainingLots }) => trainingLots),
      lastUsableOn: [initial, ...checkpoints].map(({ lastAvailable }) => lastAvailable) })) } : {})
});

try {
  const [action, ...args] = process.argv.slice(2);
  const implementationSha256 = locked.fingerprint((name) => readFileSync(new URL("../" + name, import.meta.url), "utf8"));
  let result;
  if (action === "status" && !args.length) {
    let record;
    try { record = locked.readLock(path, { spec, protocol, implementationSha256, asOf: new Date().toISOString() }); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    result = describe(record, record ? "verified_pre_start_model" : "no_pre_start_model");
  } else if (["preview", "record"].includes(action) && args.length === 4) {
    const keys = ["market", "nav", "vxn", "vix"], bytes = args.map((file) => readFileSync(file));
    const [ndx, navJson, vxnCsv, vixCsv] = bytes.map((data) => data.toString("utf8"));
    const nav = JSON.parse(navJson), market = forward.parseFredNdxCsv(ndx);
    const input = { spec, protocol, nav, market, vxn: parseVxnCsv(vxnCsv), vix: volatility.parseVixCsv(vixCsv) };
    const models = locked.fitModelBooks({ ...input, through: spec.trainingThrough });
    if (!isDeepStrictEqual(models, locked.fitModelBooks({ ...input, through: nav.through }))) {
      throw new Error("Truncated training does not reproduce the original settled-year fits");
    }
    const inputSha256 = Object.fromEntries(keys.map((key, i) => [key, forward.digest(bytes[i])]));
    const record = locked.seal({ models, inputSha256, implementationSha256, spec, protocol, recordedAt: new Date().toISOString() });
    if (action === "record") locked.recordOnce(path, record);
    result = describe(record, action === "record" ? "recorded_pre_start_model" : "preview_no_write");
  } else throw new Error(usage);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error("Five-day model lock failed:", error.code === "EEXIST" ? "The annual model is already recorded; it cannot be replaced" :
    error.syscall ? "Could not read or write bounded local model files" : error.message);
  process.exitCode = 1;
}
