const assert = require("node:assert/strict");
const test = require("node:test");
const { selectFromAnnual } = require("../lib/top-up-joint-rule-screen");
const { selectByTerminal, terminalEdges } = require("../lib/top-up-joint-terminal");

const period = (year, units, edge) => ({ year, months: 12, earliestUnits: Array(6).fill(units),
  rules: { earliest: Array(6).fill(0), wait: Array(6).fill(edge) } });

test("actual baseline units can reverse the decision from an equal-year mean", () => {
  const years = [period(2030, 3, -1), period(2031, 1, 2)];
  const opts = ["earliest", "wait"];
  assert.equal(selectFromAnnual(years, "mean", opts).rule, "wait");
  assert.ok(terminalEdges(years, () => "wait").every((edge) => Math.abs(edge + 0.25) < 1e-12));
  assert.equal(selectByTerminal(years, "mean", opts).rule, "earliest");
  assert.deepEqual(terminalEdges(years, (year) => year === 2030 ? "earliest" : "wait"), Array(6).fill(0.5));
});

test("the terminal aggregation rejects missing years, cash and unknown fill returns", () => {
  const years = [period(2030, 3, -1), period(2031, 1, 2)];
  assert.throws(() => terminalEdges([years[0], period(2032, 1, 2)], () => "wait"), /consecutive/);
  assert.throws(() => terminalEdges([{ ...years[0], months: 11 }, years[1]], () => "wait"), /complete/);
  assert.throws(() => terminalEdges([years[0], period(2031, 0, 1)], () => "earliest"), /valid baseline units/);
  assert.throws(() => terminalEdges(years, () => "missing"), /fully funded edges/);
});
