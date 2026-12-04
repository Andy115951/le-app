const { isDate } = require("./drawdown-vxn-study");
const { prepareSouthernDealing, reserveModeledDca } = require("./qdii-southern-minimum-study");
const { attachShortWaitSignals } = require("./top-up-short-wait");
const { priorCloseFeatures, fitPayoffs, chooseWait } = require("./top-up-entry-payoff");
const { LAGS, WINDOWS, settledReleaseSamples, scoreActionControl } = require("./nq-price-only-action-control");
const { releaseMatrix } = require("./top-up-normalized-one-day-ceiling");

const FAMILIES = ["nasdaq", "previousFixing", "sameDayFixing"];
const DAY = 86_400_000;
const elapsed = (earlier, later) => (Date.parse(later) - Date.parse(earlier)) / DAY;
const change = (after, before) => 100 * Math.log(after / before);

function parseSafeParityCsv(csv) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  if (header !== "date,usd_cny" || lines.length < 7) throw new Error("Expected normalized SAFE parity CSV");
  return lines.map((line, i) => {
    const match = /^(\d{4}-\d{2}-\d{2}),(\d+(?:\.\d+)?)$/.exec(line);
    if (!match || !isDate(match[1]) || (i && lines[i - 1].slice(0, 10) >= match[1]) ||
        !(Number(match[2]) > 3 && Number(match[2]) < 15)) throw new Error("Invalid, duplicate or out-of-order SAFE fixing");
    return { date: match[1], rate: Number(match[2]) };
  });
}

function cfetsParityFeatures(rows, market, parity) {
  const priorPrice = priorCloseFeatures(market);
  const fxIndex = new Map(parity.map(({ date }, i) => [date, i]));
  const ndx = new Map(market.map(({ date }, i) => [date, i]));
  return rows.map((row) => {
    const i = fxIndex.get(row.date);
    if (!(i >= 6) || elapsed(parity[i - 6].date, row.date) > 16 || elapsed(parity[i - 1].date, row.date) > 10) {
      return { ...row, parityX: null };
    }
    const last = ndx.get(row.priorCloseDate);
    const a = priorPrice(row);
    const nasdaq = [...a, change(market[last].adjustedClose, market[last - 1].adjustedClose)];
    const fx = (j) => [change(parity[j].rate, parity[j - 1].rate), change(parity[j].rate, parity[j - 5].rate)];
    return { ...row, parityX: { nasdaq, sameDayFixing: [...nasdaq, ...fx(i)], previousFixing: [...nasdaq, ...fx(i - 1)] } };
  });
}

function fitCfetsParityControls({ market, nav, protocol, parity }) {
  const closes = market.filter(({ date }) => date !== "2019-04-19");
  return { parity, closes, vintages: WINDOWS.map(([from, through]) => {
    const { rows } = prepareSouthernDealing({ market: closes, nav, from, through, protocol });
    const training = reserveModeledDca(cfetsParityFeatures(attachShortWaitSignals(rows, closes), closes, parity),
      protocol.ordinaryCents, 20000, 100);
    const samples = settledReleaseSamples(training, ({ parityX }) => parityX, protocol);
    return { from, through, lots: samples.length, models: Object.fromEntries(FAMILIES.map((key) =>
      [key, fitPayoffs(samples.map((row) => ({ ...row, x: row.x[key] })), LAGS)])) };
  }) };
}

function replayCfetsParityControls(plan, protocol, study) {
  const funded = plan.filter(({ deposit }) => deposit);
  const matrix = releaseMatrix(plan, funded.map(() => false), protocol, LAGS.at(-1));
  if (matrix.failure) return matrix.failure;
  const covered = funded.filter(({ parityX }) => parityX).length;
  return { status: covered ? "priced_archive_release_schedule_only" : "no_paired_fixing", lots: funded.length, covered,
    mark: matrix.mark, principalCents: matrix.principalCents, vintages: Object.fromEntries(study.vintages.map(({ from, through, lots, models }) => {
      if (through >= funded[0].date) throw new Error("Fixing control training and test must be disjoint");
      const assess = (margin) => {
        const actions = Object.fromEntries(FAMILIES.map((key) => [key, funded.map(({ parityX }) =>
          parityX ? chooseWait(models[key], parityX[key], margin, false, LAGS) : 0)]));
        const results = Object.fromEntries(FAMILIES.map((key) => [key, scoreActionControl(matrix, actions[key])]));
        const { nasdaq, previousFixing, sameDayFixing } = results;
        return { results, incrementalVsNasdaqPoints: sameDayFixing.edgeVsEarliestPercent - nasdaq.edgeVsEarliestPercent,
          incrementalVsPreviousFixingPoints: sameDayFixing.edgeVsEarliestPercent - previousFixing.edgeVsEarliestPercent,
          decisionsChangedVsPreviousFixing: actions.sameDayFixing.filter((lag, i) => lag !== actions.previousFixing[i]).length };
      };
      return [from + "/" + through, { trainingLots: lots, zeroMargin: covered ? assess(0) : null,
        tenBps: covered ? assess(0.1) : null }];
    })) };
}

module.exports = { parseSafeParityCsv, cfetsParityFeatures, fitCfetsParityControls, replayCfetsParityControls };
