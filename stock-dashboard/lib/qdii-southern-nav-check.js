const { isDate } = require("./drawdown-vxn-study");
const { prepareQdiiNavBasis } = require("./qdii-nav-basis");

const SHARE = "021000";
const SOURCE = "https://www.nffund.com/nfwebApi/fund/netValue";
const ANCHOR = Object.freeze({ date: "2026-11-25", unitNav: 2.0127, cumulativeNav: 2.0127 });
const DAY = 86_400_000;
const MAX_BYTES = 2 * 1024 * 1024;
const date8 = (date) => (typeof date === "string" || Number.isSafeInteger(date)) && /^\d{8}$/.test(String(date)) ?
  String(date).replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3") : null;
const iso = (time) => typeof time === "string" && Number.isFinite(Date.parse(time)) && new Date(time).toISOString() === time;
const cnDay = (time) => new Date(Date.parse(time) + 8 * 3_600_000).toISOString().slice(0, 10);
const decimal = (value) => typeof value === "number" || (typeof value === "string" && /^\d+(\.\d+)?$/.test(value)) ? Number(value) : NaN;
const positive = (value) => Number.isFinite(value) && value > 0;

function extractSouthernNav(snapshot) {
  const { code, data } = snapshot ?? {};
  const { dtlist, navList, navLJList } = data ?? {};
  const from = date8(data?.startDate), through = date8(data?.endDate);
  if (code !== "ETS-5BP00000" || !isDate(from) || !isDate(through) || from > through ||
      ![dtlist, navList, navLJList].every(Array.isArray) || !dtlist.length ||
      navList.length !== dtlist.length || navLJList.length !== dtlist.length) {
    throw new Error("Invalid Southern public NAV response");
  }
  const seen = new Set();
  const rows = dtlist.map((stamp, i) => {
    const date = date8(stamp);
    const unitNav = decimal(navList[i]), cumulativeNav = decimal(navLJList[i]);
    if (!isDate(date) || date < from || date > through || seen.has(date) || !positive(unitNav) || !positive(cumulativeNav)) {
      throw new Error("NAV dates and both positive NAV series must be unambiguous");
    }
    seen.add(date);
    return { date, unitNav, cumulativeNav };
  }).sort((a, b) => a.date.localeCompare(b.date));
  if (rows[0].date !== from || rows.at(-1).date !== through) throw new Error("NAV dates do not match the source boundaries");
  return rows;
}

function southernDistributionsAsOf(archived = [], through, additions = []) {
  if (!Array.isArray(archived) || !Array.isArray(additions)) throw new Error("Use a Southern distribution list");
  const values = new Map(archived.filter(({ date }) => date <= through).map(({ date, cashPerUnit, reportedReturnPercent }) =>
    [date, { date, cashPerUnit, ...(reportedReturnPercent === undefined ? {} : { reportedReturnPercent }) }]));
  const seen = new Set();
  for (const entry of additions) {
    const previous = values.get(entry?.date);
    if (seen.has(entry?.date)) throw new Error("Duplicate Southern distribution date");
    seen.add(entry?.date);
    if (previous && (entry.cashPerUnit !== previous.cashPerUnit || entry.reportedReturnPercent !== previous.reportedReturnPercent)) {
      throw new Error("A verified Southern cash distribution cannot be changed");
    }
    values.set(entry?.date, entry);
  }
  return [...values.values()].sort((a, b) => String(a?.date).localeCompare(String(b?.date)));
}

function checkSouthernNav({ protocol, snapshot, receipts, asOf, targetDate, distributions = [] }) {
  if (protocol?.shareCode !== SHARE || !isDate(protocol.start) || !Array.isArray(receipts) ||
      !iso(asOf) || !isDate(targetDate) || targetDate < ANCHOR.date || !Array.isArray(distributions)) {
    throw new Error("Invalid Southern NAV verification parameters");
  }
  const today = cnDay(asOf);
  if (targetDate >= today) throw new Error("Use a completed Shanghai valuation date");
  const captured = extractSouthernNav(snapshot);
  if (captured.at(-1).date >= today) throw new Error("Source contains a same-day or future valuation");
  const rows = captured.filter(({ date }) => date >= ANCHOR.date && date <= targetDate);
  if (rows[0]?.date !== ANCHOR.date || rows[0].unitNav !== ANCHOR.unitNav ||
      rows[0].cumulativeNav !== ANCHOR.cumulativeNav) throw new Error("The source does not match the public Southern I NAV anchor");
  const audit = { source: SOURCE, anchor: ANCHOR.date, sourceThrough: captured.at(-1).date,
    latestBeforeTarget: rows.at(-1)?.date ?? null, writesReceipt: false };
  if (rows.at(-1).date !== targetDate) return { ...audit, status: "target_nav_unpublished", candidateNavEntry: null };
  if (rows.length === 1 && distributions.length) throw new Error("No distribution can be applied to the NAV anchor");
  const normalized = rows.length === 1 ? [{ date: ANCHOR.date, nav: 1 }] :
    prepareQdiiNavBasis({ from: ANCHOR.date, through: targetDate, rows, distributions }).series;
  const cashByDate = new Map(distributions.map(({ date, cashPerUnit }) => [date, cashPerUnit]));
  let cumulativeCash = 0;
  for (const { date, unitNav, cumulativeNav } of rows) {
    cumulativeCash += cashByDate.get(date) ?? 0;
    if (Math.abs(cumulativeNav - unitNav - cumulativeCash) > 0.000200001) {
      throw new Error("Southern four-decimal cumulative NAV needs a matching declared distribution");
    }
  }
  const basis = new Map(normalized.map(({ date, nav }) => [date, nav * ANCHOR.unitNav]));
  for (const { entry } of receipts) {
    if (entry.date > targetDate || entry.kind !== "nav") continue;
    const expected = basis.get(entry.date);
    if (expected === undefined || Math.abs(expected - entry.reinvestedNav) > 1e-9 * expected) {
      throw new Error("A preserved Southern NAV receipt differs from the reconciled basis");
    }
  }
  const state = receipts.find(({ entry }) => entry.date === targetDate && entry.kind !== "nav")?.entry.kind;
  const already = receipts.some(({ entry }) => entry.date === targetDate && entry.kind === "nav");
  const missing = receipts.filter(({ entry }) => entry.kind === "open" && entry.date < targetDate && !basis.has(entry.date))
    .map(({ entry }) => entry.date).sort()[0] ?? null;
  const status = targetDate < protocol.start ? "historical_reference_only" :
    state === "closed" ? "closed_not_a_dealing_day" : !state ? "missing_open_receipt" : already ? "already_recorded" :
      missing ? "missing_prior_dealing_nav" : "draft_only";
  return { ...audit, status, date: targetDate, unitNav: rows.at(-1).unitNav, cumulativeNav: rows.at(-1).cumulativeNav,
    reinvestedNav: basis.get(targetDate),
    missingPriorDealingNav: missing,
    candidateNavEntry: status === "draft_only" ?
      { kind: "nav", date: targetDate, shareCode: SHARE, reinvestedNav: basis.get(targetDate) } : null };
}

function validateSouthernNavRequest(through, asOf) {
  if (!iso(asOf) || !isDate(through) || through < ANCHOR.date || through >= cnDay(asOf) ||
      Date.parse(through) - Date.parse(ANCHOR.date) > 3660 * DAY) throw new Error("Invalid bounded Southern NAV request");
}

async function fetchSouthernNav(through, asOf, fetcher = fetch) {
  validateSouthernNavRequest(through, asOf);
  const body = new URLSearchParams({ fundCode: SHARE, startDate: ANCHOR.date.replaceAll("-", ""),
    endDate: through.replaceAll("-", "") });
  const response = await fetcher(SOURCE, { method: "POST", body, credentials: "omit", redirect: "error",
    headers: { Accept: "application/json" }, signal: AbortSignal.timeout(20000) });
  if (!response.ok || !response.body) throw new Error("Southern NAV download failed");
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw new Error("Southern NAV response exceeded the size limit");
    chunks.push(Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks);
  const rows = extractSouthernNav(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)));
  if (rows[0].date !== ANCHOR.date || rows[0].unitNav !== ANCHOR.unitNav || rows[0].cumulativeNav !== ANCHOR.cumulativeNav ||
      rows.at(-1).date > through) throw new Error("Southern NAV response does not match the requested range or share anchor");
  return raw;
}

module.exports = { SOURCE, ANCHOR, extractSouthernNav, southernDistributionsAsOf, checkSouthernNav, fetchSouthernNav,
  validateSouthernNavRequest };
