import { readFileSync } from "node:fs";
import forward from "./top-up-forward.js";

export const measurementRules = Object.freeze({ primaryMonths: 60, minRelativeEdgePercent: 0.5, minChangedFundingQuarters: 5 });
const files = ["lib/vxn-southern-measurement.mjs", "lib/vxn-southern-shadow.mjs", "lib/vxn-local-rank.mjs",
  "lib/vxn-local-evidence.mjs", "lib/vxn-trend.mjs", "lib/drawdown-vxn-study.js", "lib/qdii-prior-close.js",
  "lib/qdii-southern-shadow.js", "lib/qdii-forward-shadow.js", "lib/qdii-southern-open-draft.js", "lib/qdii-forward-sources.js",
  "lib/top-up-forward-archive.js", "lib/top-up-forward.js", "lib/top-up-five-day-regime.js", "lib/top-up-burst-study.js",
  "research-protocols/southern-i-announced-terms-2024.json", "research-protocols/southern-i-announced-terms-2025.json",
  "research-protocols/southern-i-announced-terms-2026.json", "scripts/capture-vxn-local-evidence.mjs"];
const SHA = /^[a-f0-9]{64}$/;
const iso = (time) => typeof time === "string" && Number.isFinite(Date.parse(time)) && new Date(time).toISOString() === time;

export function vxnMeasurementHash(read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8")) {
  return forward.digest(JSON.stringify(files.map((file) => [file, forward.digest(read(file).replace(/\r\n/g, "\n"))])));
}

export function assertVxnMeasurement({ measurement, parent, asOf, implementationSha256 }) {
  if (measurement?.version !== 1 || measurement.id !== "qdii-southern-vxn-observation-v1" ||
      measurement.parentProtocolSha256 !== forward.digest(JSON.stringify(parent)) || measurement.start !== parent.start ||
      !iso(asOf) || !iso(measurement.recordedAt) || measurement.recordedAt < parent.frozenAt || measurement.recordedAt > asOf ||
      new Date(Date.parse(measurement.recordedAt) + 8 * 3600000).toISOString().slice(0, 10) >= measurement.start ||
      !SHA.test(implementationSha256 ?? "") || measurement.implementationSha256 !== implementationSha256 ||
      Object.entries(measurementRules).some(([key, value]) => measurement[key] !== value)) {
    throw new Error("VXN observation no longer matches its pre-start measurement or parent protocol");
  }
}

export function vxnObservationReview(row) {
  const common = { authorizesChange: false, ...measurementRules };
  if (row?.status !== "paired_observation" || row.months !== measurementRules.primaryMonths || row.fundedMonths !== row.months) {
    return { ...common, state: "awaiting_primary_matched_observation" };
  }
  if (!(row.edgeVsEarliestPercent >= measurementRules.minRelativeEdgePercent) || !(row.edgeVsDirectionPoints > 1e-8)) {
    return { ...common, state: "did_not_beat_both_controls" };
  }
  if (!(row.changedFundingQuarters >= measurementRules.minChangedFundingQuarters)) return { ...common, state: "insufficient_changed_quarters" };
  if (!Array.isArray(row.omitOneChange) || row.omitOneChange.length !== row.changedFundingDecisions ||
      row.changedFundingDecisions < row.changedFundingQuarters || !row.omitOneChange.every(({ edgeVsEarliestPercent, edgeVsDirectionPoints }) =>
    edgeVsEarliestPercent > 1e-8 && edgeVsDirectionPoints > 1e-8)) return { ...common, state: "single_decision_sensitive" };
  return { ...common, state: "independent_review_required" };
}
