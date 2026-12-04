const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const { auditDay28Transfer } = require("../lib/top-up-day28-transfer");

try {
  const [marketPath, cathayPath, guangfaPath, dachengPath, ...extra] = process.argv.slice(2);
  const options = new Set(extra);
  if (!marketPath || !cathayPath || !guangfaPath || !dachengPath || options.size !== extra.length ||
      extra.some((flag) => !["--cutoff", "--placebo", "--near-high", "--arrival-spread"].includes(flag))) {
    throw new Error("Usage: study:top-up-day28-transfer -- NASDAQ100.csv CATHAY_NAV.json GUANGFA_NAV.json DACHENG_NAV.json [--cutoff] [--placebo] [--near-high] [--arrival-spread]");
  }
  const from = "2015-01-01", through = "2026-09-10";
  const read = (path) => readFileSync(path, "utf8");
  const market = parseFredNdxCsv(read(marketPath)).filter(({ date }) => date <= through && date !== "2019-04-19");
  const [cathay, guangfa, dacheng] = [cathayPath, guangfaPath, dachengPath].map((path) =>
    prepareAlertProxy({ market, history: JSON.parse(read(path)), from, through }));
  const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  console.log(JSON.stringify({ ...auditDay28Transfer({ market, cathay: cathay.rows, guangfa: guangfa.rows,
    dacheng: dacheng.rows, includeCutoff: options.has("--cutoff"), includePlacebo: options.has("--placebo"),
    includeNearHigh: options.has("--near-high"), includeArrivalSpread: options.has("--arrival-spread") }),
    navAudit: { cathay: cathay.audit, guangfa: guangfa.audit, dacheng: dacheng.audit },
    sourceSha256: { nasdaq100: digest(market), cathay: digest(cathay.nav), guangfa: digest(guangfa.nav),
      dacheng: digest(dacheng.nav) } }, null, 2));
} catch (error) {
  console.error("Day-28 fund transfer failed:", error.message);
  process.exitCode = 1;
}
