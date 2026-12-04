const test = require("node:test");
const assert = require("node:assert/strict");
const { PAYDAYS, actionablePaydaySchedule, actionablePaydayPanel } = require("../lib/top-up-actionable-payday");
const { WAIT, SETTLEMENT } = require("../lib/top-up-pullback-ladder");
const { fitPayoffs } = require("../lib/top-up-entry-payoff");

const rows = Array.from({ length: 175 }, (_, i) => new Date(Date.UTC(2024, 0, i + 1)))
  .filter((day) => ![0, 6].includes(day.getUTCDay())).map((day) => ({ date: day.toISOString().slice(0, 10) }));

test("matched paydays retain only common nominal months with fully settled access", () => {
  const from = "2024-01-08";
  const late = rows.findIndex(({ date }) => date === "2024-03-28");
  const through = rows[late + WAIT + SETTLEMENT].date;
  for (const payday of PAYDAYS) {
    const score = (accessOffset) => actionablePaydaySchedule(rows, from, through, { payday, matchAllPaydays: true, accessOffset });
    const received = score(0);
    assert.deepEqual(received.map(({ nominal }) => nominal), [`2024-02-${payday}`, `2024-03-${payday}`]);
    assert.deepEqual(score(1).map(({ nominal }) => nominal), [`2024-02-${payday}`]);
    assert.ok(received.every(({ nominal, index }) => {
      return rows[index].date >= nominal && rows[index - 1].date < nominal;
    }));
  }
  assert.deepEqual(actionablePaydaySchedule(rows, from, through).map(({ nominal }) => nominal),
    ["2024-01-28", "2024-02-28", "2024-03-28"]);
});

test("invalid funding phases and access offsets do not change the sample silently", () => {
  assert.throws(() => actionablePaydaySchedule(rows, "2024-01-01", rows.at(-1).date, { payday: "31" }), /nominal payday/);
  assert.throws(() => actionablePaydaySchedule(rows, "2024-01-01", rows.at(-1).date, { accessOffset: 2 }), /access offset/);
});

test("pooling preserves nominal month weights and refuses late labels that cannot settle", () => {
  const from = "2024-01-08", through = rows.at(-1).date;
  const onTime = actionablePaydayPanel(rows, from, through, [0]);
  const both = actionablePaydayPanel(rows, from, through, [0, 1]);
  assert.deepEqual(onTime.months, both.months);
  assert.equal(onTime.entries.length, onTime.months.length * 28);
  assert.equal(both.entries.length, onTime.entries.length * 2);
  for (const [i, entry] of onTime.entries.entries()) {
    assert.deepEqual(both.entries[i * 2], entry);
    assert.deepEqual(both.entries[i * 2 + 1], { ...entry, index: entry.index + 1 });
  }
  const late = rows.findIndex(({ date }) => date === "2024-03-28");
  assert.throws(() => actionablePaydayPanel(rows, from, rows[late + WAIT + SETTLEMENT].date, [0, 1]), /training cutoff/);
});

test("a shifted December label keeps its nominal year's regression weight", () => {
  const samples = ["2022-01-03", "2023-01-03", "2024-01-03", "2025-01-02"]
    .map((date, i) => ({ date, x: [0], y: [0, i === 3 ? 6 : 0] }));
  const ordinary = fitPayoffs(samples, [0, 1]);
  const pooled = fitPayoffs(samples.map((sample, i) => i === 3 ? { ...sample, weightYear: "2024" } : sample), [0, 1]);
  assert.equal(ordinary.intercepts[1], 1.5);
  assert.equal(pooled.intercepts[1], 1);
  assert.deepEqual(pooled.trainingYears, ["2022", "2023", "2024"]);
});
