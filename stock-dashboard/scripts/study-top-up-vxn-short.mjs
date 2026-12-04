import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { parseVxnCsv } from "../lib/vxn-trend.mjs";
import fred from "../lib/top-up-forward.js";
import study from "../lib/top-up-vxn-short.js";

const require = createRequire(import.meta.url);
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [configPath, marketPath, vxnPath, navPath, ...extra] = process.argv.slice(2);
  if (!configPath || !marketPath || !vxnPath || extra.length) {
    throw new Error("Usage: study:top-up-vxn-short -- <config.json> <NASDAQ100.csv> <VXNCLS.csv> [southern-i-nav.json]");
  }
  const read = (path) => readFileSync(path, "utf8");
  const market = fred.parseFredNdxCsv(read(marketPath));
  console.log(JSON.stringify(study.buildVxnShortStudy({ ...JSON.parse(read(configPath)), protocol, market,
    observations: parseVxnCsv(read(vxnPath)), nav: navPath ? JSON.parse(read(navPath)) : null }), null, 2));
} catch (error) {
  console.error("VXN short-wait replay failed:", error.message);
  process.exitCode = 1;
}
