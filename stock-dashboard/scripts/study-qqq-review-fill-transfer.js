const { readFileSync } = require("node:fs");
const { parseFredNdxCsv, digest } = require("../lib/top-up-forward");
const { reconcileEarlyNdx } = require("../lib/qqq-early-review-replay");
const { qqqOpenClose, auditQqqReviewFillTransfer, THROUGH } = require("../lib/qqq-review-fill-transfer");
const { parseDexchusCsv } = require("../lib/top-up-fx-attribution");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [a, b, c, d, ...extra] = process.argv.slice(2);
  const files = [a, b, c, d];
  const includeMixtureInput = extra.includes("--emit-mixture-input"), includeDelayProfileInput = extra.includes("--emit-delay-profile-input");
  const fxIndex = extra.indexOf("--fx-profile");
  const fxFile = fxIndex === -1 ? null : extra[fxIndex + 1];
  const flags = extra.filter((_, i) => fxIndex < 0 || (i !== fxIndex && i !== fxIndex + 1));
  if (files.some((file) => !file) || (fxIndex >= 0 && (!fxFile || fxFile.startsWith("--") || !includeDelayProfileInput)) ||
    flags.length !== Number(includeMixtureInput) + Number(includeDelayProfileInput)) {
    throw new Error("Usage: study:qqq-review-fill-transfer -- NASDAQ100.csv QQQ_CHART.json NDX_2001_01_01.json NDX_2002_01_29.json [--emit-mixture-input] [--emit-delay-profile-input [--fx-profile DEXCHUS.csv]]");
  }
  const bytes = files.map((file) => readFileSync(file, "utf8"));
  const [ndx, chart, holiday, correction] = bytes;
  const fx = fxFile ? readFileSync(fxFile, "utf8") : null;
  const market = reconcileEarlyNdx(parseFredNdxCsv(ndx).filter(({ date }) => date <= THROUGH && date !== "2019-04-19"),
    JSON.parse(holiday), JSON.parse(correction), THROUGH);
  console.log(JSON.stringify({ ...auditQqqReviewFillTransfer({ market, qqq: qqqOpenClose(JSON.parse(chart)), protocol,
    includeMixtureInput, includeDelayProfileInput, fxRates: fx === null ? undefined : parseDexchusCsv(fx) }),
    inputSha256: bytes.map(digest), ...(fx === null ? {} : { fxInputSha256: digest(fx) }) }, null, 2));
} catch (error) {
  console.error("QQQ execution-price transfer failed:", error.message);
  process.exitCode = 1;
}
