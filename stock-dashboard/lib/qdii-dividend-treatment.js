const { prepareQdiiNavBasis } = require("./qdii-nav-basis");
const { buildQdiiTopUpStudy } = require("./qdii-top-up-study");

const FOLLOWUP_DAYS = [1095, 1825];
const DAY_MS = 86_400_000;
const avg = (xs) => xs.length ? xs.reduce((sum, x) => sum + x, 0) / xs.length : null;
const round = (x) => x === null ? null : Number(x.toFixed(6)) + 0;
const sign = (x) => Math.abs(x) < 1e-8 ? 0 : Math.sign(x);

function cashDividendValuationRows(rows, distributions) {
  const cashByDate = new Map(distributions.map(({ date, cashPerUnit }) => [date, cashPerUnit]));
  let cashToDate = 0;
  return rows.map(({ date, unitNav }) => {
    cashToDate += cashByDate.get(date) ?? 0;
    return { date, unitNav, cashToDate };
  });
}

function projectCashPrices(rows, target) {
  // At this mark the engine values each purchase by 1 / its price here.
  // Substitute the marked value of its raw units plus their intervening cash distributions.
  return rows.map(({ date, unitNav, cashToDate }) => ({
    date,
    nav: date <= target.date ? unitNav / (target.unitNav + (target.cashToDate - cashToDate)) : unitNav
  }));
}

function episodeMean(rows, get) {
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.episode)) groups.set(row.episode, []);
    groups.get(row.episode).push(get(row));
  }
  return round(avg([...groups.values()].map(avg)));
}

function sameFills(mark, scores, compare) {
  if (!compare || compare.status !== "scored" || compare.markDate !== mark) return false;
  return Object.entries(scores).every(([key, row]) => ["uninvestedCents", "fills", "firstFillDate", "lastFillDate"]
    .every((field) => row[field] === compare.policies[key][field]));
}

function buildQdiiDividendTreatment({ navBasis, excludeExDateOrders = false, ...config }) {
  if (typeof excludeExDateOrders !== "boolean") throw new Error("excludeExDateOrders must be boolean");
  const { series, audit } = prepareQdiiNavBasis(navBasis);
  if (excludeExDateOrders) {
    config.dealing = { ...config.dealing,
      closedDates: [...new Set([...(config.dealing?.closedDates ?? []), ...navBasis.distributions.map(({ date }) => date)])].sort() };
  }
  const valuedRows = cashDividendValuationRows(navBasis.rows, navBasis.distributions);
  const byDate = new Map(valuedRows.map((row) => [row.date, row]));
  const adjustedByDate = new Map(series.map(({ date, nav }) => [date, nav]));
  const reinvest = buildQdiiTopUpStudy({ ...config, nav: series });
  const rawNav = valuedRows.map(({ date, unitNav: nav }) => ({ date, nav }));
  const raw = buildQdiiTopUpStudy({ ...config, nav: rawNav });
  const cashReports = new Map();

  const horizons = reinvest.horizons.map(({ calendarDays, reviews }, i) => {
    const rawReviews = new Map(raw.horizons[i].reviews.map((row) => [row.date, row]));
    const priced = reviews.filter(({ status }) => status === "scored").map((row) => {
      const { date, episode, level, markDate, policies } = row;
      if (!cashReports.has(markDate)) {
        cashReports.set(markDate, buildQdiiTopUpStudy({ ...config, nav: projectCashPrices(valuedRows, byDate.get(markDate)) }));
      }
      const cash = cashReports.get(markDate).horizons[i].reviews.find((r) => r.date === date);
      const rawRow = rawReviews.get(date);
      if (!sameFills(markDate, policies, cash) || !sameFills(markDate, policies, rawRow)) {
        throw new Error("Valuation changes cannot change priced review dates or order fills");
      }
      const scores = Object.fromEntries(Object.entries(policies).map(([key, v]) => {
        const cashReturn = cash.policies[key].returnPercent;
        const retainedDividend = (cashReturn - rawRow.policies[key].returnPercent) * reinvest.rule.trancheCents / 100;
        if (retainedDividend < -1e-6) throw new Error("Declared cash distributions cannot create a negative entitlement");
        return [key, { firstFillDate: v.firstFillDate, reinvestedReturnPercent: v.returnPercent, cashRetainedReturnPercent: cashReturn,
          cashDividendValueCents: round(Math.max(0, retainedDividend)) }];
      }));
      const observedFollowups = calendarDays === 365 ? FOLLOWUP_DAYS.flatMap((days) => {
        const dateThreshold = new Date(Date.parse(date) + days * DAY_MS).toISOString().slice(0, 10);
        const next = valuedRows.find((r) => r.date >= dateThreshold && r.date > markDate);
        if (!next || next.date > config.through) return [];
        const previous = byDate.get(markDate);
        const stillHeld = Object.entries(scores).flatMap(([key, score]) => {
          const rawScore = rawRow.policies[key];
          if (rawScore.uninvestedCents > 0) return [];
          const tranche = reinvest.rule.trancheCents;
          const rawUnits = tranche * (1 + rawScore.returnPercent / 100) / previous.unitNav;
          return [[key, {
            reinvestedValue: tranche * (1 + score.reinvestedReturnPercent / 100) *
              (adjustedByDate.get(next.date) / adjustedByDate.get(markDate)),
            cashRetainedValue: rawUnits * (next.unitNav + (next.cashToDate - previous.cashToDate)) + score.cashDividendValueCents
          }]];
        });
        return [{ days, date: next.date, policies: Object.fromEntries(stillHeld) }];
      }) : [];
      return { date, episode, level, markDate, policies: scores, observedFollowups };
    });
    const keys = Object.keys(reinvest.horizons[i].policies).filter((key) => key !== "immediate");
    const byPolicy = Object.fromEntries(keys.map((key) => {
      const delta = (row, basis) => row.policies[key][basis] - row.policies.immediate[basis];
      const relative = (row, basis) => delta(row, basis) / (1 + row.policies.immediate[basis] / 100);
      const reinvested = (row) => delta(row, "reinvestedReturnPercent");
      const retained = (row) => delta(row, "cashRetainedReturnPercent");
      return [key, {
        episodeWeightedReinvestedDeltaPoints: episodeMean(priced, reinvested),
        episodeWeightedCashRetainedDeltaPoints: episodeMean(priced, retained),
        episodeWeightedReinvestedValueEdgePercent: episodeMean(priced, (row) => relative(row, "reinvestedReturnPercent")),
        episodeWeightedCashRetainedValueEdgePercent: episodeMean(priced, (row) => relative(row, "cashRetainedReturnPercent")),
        oppositeSignReviews: priced.filter((row) => sign(reinvested(row)) * sign(retained(row)) < 0).length,
        changedDirectionOrTieReviews: priced.filter((row) => sign(reinvested(row)) !== sign(retained(row))).length
      }];
    }));
    const followupSummaries = calendarDays === 365 ? FOLLOWUP_DAYS.map((days) => ({
      days, policies: Object.fromEntries(keys.map((key) => {
        const comparable = priced.flatMap(({ episode, observedFollowups }) => {
          const row = observedFollowups.find((r) => r.days === days)?.policies;
          if (!row?.[key] || !row.immediate) return [];
          const relativeAtMark = (metric) => (row[key][metric] / row.immediate[metric] - 1) * 100;
          return [{ episode, reinvested: relativeAtMark("reinvestedValue"), retained: relativeAtMark("cashRetainedValue") }];
        });
        return [key, { reviews: comparable.length,
          episodeWeightedReinvestedValueEdgePercent: episodeMean(comparable, (row) => row.reinvested),
          episodeWeightedCashRetainedValueEdgePercent: episodeMean(comparable, (row) => row.retained),
          oppositeSignReviews: comparable.filter((row) => sign(row.reinvested) * sign(row.retained) < 0).length }];
      }))
    })) : [];
    return { calendarDays, scoredReviews: priced.length, episodes: new Set(priced.map((row) => row.episode)).size,
      skippedReviews: reviews.length - priced.length, policies: byPolicy, followupSummaries, reviews: priced };
  });
  return { version: "qdii-dividend-treatment-v1", scope: "earmarked_extra_cash_valuation_only",
    cashConvention: "credit_on_ex_date_no_yield_or_reinvestment", excludeExDateOrders,
    navAudit: audit, rule: reinvest.rule, horizons };
}

module.exports = { buildQdiiDividendTreatment, cashDividendValuationRows, projectCashPrices };
