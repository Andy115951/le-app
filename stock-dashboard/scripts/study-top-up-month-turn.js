const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const { auditMonthTurn } = require("../lib/top-up-month-turn");

try {
  const [marketPath, cathayPath, guangfaPath, ...extra] = process.argv.slice(2);
  if (!marketPath || !cathayPath || !guangfaPath || extra.length) {
    throw new Error("Usage: study:top-up-month-turn -- NASDAQ100.csv CATHAY_NAV.json GUANGFA_NAV.json");
  }
  const through = "2026-09-10", from = "2013-01-01";
  const read = (path) => readFileSync(path, "utf8");
  const market = parseFredNdxCsv(read(marketPath)).filter(({ date }) => date <= through && date !== "2019-04-19");
  const [cathay, guangfa] = [cathayPath, guangfaPath].map((path) =>
    prepareAlertProxy({ history: JSON.parse(read(path)), market, from, through }));
  const periods = [{ from, through: "2019-12-31" }, { from: "2020-01-01", through: "2025-12-31" }];
  const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  console.log(JSON.stringify({ ...auditMonthTurn({ market, reference: cathay.rows, other: guangfa.rows, through, periods }),
    valuationOrder: ["cathay", "guangfa"], navAudit: { cathay: cathay.audit, guangfa: guangfa.audit },
    sourceSha256: { nasdaq100: digest(market), cathay: digest(cathay.nav), guangfa: digest(guangfa.nav) } }, null, 2));
} catch (error) {
  console.error("Month-turn timing study failed:", error.message);
  process.exitCode = 1;
}
