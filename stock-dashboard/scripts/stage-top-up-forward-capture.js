const { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { buildForwardBundle, execute } = require("./study-top-up-forward-bundle");

const root = join(__dirname, "..");
const file = "top-up-forward-v1.journal.json";

function stageForwardCapture(csv, calendar, previousJournal) {
  const scratch = mkdtempSync(join(tmpdir(), "ndx-forward-commit-"));
  try {
    const scripts = join(scratch, "scripts");
    const local = join(scratch, ".local-research");
    mkdirSync(scripts, { mode: 0o700 });
    mkdirSync(local, { mode: 0o700 });
    for (const name of ["lib", "research-protocols"]) symlinkSync(join(root, name), join(scratch, name), "junction");
    for (const name of ["study-top-up-forward.js", "study-top-up-local-forward.js"]) {
      copyFileSync(join(__dirname, name), join(scripts, name));
    }
    const journalPath = join(local, file);
    if (previousJournal) writeFileSync(journalPath, previousJournal, { mode: 0o600, flag: "wx" });
    const report = buildForwardBundle(csv, calendar, (script, args) => execute(script, args, scripts));
    return { report, journalBytes: readFileSync(journalPath) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

module.exports = { stageForwardCapture };
