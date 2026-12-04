const { readFileSync } = require("node:fs");
const { auditAnnualMixCertificate } = require("../lib/top-up-annual-mix-certificate");
const { auditAnnualOpportunityBudget, auditAnnualOpportunityWalkForward } = require("../lib/top-up-annual-opportunity-budget");
const { auditAnnualMeanWalkForward, auditAnnualDeletionWalkForward } = require("../lib/top-up-annual-mean-budget");

try {
  const [file, option, ...rest] = process.argv.slice(2);
  const modes = { "--opportunity-budget": auditAnnualOpportunityBudget, "--opportunity-walk-forward": auditAnnualOpportunityWalkForward,
    "--mean-walk-forward": auditAnnualMeanWalkForward, "--deletion-walk-forward": auditAnnualDeletionWalkForward };
  if (!file || rest.length || option && !Object.hasOwn(modes, option)) {
    throw new Error("Supply the local three-phase two-quarter replay JSON, optionally with --opportunity-budget, --opportunity-walk-forward, --mean-walk-forward or --deletion-walk-forward");
  }
  const report = JSON.parse(readFileSync(file, "utf8"));
  console.log(JSON.stringify((option ? modes[option] : auditAnnualMixCertificate)(report), null, 2));
} catch (error) {
  console.error(error instanceof SyntaxError || error.syscall ? "Could not read the local replay JSON" : error.message);
  process.exitCode = 1;
}
