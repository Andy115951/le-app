const { isDate } = require("./drawdown-vxn-study");
const { compareOrderMinimums, remainderGuardOrder } = require("./qdii-minimum-queue");

const DAY_MS = 86_400_000;
const cents = (v) => Number.isSafeInteger(v) && v >= 0;
const clockTime = (v) => typeof v === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const timestamp = (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const nextDate = (date) => new Date(Date.parse(date) + DAY_MS).toISOString().slice(0, 10);
const fields = ["limitCents", "alreadyCommittedCents", "protectedDcaCents", "minOrderCents"];

function chinaTime(instant) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function normalizeDay(row, today, now, asOf) {
  if (!row || row.state === "unknown") return { status: "unknown_day" };
  if (row.state === "closed") return { status: "closed" };
  if (row.date === today && row.cutoffLocal == null) return { status: "unknown_cutoff" };
  if (row.date === today && row.basis === "verified" && (!timestamp(row.verifiedAt) ||
      row.verifiedAt > asOf || chinaTime(row.verifiedAt).date !== today)) return { status: "unverified_account_headroom" };
  if (row.date === today && now >= row.cutoffLocal) return { status: "cutoff_passed", basis: row.basis };
  if (fields.some((key) => row[key] == null)) return { status: "unknown_headroom" };
  const quota = Math.max(0, row.limitCents - row.alreadyCommittedCents - row.protectedDcaCents);
  return { status: quota >= row.minOrderCents ? "eligible" : "insufficient_quota", basis: row.basis,
    headroomCents: quota, minOrderCents: row.minOrderCents };
}

function plan(rows, readyCents, allowScenario, orderSize = (remaining, headroom) => Math.min(remaining, headroom)) {
  let remainingCents = readyCents;
  const orders = [];
  let blocked = null;
  for (const { date, status, basis, headroomCents, minOrderCents } of rows) {
    if (remainingCents === 0) break;
    if (status.startsWith("unknown") || status === "unverified_account_headroom" || (!allowScenario && basis === "scenario")) {
      blocked = { date, reason: basis === "scenario" && !allowScenario ? "scenario_only" : status };
      break;
    }
    if (status !== "eligible") continue;
    const amountCents = orderSize(remainingCents, headroomCents, minOrderCents);
    if (amountCents < minOrderCents) continue;
    remainingCents -= amountCents;
    orders.push({ date, amountCents, basis });
  }
  return {
    status: remainingCents === 0 ? "modeled_complete" : blocked ? "inputs_needed" : "not_complete_in_window",
    plannedCents: readyCents - remainingCents, remainingCents, orderDays: orders.length,
    completionDate: readyCents > 0 && remainingCents === 0 ? orders.at(-1).date : null, blocked, orders
  };
}

function buildQdiiHeadroom({ asOf, from, through, cashReadyCents, roundRemainingCents, days, includeMinimumComparison = false }) {
  if (!timestamp(asOf) || !isDate(from) || !isDate(through) || from > through || Date.parse(through) - Date.parse(from) > 90 * DAY_MS ||
      !cents(cashReadyCents) || !cents(roundRemainingCents) || !Array.isArray(days) ||
      typeof includeMinimumComparison !== "boolean") throw new Error("Invalid headroom inputs or calendar span");
  const { date: today, time: now } = chinaTime(asOf);
  if (from < today) throw new Error("The projection cannot begin before the declared China date");
  const byDate = new Map();
  for (const row of days) {
    if (!isDate(row?.date) || row.date < from || row.date > through || byDate.has(row.date) ||
        !["open", "closed", "unknown"].includes(row.state) || (row.state === "open" &&
          (!["verified", "scenario"].includes(row.basis) || (row.date > today && row.basis !== "scenario") ||
            fields.some((key) => row[key] != null && !cents(row[key])) || row.minOrderCents === 0 ||
            (row.cutoffLocal != null && !clockTime(row.cutoffLocal))))) {
      throw new Error("Each day must have one valid status; future open days must be labeled scenario");
    }
    byDate.set(row.date, row);
  }
  const rows = [];
  for (let date = from; date <= through; date = nextDate(date)) rows.push({ date, ...normalizeDay(byDate.get(date), today, now, asOf) });
  const usable = Math.min(cashReadyCents, roundRemainingCents);
  const verified = plan(rows, usable, false);
  const scenario = plan(rows, usable, true);
  const current = rows.find((row) => row.date === today);
  const todayStatus = current?.basis === "scenario" ? "scenario_only" : current?.status ?? "outside_window";
  const knowToday = ["eligible", "insufficient_quota", "closed", "cutoff_passed"].includes(todayStatus);
  return { version: "qdii-headroom-v1", chinaDate: today, readyWithinRoundCents: usable, outsideRoundCents: cashReadyCents - usable,
    verifiedTodayCents: knowToday ? verified.orders.find((o) => o.date === today)?.amountCents ?? 0 : null,
    todayStatus, verified, scenario, ...(includeMinimumComparison ?
      { scenarioMinimumAware: compareOrderMinimums(rows, usable, scenario), scenarioRemainderGuard: {
        comparisonOnly: true, ...plan(rows, usable, true, remainderGuardOrder)
      } } : {}) };
}

module.exports = { buildQdiiHeadroom };
