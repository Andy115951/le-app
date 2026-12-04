import { readFileSync } from "node:fs";
import feed from "../lib/top-up-forward.js";
import { auditNdxReviewParity } from "../lib/ndx-review-parity.mjs";

try {
  const [through, path, ...extra] = process.argv.slice(2);
  if (!through || !path || extra.length) throw new Error("Usage: study:ndx-review-parity -- <through> <NASDAQ100.csv>");
  const history = feed.parseFredNdxCsv(readFileSync(path, "utf8")).filter(({ date }) => date <= through);
  if (history.at(-1)?.date !== through) throw new Error("Use a known closing date as the common study endpoint");
  console.log(JSON.stringify(auditNdxReviewParity(history), null, 2));
} catch (error) {
  console.error("NDX review parity failed:", error.message);
  process.exitCode = 1;
}
