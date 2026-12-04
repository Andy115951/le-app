import { parseArgs } from "node:util";
import { createRequire } from "node:module";
import { capturePairedVolatility, inspectPairedVolatility, summarizePairedVolatility } from "../lib/vxn-paired-evidence.mjs";
import { localEvidencePath as local, readPairedMarket } from "../lib/vxn-paired-market.mjs";
import sources from "../lib/qdii-forward-sources.js";
import availability from "../lib/qdii-prior-close.js";

const require = createRequire(import.meta.url);
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const directory = local("paired-volatility-cutoff-captures"), calendar = availability.defaultPriorCloseCalendar;
const usage = "Usage: vxn:paired-evidence -- status | inspect --id SHA256 | capture --vxn VXNCLS.csv --vix VIXCLS.csv --cutoff-local HH:MM --allow-local-retention";

try {
  const [action, ...args] = process.argv.slice(2);
  const spec = action === "capture" ? { vxn: { type: "string" }, vix: { type: "string" },
    "cutoff-local": { type: "string" }, "allow-local-retention": { type: "boolean" } } : action === "inspect" ? { id: { type: "string" } } : {};
  const { values } = parseArgs({ args, options: spec });
  const shared = { directory, protocol, calendar }, asOf = new Date().toISOString();
  let result;
  if (action === "capture" && values.vxn && values.vix && values["cutoff-local"] && values["allow-local-retention"]) {
    result = capturePairedVolatility({ ...shared, vxnFile: values.vxn, vixFile: values.vix, cutoffLocal: values["cutoff-local"] });
  } else if (action === "inspect" && values.id) {
    result = inspectPairedVolatility({ ...shared, id: values.id, asOf });
  } else if (action === "status") {
    const { marketInput, captureHistory, checkedMarket, ...market } = readPairedMarket(asOf);
    const fundArchive = sources.readSourcePrefix({ directory: local(protocol.id), protocol, asOf });
    result = { ...summarizePairedVolatility({ ...shared, asOf, fundArchive, marketInput, captureHistory }), ...market };
  } else throw new Error(usage);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.code?.startsWith("ERR_PARSE_ARGS") ? usage :
    error.syscall ? "Could not read or write bounded local evidence files" : error.message);
  process.exitCode = 1;
}
