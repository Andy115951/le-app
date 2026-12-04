const REQUIRED = ["symbol", "price", "ts_event", "ts_recv", "action", "sequence", "flags"];
const NANO_PER_MILLI = 1000000n;
const REFERENCE_RECEIVE_GRACE = 1000000000n;
const BAD_FLAGS = 32 | 8 | 4; // Replay, unreliable receive clock, or an unrecovered packet gap.
const ns = (iso) => BigInt(Date.parse(iso)) * NANO_PER_MILLI;
const isoNs = (n) => new Date(Number(n / NANO_PER_MILLI)).toISOString().slice(0, -1) +
  String(n % NANO_PER_MILLI).padStart(6, "0") + "Z";
const min = (a, b) => a < b ? a : b;
const rawSymbol = (contract) => contract.slice(0, 3) + contract.at(-1);
const uint = (text, max) => /^\d+$/.test(text ?? "") && Number(text) <= max ? Number(text) : null;
const epoch = (text) => /^\d{18,19}$/.test(text ?? "") ? BigInt(text) : null;

function makeWindows(plans) {
  return plans.flatMap(({ date, contract, reference, snapshot }) =>
    Object.entries({ reference, snapshot }).map(([role, window]) => {
      const observedFrom = ns(window.observedFrom), observedThrough = ns(window.observedThrough);
      const grace = role === "reference" ? REFERENCE_RECEIVE_GRACE : 0n;
      const availableThrough = min(ns(window.availableThrough), observedThrough + grace);
      return { date, contract, role, observedFrom, observedThrough, availableThrough, raw: rawSymbol(contract), best: null };
    }));
}

function buildDatabentoRequests(plans) {
  return makeWindows(plans).map(({ date, contract, role, raw, observedFrom, observedThrough, availableThrough }) => ({
    date, contract, role, dataset: "GLBX.MDP3", schema: "trades", stype_in: "raw_symbol", symbols: [raw],
    start: isoNs(observedFrom), end: isoNs(availableThrough + 1n), lastAcceptedEventAt: isoNs(observedThrough)
  }));
}

const rank = (a, b) => a.event !== b.event ? (a.event > b.event ? 1 : -1) :
  a.received !== b.received ? (a.received > b.received ? 1 : -1) : a.sequence - b.sequence;

async function importDatabentoTrades(plans, csvStreams) {
  const windows = makeWindows(plans);
  const bySymbol = new Map();
  for (const window of windows) {
    for (const symbol of [window.raw, window.contract]) {
      const entries = bySymbol.get(symbol) ?? [];
      if (entries.some(({ contract }) => contract !== window.contract)) throw new Error("An NQ raw symbol is ambiguous in this manifest");
      bySymbol.set(symbol, [...entries, window]);
    }
  }
  let records = 0, rejectedQuality = 0, otherContracts = 0, outsideWindows = 0;
  for (const lines of csvStreams) {
    let columns;
    for await (const line of lines) {
      if (!line.trim()) continue;
      const cells = line.replace(/^\uFEFF/, "").split(",").map((part) => part.trim().replace(/^"([^"]*)"$/, "$1"));
      if (!columns) {
        if (new Set(cells).size !== cells.length || REQUIRED.some((key) => !cells.includes(key))) {
          throw new Error("Use Databento trades CSV with raw nanoseconds and mapped native symbols");
        }
        columns = cells;
        continue;
      }
      if (cells.length !== columns.length) throw new Error("Malformed Databento trades CSV");
      const row = Object.fromEntries(columns.map((key, i) => [key, cells[i]]));
      const event = epoch(row.ts_event), received = epoch(row.ts_recv);
      const flags = uint(row.flags, 255), sequence = uint(row.sequence, 4294967295);
      const price = /^\d+(?:\.\d+)?$/.test(row.price) && Number(row.price);
      if (row.action !== "T" || !event || !received || flags === null || sequence === null || !Number.isFinite(price) || price <= 0) {
        throw new Error("Expected trade records, display prices, epoch nanoseconds and numeric flags");
      }
      records++;
      if (flags & BAD_FLAGS || received < event) { rejectedQuality++; continue; }
      const requested = bySymbol.get(row.symbol);
      if (!requested) { otherContracts++; continue; }
      const matches = requested.filter(({ observedFrom, observedThrough, availableThrough }) =>
        event >= observedFrom && event <= observedThrough && received <= availableThrough);
      if (!matches.length) { outsideWindows++; continue; }
      const quote = { event, received, sequence, price, ambiguous: false };
      for (const window of matches) {
        const priority = window.best ? rank(quote, window.best) : 1;
        if (priority > 0) window.best = { ...quote };
        else if (priority === 0 && price !== window.best.price) window.best.ambiguous = true;
      }
    }
    if (!columns) throw new Error("A Databento export must include a CSV header");
  }
  const quotes = new Map();
  for (const { contract, best } of windows) {
    if (!best || best.ambiguous) continue;
    const observedAt = isoNs(best.event), availableAt = isoNs(best.received);
    quotes.set(JSON.stringify([contract, observedAt, availableAt]), { contract, price: best.price, observedAt, availableAt });
  }
  return { availabilityBasis: "licensed_feed_receive", quotes: [...quotes.values()],
    audit: { records, rejectedQuality, otherContracts, outsideWindows, selectedWindows: windows.filter((w) => w.best && !w.best.ambiguous).length,
      ambiguousWindows: windows.filter((w) => w.best?.ambiguous).length, missingWindows: windows.filter((w) => !w.best).length } };
}

module.exports = { buildDatabentoRequests, importDatabentoTrades };
