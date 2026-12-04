const { buildNoticeBook, studyRecurringCarry } = require("../lib/qdii-remainder-carry");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const periods = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));

try {
  if (process.argv.length !== 2) throw new Error("Use the reviewed notice snapshots; no market files or options are needed");
  console.log(JSON.stringify(studyRecurringCarry({ rows: buildNoticeBook(periods, protocol) }), null, 2));
} catch (error) {
  console.error("Recurring extra queue study failed:", error.message);
  process.exitCode = 1;
}
