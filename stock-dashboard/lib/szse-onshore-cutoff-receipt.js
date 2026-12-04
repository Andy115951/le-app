const { createHash } = require("node:crypto");
const { isDate } = require("./drawdown-vxn-study");

const SYMBOL = "159941";
const SOURCE = "https://www.szse.cn/api/market/ssjjhq/getTimeData?marketId=1&code=159941";
const MINUTE = 60_000;
const OFFSET = 8 * 60 * MINUTE;
const MAX_AGE = 2 * MINUTE;
const MIN_WINDOW = "13:15:00";
const CUTOFF = "13:30:00";

function szseResearchWindow(date) {
  if (!isDate(date)) throw new Error("Need a Shanghai research date");
  return { opensAt: new Date(localEpoch(date, MIN_WINDOW)).toISOString(),
    cutoffAt: new Date(localEpoch(date, CUTOFF)).toISOString() };
}

function localEpoch(date, time) {
  if (!isDate(date) || !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) return NaN;
  return Date.parse(`${date}T${time}+08:00`);
}

function utcEpoch(value) {
  if (typeof value !== "string") return NaN;
  const epoch = Date.parse(value);
  return Number.isFinite(epoch) && new Date(epoch).toISOString() === value ? epoch : NaN;
}

function quotePrice(value) {
  if (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value)) return NaN;
  const price = Number(value);
  return Number.isFinite(price) && price > 0 ? price : NaN;
}

function inspectSzseOnshoreReceipt({ requestStartedAt, receivedAt, payload }) {
  const started = utcEpoch(requestStartedAt), received = utcEpoch(receivedAt);
  if (!Number.isFinite(started) || !Number.isFinite(received) || received < started || received - started > 15_000) {
    throw new Error("Invalid local request interval");
  }
  const date = new Date(received + OFFSET).toISOString().slice(0, 10);
  const [marketDate, time] = typeof payload?.data?.marketTime === "string" ? payload.data.marketTime.split(" ") : [];
  const market = localEpoch(marketDate, time);
  const data = payload?.data;
  if (payload?.code !== "0" || data?.code !== SYMBOL || data?.groupId !== 8 || !Number.isFinite(market) ||
      ![data.now, data.close].every((value) => Number.isFinite(quotePrice(value))) || !Array.isArray(data.picupdata)) {
    throw new Error("Unexpected SZSE 159941 intraday response");
  }
  // The live chart can already contain a row labeled with the next minute's end.
  const completedTrades = data.picupdata.flatMap((row) => {
    if (!Array.isArray(row) || typeof row[0] !== "string" || !Number.isFinite(row[5]) || row[5] <= 0 ||
        !Number.isFinite(quotePrice(row[1]))) return [];
    const end = localEpoch(marketDate, `${row[0]}:00`);
    return Number.isFinite(end) && end <= market ? [end] : [];
  });
  const firstTradeEnd = completedTrades.length ? Math.min(...completedTrades) : NaN;
  const lastTradeEnd = completedTrades.length ? Math.max(...completedTrades) : NaN;
  const windowStart = localEpoch(date, MIN_WINDOW), cutoff = localEpoch(date, CUTOFF);
  let status;
  if (marketDate !== date || market > received || received - market > MAX_AGE) status = "stale_or_future_quote";
  else if (!Number.isFinite(lastTradeEnd) || market - lastTradeEnd > MAX_AGE) status = "no_recent_completed_trade_bar";
  else if (started < windowStart || market < windowStart || received > cutoff) status = "outside_research_window";
  else status = "within_research_window";
  const iso = (value) => Number.isFinite(value) ? new Date(value).toISOString() : null;
  return { date, status, requestStartedAt, receivedAt, observedAt: iso(market), cutoffAt: iso(cutoff),
    firstCompletedTradeBarEnd: iso(firstTradeEnd), lastCompletedTradeBarEnd: iso(lastTradeEnd),
    signalLogPercent: status === "within_research_window" ? 100 * Math.log(quotePrice(data.now) / quotePrice(data.close)) : null };
}

const hashBody = (body) => createHash("sha256").update(body).digest("hex");

function buildSzseOnshoreArchive({ requestStartedAt, receivedAt, body }) {
  return { version: 1, source: SOURCE, requestStartedAt, receivedAt, bodySha256: hashBody(body), body };
}

function inspectSzseOnshoreArchive(archive) {
  if (archive?.version !== 1 || archive.source !== SOURCE || typeof archive.body !== "string" ||
      hashBody(archive.body) !== archive.bodySha256) throw new Error("Invalid SZSE research archive or response digest");
  return inspectSzseOnshoreReceipt({ ...archive, payload: JSON.parse(archive.body) });
}

module.exports = { SOURCE, szseResearchWindow, inspectSzseOnshoreReceipt, buildSzseOnshoreArchive, inspectSzseOnshoreArchive };
