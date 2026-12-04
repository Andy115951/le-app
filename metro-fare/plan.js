const passActivationDaysAfterPurchase = 7;
const passValidityDaysAfterActivation = 30;
const scanRide = -2;
const useActivePass = -1;

function planCommute(trips, {
  previousPass = null, startMonth = 0, alreadyPaid = 0, allowPurchases = true, objective = "annual",
} = {}) {
  if (!trips.length) return { total: 0, steps: [] };

  // The deadline is the index of the first ride after the pass expires.
  let cutoff = 0;
  const deadlines = trips.map(({ day }) => {
    while (cutoff < trips.length && trips[cutoff].day <= day + passValidityDaysAfterActivation) cutoff += 1;
    return cutoff;
  });
  cutoff = 0;
  if (previousPass) {
    while (cutoff < trips.length && trips[cutoff].day <= previousPass.expires) cutoff += 1;
  }

  const maxFare = trips.reduce((highest, { fare }) => Math.max(highest, fare), 0);
  const scanStates = discountThreshold + 1;
  const passStates = ridePasses[ridePasses.length - 1].rides + 1;
  let states = [{
    remaining: Math.min(previousPass?.remaining ?? 0, cutoff),
    deadline: cutoff,
    scanned: trips[0].month === startMonth ? Math.min(alreadyPaid, discountThreshold) : 0,
    total: 0,
    purchases: 0,
    previous: null,
  }];

  for (let index = 0; index < trips.length; index += 1) {
    const nextIndex = index + 1;
    const { fare, month } = trips[index];
    const newMonth = trips[nextIndex]?.month !== month;
    const nextStates = new Map();
    let monthlyMinimum = Infinity;

    function record(previous, remaining, deadline, scanned, amount, action) {
      const total = previous.total + amount;
      if (newMonth && objective === "monthly") {
        if (total > monthlyMinimum) return;
        if (total < monthlyMinimum) {
          // Retain every cheapest outcome with a distinct balance or expiry for next month.
          monthlyMinimum = total;
          nextStates.clear();
        }
      }

      // Unusable remaining rides cannot influence future decisions.
      remaining = Math.max(0, Math.min(remaining, deadline - nextIndex));
      if (!remaining) deadline = 0;
      if (newMonth) scanned = 0;
      const key = (deadline * passStates + remaining) * scanStates + scanned;
      const purchases = previous.purchases + Number(action >= 0);
      const current = nextStates.get(key);
      if (!current || total < current.total || (total === current.total && purchases < current.purchases)) {
        nextStates.set(key, { remaining, deadline, scanned, total, purchases, action, previous });
      }
    }

    const options = !allowPurchases ? [] : ridePasses.map((pass, action) => ({
      pass, action, available: Math.min(pass.rides, deadlines[index] - index),
    })).filter(({ pass, available }, position, all) => (
      pass.price < available * maxFare
      && !all.slice(0, position).some((smaller) => smaller.available >= available)
    ));

    for (const state of states) {
      if (state.remaining) {
        record(state, state.remaining - 1, state.deadline, state.scanned, 0, useActivePass);
      }

      const amount = scanCharge(fare, state.scanned);
      record(state, state.remaining, state.deadline,
        Math.min(discountThreshold, state.scanned + amount), amount, scanRide);

      if (!state.remaining) {
        for (const { pass, action, available } of options) {
          record(state, available - 1, deadlines[index], state.scanned, pass.price, action);
        }
      }
    }
    states = nextStates.values();
  }

  // The final layer has no active rides left in the planning window.
  const best = states.next().value;
  const steps = Array(trips.length);
  let state = best;
  for (let index = trips.length - 1; index >= 0; index -= 1) {
    steps[index] = { ...trips[index], action: state.action, amount: state.total - state.previous.total };
    state = state.previous;
  }
  return { total: best.total, steps };
}

function compareScheduledFares(trips, alreadyPaid = 0) {
  const { fare: firstFare, month: startMonth } = trips[0];
  if (trips.every(({ fare }) => fare === firstFare)) return compareFares(firstFare, trips.length, alreadyPaid);

  function passOptionFromPlan(passes, extraCost, extraRides) {
    const passPrice = passes.reduce((total, pass) => total + pass.price, 0);
    const capacity = passes.reduce((total, pass) => total + pass.rides, 0);
    const usedRides = trips.length - extraRides;
    return {
      type: "pass", passes, passPrice, extraCost, extraRides, usedRides,
      unusedRides: capacity - usedRides,
      total: passPrice + extraCost,
    };
  }

  const single = { type: "single", total: trips.reduce((sum, { fare }) => sum + fare, 0) };
  const scan = { type: "scan", ...priceScannedTrips(trips, alreadyPaid) };
  const options = [single, scan, ...ridePasses.map((pass) => {
    const result = planCommute(trips, {
      startMonth, alreadyPaid,
      previousPass: { remaining: pass.rides, expires: trips.at(-1).day },
      allowPurchases: false,
    });
    const extraRides = result.steps.filter(({ action }) => action === scanRide).length;
    return passOptionFromPlan([pass], result.total, extraRides);
  })];

  const minimum = Math.min(...options.map(({ total }) => total));
  const rolling = planCommute(trips, { startMonth, alreadyPaid });
  if (rolling.total < minimum) {
    const passes = rolling.steps.filter(({ action }) => action >= 0).map(({ action }) => ridePasses[action]);
    const scans = rolling.steps.filter(({ action }) => action === scanRide);
    options.push(passOptionFromPlan(passes, scans.reduce((sum, { amount }) => sum + amount, 0), scans.length));
  }

  options.sort((first, second) => first.total - second.total);
  return { options, best: options[0], scan };
}
