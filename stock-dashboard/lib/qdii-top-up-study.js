const { isDate, validateDrawdownVxnInput } = require("./drawdown-vxn-study");
const { completedMonthTrend, firstReviewSignals } = require("./top-up-trend-study");

const HORIZONS = [182, 365];
const WAIT_OPEN_DAYS = 22;
const POLICIES = ["immediate", "fixedDelay", "fixedSplit", "trendDelay", "trendSplit"];
const DAY_MS = 86_400_000;
const afterDays = (date, days) => new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
const cents = (value) => Number.isSafeInteger(value) && value >= 0;
const mean = (values) => values.length ? Number((values.reduce((sum, v) => sum + v, 0) / values.length).toFixed(4)) : null;

function dealingSessions(market, nav, { calendarMode, openDates, closedDates = [], capMode, limitCents,
  limitPeriods = [], ordinaryCentsByDate = {} }) {
  const strings = (value) => Array.isArray(value) && value.every(isDate) && new Set(value).size === value.length;
  if (!["explicit", "jointNavProxy"].includes(calendarMode) || !strings(closedDates) ||
      (calendarMode === "explicit" ? !strings(openDates) : openDates !== undefined)) {
    throw new Error("Provide an explicit dealing calendar or select jointNavProxy");
  }
  if (!["unlimited", "constant", "periods"].includes(capMode) ||
      (capMode === "constant" ? !cents(limitCents) : limitCents !== undefined) ||
      !Array.isArray(limitPeriods) || (capMode !== "periods" && limitPeriods.length) ||
      limitPeriods.some((p, i) => !isDate(p?.from) || !isDate(p?.through) || p.from > p.through ||
        !cents(p.limitCents) || (i && limitPeriods[i - 1].through >= p.from))) {
    throw new Error("Provide unlimited, constant, or sorted (nonoverlapping) daily quota periods in cents");
  }
  if (!ordinaryCentsByDate || typeof ordinaryCentsByDate !== "object" || Array.isArray(ordinaryCentsByDate) ||
      Object.entries(ordinaryCentsByDate).some(([date, amount]) => !isDate(date) || !cents(amount))) {
    throw new Error("Provide ordinary subscriptions by dealing date in cents");
  }

  const marketDates = new Set(market.map(({ date }) => date));
  const navDates = new Map(nav.map(({ date }, i) => [date, i]));
  const closed = new Set(closedDates);
  if (openDates?.some((date) => !closed.has(date) && !marketDates.has(date))) {
    throw new Error("A declared dealing day is not a US market session");
  }
  const dates = (openDates ?? nav.map(({ date }) => date).filter((date) => marketDates.has(date)))
    .filter((date) => !closed.has(date)).sort();
  const usable = new Set(dates);
  if (Object.keys(ordinaryCentsByDate).some((date) => !usable.has(date))) {
    throw new Error("Ordinary subscriptions require a valid dealing date");
  }
  return dates.map((date) => {
    if (!navDates.has(date)) throw new Error("A declared dealing day is missing its NAV: " + date);
    const cap = capMode === "unlimited" ? Infinity : capMode === "constant" ? limitCents :
      limitPeriods.find((p) => p.from <= date && date <= p.through)?.limitCents;
    const ordinary = ordinaryCentsByDate[date] ?? 0;
    if (ordinary > cap) throw new Error("Ordinary subscriptions already exceed the modeled quota on " + date);
    return { date, navIndex: navDates.get(date), headroom: cap === undefined ? null : cap - ordinary };
  });
}

function releasePlan(reviews, nav, market, open) {
  const trend = completedMonthTrend(market);
  let priorClose = -1;
  const above = open.map(({ date }) => {
    while (market[priorClose + 1]?.date < date) priorClose++;
    return trend[priorClose]?.above ?? null;
  });
  return reviews.map((r) => {
    // A New York close cannot be known by the same calendar date's China cutoff.
    const first = open.findIndex(({ date }) => date > r.date);
    const markIndexes = HORIZONS.map((days) => nav.findIndex(({ date }) => date >= afterDays(r.date, days)));
    if (first < 0) return { ...r, first, markIndexes, releases: null };
    const deadline = first + WAIT_OPEN_DAYS;
    let confirmed = first;
    if (above[first] === false) {
      confirmed = deadline;
      for (let i = first + 1; i < deadline && i < open.length; i++) {
        if (above[i] === true) { confirmed = i; break; }
      }
    }
    const all = (day) => [[day, 1]];
    const split = (day) => day === first ? all(first) : [[first, 0.5], [day, 0.5]];
    return { ...r, first, markIndexes, releases: {
      immediate: all(first), fixedDelay: all(deadline), fixedSplit: split(deadline),
      trendDelay: all(confirmed), trendSplit: split(confirmed)
    } };
  });
}

function execute(policy, lots, open, { trancheCents, minOrderCents, purchaseFeeBps }) {
  const orders = lots.map(() => []);
  const queue = [];
  const releases = new Map();
  let unknownQuotaFrom = null;
  for (let lotIndex = 0; lotIndex < lots.length; lotIndex++) {
    const plan = lots[lotIndex].releases?.[policy] ?? [];
    let allocated = 0;
    plan.forEach(([day, fraction], i) => {
      const amount = i === plan.length - 1 ? trancheCents - allocated : Math.floor(trancheCents * fraction);
      allocated += amount;
      if (!amount) return;
      if (!releases.has(day)) releases.set(day, []);
      releases.get(day).push({ lotIndex, amount });
    });
  }
  for (let i = 0; i < open.length; i++) {
    const { navIndex, headroom, date } = open[i];
    queue.push(...releases.get(i) ?? []);
    const pending = queue.reduce((sum, leg) => sum + leg.amount, 0);
    if (pending < minOrderCents) continue;
    if (headroom === null) { unknownQuotaFrom = date; break; }
    let fill = Math.min(headroom, pending);
    if (fill < minOrderCents) continue;
    // A single daily order uses the remaining quota; released cash joins the queue FIFO.
    while (fill > 0) {
      const leg = queue[0];
      const amount = Math.min(fill, leg.amount);
      orders[leg.lotIndex].push({ navIndex, date, amount, netAmount: amount / (1 + purchaseFeeBps / 10_000) });
      leg.amount -= amount;
      fill -= amount;
      if (!leg.amount) queue.shift();
    }
  }
  return { orders, unknownQuotaFrom };
}

function resultAt(orders, nav, start, end, principal) {
  let cash = principal, units = 0, i = 0, low = principal, value = principal;
  for (let index = start; index <= end; index++) {
    for (; orders[i]?.navIndex === index; i++) {
      const order = orders[i];
      cash -= order.amount;
      units += order.netAmount / nav[index].nav;
    }
    value = cash + units * nav[index].nav;
    low = Math.min(low, value);
  }
  return { returnPercent: (value / principal - 1) * 100, worstLossPercent: (low / principal - 1) * 100,
    uninvestedCents: cash, fills: i, firstFillDate: i ? orders[0].date : null, lastFillDate: i ? orders[i - 1].date : null };
}

function summarize(rows) {
  const episodes = new Map();
  for (const row of rows) {
    if (!episodes.has(row.episode)) episodes.set(row.episode, []);
    episodes.get(row.episode).push(row);
  }
  const byEpisode = (value) => mean([...episodes.values()].map((episode) => mean(episode.map(value))));
  return { scoredReviews: rows.length, episodes: episodes.size,
    policies: Object.fromEntries(POLICIES.map((key) => [key, {
      meanReturnPercent: byEpisode((row) => row.policies[key].returnPercent),
      returnDeltaPoints: byEpisode((row) => row.policies[key].returnPercent - row.policies.immediate.returnPercent),
      worstLossDeltaPoints: byEpisode((row) => row.policies[key].worstLossPercent - row.policies.immediate.worstLossPercent),
      incompleteReviews: rows.filter((row) => row.policies[key].uninvestedCents > 0).length
    }])) };
}

function buildQdiiTopUpStudy({ market, nav, from, signalEnd, through, dealing, trancheCents = 100_000,
  minOrderCents = 100, purchaseFeeBps = 0, peakMode = "history" }) {
  if (![from, signalEnd, through].every(isDate) || from > signalEnd || signalEnd > through || !dealing ||
      !cents(trancheCents) || trancheCents < minOrderCents || trancheCents > 100_000_000 || !cents(minOrderCents) ||
      !minOrderCents || !Number.isFinite(purchaseFeeBps) || purchaseFeeBps < 0 || purchaseFeeBps > 500 ||
      !["history", "rolling252"].includes(peakMode)) throw new Error("Invalid QDII study dates, dealing rules, budget or fee");
  validateDrawdownVxnInput({ sessions: market, evaluationStart: from, evaluationEnd: through, drawdownPercent: 10 });
  if (market.findIndex((row) => row.date >= from) < 252 || market.at(-1).date < through || !Array.isArray(nav) ||
      !nav.length || nav[0]?.date > from || nav.at(-1)?.date < through || nav.some((r, i) => !isDate(r?.date) ||
        !Number.isFinite(r.nav) || r.nav <= 0 || (i && nav[i - 1].date >= r.date))) {
    throw new Error("Need 252 warmup market closes and ordered positive NAV through evaluation end");
  }
  const observedNav = nav.filter((row) => row.date <= through);
  const observedMarket = market.filter((row) => row.date <= through);
  const open = dealingSessions(observedMarket, observedNav, dealing);
  const reviews = firstReviewSignals(observedMarket, peakMode).filter((r) => from <= r.date && r.date <= signalEnd);
  const lots = releasePlan(reviews, observedNav, observedMarket, open);
  const histories = Object.fromEntries(POLICIES.map((p) => [p, execute(p, lots, open,
    { trancheCents, minOrderCents, purchaseFeeBps })]));
  return {
    version: "qdii-top-up-v1", rule: { from, signalEnd, through, peakMode, waitOpenDays: WAIT_OPEN_DAYS,
      calendarMode: dealing.calendarMode, capMode: dealing.capMode, trancheCents, purchaseFeeBps, minOrderCents },
    coverage: { dealingDays: open.length, netAssetValues: observedNav.length, reviewSignals: lots.length,
      unknownQuotaFromByPolicy: Object.fromEntries(POLICIES.map((p) => [p, histories[p].unknownQuotaFrom])) },
    executionAsOf: lots.map(({ date, level }, i) => ({ date, level, policies: Object.fromEntries(POLICIES.map((p) => {
      const { orders, unknownQuotaFrom } = histories[p];
      const entries = orders[i];
      return [p, { filledCents: entries.reduce((sum, order) => sum + order.amount, 0),
        firstFillDate: entries[0]?.date ?? null, lastFillDate: entries.at(-1)?.date ?? null,
        quotaCoverage: unknownQuotaFrom ? "partial" : "modeled" }];
    })) })),
    horizons: HORIZONS.map((calendarDays, j) => {
      const rows = lots.map(({ date, level, episode, first, markIndexes }, i) => {
        const mark = markIndexes[j];
        const firstDealingDate = open[first]?.date ?? null;
        const base = { date, level, episode, firstDealingDate };
        if (mark < 0) return { ...base, status: "not_mature" };
        const markDate = observedNav[mark].date;
        if (POLICIES.some((p) => histories[p].unknownQuotaFrom && histories[p].unknownQuotaFrom <= markDate)) {
          return { ...base, markDate, status: "unknown_quota" };
        }
        const funding = observedNav.findIndex((row) => row.date > date);
        return { ...base, markDate, status: "scored", policies: Object.fromEntries(POLICIES.map((p) => [p,
          resultAt(histories[p].orders[i], observedNav, funding, mark, trancheCents)])) };
      });
      return { calendarDays, ...summarize(rows.filter((r) => r.status === "scored")), reviews: rows };
    })
  };
}

module.exports = { buildQdiiTopUpStudy, dealingSessions };
