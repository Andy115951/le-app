const { priorCloseFeatures } = require("./top-up-entry-payoff");
const { configureCapacity } = require("./qdii-southern-terms-replay");
const { scoreLockedDay } = require("./top-up-five-day-model-lock");
const { replaySouthernSharedQueue } = require("./qdii-southern-shared-queue");

const DAY = 86400000, PAYDAYS = [1, 14, 28];
const POLICIES = ["earliest", "price", "withRelative"];
const shift = (date) => new Date(Date.parse(date) + DAY).toISOString().slice(0, 10);
const weekday = (date) => [1, 2, 3, 4, 5].includes(new Date(date).getUTCDay());

function openingPrefix({ start, today, receipts, market, checked, captureHistory }) {
  const terms = new Map(receipts.filter(({ entry }) => entry.kind !== "nav").map((receipt) => [receipt.entry.date, receipt]));
  const rows = [];
  let verifiedThrough = null, firstMissing = null, i = -1;
  for (let date = start; date < today; date = shift(date)) {
    const receipt = terms.get(date);
    if (weekday(date) && receipt?.entry.kind !== "closed") {
      if (!receipt) { firstMissing = { date, reason: "missing_pre_cutoff_evidence" }; break; }
      const { priorCloseDate, priorClose, limitCents } = receipt.entry;
      while (market[i + 1]?.date < date) i++;
      if (date > checked.calendarVerifiedThrough || checked.waitingForConfirmedCloses.some((v) => v < date) ||
          market[i]?.date !== priorCloseDate || market[i]?.adjustedClose !== priorClose ||
          !captureHistory.some((capture) => capture.status === "verified_saved_inputs" &&
            capture.through >= priorCloseDate && capture.capturedAt <= receipt.recordedAt)) {
        firstMissing = { date, reason: "prior_official_close_not_verified_before_receipt" };
        break;
      }
      rows.push({ ...receipt.entry, index: rows.length, grossCents: limitCents,
        deposit: rows.at(-1)?.date.slice(0, 7) !== date.slice(0, 7) });
    }
    verifiedThrough = date;
  }
  return { rows, verifiedThrough, firstMissing };
}

function resolveWait({ days, start, lock, budgetCents, policy, priceAt, ranked }) {
  for (let offset = 0; offset <= 5; offset++) {
    const row = days[start + offset];
    if (!row) return { status: "awaiting_verified_dealing_day", checkpoint: offset };
    if (offset === 5) return { status: "released", lag: 5, date: row.date };
    const pair = ranked.get(row.date);
    // A model fallback is not evidence that this challenger made a data-backed decision.
    if (pair?.status !== "ranked_from_cutoff_snapshot" || pair.lagSessions !== 1 || pair.expectedDate !== row.priorCloseDate) {
      return { status: "missing_conservative_cutoff_pair", date: row.date, checkpoint: offset };
    }
    const result = scoreLockedDay(lock, { fundingDate: days[start].date, budgetCents, offset, policy, price: priceAt(row),
      ranks: [pair.vxnPercentile, pair.vxnVixPercentile] });
    if (result.reason === "missing_paired_features") throw new Error("An eligible paired rank must contain both finite features");
    if (!result.keepWaiting) return { status: "released", lag: offset, date: row.date };
  }
  throw new Error("Checkpoint deadline did not release");
}

function buildCheckpointObservation({ lock, protocol, asOf, fundArchive, market, checked, captureHistory, conservativeDetails }) {
  const today = new Date(Date.parse(asOf) + 8 * 3600000).toISOString().slice(0, 10);
  const scope = "read_only_2026_funding_observation_no_orders_or_strategy_promotion";
  const base = { scope, asOf, start: lock.start, fundingYear: lock.fundingYear, modelSha256: lock.sha256, authorizesChange: false };
  const empty = (status) => ({ ...base, status, modeledFundedSchedules: 0, scoredSchedules: 0, outcomes: [] });
  if (today < lock.start) return empty("awaiting_start");
  if (fundArchive.firstUnarchived) return { ...empty("unverified_fund_source_prefix"), firstMissing: fundArchive.firstUnarchived };
  if (!market || !checked) return empty("market_archive_unavailable");
  const prefix = openingPrefix({ start: lock.start, today, receipts: fundArchive.receipts, market, checked, captureHistory });
  const days = configureCapacity(prefix.rows, protocol, "announced");
  const marks = new Map(fundArchive.receipts.filter(({ entry }) => entry.kind === "nav").map(({ entry }) => [entry.date, entry.reinvestedNav]));
  const ranked = new Map(conservativeDetails.map((row) => [row.date, row]));
  if (ranked.size !== conservativeDetails.length) throw new Error("Duplicate paired features for a dealing date");
  const month = lock.start.slice(0, 7);
  const monthEnd = new Date(Date.UTC(lock.fundingYear, Number(month.slice(5)), 0)).toISOString().slice(0, 10);
  const closedMonth = prefix.verifiedThrough >= monthEnd;
  const lastFundingDay = days.findLastIndex(({ date }) => date.startsWith(month));
  const priceAt = priorCloseFeatures(market);
  const outcomes = lock.models.flatMap(({ budgetCents }) => PAYDAYS.map((payday) => {
    const start = days.findIndex(({ date }) => date >= `${month}-${String(payday).padStart(2, "0")}` && date.startsWith(month));
    const arm = { budgetCents, payday };
    if (start < 0) return { ...arm, status: closedMonth ? "no_in_year_funding_day" : "awaiting_funding_day" };
    const fundingDate = days[start].date;
    const decisions = Object.fromEntries(POLICIES.slice(1).map((policy) =>
      [policy, resolveWait({ days, start, lock, budgetCents, policy, priceAt, ranked })]));
    const common = { ...arm, fundingDate, decisions };
    const undecided = Object.values(decisions).find(({ status }) => status !== "released");
    if (undecided) return { ...common, status: undecided.status, firstGapDate: undecided.date ?? null };
    const markIndex = lastFundingDay + protocol.waitSessions;
    if (!closedMonth || !days[markIndex]) return { ...common, status: "awaiting_common_mark" };
    const eligible = days.slice(0, markIndex + 1);
    const navMissing = eligible.find(({ date }, i) => i >= start && !marks.has(date));
    if (navMissing) return { ...common, status: "awaiting_source_verified_nav", firstGapDate: navMissing.date };
    const priced = eligible.map((day) => ({ ...day, nav: marks.get(day.date) }));
    const replay = replaySouthernSharedQueue({ rows: priced, deposits: [priced[start]], budgetCents, protocol,
      policies: POLICIES, resolveLag: (policy) => policy === "earliest" ? 0 : decisions[policy].lag, trackIsolation: false });
    if (!replay.fullyMatched) return { ...common, status: "unmatched_principal", mark: replay.mark };
    return { ...common, status: "matched_observation", mark: replay.mark,
      edges: Object.fromEntries(POLICIES.map((policy) => [policy, replay.policies[policy].queuedEdgePercent])) };
  }));
  return { ...base, status: outcomes.every(({ status }) => status === "matched_observation") ? "all_schedules_matched" :
    outcomes.some(({ fundingDate }) => fundingDate) ? "collection_in_progress" : "awaiting_verified_open",
    modeledFundedSchedules: outcomes.filter(({ fundingDate }) => fundingDate).length,
    scoredSchedules: outcomes.filter(({ status }) => status === "matched_observation").length,
    firstOpeningGap: prefix.firstMissing, verifiedThrough: prefix.verifiedThrough, outcomes };
}

module.exports = { buildCheckpointObservation };
