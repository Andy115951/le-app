const { isDate } = require("./drawdown-vxn-study");

const SOURCE = "https://indexes.nasdaq.com/Index/HistoryData";
const MAX_BYTES = 64 * 1024;

function readNasdaqNdxEod(bytes, date) {
  if (!isDate(date) || !Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_BYTES) {
    throw new Error("Need a bounded official single-date NDX EOD response");
  }
  const input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  const row = input?.aaData?.[0];
  if (!Array.isArray(input?.aaData) || input.aaData.length !== 1 || input.iTotalRecords !== 1 ||
      input.iTotalDisplayRecords !== 1 || row?.TradeDate !== date + "T00:00:00" || row.TimeStamp !== row.TradeDate ||
      row.Currency !== "USD" || !Number.isFinite(row.Value) || row.Value <= 0) {
    throw new Error("Nasdaq EOD response does not verify the exact completed date and index value");
  }
  const roundedCents = Math.round(row.Value * 100);
  if (!Number.isSafeInteger(roundedCents) || roundedCents <= 0) throw new Error("Invalid NDX EOD price precision");
  return { date, adjustedClose: roundedCents / 100 };
}

async function fetchNasdaqNdxEod(date, fetcher = fetch) {
  if (!isDate(date)) throw new Error("Use a valid single EOD date");
  const day = date + "T00:00:00";
  const response = await fetcher(SOURCE, { method: "POST", credentials: "omit", redirect: "error",
    headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ id: "NDX", startDate: day, endDate: day, timeOfDay: "EOD" }) });
  if (!response.ok || !response.body) throw new Error("Nasdaq public EOD download failed");
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error("Nasdaq EOD response exceeded the size limit");
    chunks.push(Buffer.from(chunk));
  }
  const bytes = Buffer.concat(chunks);
  return { bytes, close: readNasdaqNdxEod(bytes, date) };
}

module.exports = { SOURCE, readNasdaqNdxEod, fetchNasdaqNdxEod };
