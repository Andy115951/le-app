const { buildSouthernShadow } = require("./qdii-southern-shadow");
const { firstReviewSignals } = require("./top-up-trend-study");
const { fillTrace } = require("./top-up-burst-study");
const { digest } = require("./top-up-forward");
const { isDate } = require("./drawdown-vxn-study");

const ARMS = ["earliest", "fixedOne", "reviewDropOne"];
const timestamp = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const sha = (obj) => digest(JSON.stringify(obj));
const mean = (xs) => xs.length ? xs.reduce((sum, v) => sum + v, 0) / xs.length : null;

function reviewQueue(days, index, protocol, drop) {
  const markIndex = index + protocol.waitSessions;
  if (!days[markIndex]) return { scoreStatus: "awaiting_day22_nav" };
  const plan = days.slice(index, markIndex + 1).map((day, i) => ({ ...day, i, deposit: i === 0 }));
  const outcomes = Object.fromEntries(ARMS.map((arm) => {
    const lag = Number(arm === "fixedOne" || (arm === "reviewDropOne" && drop));
    return [arm, fillTrace(plan, protocol.budgetCents, protocol, [lag])];
  }));
  const markDate = days[markIndex].date;
  if (Object.values(outcomes).some(({ invested }) => invested !== protocol.budgetCents)) {
    return { scoreStatus: "unmatched_principal", markDate };
  }
  const base = outcomes.earliest.markedFundCents;
  const terminal = outcomes.reviewDropOne.markedFundCents;
  return { scoreStatus: "matched", markDate, principalCents: protocol.budgetCents,
    edgeVsEarliestPercent: (terminal - base) / base * 100,
    edgeVsFixedOnePoints: (terminal - outcomes.fixedOne.markedFundCents) / base * 100,
    changedFills: outcomes.reviewDropOne.amounts.some((amount, i) => amount !== outcomes.earliest.amounts[i]) };
}

function buildSouthernReviewForward({ protocol, southern, archive, market, checkedMarket, captures, asOf }) {
  if (protocol?.id !== "qdii-southern-review-shadow-v1" || protocol.version !== 1 ||
      protocol.parentProtocolSha256 !== sha(southern) || protocol.start !== southern.start ||
      protocol.firstTriggerUsDate !== protocol.start || protocol.levels?.join(",") !== "15,20" ||
      protocol.knownCloseDropPercent !== 2 || protocol.tailPercent !== 50 || protocol.markAfterSessions !== 22 ||
      !timestamp(protocol.frozenAt) || protocol.frozenAt < southern.frozenAt ||
      new Date(Date.parse(protocol.frozenAt) + 8 * 3_600_000).toISOString().slice(0, 10) >= protocol.start ||
      asOf < protocol.frozenAt || !Array.isArray(archive?.receipts) || archive.firstUnarchived ||
      archive.archivedReceipts !== archive.receipts.length || !Array.isArray(captures) ||
      captures.some(({ capturedAt, through, hash }, i) => !timestamp(capturedAt) || capturedAt > asOf || !isDate(through) ||
        !/^[0-9a-f]{64}$/.test(hash ?? "") ||
        (i && (capturedAt <= captures[i - 1].capturedAt || through <= captures[i - 1].through)))) {
    throw new Error("Invalid first-review protocol, capture order or incomplete source archive");
  }
  const { receipts } = archive;
  const base = buildSouthernShadow({ protocol: southern, receipts, asOf, market,
    marketCalendarThrough: checkedMarket.calendarVerifiedThrough, missingMarketCloses: checkedMarket.waitingForConfirmedCloses });
  const navs = new Map(receipts.filter(({ entry }) => entry.kind === "nav").map(({ entry }) => [entry.date, entry.reinvestedNav]));
  const opens = receipts.filter(({ entry }) => entry.kind === "open" && base.through && entry.date <= base.through);
  let lastMonth = "", pending = 0, invested = 0;
  const days = opens.map(({ entry, recordedAt, hash }) => {
    const { date, limitCents, minOrderCents, priorCloseDate } = entry;
    const month = date.slice(0, 7);
    if (month !== lastMonth) pending += southern.ordinaryCents;
    lastMonth = month;
    const requested = Math.min(pending, limitCents), ordinary = requested >= minOrderCents ? requested : 0;
    pending -= ordinary;
    invested += ordinary;
    return { date, nav: navs.get(date), minOrderCents, headroom: limitCents - ordinary, priorCloseDate, recordedAt, receiptSha256: hash };
  });
  if (days.length !== base.validationDealingDays || pending !== base.ordinaryDcaModel.queuedCents ||
      invested !== base.ordinaryDcaModel.investedCents) throw new Error("First-review headroom must match the frozen parent queue");

  const signals = firstReviewSignals(market, "history").filter(({ date }) => date >= protocol.firstTriggerUsDate);
  const closeIndex = new Map(market.map(({ date }, i) => [date, i]));
  let cursor = 0;
  const observations = days.flatMap((day, index) => {
    const from = cursor;
    while (signals[cursor]?.date <= day.priorCloseDate) cursor++;
    if (cursor === from) return [];
    const visible = signals.slice(from, cursor);
    const signal = visible.reduce((best, item) => item.level >= best.level ? item : best);
    const metadata = { date: day.date, triggerDate: signal.date, level: signal.level, episode: signal.episode,
      priorCloseDate: day.priorCloseDate, receiptSha256: day.receiptSha256, coalesced: visible.length > 1 || signal.combined };
    const witness = captures.find(({ through, capturedAt }) => through >= day.priorCloseDate && capturedAt <= day.recordedAt);
    // Later FRED reconciliation cannot establish what was available at the original decision.
    if (!witness) return [{ ...metadata, scoreStatus: "missing_pre_cutoff_market_capture" }];
    const previous = closeIndex.get(day.priorCloseDate);
    if (!(previous >= 1)) throw new Error("Two confirmed prior closes are required");
    const dropPercent = (1 - market[previous].adjustedClose / market[previous - 1].adjustedClose) * 100;
    const waits = dropPercent >= protocol.knownCloseDropPercent - 1e-8;
    return [{ ...metadata, dropPercent, waits, marketCaptureSha256: witness.hash, ...reviewQueue(days, index, southern, waits) }];
  });
  const matched = observations.filter(({ scoreStatus }) => scoreStatus === "matched");
  const episodes = new Map();
  for (const row of matched) {
    if (!episodes.has(row.episode)) episodes.set(row.episode, []);
    episodes.get(row.episode).push(row);
  }
  const average = (key) => mean([...episodes.values()].map((group) => mean(group.map((row) => row[key]))));
  return { scope: "forward_observation_only_no_adoption_no_orders", protocolSha256: sha(protocol), status: base.status,
    through: base.through, firstMissing: base.firstMissing, validationDealingDays: base.validationDealingDays,
    observedReviews: observations.length, scoredReviews: matched.length, scoredEpisodes: episodes.size,
    scoredChangedFills: matched.filter(({ changedFills }) => changedFills).length,
    meanEdgeVsEarliestPercentByEpisode: average("edgeVsEarliestPercent"), meanEdgeVsFixedOnePointsByEpisode: average("edgeVsFixedOnePoints"),
    observations };
}

module.exports = { buildSouthernReviewForward };
