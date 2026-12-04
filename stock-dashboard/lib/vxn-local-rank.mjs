import study from "./drawdown-vxn-study.js";

const SESSIONS = 504, HIGH = 90, MINIMUM = 454;
const DAY_MS = 86_400_000;
const isTradingWeekday = (day) => [1, 2, 3, 4, 5].includes(new Date(day).getUTCDay());

export function rankCapturedVxn({ market, observations, expectedDate, calendar }) {
  const result = (status, extra = {}) => ({ status, expectedDate, ...extra });
  const index = market.findIndex(({ date }) => date === expectedDate);
  if (index < 0) return result("waiting_for_verified_ndx_session");
  const seen = observations.at(-1);
  const fallback = market[index - 1]?.date;
  if (!seen || (seen.date !== expectedDate && seen.date !== fallback)) return result("snapshot_not_latest_or_one_session_back");
  const observationIndex = seen.date === expectedDate ? index : index - 1;
  if (observationIndex < SESSIONS) return result("insufficient_ndx_warmup");
  const sessions = market.slice(observationIndex - SESSIONS, index + 1);
  if (sessions[0].date < calendar.from || expectedDate > calendar.through) return result("ndx_lookback_calendar_unverified");
  const closed = new Set(calendar.closedDates);
  const dates = [];
  for (let t = Date.parse(sessions[0].date); t <= Date.parse(expectedDate); t += DAY_MS) {
    const day = new Date(t).toISOString().slice(0, 10);
    if (isTradingWeekday(day) && !closed.has(day)) dates.push(day);
  }
  if (dates.length !== sessions.length || sessions.some(({ date }, i) => date !== dates[i])) return result("ndx_lookback_calendar_unverified");
  const known = new Map(observations.map(({ date, value }) => [date, value]));
  const count = sessions.slice(0, SESSIONS).filter(({ date }) => known.has(date)).length;
  if (count < MINIMUM) return result("insufficient_vxn_history_in_captured_file", { observations: count, observedOn: seen.date });
  const rank = study.rankVxn(sessions, known, sessions.length - 1, { observedOn: seen.date, value: seen.value });
  if (!rank || rank.observations !== count) throw new Error("Captured VXN rank does not match the selected observation window");
  return result("ranked_from_cutoff_snapshot", { ...rank, observedOn: seen.date, lagSessions: Number(seen.date !== expectedDate),
    high: rank.percentile >= HIGH });
}

export function summarizeCapturedRanks({ pairs, captures, market, calendar, readObservations }) {
  const locations = new Map(market.map(({ date }, i) => [date, i]));
  const details = pairs.map(({ date, priorCloseDate: expectedDate, cutoffIso }) => {
    const index = locations.get(expectedDate);
    if (index === undefined) return { date, expectedDate, status: "waiting_for_verified_ndx_session" };
    const eligible = captures.filter((c) => c.date === date && c.capturedAt < cutoffIso && c.expectedVxnObservationDay === expectedDate)
      .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt) || a.id.localeCompare(b.id));
    const chosen = eligible.find((c) => c.latestVxnObservationDay === expectedDate) ??
      eligible.find((c) => c.latestVxnObservationDay === market[index - 1]?.date);
    if (!chosen) return { date, expectedDate, status: eligible.length ? "no_eligible_close_in_captured_files" : "no_capture_meets_recorded_cutoff" };
    const rank = rankCapturedVxn({ market, observations: readObservations(chosen), expectedDate, calendar });
    return { date, captureId: chosen.id, capturedAt: chosen.capturedAt, ...rank };
  });
  const ranked = details.filter(({ status }) => status === "ranked_from_cutoff_snapshot");
  return { scope: "rank_from_hash_bound_local_bytes_no_strategy_scoring", lookbackSessions: SESSIONS, minimumObservations: MINIMUM,
    rankedDays: ranked.length, rankedAtExpectedSession: ranked.filter(({ lagSessions }) => lagSessions === 0).length,
    rankedWithOneSessionBuffer: ranked.filter(({ lagSessions }) => lagSessions === 1).length, details, authorizesChange: false };
}
