const MAX_ROUTES = 12;
const cents = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 100_000_000_000;
const id = (value) => typeof value === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(value);
const timestamp = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const clockTime = (value) => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const format = new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit",
  day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function local(instant) {
  const p = Object.fromEntries(format.formatToParts(new Date(instant)).map(({ type, value }) => [type, value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}

function maximumAllocation(routes, caps, budget) {
  let best = { total: 0, chosen: [] };
  for (let mask = 1; mask < 2 ** routes.length; mask++) {
    const chosen = routes.filter((_, i) => mask & (1 << i));
    const pools = new Map();
    let floor = 0;
    for (const route of chosen) {
      const sum = pools.get(route.poolId) ?? { min: 0, max: 0 };
      sum.min += route.minOrderCents;
      sum.max += route.headroomCents;
      pools.set(route.poolId, sum);
      floor += route.minOrderCents;
    }
    if (floor > budget || [...pools].some(([key, sum]) => sum.min > caps.get(key))) continue;
    // With a fixed set of orders, every cent between its feasible minimum and maximum is reachable.
    const ceiling = [...pools].reduce((sum, [key, group]) => sum + Math.min(caps.get(key), group.max), 0);
    const total = Math.min(budget, ceiling);
    if (total > best.total || (total === best.total && chosen.length < best.chosen.length)) {
      best = { total, chosen, pools };
    }
  }
  let extra = best.total - best.chosen.reduce((sum, route) => sum + route.minOrderCents, 0);
  const unusedByPool = new Map();
  for (const [key, sum] of best.pools ?? []) unusedByPool.set(key, caps.get(key) - sum.min);
  const illustrativeAllocation = best.chosen.map((route) => {
    const add = Math.min(extra, unusedByPool.get(route.poolId), route.headroomCents - route.minOrderCents);
    extra -= add;
    unusedByPool.set(route.poolId, unusedByPool.get(route.poolId) - add);
    return { routeId: route.id, poolId: route.poolId, amountCents: route.minOrderCents + add };
  });
  if (extra !== 0) throw new Error("Allocation did not reconcile to the selected maximum");
  return { totalCents: best.total, illustrativeAllocation };
}

function buildQdiiMultiHeadroom({ asOf, cashReadyCents, roundRemainingCents, pools, routes }) {
  if (!timestamp(asOf) || !cents(cashReadyCents) || !cents(roundRemainingCents) ||
      !Array.isArray(pools) || !Array.isArray(routes) || routes.length < 1 || routes.length > MAX_ROUTES ||
      pools.length > MAX_ROUTES || new Set(pools.map((p) => p?.id)).size !== pools.length ||
      new Set(routes.map((r) => r?.id)).size !== routes.length) throw new Error("Invalid budget or duplicate/more than 12 routes or pools");
  const { date, time } = local(asOf);
  const checked = (instant) => timestamp(instant) && instant <= asOf && local(instant).date === date;
  const caps = new Map(), allPools = new Set();
  for (const pool of pools) {
    if (!id(pool?.id) || (pool.remainingCents != null && !cents(pool.remainingCents)) ||
        (pool.verifiedAt != null && !timestamp(pool.verifiedAt))) throw new Error("Invalid shared pool input");
    allPools.add(pool.id);
    if (cents(pool.remainingCents) && checked(pool.verifiedAt)) caps.set(pool.id, pool.remainingCents);
  }
  const eligible = [], statuses = [];
  for (const r of routes) {
    if (!id(r?.id) || (r.poolId !== null && !allPools.has(r.poolId)) || !["unknown", "open", "closed"].includes(r.state) ||
        (r.verifiedAt != null && !timestamp(r.verifiedAt)) || (r.cutoffLocal != null && !clockTime(r.cutoffLocal)) ||
        (r.headroomCents != null && !cents(r.headroomCents)) ||
        (r.minOrderCents != null && (!cents(r.minOrderCents) || r.minOrderCents === 0))) throw new Error("Invalid channel route input");
    let status;
    if (r.state === "unknown" || !checked(r.verifiedAt)) status = "unverified_status";
    else if (r.state === "closed") status = "closed";
    else if (r.cutoffLocal == null) status = "unverified_cutoff";
    else if (time >= r.cutoffLocal) status = "cutoff_passed";
    else if (!caps.has(r.poolId)) status = "unverified_shared_pool";
    else if (!cents(r.headroomCents) || !cents(r.minOrderCents)) status = "unverified_route_capacity";
    else if (Math.min(r.headroomCents, caps.get(r.poolId)) < r.minOrderCents) status = "below_minimum";
    else { status = "eligible"; eligible.push(r); }
    statuses.push({ routeId: r.id, status });
  }
  const usableCents = Math.min(cashReadyCents, roundRemainingCents);
  eligible.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const allocation = maximumAllocation(eligible, caps, usableCents);
  const incomplete = statuses.some((row) => row.status.startsWith("unverified_"));
  return { version: "qdii-multi-headroom-v1", chinaDate: date, usableCents, scope: incomplete ? "partial" : "listed_routes_only",
    maxWithinCheckedRoutesCents: !eligible.length && incomplete && usableCents ? null : allocation.totalCents,
    illustrativeAllocation: allocation.illustrativeAllocation, statuses, modeledOnly: true };
}

module.exports = { buildQdiiMultiHeadroom, maximumAllocation };
