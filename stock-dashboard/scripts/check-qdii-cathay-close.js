const { checkCathayInputFiles } = require("../lib/qdii-cathay-close-audit");

try {
  const [entryPath, csvPath, ...rest] = process.argv.slice(2);
  if (!entryPath || !csvPath || rest.length) throw new Error("Use an entry JSON and its original FRED NASDAQ100 CSV");
  const asOf = new Date().toISOString();
  const check = checkCathayInputFiles({ entryPath, csvPath, asOf });
  console.log(JSON.stringify({ asOf, ...check, writesEvidence: false }, null, 2));
  if (check.status !== "attached_close_matches_receipt") process.exitCode = 1;
} catch {
  console.error("Cathay close preflight needs readable entry JSON and bounded FRED NASDAQ100 CSV");
  process.exitCode = 1;
}
