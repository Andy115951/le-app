const AGREED = ["agreedPriceLag", "agreedCompositeLag", "agreedShorterLag"];

function agreedWaits(priceLag, compositeLag) {
  const both = priceLag > 0 && compositeLag > 0;
  return { agreedPriceLag: both ? priceLag : 0, agreedCompositeLag: both ? compositeLag : 0,
    agreedShorterLag: both ? Math.min(priceLag, compositeLag) : 0 };
}

function compareWaitDates(price, composite) {
  const right = new Map(composite.map(({ date, lag }) => [date, lag]));
  const common = price.filter(({ date }) => right.has(date));
  return { priceOnly: price.length - common.length, compositeOnly: composite.length - common.length,
    both: common.length, differentLags: common.filter(({ date, lag }) => right.get(date) !== lag).length };
}

module.exports = { AGREED, agreedWaits, compareWaitDates };
