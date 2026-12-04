const test = require("node:test");
const assert = require("node:assert/strict");
const { auditAccessSelector, selectAccessRule } = require("../lib/top-up-access-selector");

test("the stable selector requires two winners and rejects a rule with even one losing year", () => {
  const years = [{ one: 5, two: 0, three: 1, four: 3 }, { one: 0, two: 0, three: 1, four: 3 },
    { one: 0, two: 0, three: 0, four: -1 }];
  const keys = ["one", "two", "three", "four"];
  assert.equal(selectAccessRule(keys, years, false).rule, "one");
  assert.equal(selectAccessRule(keys, years, true).rule, "three");
  assert.equal(selectAccessRule(["one", "two", "four"], years, true).rule, "earliest");
});

function fakeBoundReport() {
  const candidates = ["earliest", ...["gross", "net", "units"].flatMap((label) =>
    ["arrival", "frozen", "updated"].map((policy) => `${label}_${policy}`)), "capacity_matched"];
  const caseRow = (id, mark, scout) => {
    const edges = Object.fromEntries(candidates.map((rule) => [rule, rule === "gross_arrival" ? scout : 0]));
    return { id, mark, edges, cancelOne: { ...edges } };
  };
  const offsets = [0, 1], funds = ["cathay", "guangfa"];
  const annual = [2018, 2019, 2020, 2021, 2022].flatMap((year) => funds.flatMap((fund) => offsets.map((offset) =>
    caseRow(`annual:${year}:${fund}:${offset}`, `${year}-12-25`, !offset && year < 2021 ? 1 : !offset && year === 2021 ? -7 : 0))));
  const southern = ["2013-01-01", "2015-01-01"].flatMap((vintage) => offsets.map((offset) =>
    caseRow(`southern:${vintage}:${offset}`, "2026-11-25", 0)));
  const transfer = [...funds, "dacheng"].flatMap((fund) => offsets.map((offset) =>
    caseRow(`transfer:${fund}:${offset}`, "2023-08-08", 0)));
  return { candidates, cases: [...annual, ...southern, ...transfer], lotCents: 80000 };
}

test("the next year's loss scores the frozen choice but cannot influence it", () => {
  const report = fakeBoundReport();
  const first = auditAccessSelector(report).annual[0];
  assert.deepEqual(first.trainingYears, [2018, 2019, 2020]);
  assert.deepEqual(first.choices.separateStable.map(({ rule }) => rule), ["gross_arrival", "earliest"]);
  const lane = first.results.separateStable.find(({ id }) => id === "annual:2021:cathay:0");
  assert.equal(lane.edgePercent, -7);
  report.cases.find(({ id }) => id === "annual:2020:cathay:0").mark = "2021-01-01";
  assert.throws(() => auditAccessSelector(report), /must precede/);
});
