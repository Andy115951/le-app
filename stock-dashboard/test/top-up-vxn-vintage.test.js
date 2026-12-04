const assert = require("node:assert/strict");
const { test } = require("node:test");
const { parseAlfredVolatilityVintages, auditVxnVintages, mergeAlfredVintages } = require("../lib/top-up-vxn-vintage");

test("vintages keep blanks separate and reject revised columns with future observations", () => {
  const csv = "observation_date,VXNCLS_20250101,VXNCLS_20250102,VIXCLS_20250102\r\n" +
    "2025-01-01,12,14,10\r\n2025-01-02,.,20,\r\n";
  const book = parseAlfredVolatilityVintages(csv);
  assert.equal(book.get("2025-01-01").get("VXNCLS").get("2025-01-01"), 12);
  assert.equal(book.get("2025-01-02").get("VIXCLS").has("2025-01-02"), false);
  assert.throws(() => parseAlfredVolatilityVintages(csv.replace("2025-01-02,.", "2025-01-02,15")), /after the column/);
  assert.throws(() => parseAlfredVolatilityVintages(csv.replace("VXNCLS_20250102", "VXNCLS_20250101")), /Duplicate/);
  assert.throws(() => parseAlfredVolatilityVintages(csv.replace(",20,", ",NaN,")), /Invalid volatility/);
});

test("vintage batches merge distinct columns without silently replacing an earlier export", () => {
  const vxn = parseAlfredVolatilityVintages("DATE,VXNCLS_20250101\n2025-01-01,14");
  const vix = parseAlfredVolatilityVintages("DATE,VIXCLS_20250101\n2025-01-01,12");
  const merged = mergeAlfredVintages([vxn, vix]);
  assert.deepEqual([...merged.get("2025-01-01").keys()], ["VXNCLS", "VIXCLS"]);
  assert.throws(() => mergeAlfredVintages([vxn, vxn]), /Duplicate ALFRED series/);
});

test("rank takes only one vintage's preceding 504 sessions and needs both values for the ratio", () => {
  const market = Array.from({ length: 850 }, (_, i) => new Date(Date.UTC(2023, 1, 1 + i)))
    .filter((d) => ![0, 6].includes(d.getUTCDay())).map((d) => ({ date: d.toISOString().slice(0, 10) }));
  const index = market.findLastIndex(({ date }) => new Date(date).getUTCDay() === 3);
  const day = market[index].date, latest = market[index - 1].date, older = market[index - 2].date;
  const compact = (date) => date.replaceAll("-", "");
  const header = `DATE,VXNCLS_${compact(latest)},VIXCLS_${compact(latest)},VXNCLS_${compact(day)}`;
  const csv = [header, ...market.slice(0, index + 1).map(({ date }) => {
    if (date === day) return `${date},,,50`;
    if (date === latest) return `${date},9,,20`;
    if (date === older) return `${date},20,10,20`;
    return `${date},10,10,10`;
  })].join("\n");
  const [out] = auditVxnVintages(market, parseAlfredVolatilityVintages(csv), [day]).checkpoints;
  assert.equal(out.latestNasdaqSession, latest);
  assert.equal(out.bufferedNasdaqSession, older);
  assert.deepEqual(out.priorCalendarVintage.vxn.latestSession.rank, { observations: 504, percentile: 0 });
  assert.equal(out.priorCalendarVintage.vxn.latestSession.atLeast90, false);
  assert.equal(out.priorCalendarVintage.vxn.bufferedSession.atLeast90, true);
  assert.equal(out.priorCalendarVintage.relativeVxnVix.selectedObservationDay, older);
  assert.equal(out.sameCalendarVintage.relativeVxnVix, null);
  assert.equal(out.sameCalendarVintage.vxn.latestSession.rank.observations, 504);
  assert.equal(out.sameCalendarVintage.vxn.latestSession.atLeast90, true);
});
