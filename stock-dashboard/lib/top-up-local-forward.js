const { buildTopUpForward, digest, completedCloseThrough } = require("./top-up-forward");
const { normalizeOpen, simulateExtraAllocation } = require("./extra-allocation-study");

const POLICIES = ["arrival", "fixedWait22", "localDip3"];
const EXPECTED = { reservePercent: 50, discountPercent: 3, waitSessions: 22 };
const canonicalHash = (value) => digest(JSON.stringify(value));

function visibleDipLags(days, referenceByDay, { discountPercent, waitSessions }) {
  return days.flatMap((day, index) => {
    if (!day.deposit) return [];
    const anchor = referenceByDay[index];
    if (!(anchor > 0)) throw new Error("A funding date needs a prior confirmed Nasdaq close");
    for (let lag = 1; lag < waitSessions && days[index + lag]; lag++) {
      const observed = referenceByDay[index + lag];
      if (!(observed > 0)) throw new Error("A dealing date needs a prior confirmed Nasdaq close");
      if (observed <= anchor * (1 - discountPercent / 100) + 1e-9) return [lag];
    }
    return [waitSessions];
  });
}

function evaluateMonths(open, nav, previousCloses, protocol, settings, months) {
  const deposits = open.filter((row) => row.deposit);
  if (!deposits.length) return { months, status: "awaiting_start", fundedMonths: 0 };
  const lastDeposit = deposits[months - 1];
  const deadline = lastDeposit ? lastDeposit.i + settings.waitSessions : Infinity;
  const firstExcluded = deposits[months]?.i ?? Infinity;
  const matured = Boolean(lastDeposit) && open.at(-1).i >= deadline;
  const active = open.filter((day) => day.i <= deadline).map((day) =>
    day.i < firstExcluded ? day : { ...day, deposit: false });
  const lags = visibleDipLags(active, previousCloses.slice(0, active.length), protocol.rule);
  const valuation = { rows: nav, endIndex: active.at(-1).navIndex };
  const run = (name, delayPlan) => simulateExtraAllocation(name, active, valuation, { ...settings, delayPlan });
  const scores = { arrival: run("arrival"), fixedWait22: run("calendarReserve"), localDip3: run("calendarReserve", lags) };
  const reference = scores.arrival;
  return {
    months, status: matured ? "mature" : "provisional", asOfMark: active.at(-1).date,
    fundedMonths: Math.min(months, deposits.length),
    policies: Object.fromEntries(POLICIES.map((key) => {
      const score = scores[key];
      if (score.contributions !== reference.contributions || (matured && score.investedCents !== score.contributions)) {
        throw new Error("Each comparison must use matching principal and settle by its evaluation deadline");
      }
      const endValueDeltaPercent = (score.endingValueCents / reference.endingValueCents - 1) * 100;
      const endValueDeltaVsFixedPercent = (score.endingValueCents / scores.fixedWait22.endingValueCents - 1) * 100;
      const qualifies = key === "localDip3" && matured && months === protocol.gate.primaryMonths &&
        endValueDeltaPercent >= protocol.gate.minEndValueEdgePercent && endValueDeltaVsFixedPercent > 1e-9;
      return [key, { contributions: score.contributions, investedCents: score.investedCents,
        endingCashCents: score.endingCashCents, endingValueCents: score.endingValueCents, maxDrawdownPercent: score.maxDrawdownPercent,
        ...(key === "localDip3" ? { earlyReleases: lags.filter((lag) => lag < settings.waitSessions).length } : {}),
        endValueDeltaPercent, endValueDeltaVsFixedPercent,
        drawdownDeltaPoints: score.maxDrawdownPercent - reference.maxDrawdownPercent,
        review: qualifies ? "candidate_for_independent_validation" : "no_adoption" }];
    }))
  };
}

function buildTopUpLocalForward({ protocol, feedProtocol, feedJournal, market, capturedAt, calendarExtension }) {
  const { rule, gate, frozenAt, feedProtocolSha256 } = protocol ?? {};
  if (protocol?.version !== 2 || !rule || Object.keys(EXPECTED).some((key) => rule[key] !== EXPECTED[key]) ||
      protocol.horizons?.join(",") !== "12,36,60,120" || gate?.primaryMonths !== 60 ||
      gate.minEndValueEdgePercent !== 0.5 || gate.mustAlsoBeatFixedWait !== true ||
      !Number.isFinite(Date.parse(frozenAt)) || new Date(frozenAt).toISOString() !== frozenAt ||
      feedProtocolSha256 !== canonicalHash(feedProtocol) || protocol.start !== feedProtocol.start ||
      protocol.start <= frozenAt.slice(0, 10) || frozenAt < feedProtocol.frozenAt || capturedAt < frozenAt ||
      completedCloseThrough(frozenAt) >= protocol.start || !feedJournal?.captures?.length) {
    throw new Error("Invalid frozen local-dip protocol or missing verified v1 feed journal");
  }
  const feed = buildTopUpForward({ protocol: feedProtocol, market, capturedAt, calendarExtension, journal: feedJournal });
  if (feed.journal.captures.length !== feedJournal.captures.length) {
    throw new Error("Run the v1 collector first; v2 only uses closes already recorded in its verified journal");
  }
  const nav = market.map(({ date, adjustedClose }) => ({ date, nav: adjustedClose }));
  const open = normalizeOpen(market, nav, { calendarMode: "jointNavProxy", capMode: "unlimited" }, "history")
    .filter((day) => day.date >= protocol.start);
  const previousCloses = open.map(({ navIndex }) => market[navIndex - 1]?.adjustedClose);
  const settings = { ...feedProtocol.settings, reservePercent: rule.reservePercent, waitSessions: rule.waitSessions };
  const horizons = protocol.horizons.map((months) => evaluateMonths(open, nav, previousCloses, protocol, settings, months));
  return { protocolId: protocol.id, protocolSha256: canonicalHash(protocol), feedProtocolSha256,
    feedCaptureSha256: feedJournal.captures.at(-1).hash, start: protocol.start, capturedAt, through: feed.report.through,
    validationSessions: open.length, calendarNeedsExtension: feed.report.calendarNeedsExtension,
    calendarVerifiedThrough: feed.report.calendarVerifiedThrough, waitingForConfirmedCloses: feed.report.waitingForConfirmedCloses,
    primaryTestMature: horizons.find((h) => h.months === gate.primaryMonths).status === "mature", shadowOnly: true, horizons };
}

module.exports = { buildTopUpLocalForward, visibleDipLags };
