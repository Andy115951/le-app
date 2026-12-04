const { buildSouthernShadow } = require("./qdii-southern-shadow");
const { attachShortWaitSignals, fundingDates } = require("./top-up-short-wait");
const { fillTrace } = require("./top-up-burst-study");
const { inspectSzseOnshoreArchive } = require("./szse-onshore-cutoff-receipt");

const PAYDAYS = [1, 14, 28], DROP = -1;
const before = (date, cutoffLocal) => new Date(`${date}T${cutoffLocal}:00+08:00`).toISOString();

function chooseQuote(receipts, entry, termsRecordedAt) {
  const earlierCutoff = before(entry.date, entry.cutoffLocal);
  return receipts.find(({ status, cutoffAt, receivedAt }) => status === "within_research_window" &&
    termsRecordedAt <= cutoffAt && termsRecordedAt < earlierCutoff && receivedAt < earlierCutoff);
}

function evaluateOnshoreLane(days, funding, model) {
  const lots = funding.map((row) => ({ ...row, mark: days[row.index + model.waitSessions]?.date ?? null }));
  const mature = lots.filter(({ mark }) => mark);
  const counts = { funded: lots.length, mature: mature.length, quoted: lots.filter(({ quote }) => quote).length,
    matureQuoted: mature.filter(({ quote }) => quote).length, funding: lots.map(({ date, scheduledDate, mark, quote }) =>
      ({ date, scheduledDate, mark, hasTimelyEvidence: Boolean(quote) })) };
  if (!mature.length) return { ...counts, status: lots.length ? "awaiting_mature_nav" : "awaiting_funding", results: null };
  const markIndex = mature.at(-1).index + model.waitSessions;
  const indices = new Set(mature.map(({ index }) => index));
  const plan = days.slice(0, markIndex + 1).map((row, i) => ({ ...row, i, deposit: indices.has(i) }));
  const fullPrincipal = mature.length * model.budgetCents;
  const simulate = (lags) => fillTrace(plan, model.budgetCents, model, lags);
  const choices = {
    earliest: mature.map(() => 0),
    fixedOnCovered: mature.map(({ quote }) => Number(Boolean(quote))),
    lastUsDropOnCovered: mature.map(({ quote, bucket }) => Number(Boolean(quote) && bucket === "drop")),
    onshoreCutoffDrop: mature.map(({ quote }) => Number(Boolean(quote && quote.signalLogPercent <= DROP)))
  };
  const outcomes = Object.fromEntries(Object.entries(choices).map(([key, lags]) => [key, simulate(lags)]));
  const settled = Object.values(outcomes).every(({ invested }) => invested === fullPrincipal);
  const comparable = settled && counts.matureQuoted > 0;
  const reference = outcomes.earliest;
  const edge = (a, b) => 100 * (a.markedFundCents / b.markedFundCents - 1);
  const changed = (outcome) => outcome.amounts.some((amount, i) => amount !== reference.amounts[i]);
  const candidate = choices.onshoreCutoffDrop;
  const cancellations = comparable ? candidate.flatMap((lag, i) => lag ? [simulate(candidate.map((v, j) => j === i ? 0 : v))] : []) : [];
  return { ...counts, status: !settled ? "unmatched_principal" : comparable ? "diagnostic_only" : "no_mature_timely_quotes",
    markDate: plan.at(-1).date, principalCents: fullPrincipal,
    results: Object.fromEntries(Object.entries(outcomes).map(([key, result]) => [key, {
      waits: choices[key].filter(Boolean).length, investedCents: result.invested,
      differentDailyFills: settled ? changed(result) : null, edgeVsEarliestPercent: comparable ? edge(result, reference) : null
    }])),
    incrementalVsLastUsDropPercent: comparable ? edge(outcomes.onshoreCutoffDrop, outcomes.lastUsDropOnCovered) : null,
    worstCancelOneWaitPercent: cancellations.length && cancellations.every(({ invested }) => invested === fullPrincipal)
      ? Math.min(...cancellations.map((result) => edge(result, reference))) : null };
}

function indexOnshoreQuotes(rawQuotes, asOf) {
  const byDate = new Map(), states = {};
  const seenAt = new Map();
  for (const raw of rawQuotes) {
    const receipt = inspectSzseOnshoreArchive(raw);
    if (receipt.receivedAt > asOf) throw new Error("SZSE receipt cannot be in the future");
    const identity = `${receipt.requestStartedAt}/${raw.bodySha256}`;
    if (seenAt.has(receipt.receivedAt)) {
      if (seenAt.get(receipt.receivedAt) !== identity) throw new Error("Conflicting SZSE responses at the same receipt time");
      continue;
    }
    seenAt.set(receipt.receivedAt, identity);
    states[receipt.status] = (states[receipt.status] ?? 0) + 1;
    const list = byDate.get(receipt.date) ?? [];
    list.push(receipt);
    byDate.set(receipt.date, list);
  }
  for (const list of byDate.values()) list.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  return { byDate, states };
}

function buildSouthernOnshoreObserver({ southern, archive, market, checkedMarket, rawQuotes, asOf }) {
  if (archive.firstUnarchived || archive.archivedReceipts !== archive.receipts.length) throw new Error("Need the verified Southern receipt prefix");
  const parent = buildSouthernShadow({ protocol: southern, receipts: archive.receipts, asOf, market,
    marketCalendarThrough: checkedMarket.calendarVerifiedThrough, missingMarketCloses: checkedMarket.waitingForConfirmedCloses });
  const { byDate, states } = indexOnshoreQuotes(rawQuotes, asOf);
  const nav = new Map(archive.receipts.flatMap(({ entry }) => entry.kind === "nav" ? [[entry.date, entry.reinvestedNav]] : []));
  let lastMonth = "", pending = 0, invested = 0;
  const rows = archive.receipts.flatMap(({ entry, recordedAt }) => {
    if (entry.kind !== "open" || !parent.through || entry.date > parent.through) return [];
    const month = entry.date.slice(0, 7), deposit = month !== lastMonth;
    if (deposit) pending += southern.ordinaryCents;
    lastMonth = month;
    const candidate = Math.min(pending, entry.limitCents);
    const ordinary = candidate >= entry.minOrderCents ? candidate : 0;
    pending -= ordinary;
    invested += ordinary;
    return [{ ...entry, deposit, headroom: entry.limitCents - ordinary, nav: nav.get(entry.date),
      quote: chooseQuote(byDate.get(entry.date) ?? [], entry, recordedAt) }];
  });
  if (rows.length !== parent.validationDealingDays || invested !== parent.ordinaryDcaModel.investedCents ||
      pending !== parent.ordinaryDcaModel.queuedCents) throw new Error("Observer must preserve the frozen ordinary DCA queue");
  const days = attachShortWaitSignals(rows, market).map((row, index) => ({ ...row, index }));
  return { scope: "prospective_diagnostic_only_no_order_no_adoption", through: parent.through, parentStatus: parent.status,
    verifiedDealingDays: days.length, sourceReceiptCounts: states, matchedDealingDates: days.filter(({ quote }) => quote).length,
    dropLogPercent: DROP, waitSessions: 1, markAfterSessions: southern.waitSessions, regularDca: parent.ordinaryDcaModel,
    byFundingDay: Object.fromEntries(PAYDAYS.map((day) => [day, evaluateOnshoreLane(days, fundingDates(days, day), southern)])) };
}

module.exports = { chooseQuote, indexOnshoreQuotes, evaluateOnshoreLane, buildSouthernOnshoreObserver };
