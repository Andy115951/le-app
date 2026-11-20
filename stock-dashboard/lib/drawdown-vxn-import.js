const { parseYahooDailyBars } = require("./historical-market-data");

function readCsv(text, dateHeaders, valueHeader, allowMissing) {
  const [header, ...lines] = text.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  const split = (line) => line.split(",").map((field) => field.trim().replace(/^"(.*)"$/, "$1"));
  const columns = split(header);
  const dateIndex = columns.findIndex((column) => dateHeaders.includes(column));
  const valueIndex = columns.indexOf(valueHeader);
  if (dateIndex < 0 || valueIndex < 0) throw new Error("Missing date or " + valueHeader + " CSV column");
  const result = new Map();
  for (const line of lines) {
    const cells = split(line);
    const date = cells[dateIndex];
    const value = cells[valueIndex];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || result.has(date)) throw new Error("Invalid or duplicate CSV date");
    if (allowMissing && (value === "." || value === "")) result.set(date, null);
    else if (Number.isFinite(Number(value)) && Number(value) > 0) result.set(date, Number(value));
    else throw new Error("Invalid " + valueHeader + " value on " + date);
  }
  if (!result.size) throw new Error("Empty " + valueHeader + " series");
  return result;
}

function prepareDrawdownVxnStudy(config, qqqText, vxnText) {
  const { vxnLagSessions = 1, vxnNonSessionDates = [], ...options } = config;
  if (vxnLagSessions !== 0 && vxnLagSessions !== 1) throw new Error("Use a VXN publication proxy of zero or one session");
  if (!Array.isArray(vxnNonSessionDates) || !vxnNonSessionDates.every((date) => typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date))) {
    throw new Error("Provide confirmed non-session dates as YYYY-MM-DD strings");
  }
  const isYahooJson = qqqText.trimStart().startsWith("{");
  let qqq;
  if (isYahooJson) {
    const payload = JSON.parse(qqqText);
    if (payload?.chart?.result?.[0]?.meta?.symbol !== "QQQ") throw new Error("Expected Yahoo QQQ daily chart export");
    const { bars } = parseYahooDailyBars(payload, "QQQ");
    if (bars.length !== payload.chart.result[0].timestamp.length) throw new Error("QQQ daily chart contains incomplete bars");
    qqq = new Map(bars.map(({ marketDate, adjustedClose }) => [marketDate, adjustedClose]));
    if (qqq.size !== bars.length) throw new Error("Duplicate QQQ session date");
  } else {
    qqq = readCsv(qqqText, ["Date", "date"], "Adj Close", false);
  }
  const vxn = readCsv(vxnText, ["observation_date", "DATE"], "VXNCLS", true);
  const dates = [...qqq.keys()].sort();
  if (dates[0] >= options.evaluationStart || dates.at(-1) < options.evaluationEnd) {
    throw new Error("QQQ history must cover warmup and the requested evaluation end date (use the last session)");
  }
  const notInQqq = [...vxn].filter(([date, value]) => value !== null && date >= dates[0] && date <= dates.at(-1) && !qqq.has(date));
  const unexpected = notInQqq.filter(([date]) => !vxnNonSessionDates.includes(date));
  if (unexpected.length) throw new Error("QQQ is missing dates with VXN closes, including " + unexpected[0][0]);
  const sessions = dates.map((date, i) => {
    const observedOn = dates[i - vxnLagSessions];
    const value = vxn.get(observedOn);
    return {
      date,
      adjustedClose: qqq.get(date),
      ...(value == null ? {} : { vxn: { value, observedOn, availableOn: date } })
    };
  });
  return {
    options: { ...options, sessions },
    inputCoverage: {
      qqq: isYahooJson ? "Yahoo Finance QQQ adjusted daily close" : "Local QQQ adjusted close CSV",
      vxn: "Cboe VXNCLS via FRED CSV",
      firstSession: dates[0],
      lastSession: dates.at(-1),
      qqqSessions: sessions.length,
      excludedVxnNonSessionDates: notInQqq.map(([date]) => date),
      vxnLagSessions,
      availability: "Assumed publication lag, not verified historical release timestamps"
    }
  };
}

module.exports = { prepareDrawdownVxnStudy };
