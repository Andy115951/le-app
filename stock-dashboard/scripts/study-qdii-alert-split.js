const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { parseFredNdxCsv } = require("../lib/top-up-forward");
const { extractSouthernNav, ANCHOR } = require("../lib/qdii-southern-nav-check");
const { continuousReplayRows, configureCapacity } = require("../lib/qdii-southern-terms-replay");
const { studyQdiiAlertSplit } = require("../lib/qdii-alert-split");
const { studyAlertSplit } = require("../lib/top-up-alert-split");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");
const { prepareSouthernDealing } = require("../lib/qdii-southern-minimum-study");
const { studyQdiiShallowAlertTransfer } = require("../lib/qdii-shallow-alert-transfer");
const { studyQdiiShallowAlertChronology } = require("../lib/qdii-shallow-alert-chronology");
const { studyQdiiShallowAlertArrival } = require("../lib/qdii-shallow-alert-arrival");
const { studyQdiiShallowAlertFractions } = require("../lib/qdii-shallow-alert-fractions");
const { studyQdiiShallowAlertSignals } = require("../lib/qdii-shallow-alert-signals");
const { studyQdiiShallowAlertOpportunity } = require("../lib/qdii-shallow-alert-opportunity");
const { studyFundedDepthShort } = require("../lib/qdii-funded-depth-short");
const { cutoffJointBounds } = require("../lib/qdii-funded-depth-cutoff");
const { replayFundedDepthWhole, studyFundedDepthStability, studyFundedDepthAccess,
  studyFundedDepthCeiling, studyFundedDepthNavBand, buildFundedDepthMenus } = require("../lib/qdii-funded-depth-whole");
const { sharedFundedDepthBound } = require("../lib/qdii-funded-depth-shared-bound");
const { studyDeepRuleTransfer, studyDeepRoundWalk, studyDeepSelectionReference } = require("../lib/qdii-funded-depth-transfer");
const { scoreFundingSignalGaps } = require("../lib/qdii-funded-depth-signal-gap");
const { studyFundedDepthPhases } = require("../lib/qdii-funded-depth-phase-sensitivity");
const { certifyFundedDepthMix, studyFundedDepthMixTransfer, studyFundedDepthMixTrainingSensitivity } = require("../lib/qdii-funded-depth-mix");
const { studyFundedDepthVxn } = require("../lib/qdii-funded-depth-vxn");
const { studyFundedDepthVxnPaydays } = require("../lib/qdii-funded-depth-vxn-paydays");
const { studyFundedVxnThresholds, studyFundedVxnThresholdMix } = require("../lib/qdii-funded-depth-vxn-thresholds");
const { parseVxnCsv } = require("../lib/vxn-trend.mjs");
const protocol = require("../research-protocols/qdii-southern-i-forward-shadow-v1.json");
const terms = [2024, 2025, 2026].map((year) => require(`../research-protocols/southern-i-announced-terms-${year}.json`));

try {
  const [marketPath, navPath, ...extra] = process.argv.slice(2);
  const includeCutoffs = extra[0] === "--shallow-alert-cutoffs";
  const chronology = extra[0] === "--shallow-alert-chronology";
  const arrival = extra[0] === "--shallow-alert-arrival";
  const fractions = extra[0] === "--shallow-alert-fractions";
  const signals = extra[0] === "--shallow-alert-signals";
  const opportunity = extra[0] === "--shallow-alert-opportunity";
  const vxnPaydays = extra[0] === "--funded-depth-vxn-paydays";
  const vxnThresholdMix = extra[0] === "--funded-depth-vxn-threshold-mix";
  const vxnThresholds = extra[0] === "--funded-depth-vxn-thresholds" || vxnThresholdMix;
  const fundedDepthVxn = extra[0] === "--funded-depth-vxn" || vxnPaydays || vxnThresholds;
  const fundedDepth = extra[0] === "--funded-depth-short" || fundedDepthVxn;
  const shallowTransfer = ((signals || opportunity || fundedDepthVxn) ? extra.length === 4 : extra.length === 3 &&
    (extra[0] === "--shallow-alert-transfer" || includeCutoffs || chronology || arrival || fractions || fundedDepth)) &&
    extra.slice(1).every((value) => !value.startsWith("--"));
  if (!marketPath || !navPath || (extra.length && !shallowTransfer)) {
    throw new Error("Usage: npm run study:qdii-alert-split -- <NASDAQ100.csv> <southern-i-raw-nav.json> [--shallow-alert-transfer|--shallow-alert-cutoffs|--shallow-alert-chronology|--shallow-alert-arrival|--shallow-alert-fractions|--funded-depth-short CATHAY.json GUANGFA.json] or [--shallow-alert-signals|--shallow-alert-opportunity|--funded-depth-vxn|--funded-depth-vxn-paydays|--funded-depth-vxn-thresholds|--funded-depth-vxn-threshold-mix CATHAY.json GUANGFA.json VXNCLS.csv]");
  }
  const through = terms.at(-1).through;
  const market = parseFredNdxCsv(readFileSync(marketPath, "utf8")).filter(({ date }) => date <= through);
  if (market.at(-1)?.date !== through) throw new Error("Use a market snapshot that reaches the reviewed terms endpoint");
  const raw = extractSouthernNav(JSON.parse(readFileSync(navPath, "utf8"))).filter(({ date }) => date <= through);
  const anchor = raw.find(({ date }) => date === ANCHOR.date);
  if (anchor?.unitNav !== ANCHOR.unitNav || anchor.cumulativeNav !== ANCHOR.cumulativeNav ||
      raw.some(({ unitNav, cumulativeNav }) => Math.abs(unitNav - cumulativeNav) > 0.00001)) {
    throw new Error("Reconcile Southern NAV to the share anchor and any distributions before running the comparison");
  }
  const nav = raw.map(({ date, unitNav }) => ({ date, nav: unitNav }));
  const { rows } = continuousReplayRows(terms, protocol, market, nav);
  const from = terms[0].from;
  const digest = (data) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
  if (shallowTransfer) {
    const longerFrom = "2015-01-01";
    const [cathay, guangfa] = extra.slice(1, 3).map((file) =>
      prepareQdiiNavBasis(JSON.parse(readFileSync(file, "utf8"))).series);
    const byDate = new Map(guangfa.map((row) => [row.date, row]));
    const common = cathay.filter(({ date }) => byDate.has(date));
    if (common[0]?.date > longerFrom || common.at(-1)?.date < through) throw new Error("Need common older RMB NAV coverage");
    const dates = prepareSouthernDealing({ market, nav: common, from: longerFrom, through, protocol }).rows
      .map((row) => ({ ...row, grossCents: 20000, minOrderCents: 100 }));
    if (fundedDepth) {
      const lane = (series, capacity, start) => {
        const options = { rows: configureCapacity(series, protocol, capacity), market, protocol };
        const recent = { ...options, from: start < longerFrom ? longerFrom : start };
        return { isolated: [4000, 80000].map((size) => studyFundedDepthShort({ ...options, size, from: start })),
          whole: replayFundedDepthWhole(recent), stability: studyFundedDepthStability(recent),
          access: studyFundedDepthAccess(recent), ceiling: studyFundedDepthCeiling(recent), navBand: studyFundedDepthNavBand(recent),
          menus: buildFundedDepthMenus(recent), recent };
      };
      const indexFrom = "1990-01-01";
      const index = market.filter(({ date }) => date >= indexFrom).map(({ date, adjustedClose: nav }) =>
        ({ date, nav, minOrderCents: 100 }));
      const lanes = { index: lane(index, "uncapped", indexFrom), southern: lane(rows, "announced", from),
        cathay: lane(dates, "constant200", longerFrom),
        guangfa: lane(dates.map((row) => ({ ...row, nav: byDate.get(row.date).nav })), "constant200", longerFrom) };
      const panels = Object.fromEntries(Object.entries(lanes).map(([name, lane]) => [name, lane.isolated]));
      const matchedLanes = ["index", "cathay", "guangfa"];
      const cutoff = cutoffJointBounds(Object.fromEntries(matchedLanes.map((name) => [name,
        panels[name].find(({ size }) => size === 4000).schedules.find(({ payday }) => payday === 28).events
          .filter(({ nominal }) => nominal >= "2015-01-01")])), 2);
      const delays = (max) => Array.from({ length: max + 1 }, (_, i) => i);
      const expandedMenus = (max) => Object.fromEntries(matchedLanes.map((name) => [name,
        buildFundedDepthMenus(lanes[name].recent, delays(max))]));
      const later = expandedMenus(10);
      const early = buildFundedDepthMenus({ ...lanes.index.recent, from: indexFrom,
        rows: lanes.index.recent.rows.filter(({ date }) => date < longerFrom),
        market: market.filter(({ date }) => date < longerFrom) }, delays(10));
      const history = buildFundedDepthMenus({ ...lanes.index.recent, from: indexFrom }, delays(10));
      const localMode = { peakMode: "local252Calm22" };
      const localLater = Object.fromEntries(matchedLanes.map((name) => [name,
        buildFundedDepthMenus({ ...lanes[name].recent, ...localMode }, delays(10))]));
      if (fundedDepthVxn) {
        const vxn = parseVxnCsv(readFileSync(extra[3], "utf8"));
        const sourceSha256 = { market: digest(market), nav: digest(raw), terms: digest(terms), cathay: digest(cathay),
          guangfa: digest(guangfa), vxn: digest(vxn) };
        if (vxnPaydays) {
          const options = (mode) => Object.fromEntries(matchedLanes.map((name) => [name, { ...lanes[name].recent, ...mode }]));
          console.log(JSON.stringify({ historicalPeak: studyFundedDepthVxnPaydays(options({}), market, vxn),
            localReset: studyFundedDepthVxnPaydays(options(localMode), market, vxn), sourceSha256 }, null, 2));
          return;
        }
        const oldMarket = market.filter(({ date }) => date < longerFrom);
        const oldVxn = vxn.filter(({ date }) => date < longerFrom);
        const earlyOptions = { ...lanes.index.recent, from: "2005-01-01", market: oldMarket,
          rows: lanes.index.recent.rows.filter(({ date }) => date < longerFrom) };
        const older = (mode) => {
          const book = buildFundedDepthMenus({ ...earlyOptions, ...mode }, [0, 2]);
          if (!book || book.mark >= longerFrom || book.menus.some(({ labelReady }) => !labelReady || labelReady >= longerFrom)) {
            throw new Error("The earlier VXN comparison must fully settle before the split");
          }
          return book;
        };
        if (vxnThresholds) {
          const study = vxnThresholdMix ? studyFundedVxnThresholdMix : studyFundedVxnThresholds;
          const compare = (mode, lanes) => study({ split: longerFrom,
            early: { lanes: { index: older(mode) }, market: oldMarket, vxn: oldVxn }, later: { lanes, market, vxn } });
          console.log(JSON.stringify({ historicalPeak: compare({}, later), localReset: compare(localMode, localLater), sourceSha256 }, null, 2));
          return;
        }
        const recent = { historicalPeak: studyFundedDepthVxn(later, market, vxn), localReset: studyFundedDepthVxn(localLater, market, vxn) };
        const earlier = { historicalPeak: studyFundedDepthVxn({ index: older({}) }, oldMarket, oldVxn),
          localReset: studyFundedDepthVxn({ index: older(localMode) }, oldMarket, oldVxn) };
        if (Object.entries(earlier).some(([key, report]) => !report.rounds || report.lastNominal >= longerFrom ||
          !recent[key].rounds || report.rounds.some((round) => recent[key].rounds.includes(round)))) {
          throw new Error("The VXN era comparison needs earlier settled funding with disjoint market rounds");
        }
        console.log(JSON.stringify({ ...recent, earlier, sourceSha256 }, null, 2));
        return;
      }
      const localIndex = { ...lanes.index.recent, ...localMode, from: indexFrom };
      const localEarly = buildFundedDepthMenus({ ...localIndex, rows: localIndex.rows.filter(({ date }) => date < longerFrom),
        market: market.filter(({ date }) => date < longerFrom) }, delays(10));
      const historicalLock = studyDeepRuleTransfer(early, later, longerFrom, { balanceRounds: true });
      const localLock = studyDeepRuleTransfer(localEarly, localLater, longerFrom, { balanceRounds: true });
      const expandedFrom = "1987-01-01";
      const earlierMarket = market.filter(({ date }) => date < longerFrom);
      const extendedTraining = { from: expandedFrom, market: earlierMarket, protocol,
        rows: configureCapacity(earlierMarket.filter(({ date }) => date >= expandedFrom)
          .map(({ date, adjustedClose: nav }) => ({ date, nav, minOrderCents: 100 })), protocol, "uncapped") };
      const fixedTwo = { name: "fixed2", gate: null, whenTrue: 2, whenFalse: 2 };
      const inputByMode = (mode) => Object.fromEntries(matchedLanes.map((name) => [name, { ...lanes[name].recent, ...mode }]));
      const compareEligibility = (ref, local) => {
        if (!ref || !local) return null;
        const choose = (book) => new Set(book.menus.filter(({ episode }) => episode).map(({ nominal }) => nominal));
        const a = choose(ref), b = choose(local);
        return { history: a.size, local: b.size, gained: [...b].filter((date) => !a.has(date)).length,
          lost: [...a].filter((date) => !b.has(date)).length };
      };
      console.log(JSON.stringify({ scope: "existing_drawdown_same_principal_fixed_wait_sensitivity",
        ...panels, monthEndTwoDayCutoffs: cutoff,
        monthEndTwoDayWholeSleeve: Object.fromEntries(Object.entries(lanes).map(([name, lane]) => [name, lane.whole])),
        monthEndTwoDayStability: Object.fromEntries(Object.entries(lanes).map(([name, lane]) => [name, lane.stability])),
        monthEndTwoDayAccess: Object.fromEntries(Object.entries(lanes).map(([name, lane]) => [name, lane.access])),
        monthEndTwoDayCeiling: Object.fromEntries(Object.entries(lanes).map(([name, lane]) => [name, lane.ceiling])),
        monthEndTwoDayNavBand: Object.fromEntries(Object.entries(lanes).map(([name, lane]) => [name, lane.navBand])),
        monthEndTwoDaySharedBound: sharedFundedDepthBound(Object.fromEntries(matchedLanes
          .map((name) => [name, lanes[name].menus]))),
        monthEndExpandedSharedBound: { fiveOpenings: sharedFundedDepthBound(expandedMenus(5), { includeFixed: true }),
          tenOpenings: sharedFundedDepthBound(later, { includeFixed: true }) },
        monthEndDeepRuleTransfer: studyDeepRuleTransfer(early, later, longerFrom),
        monthEndDeepRoundWalk: studyDeepRoundWalk(history, later),
        monthEndDeepRoundBalanced: { initialLock: historicalLock,
          rolling: studyDeepRoundWalk(history, later, { balanceRounds: true }) },
        monthEndDeepLocalReset: { initialLock: localLock,
          eligibility: { early: compareEligibility(early, localEarly), later: Object.fromEntries(matchedLanes.map((name) =>
            [name, compareEligibility(later[name], localLater[name])])) },
          rolling: studyDeepRoundWalk(buildFundedDepthMenus(localIndex, delays(10)), localLater, { balanceRounds: true }) },
        monthEndDeepSelectionReference: { historicalPeak: studyDeepSelectionReference(early, later, longerFrom),
          localReset: studyDeepSelectionReference(localEarly, localLater, longerFrom) },
        monthEndDeepSignalGaps: { historicalTwoDays: scoreFundingSignalGaps(later, fixedTwo),
          historicalGate: scoreFundingSignalGaps(later, { name: "drop2_9_0", gate: "drop2", whenTrue: 9, whenFalse: 0 }),
          localGate: scoreFundingSignalGaps(localLater, { name: "drop2_10_8", gate: "drop2", whenTrue: 10, whenFalse: 8 }) },
        fundedDepthPhaseSensitivity: { historicalTwoDays: studyFundedDepthPhases(inputByMode({}), fixedTwo),
          historicalLock: studyFundedDepthPhases(inputByMode({}), historicalLock.fixedOrGated?.onTime.rule),
          localLock: studyFundedDepthPhases(inputByMode(localMode), localLock.fixedOrGated?.onTime.rule) },
        fundedDepthPhaseMix: { historicalPeak: certifyFundedDepthMix(inputByMode({})),
          localReset: certifyFundedDepthMix(inputByMode(localMode)) },
        fundedDepthMonthEndMixTransfer: { historicalPeak: studyFundedDepthMixTransfer(early, later, longerFrom),
          localReset: studyFundedDepthMixTransfer(localEarly, localLater, longerFrom) },
        fundedDepthMixTrainingSensitivity: { historicalPeak: studyFundedDepthMixTrainingSensitivity(early, extendedTraining, later, longerFrom),
          localReset: studyFundedDepthMixTrainingSensitivity(localEarly, { ...extendedTraining, ...localMode }, localLater, longerFrom) },
        sourceSha256: { market: digest(market), nav: digest(raw), terms: digest(terms), cathay: digest(cathay), guangfa: digest(guangfa) }
      }, null, 2));
      return;
    }
    const transfer = (source, start, capacityMode) => {
      const report = studyQdiiShallowAlertTransfer({ market, rows: source, protocol, from: start, capacityMode, includeCutoffs });
      if (fractions || signals || opportunity) return studyQdiiShallowAlertFractions({ rows: source, protocol, report,
        includeGuardedCases: signals || opportunity });
      if (arrival) return studyQdiiShallowAlertArrival({ rows: source, protocol, report });
      return chronology ? studyQdiiShallowAlertChronology({ rows: source, protocol, report }) : report;
    };
    const proxy = (source) => transfer(source, longerFrom, "constant200");
    const byFund = { southern: transfer(rows, from, "announced"), cathay: proxy(dates),
      guangfa: proxy(dates.map((row) => ({ ...row, nav: byDate.get(row.date).nav }))) };
    const sourceSha256 = { market: digest(market), nav: digest(raw), terms: digest(terms), cathay: digest(cathay), guangfa: digest(guangfa) };
    if (signals || opportunity) {
      const volatility = parseVxnCsv(readFileSync(extra[3], "utf8")).filter(({ date }) => date <= through);
      const compare = signals ? studyQdiiShallowAlertSignals : studyQdiiShallowAlertOpportunity;
      console.log(JSON.stringify({ ...compare({ studyByFund: byFund, market, volatility }),
        sourceSha256: { ...sourceSha256, volatility: digest(volatility) } }, null, 2));
      return;
    }
    console.log(JSON.stringify({ scope: fractions ? "historical_shallow_alert_fractions_not_prospective" :
      arrival ? "historical_shallow_alert_arrival_not_prospective" :
      chronology ? "historical_shallow_alert_chronology_not_prospective" :
      "historical_shallow_alert_rmb_transfer_not_prospective",
      ...byFund, sourceSha256
    }, null, 2));
    return;
  }
  const report = studyQdiiAlertSplit({ rows, market, nav, protocol, from });
  const matchedAlerts = Object.values(report.lots).map(({ events }) => new Set(events
    .filter(({ outcomes }) => Object.values(outcomes).every(({ matched }) => matched)).map(({ alert }) => alert)));
  const agreed = new Set([...matchedAlerts[0]].filter((alert) => matchedAlerts.every((dates) => dates.has(alert))));
  const ndxEvents = studyAlertSplit({ market }).events.filter(({ alert }) => agreed.has(alert));
  const sameRoundNdx = { rounds: ndxEvents.length, requestedRounds: agreed.size,
    meanEndValueEdgePercent: Object.fromEntries(["fixed22", "wait15", "wait20"].map((key) => [key, ndxEvents.length
      ? ndxEvents.reduce((sum, row) => sum + row.policies[key].endValueEdgePercent, 0) / ndxEvents.length : null])) };
  console.log(JSON.stringify({ ...report, marketThrough: through, sameRoundNdx, sourceSha256: {
    market: digest(market), nav: digest(raw), terms: digest(terms)
  } }, null, 2));
} catch (error) {
  console.error("Southern I alert split replay failed:", error.message);
  process.exitCode = 1;
}
