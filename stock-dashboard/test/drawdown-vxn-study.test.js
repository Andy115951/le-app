const test = require("node:test");
const assert = require("node:assert/strict");
const { buildDrawdownVxnStudy } = require("../lib/drawdown-vxn-study");
const { prepareDrawdownVxnStudy } = require("../lib/drawdown-vxn-import");

function fixture() {
  const sessions = [];
  const date = new Date("2010-01-04T00:00:00Z");
  while (sessions.length < 810) {
    if (date.getUTCDay() > 0 && date.getUTCDay() < 6) {
      const day = date.toISOString().slice(0, 10);
      sessions.push({ date: day, adjustedClose: 100, vxn: { value: 20, observedOn: day, availableOn: day } });
    }
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return { sessions, evaluationStart: sessions[510].date, evaluationEnd: sessions.at(-1).date, drawdownPercent: 10 };
}

test("splits on the first qualifying session and uses the same next-close reference at all horizons", function () {
  const input = fixture();
  const { sessions } = input;
  Object.entries({ 510: 90, 511: 88, 512: 85, 514: 90, 515: 80, 520: 60, 537: 120, 641: 104, 767: 70 }).forEach(([i, price]) => {
    sessions[i].adjustedClose = price;
  });
  sessions[510].vxn = sessions[509].vxn;
  sessions[511].vxn = { value: 35, observedOn: sessions[510].date, availableOn: sessions[511].date };
  sessions[512].vxn.value = 38;
  sessions[514].vxn.value = 29;

  const horizons = buildDrawdownVxnStudy(input).horizons;
  assert.deepEqual(horizons.map((horizon) => horizon.holdingSessions), [22, 126, 252]);
  const [month, half, year] = horizons;
  assert.equal(month.groups.percentileHigh.samples, 1);
  assert.equal(Object.hasOwn(month.groups, "fixedHigh"), false);
  assert.equal(Object.hasOwn(month, "fixedComparison"), false);
  assert.equal(month.groups.drawdownOnly.events[0].percentileHigh, false);
  const high = month.groups.drawdownOnly.events.find((event) => event.percentileHigh);
  assert.equal(high.signalDate, sessions[514].date);
  assert.equal(high.entryDate, sessions[515].date);
  assert.equal(high.exitDate, sessions[537].date);
  assert.equal(high.returnPercent, 50);
  assert.equal(high.worstFromEntryPercent, -25);
  assert.equal(half.groups.percentileHigh.medianReturnPercent, 30);
  assert.equal(year.groups.percentileHigh.medianReturnPercent, -12.5);
  assert.equal(month.percentileComparison.sharedNonoverlapping.high.samples, 0);
  assert.equal(month.percentileComparison.sharedNonoverlapping.low.samples, 2);
});

test("fixed VXN point thresholds are opt-in and do not change percentile results", function () {
  const input = fixture();
  input.sessions[510].adjustedClose = 90;
  input.sessions[510].vxn.value = 29;
  const defaultReport = buildDrawdownVxnStudy(input);
  const withFixed = buildDrawdownVxnStudy({ ...input, vxnThreshold: 30 });
  assert.equal(Object.hasOwn(defaultReport.rule, "vxnThreshold"), false);
  assert.equal(withFixed.rule.vxnThreshold, 30);
  assert.equal(withFixed.horizons[0].groups.fixedHigh.samples, 0);
  assert.equal(withFixed.horizons[0].groups.fixedLow.samples, 1);
  assert.deepEqual(withFixed.horizons[0].percentileComparison, defaultReport.horizons[0].percentileComparison);
  assert.throws(() => buildDrawdownVxnStudy({ ...input, vxnThreshold: 0 }), /positive vxnThreshold/);
});

test("leaves the first event unclassified if VXN is missing and never moves it forward", function () {
  const input = fixture();
  const { sessions } = input;
  sessions[510].adjustedClose = 90;
  delete sessions[510].vxn;
  sessions[511].adjustedClose = 89;
  sessions[511].vxn.value = 35;
  input.evaluationEnd = sessions[638].date;

  const report = buildDrawdownVxnStudy(input);
  assert.equal(report.coverage.coveredSessions, report.coverage.eligibleSessions - 1);
  assert.equal(report.horizons[0].groups.drawdownOnly.events[0].signalDate, sessions[510].date);
  assert.equal(report.horizons[0].groups.percentileMissing.samples, 1);
  assert.equal(report.horizons[0].groups.percentileHigh.samples, 0);
  assert.equal(report.horizons[0].groups.percentileLow.samples, 0);
  assert.equal(report.horizons[0].groups.drawdownOnly.up, 1);
  assert.equal(report.horizons[2].groups.drawdownOnly.historicalUpRatePercent, null);
  assert.equal(report.horizons[2].groups.drawdownOnly.signalsWithoutMatureOutcome, 1);
});

test("ranks a lagged VXN against prior distinct observations without including itself or sparse history", function () {
  const input = fixture();
  const { sessions } = input;
  for (let i = 0; i < 51; i++) delete sessions[i + 5].vxn;
  sessions[509].vxn.value = 30;
  sessions[510].vxn = sessions[509].vxn;
  sessions[510].adjustedClose = 90;
  let event = buildDrawdownVxnStudy(input).horizons[0].groups.drawdownOnly.events[0];
  assert.equal(event.vxnRank, null);
  sessions[5].vxn = { value: 20, observedOn: sessions[5].date, availableOn: sessions[5].date };
  event = buildDrawdownVxnStudy(input).horizons[0].groups.drawdownOnly.events[0];
  assert.deepEqual(event.vxnRank, { observations: 454, percentile: 100 });
});

test("does not re-trigger an episode already under way when the evaluation window starts", function () {
  const input = fixture();
  input.sessions[509].adjustedClose = input.sessions[510].adjustedClose = 89;
  input.sessions[510].vxn.value = 35;
  assert.equal(buildDrawdownVxnStudy(input).horizons[0].groups.drawdownOnly.samples, 0);
});

test("rejects future or stale VXN, duplicate dates, and invalid adjusted closes", function () {
  let input = fixture();
  input.sessions[510].vxn.availableOn = input.sessions[511].date;
  assert.throws(() => buildDrawdownVxnStudy(input), /known by signal time/);
  input = fixture();
  input.sessions[510].vxn.observedOn = input.sessions[508].date;
  assert.throws(() => buildDrawdownVxnStudy(input), /previous session/);
  input = fixture();
  input.sessions[510].date = input.sessions[509].date;
  assert.throws(() => buildDrawdownVxnStudy(input), /strictly ordered/);
  input = fixture();
  delete input.sessions[510].adjustedClose;
  assert.throws(() => buildDrawdownVxnStudy(input), /positive adjusted closes/);
});

test("imports local history without shifting unmatched observations or filling missing values", function () {
  const qqq = "Date,Adj Close\n2020-01-03,100\n2020-01-06,90\n2020-01-07,91";
  const vxn = "observation_date,VXNCLS\n2020-01-03,33\n2020-01-05,42\n2020-01-06,.\n2020-01-07,19";
  const config = { evaluationStart: "2020-01-06", evaluationEnd: "2020-01-07" };
  assert.throws(() => prepareDrawdownVxnStudy(config, qqq, vxn), /missing dates with VXN closes/);
  config.vxnNonSessionDates = ["2020-01-05"];
  const { options, inputCoverage } = prepareDrawdownVxnStudy(config, qqq, vxn);
  assert.deepEqual(options.sessions[1].vxn, { value: 33, observedOn: "2020-01-03", availableOn: "2020-01-06" });
  assert.equal(options.sessions[2].vxn, undefined);
  assert.deepEqual(inputCoverage.excludedVxnNonSessionDates, ["2020-01-05"]);
  const sameDay = prepareDrawdownVxnStudy({ ...config, vxnLagSessions: 0 }, qqq, vxn);
  assert.equal(sameDay.options.sessions[1].vxn, undefined);
  assert.equal(sameDay.options.sessions[2].vxn.value, 19);
});
