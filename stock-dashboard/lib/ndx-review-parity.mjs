import { buildNdxDrawdown } from "./ndx-drawdown.mjs";
import { getNdxReviewSteps, getNdxTopUpRound } from "./ndx-top-up.mjs";
import trend from "./top-up-trend-study.js";
import study from "./drawdown-vxn-study.js";

const LIMIT = 2600, EPS = 1e-8;
const mean = (xs) => xs.length ? xs.reduce((sum, value) => sum + value, 0) / xs.length : null;
const reviewSteps = (round) => getNdxReviewSteps(round).filter(({ status }) => status === "pending");
const keyOf = ({ date, level }) => `${date}:${level}`;

function coldPeakIndices(bars, limit) {
  const deque = [];
  let head = 0;
  return bars.map(({ close }, i) => {
    while (head < deque.length && deque[head] <= i - limit) head++;
    while (head < deque.length && bars[deque.at(-1)].close <= close) deque.pop();
    deque.push(i);
    return deque[head];
  });
}

function fullCandidateIndices(bars, signals) {
  const candidates = new Set(signals.map(({ index }) => index));
  let peak = 0, hit15 = false, hit20 = false;
  bars.forEach(({ close }, i) => {
    if (close >= peak) {
      peak = close;
      hit15 = hit20 = false;
      return;
    }
    if (!hit15 && close * 100 <= peak * 85) {
      candidates.add(i);
      hit15 = true;
    }
    if (!hit20 && close * 100 <= peak * 80) {
      candidates.add(i);
      hit20 = true;
    }
  });
  return candidates;
}

function boardReviews(bars, from, limit, candidateIndices) {
  const events = [], retroactiveAppearances = [];
  let previous = new Set();
  for (let i = 0; i < bars.length; i++) {
    const { date } = bars[i];
    if (!candidateIndices.has(i)) continue;
    const window = bars.slice(Math.max(i - limit + 1, 0), i + 1);
    const round = getNdxTopUpRound(buildNdxDrawdown(window));
    const steps = reviewSteps(round);
    if (date >= from && round) {
      for (const { date: hitDate, level } of steps) {
        if (hitDate === date) events.push({ date, level, peakDate: round.id });
        else if (i >= limit && !previous.has(`${round.id}:${level}:${hitDate}`)) {
          retroactiveAppearances.push({ asOf: date, date: hitDate, level, peakDate: round.id });
        }
      }
    }
    previous = new Set(steps.map(({ level, date: hitDate }) => `${round.id}:${level}:${hitDate}`));
  }
  const round = getNdxTopUpRound(buildNdxDrawdown(bars.slice(-limit)));
  return { events, retroactiveAppearances,
    latest: { from: bars.at(-limit)?.date ?? bars[0].date, peakDate: round?.id ?? null, steps: reviewSteps(round) } };
}

export function auditNdxReviewParity(market, { from = "1990-01-01", limit = LIMIT } = {}) {
  if (!study.isDate(from) || !Number.isSafeInteger(limit) || limit < 2 || !market.length || market.some(({ date, adjustedClose }, i) =>
    !study.isDate(date) || !Number.isFinite(adjustedClose) || adjustedClose <= 0 || (i && date <= market[i - 1].date))) {
    throw new Error("Use a checked chronological Nasdaq price history and a positive display window");
  }
  const bars = market.map(({ date, adjustedClose: close }) => ({ date, close }));
  const peaks = coldPeakIndices(bars, limit);
  const signals = trend.firstReviewSignals(market, "history").filter(({ date }) => date >= from);
  // With an unchanged peak, only a close at least 15% below that peak can reveal a new review.
  const coldCandidates = new Set(bars.flatMap(({ close }, i) =>
    peaks[i] !== peaks[i - 1] || close * 100 <= bars[peaks[i]].close * 85 ? [i] : []));
  const cold = boardReviews(bars, from, limit, coldCandidates);
  const full = boardReviews(bars, from, bars.length, fullCandidateIndices(bars, signals));
  const allByDate = new Map(full.events.map((row) => [keyOf(row), row]));
  const coldByDate = new Map(cold.events.map((row) => [keyOf(row), row]));
  const allStudy = new Map(signals.map((row) => [keyOf(row), row]));
  const missingFromFullBoard = signals.filter((row) => !allByDate.has(keyOf(row))).map(({ date, level }) => ({ date, level }));
  const unexpectedOnFullBoard = full.events.filter((row) => !allStudy.has(keyOf(row)));
  const coldOnly = cold.events.filter((row) => !allStudy.has(keyOf(row)));
  const studyOnly = signals.filter((row) => !coldByDate.has(keyOf(row))).map(({ date, level, episode }) => ({ date, level, episode }));
  const shared = cold.events.filter((row) => allStudy.has(keyOf(row)));
  const sharedDifferentPeak = shared.flatMap((row) => {
    const fullPeak = allByDate.get(keyOf(row))?.peakDate;
    return fullPeak && fullPeak !== row.peakDate ? [{ date: row.date, level: row.level, fullPeak, coldPeak: row.peakDate }] : [];
  });
  const index = new Map(bars.map(({ date }, i) => [date, i]));
  const payoff = (rows) => {
    const groups = new Map();
    let matured = 0, waits = 0;
    for (const row of rows) {
      const i = index.get(row.date);
      if (i < 1 || !bars[i + 23]) continue;
      matured++;
      const drop = (bars[i].close / bars[i - 1].close - 1) * 100 <= -2 + EPS;
      if (drop) waits++;
      const edge = drop ? 50 * (bars[i + 1].close / bars[i + 2].close - 1) : 0;
      const round = row.peakDate ?? row.episode;
      const group = groups.get(round) ?? [];
      group.push(edge);
      groups.set(round, group);
    }
    return { mature: matured, waits, episodes: groups.size, meanByEpisodePercent: mean([...groups.values()].map(mean)) };
  };
  return { scope: "offline_historical_cold_open_signal_parity_no_production_access",
    from, through: bars.at(-1).date, limit, studySignals: signals.length, coldBoardSignals: cold.events.length, sharedSignals: shared.length,
    missingFromFullBoard, unexpectedOnFullBoard, coldOnly, studyOnly, sharedDifferentPeak,
    coldRetroactiveAppearances: cold.retroactiveAppearances,
    latest: { full: full.latest, cold: cold.latest }, payoff: { study: payoff(signals), cold: payoff(cold.events) } };
}
