const { readFileSync } = require("node:fs");
const { digest, parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const { auditSparseQueueTransfer } = require("../lib/nq-sparse-queue-transfer");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [ndx, cathay, guangfa, ...extra] = process.argv.slice(2);
  if (!ndx || !cathay || !guangfa || extra.length > 1 || (extra.length && extra[0] !== "--all-paydays")) {
    throw new Error("Usage: study-nq-sparse-queue-transfer.js NASDAQ100.csv CATHAY_NAV_INPUT.json GUANGFA_NAV_INPUT.json [--all-paydays]");
  }
  const raw = Object.fromEntries(Object.entries({ ndx, cathay, guangfa }).map(([name, path]) => [name, readFileSync(path)]));
  const market = parseFredNdxCsv(raw.ndx.toString("utf8"));
  const inputs = { cathay: JSON.parse(raw.cathay), guangfa: JSON.parse(raw.guangfa) };
  const cohorts = [["2013-01-01", "2019-12-31"], ["2020-01-01", "2023-12-29"]].map(([from, through]) => ({
    from, through, funds: Object.fromEntries(Object.entries(inputs).map(([name, history]) => [
      name, prepareAlertProxy({ history, market, from, through }).rows]))
  }));
  console.log(JSON.stringify({ ...auditSparseQueueTransfer({ cohorts, market, protocol, allPaydays: extra[0] === "--all-paydays" }),
    inputSha256: Object.fromEntries(Object.entries(raw).map(([name, bytes]) => [name, digest(bytes)])) }, null, 2));
} catch (error) {
  console.error("Older sparse queue transfer failed:", error.message);
  process.exitCode = 1;
}
