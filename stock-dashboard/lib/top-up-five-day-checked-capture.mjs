import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capturePairedVolatility } from "./vxn-paired-evidence.mjs";

const ELIGIBLE = "eligible_pair_preview_not_archived";
const now = () => new Date().toISOString();

class IneligibleCapture extends Error {
  constructor(report) {
    super(report.status);
    this.report = report;
  }
}

export function captureCheckedFiveDayPair({ directory, candidate, protocol, calendar, inspectAt, clock = now, allowLocalRetention }) {
  if (allowLocalRetention !== true || !Buffer.isBuffer(candidate?.vxn) || !Buffer.isBuffer(candidate?.vix)) {
    throw new Error("Recording requires both local originals and explicit retention permission");
  }
  const stable = { vxn: Buffer.from(candidate.vxn), vix: Buffer.from(candidate.vix), cutoffLocal: candidate.cutoffLocal };
  const blocked = (report) => ({ ...report, pairArchived: false, authorizesChange: false });
  const preview = inspectAt(clock(), stable);
  if (preview.status !== ELIGIBLE) return blocked(preview);
  const scratch = mkdtempSync(join(tmpdir(), "five-day-checked-pair-"));
  try {
    // The frozen capture takes paths; pass it only private copies of the checked bytes.
    const vxnFile = join(scratch, "vxn.csv"), vixFile = join(scratch, "vix.csv");
    writeFileSync(vxnFile, stable.vxn, { mode: 0o600, flag: "wx" });
    writeFileSync(vixFile, stable.vix, { mode: 0o600, flag: "wx" });
    const reviewedClock = () => {
      const asOf = clock();
      const report = inspectAt(asOf, stable);
      if (asOf < preview.asOf) throw new IneligibleCapture({ ...report, status: "clock_moved_backward" });
      if (report.status !== ELIGIBLE) throw new IneligibleCapture(report);
      if (report.date !== preview.date) throw new IneligibleCapture({ ...report, status: "capture_day_changed" });
      const checkedAt = clock();
      const cutoff = new Date(report.date + "T" + stable.cutoffLocal + ":00+08:00").toISOString();
      if (checkedAt >= cutoff) throw new IneligibleCapture({ ...report, asOf: checkedAt, status: "cutoff_passed" });
      if (checkedAt < asOf) throw new IneligibleCapture({ ...report, asOf: checkedAt, status: "clock_moved_backward" });
      return checkedAt;
    };
    const paired = capturePairedVolatility({ directory, vxnFile, vixFile, protocol, calendar,
      cutoffLocal: stable.cutoffLocal, clock: reviewedClock });
    return { ...preview, scope: "guarded_local_pair_capture_not_open_or_score", status: "eligible_pair_archived",
      pairArchived: true, capture: { id: paired.id, capturedAt: paired.capturedAt, date: paired.date,
        vxnSha256: paired.vxnSha256, vixSha256: paired.vixSha256 }, authorizesChange: false };
  } catch (error) {
    if (error instanceof IneligibleCapture) return blocked(error.report);
    throw error;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
