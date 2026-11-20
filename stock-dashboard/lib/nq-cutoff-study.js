const nyDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", dateStyle: "short" });
const FIFTEEN_MINUTES = 15 * 60_000;

function instant(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19) ? ms : NaN;
}

function marketDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value ?? "") && Number.isFinite(instant(value + "T00:00:00Z"));
}

function positive(value) { return Number.isFinite(value) && value > 0; }
function change(newPrice, oldPrice) { return (newPrice - oldPrice) / oldPrice * 100; }
function rate(count, total) { return total ? Number((count / total * 100).toFixed(2)) : null; }

function validateQuote(quote) {
  if (!quote) return null;
  const observed = instant(quote.observedAt);
  const available = instant(quote.availableAt);
  if (!positive(quote.price) || typeof quote.contract !== "string" || !/^NQ[HMUZ](?:\d{2}|\d{4})$/.test(quote.contract) ||
      ![observed, available].every(Number.isFinite) || available < observed) {
    throw new Error("NQ quotes require a dated quarterly contract, price, and valid UTC observation and availability times");
  }
  return { ...quote, observed, available };
}

function summarize(events, target) {
  const eligible = events.filter((item) => item.nqChangePercent !== 0 && item[target] !== 0);
  const up = eligible.filter((item) => item[target] > 0).length;
  const matches = eligible.filter((item) => Math.sign(item.nqChangePercent) === Math.sign(item[target])).length;
  return {
    scored: eligible.length,
    flatNqOrTarget: events.length - eligible.length,
    matched: matches,
    directionAccuracyPercent: rate(matches, eligible.length),
    alwaysUpAccuracyPercent: rate(up, eligible.length)
  };
}

function buildNqCutoffStudy({ rows, cutoffBeijing = "14:55", evaluationStart, evaluationEnd }) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(cutoffBeijing) || !marketDate(evaluationStart) ||
      !marketDate(evaluationEnd) || evaluationStart > evaluationEnd || !Array.isArray(rows) || !rows.length) {
    throw new Error("Provide a valid Beijing cutoff, evaluation date range, and session rows");
  }
  const exclusions = {};
  const events = [];
  let sessions = 0;
  let lastDate = "";
  for (const row of rows) {
    if (!marketDate(row?.date) || row.date <= lastDate) throw new Error("Expected unique ascending US market dates");
    lastDate = row.date;
    if (row.date < evaluationStart || row.date > evaluationEnd) continue;
    const { qqq, nq } = row;
    const cutoff = Date.parse(row.date + "T" + cutoffBeijing + ":00+08:00");
    const previousClose = instant(qqq?.previousCloseAt);
    const open = instant(qqq?.openAt);
    const close = instant(qqq?.closeAt);
    if (![qqq?.previousClose, qqq?.open, qqq?.close].every(positive) ||
        ![previousClose, open, close].every(Number.isFinite) || previousClose >= cutoff || cutoff >= open || open >= close ||
        nyDate.format(previousClose) >= row.date || nyDate.format(open) !== row.date || nyDate.format(close) !== row.date) {
      throw new Error("Invalid QQQ session or cutoff on " + row.date);
    }
    sessions++;
    const reference = validateQuote(nq?.reference);
    const snapshot = validateQuote(nq?.snapshot);
    let excluded;
    if (!reference || !snapshot) excluded = "missingQuote";
    else if (snapshot.available > cutoff || reference.available > cutoff) excluded = "availableAfterCutoff";
    else if (reference.contract !== snapshot.contract) excluded = "differentContract";
    else if (reference.observed > previousClose || previousClose - reference.observed > FIFTEEN_MINUTES) excluded = "referenceNotNearPriorClose";
    else if (cutoff - snapshot.observed > FIFTEEN_MINUTES) excluded = "staleSnapshot";
    if (excluded) {
      exclusions[excluded] = (exclusions[excluded] ?? 0) + 1;
      continue;
    }
    events.push({
      date: row.date,
      contract: snapshot.contract,
      nqChangePercent: change(snapshot.price, reference.price),
      openGapPercent: change(qqq.open, qqq.previousClose),
      closeVsPreviousPercent: change(qqq.close, qqq.previousClose),
      closeVsOpenPercent: change(qqq.close, qqq.open)
    });
  }
  return {
    version: "nq-beijing-cutoff-study-v1",
    cutoffBeijing, evaluationStart, evaluationEnd, sessions, pairedSessions: events.length, exclusions,
    results: Object.fromEntries(["openGapPercent", "closeVsPreviousPercent", "closeVsOpenPercent"]
      .map((target) => [target, summarize(events, target)])),
    events
  };
}

module.exports = { buildNqCutoffStudy };
