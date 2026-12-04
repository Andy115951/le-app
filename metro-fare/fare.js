const discountThreshold = 9000;
const ridePasses = [
  { rides: 35, price: 19000 },
  { rides: 45, price: 21000 },
  { rides: 60, price: 27000 },
  { rides: 90, price: 39000 },
];

function scanCharge(fare, spent) {
  return spent >= discountThreshold ? Math.round(fare * 9 / 10) : fare;
}

function priceScannedTrips(trips, alreadyPaid = 0) {
  let total = 0;
  let fullPriceRides = 0;
  for (const { fare } of trips) {
    if (alreadyPaid + total < discountThreshold) fullPriceRides += 1;
    total += scanCharge(fare, alreadyPaid + total);
  }
  return { total, fullPriceRides, discountedRides: trips.length - fullPriceRides };
}

function payAsYouGo(fare, rides, alreadyPaid = 0) {
  const fullPriceRides = Math.min(rides, Math.ceil(Math.max(0, discountThreshold - alreadyPaid) / fare));
  const discountedRides = rides - fullPriceRides;
  const discountedFare = Math.round(fare * 9 / 10);
  return {
    total: fullPriceRides * fare + discountedRides * discountedFare,
    fullPriceRides,
    discountedRides,
  };
}

function passOption(fare, rides, passes, alreadyPaid) {
  const passPrice = passes.reduce((sum, pass) => sum + pass.price, 0);
  const capacity = passes.reduce((sum, pass) => sum + pass.rides, 0);
  const extraRides = Math.max(0, rides - capacity);
  const extraCost = payAsYouGo(fare, extraRides, alreadyPaid).total;
  return {
    type: "pass",
    total: passPrice + extraCost,
    passes,
    passPrice,
    usedRides: rides - extraRides,
    unusedRides: Math.max(0, capacity - rides),
    extraRides,
    extraCost,
  };
}

function cheapestRenewal(fare, rides, priceToBeat, alreadyPaid) {
  // Every pass before the last one must have been used in full before renewal.
  const fullyUsed = Array(rides);
  fullyUsed[0] = { price: 0, previous: null, pass: null };
  let bestPrice = priceToBeat;
  let bestPurchase;

  for (let used = 0; used < rides; used += 1) {
    const order = fullyUsed[used];
    if (!order) continue;

    for (const pass of ridePasses) {
      const capacity = used + pass.rides;
      const price = order.price + pass.price;
      const purchase = { price, previous: order, pass };
      if (capacity < rides && (!fullyUsed[capacity] || price < fullyUsed[capacity].price)) {
        fullyUsed[capacity] = purchase;
      }
      if (!order.pass) continue;

      const total = price + payAsYouGo(fare, Math.max(0, rides - capacity), alreadyPaid).total;
      if (total < bestPrice) {
        bestPrice = total;
        bestPurchase = purchase;
      }
    }
  }

  if (!bestPurchase) return null;
  const passes = [];
  for (let purchase = bestPurchase; purchase.pass; purchase = purchase.previous) {
    passes.push(purchase.pass);
  }
  return passOption(fare, rides, passes.reverse(), alreadyPaid);
}

function compareFares(fare, rides, alreadyPaid = 0) {
  const single = { type: "single", total: fare * rides };
  const scan = { type: "scan", ...payAsYouGo(fare, rides, alreadyPaid) };
  const options = [single, scan, ...ridePasses.map((pass) => passOption(fare, rides, [pass], alreadyPaid))];
  const bestSinglePurchase = Math.min(...options.map((option) => option.total));
  if (rides > ridePasses[0].rides) {
    const renewal = cheapestRenewal(fare, rides, bestSinglePurchase, alreadyPaid);
    if (renewal) options.push(renewal);
  }
  options.sort((first, second) => first.total - second.total);
  return { options, best: options[0], scan };
}
