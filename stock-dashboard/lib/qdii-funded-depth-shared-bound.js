const { maximizeWeakestActions } = require("./top-up-shared-action-bound");

function sharedFundedDepthBound(lanes, { includeFixed = false } = {}) {
  const names = Object.keys(lanes);
  if (names.length < 2 || names.some((name) => !lanes[name])) return { status: "unverified_lanes", authorizesChange: false };
  const common = lanes[names[0]].menus;
  const signature = (rows) => JSON.stringify(rows.map(({ nominal, episode }) => [nominal, episode]));
  if (names.some((name) => signature(lanes[name].menus) !== signature(common))) {
    return { status: "incompatible_funding_or_eligibility", authorizesChange: false };
  }
  const eligible = common.flatMap(({ nominal, episode }, i) => episode ? [{ nominal, episode, i }] : []);
  if (eligible.length > 16) return { status: "enumeration_limit", authorizesChange: false };
  const lags = lanes[names[0]].lags ?? [0, 1, 2];
  if (names.some((name) => (lanes[name].lags ?? [0, 1, 2]).join(",") !== lags.join(","))) {
    return { status: "incompatible_action_menus", authorizesChange: false };
  }
  const episodes = [...new Set(eligible.map(({ episode }) => episode))];
  const build = (withMiss, withOmission) => {
    const scenarios = names.flatMap((name) => {
      const { menus } = lanes[name];
      const base = menus.reduce((sum, row) => sum + row.timely[0].base, 0);
      const denominator = (i) => i < 0 ? base : base + menus[i].late[0].base - menus[i].timely[0].base;
      let worstOrdinary = -1;
      if (withMiss) for (let i = 0; i < menus.length; i++) {
        if (!menus[i].episode && denominator(i) > denominator(worstOrdinary)) worstOrdinary = i;
      }
      // Ordinary misses only change the denominator; the optimum is nonnegative (it may always choose earliest).
      const misses = [worstOrdinary, ...(withMiss ? eligible.map(({ i }) => i) : [])];
      return misses.flatMap((index) => [null, ...(withOmission ? episodes : [])].map((omitted) =>
        ({ name, index, missed: menus[index]?.nominal ?? null, omitted, base: denominator(index), menus })));
    });
    const actions = eligible.map(({ i, episode }) => lags.map((_, action) =>
      scenarios.map(({ index, omitted, base, menus }) => omitted === episode ? 0 :
        100 * menus[i][index === i ? "late" : "timely"][action].gain / base)));
    const { choices, ...bound } = maximizeWeakestActions(actions, scenarios.length);
    const evaluate = (selection, fullOrdinary = false) => {
      const selected = new Map(eligible.map(({ nominal }, i) => [nominal, lags[selection[i]]]));
      const scores = scenarios.map((scenario, s) => ({ ...scenario,
        edgePercent: actions.reduce((sum, action, i) => sum + action[selection[i]][s], 0) }));
      // A losing schedule is affected most by the smallest ordinary denominator, not the largest.
      const adjusted = fullOrdinary && withMiss ? scores.map((row) => {
        const { menus, index } = row;
        if (row.edgePercent >= 0 || menus[index]?.episode) return row;
        const timely = menus.reduce((sum, lot) => sum + lot.timely[0].base, 0);
        const minimum = menus.reduce((min, lot, at) => {
          const base = timely + lot.late[0].base - lot.timely[0].base;
          return !lot.episode && base < min.base ? { at, base } : min;
        }, { at: -1, base: timely });
        return { ...row, missed: menus[minimum.at]?.nominal ?? null, edgePercent: row.edgePercent * row.base / minimum.base };
      }) : scores;
      const { name, missed, omitted, edgePercent } = adjusted.reduce((a, b) => b.edgePercent < a.edgePercent ? b : a);
      const replayed = lanes[name].replay({ selected, missed, omitted });
      if (replayed === null || Math.abs(replayed - edgePercent) > 1e-8) {
        throw new Error("The weakest shared bound must reconcile with a full execution replay");
      }
      return { weakest: { valuation: name, missed, omitted, edgePercent },
        waits: [...selected].filter(([, lag]) => lag).map(([nominal, lag]) => ({ nominal, lag })) };
    };
    const evaluated = evaluate(choices);
    if (Math.abs(evaluated.weakest.edgePercent - bound.edgePercent) > 1e-8) throw new Error("The optimum does not match its evaluation");
    return { ...bound, scenarios: scenarios.length, ...evaluated, ...(includeFixed ? {
      fixedWaits: lags.map((lag, action) => ({ lag, ...evaluate(eligible.map(() => action), true).weakest }))
    } : {}) };
  };
  const count = BigInt(lags.length) ** BigInt(eligible.length);
  return { status: "verified_historical_action_bound", authorizesChange: false, valuations: names, fundingMonths: common.length,
    eligibleMonths: eligible.length, distinctRounds: episodes.length,
    possiblePlans: count <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(count) : count.toString(),
    onTime: build(false, false), upToOneMiss: build(true, false), upToOneMissAndOneRoundRevert: build(true, true) };
}

module.exports = { sharedFundedDepthBound };
