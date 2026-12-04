import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import marketArchive from "./top-up-forward-archive.js";
import lineage from "./top-up-capture-lineage-audit.js";
import availability from "./qdii-prior-close.js";
import forward from "./top-up-forward.js";

const require = createRequire(import.meta.url);
export const localEvidencePath = (name) => fileURLToPath(new URL("../.local-research/" + name, import.meta.url));

export function readPairedMarket(asOf) {
  const feed = require("../research-protocols/top-up-forward-v1.json");
  const localDip = require("../research-protocols/top-up-local-forward-v2.json");
  let journal;
  try { journal = JSON.parse(readFileSync(localEvidencePath("top-up-forward-v1.journal.json"), "utf8")); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  const directory = localEvidencePath("forward-evidence");
  const archive = marketArchive.readForwardArchive({ directory, journal, feed, localDip });
  if (archive.status !== "verified_offline_replay") return { marketArchiveStatus: archive.status };
  const checked = availability.priorCloseCalendar(archive.calendarExtension);
  const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));
  const closedDates = [...new Set([...checked.closedDates, ...terms.flatMap((entry) =>
    [...entry.nasdaqCalendar.closedDates, ...(entry.precedingClosures ?? []).map(({ date }) => date)])])];
  return { marketArchiveStatus: archive.status, marketThrough: archive.through,
    marketInput: { market: archive.market, calendar: { from: terms[0].from, through: checked.calendarVerifiedThrough, closedDates } },
    checkedMarket: forward.buildTopUpForward({ protocol: feed, market: archive.market, capturedAt: asOf, journal,
      calendarExtension: archive.calendarExtension }).report,
    captureHistory: lineage.auditSavedCaptureInputs({ directory, journal, feed, localDip, verifiedArchive: archive }) };
}
