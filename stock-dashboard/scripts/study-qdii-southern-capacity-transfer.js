const { readFileSync } = require("node:fs");
const { digest, parseFredNdxCsv } = require("../lib/top-up-forward");
const { prepareAlertProxy } = require("../lib/qdii-alert-long-history");
const { capacityTransfer } = require("../lib/qdii-southern-capacity-transfer");
const { implementationDigest } = require("./study-qdii-southern-capacity-forward");
const protocol = require("../research-protocols/qdii-southern-capacity-forward-v1.json");
const model = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");

try {
  const [ndx, cathay, guangfa, ...extra] = process.argv.slice(2);
  if (!ndx || !cathay || !guangfa || extra.length) {
    throw new Error("Usage: study:qdii-southern-capacity-transfer -- NASDAQ100.csv CATHAY_NAV_INPUT.json GUANGFA_NAV_INPUT.json");
  }
  if (implementationDigest() !== protocol.implementationSha256 || digest(JSON.stringify(model)) !== protocol.parentProtocolSha256) {
    throw new Error("Use the frozen candidate without tuning on the older funds");
  }
  const raw = Object.fromEntries(Object.entries({ ndx, cathay, guangfa }).map(([name, path]) => [name, readFileSync(path)]));
  const history = { cathay: JSON.parse(raw.cathay), guangfa: JSON.parse(raw.guangfa) };
  const market = parseFredNdxCsv(raw.ndx.toString("utf8"));
  const cohorts = [["2013-01-01", "2019-12-31"], ["2020-01-01", "2023-12-29"]].map(([from, through]) => ({
    from, through, funds: Object.fromEntries(Object.entries(history).map(([name, input]) =>
      [name, prepareAlertProxy({ history: input, market, from, through }).rows]))
  }));
  console.log(JSON.stringify({ ...capacityTransfer({ cohorts, protocol, model }),
    inputSha256: Object.fromEntries(Object.entries(raw).map(([name, bytes]) => [name, digest(bytes)])) }, null, 2));
} catch (error) {
  console.error("Older fund capacity transfer failed:", error.message);
  process.exitCode = 1;
}
