const { readFileSync } = require("node:fs");

const { archiveDownloadedForward } = require("./study-top-up-forward-refresh");

// Unified capture entry: every forward capture must persist its original inputs
// (the FRED CSV and the trading calendar) together with the journal, otherwise the
// record cannot be replayed later. This delegates to the same commit chain used by
// the automated refresh, so both paths write inputs/, validated/ and the journal as
// one atomic step.
//
// The frozen protocol hashes scripts/study-top-up-forward.js itself, so that file
// stays untouched and keeps running as the inner staged script.

function captureForwardArchive({ csvPath, calendarPath, ...options }) {
  if (!csvPath || !calendarPath) {
    throw new Error("A capture requires both the FRED CSV and the trading calendar so it can be replayed later");
  }
  return archiveDownloadedForward({
    ...options,
    data: readFileSync(csvPath),
    calendar: readFileSync(calendarPath)
  });
}

function run() {
  const [csvPath, calendarPath, ...extra] = process.argv.slice(2);
  if (!csvPath || !calendarPath || extra.length) {
    throw new Error("Usage: npm run study:top-up-forward -- <FRED-NASDAQ100.csv> <calendar-extension.json>"
      + " (the calendar is required so the capture can be replayed later)");
  }
  console.log(JSON.stringify(captureForwardArchive({ csvPath, calendarPath }), null, 2));
}

if (require.main === module) {
  try { run(); }
  catch (error) {
    console.error("Forward top-up capture failed:", error.message);
    process.exitCode = 1;
  }
}

module.exports = { captureForwardArchive };
