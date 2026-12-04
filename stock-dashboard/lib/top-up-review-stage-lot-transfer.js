const { alignTerms, fit, measureFrozen } = require("./top-up-review-stage-quota-grid");
const { CAP, LOT_GRID, LOCKED } = require("./top-up-review-stage-lot-grid");

const EPS = 1e-8, BASE = "fixed:0:0";
const FRACTIONS = [1, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 60, 75, 90];
const identity = ({ episode, reviewIdentity }) => JSON.stringify([episode, reviewIdentity]);

function fillFractions(locked) {
  if (locked.length !== LOCKED.length || locked.some((rule) =>
    !LOCKED.includes(rule.id) || rule.percent !== 50 || rule.signal !== "rise2" || rule.scope !== "all")) {
    throw new Error("The fraction screen must keep the two original timing signals");
  }
  return locked.flatMap((rule) => FRACTIONS.map((percent) => {
    const resize = (id) => id.replace(/^all:rise2:50(?=:|$)/, `all:rise2:${percent}`);
    return { ...rule, percent, id: resize(rule.id), ...(rule.parent ? { parent: resize(rule.parent) } : {}) };
  }));
}

function withFractionHeadroom(menu) {
  return ["strict", "clip"].flatMap((headroomGate) => menu.map((rule) => ({
    ...rule, id: `${rule.id}:${headroomGate}`, parent: rule.id, headroomGate
  })));
}

function fractionExecution(panels, rules) {
  return Object.fromEntries(rules.map((id) => [id, Object.fromEntries(Object.entries(panels).map(([name, rows]) => {
    const paths = rows.flatMap(({ fillSignalPaths }) => fillSignalPaths?.every(Boolean) ? fillSignalPaths : []);
    return [name, paths.map((path) => path[id]).reduce((stats, outcome) => {
      stats.paths++;
      if (outcome.movedLaterCents > 0) stats.pathsWithDelays++;
      if (outcome.unsettledCents > 0) stats.pathsUnsettled++;
      if (outcome.overdueDays > 0) stats.pathsWithOverdue++;
      if (outcome.blockedHeadroomDays > 0) stats.pathsWithLowerCapacityAllowance++;
      return stats;
    }, { paths: 0, pathsWithDelays: 0, pathsUnsettled: 0, pathsWithOverdue: 0, pathsWithLowerCapacityAllowance: 0 })];
  }))]));
}

function freezeTransferFractions(training, results, daily) {
  const keys = [BASE, ...daily];
  const panels = Object.fromEntries(Object.entries(training).map(([id, rows]) =>
    [id, alignTerms({ [id]: rows }, [], daily).panels[id]]));
  const grade = (id, pick) => {
    if (!pick) return "insufficient_training";
    if (pick.rule15 === BASE) return "earliest";
    const { common, native } = results[id].rules[pick.rule15];
    if (common.allFundsPositiveRestored && native.allFundsPositiveRestored) return "all_funds_positive_restored";
    return common.allFundsPositive && native.allFundsPositive ? "all_funds_positive_unrestored" : "no_joint_gain";
  };
  return Object.fromEntries([false, true].map((restore) => {
    const shared = fit(panels, keys, false, restore).pick;
    return [restore ? "guarded" : "unguarded", {
      acrossLots: { pick: shared, tests: Object.fromEntries(Object.keys(panels).map((id) => [id, grade(id, shared)])) },
      perLot: Object.fromEntries(Object.entries(panels).map(([id, rows]) => {
        const pick = fit({ [id]: rows }, keys, false, restore).pick;
        return [id, { trainingRounds: rows.length, pick, test: grade(id, pick) }];
      }))
    }];
  }));
}

function compareLockedLotTransfer(common, native, rules = LOCKED) {
  const anchor = common.index;
  const inventory = new Map(anchor.map((row) => [identity(row), row]));
  if (inventory.size !== anchor.length) throw new Error("Repeated review identities on the common calendar");
  for (const rows of Object.values(common)) {
    const map = new Map(rows.map((row) => [identity(row), row]));
    if (map.size !== rows.length || map.size !== inventory.size) throw new Error("Mismatched common review sets");
    for (const [key, row] of inventory) {
      const other = map.get(key);
      const samePaths = row.fillSignalPaths?.length === other?.fillSignalPaths?.length && (row.fillSignalPaths ?? []).every((path, i) => {
        const compared = other.fillSignalPaths[i];
        if (!path || !compared) return path === compared;
        return ["earliest", ...rules].every((rule) => {
          const a = path[rule], b = compared[rule];
          return a?.amounts && b?.amounts && a.amounts.join() === b.amounts.join() && a.unsettledCents === b.unsettledCents;
        });
      });
      if (!other || row.mark !== other.mark || row.entries.join() !== other.entries.join() ||
          row.fundedPrincipalCents !== other.fundedPrincipalCents || row.status !== other.status || !samePaths) {
        throw new Error("Changing the NAV on the common calendar cannot change any dated purchase");
      }
    }
  }
  const normalize = (panels) => Object.fromEntries(Object.entries(panels).map(([name, rows]) => {
    const view = alignTerms({ [name]: rows }, [], rules);
    return [name, { rows: view.panels[name], excluded: view.excluded }];
  }));
  const shared = normalize(common), own = normalize(native);
  return { matchedRounds: Object.fromEntries(Object.entries({ common: shared, native: own }).map(([key, panels]) =>
    [key, Object.fromEntries(Object.entries(panels).map(([name, { rows, excluded }]) =>
      [name, { rounds: rows.length, excluded }]))])),
    rules: Object.fromEntries(rules.map((rule) => {
      const measure = (panels) => {
        const valuations = Object.fromEntries(Object.entries(panels).map(([name, { rows }]) => [name, {
          normal: measureFrozen(rows, { rule15: rule, rule20: rule }, false),
          oneRoundRestored: measureFrozen(rows, { rule15: rule, rule20: rule }, true)
        }]));
        const positive = (mode) => {
          const vals = Object.entries(valuations).filter(([name]) => name !== "index").map(([, x]) => x[mode]);
          return vals.length > 0 && vals.every((x) => x?.status === "matched" && x.weakestPercent > EPS);
        };
        return { valuations, allFundsPositive: positive("normal"), allFundsPositiveRestored: positive("oneRoundRestored") };
      };
      return [rule, { common: measure(shared), native: measure(own) }];
    })) };
}

module.exports = { CAP, LOT_GRID, LOCKED, FRACTIONS, fillFractions, withFractionHeadroom, fractionExecution,
  freezeTransferFractions, compareLockedLotTransfer };
