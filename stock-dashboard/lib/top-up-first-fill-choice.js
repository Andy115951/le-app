const { fillTrace } = require("./top-up-burst-study");
const { shortWaitDelay } = require("./top-up-short-wait");

const MAX_WAIT = 5, EPS = 1e-8;
const POLICIES = ["fixedAtArrival", "dropAtArrival", "fixedAtChoice", "dropAtChoice"];
const mean = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const isDrop = (day) => Boolean(shortWaitDelay("afterDrop", day));

function firstFillChoice(days, budgetCents, reservePercent) {
  const immediate = budgetCents - Math.floor(budgetCents * reservePercent / 100);
  let spent = 0;
  for (let i = 0; i < MAX_WAIT; i++) {
    const { headroom, minOrderCents } = days[i];
    const order = (cash) => {
      const requested = Math.min(cash, headroom);
      return requested >= minOrderCents ? requested : 0;
    };
    const full = order(budgetCents - spent);
    const initial = order(immediate - spent);
    if (full !== initial) return i;
    spent += full;
  }
  return null;
}

function replayFirstFillChoice(days, protocol) {
  const { budgetCents, reservePercent, waitSessions } = protocol;
  if (days.length !== waitSessions + 1 || waitSessions !== 22 || reservePercent !== 50 ||
    !Number.isSafeInteger(budgetCents) || budgetCents < 1 || days.some(({ headroom, minOrderCents, bucket }) =>
      !(headroom === Infinity || Number.isSafeInteger(headroom) && headroom >= 0) ||
      !Number.isSafeInteger(minOrderCents) || minOrderCents <= 0 || !["drop", "rise", "neither"].includes(bucket))) {
    throw new Error("First fill choice needs the half lot, dated capacity, prior-close signal and common day-22 mark");
  }
  const choice = firstFillChoice(days, budgetCents, reservePercent);
  const plan = days.map((day, i) => ({ ...day, i, deposit: i === 0 }));
  const trace = (lag) => fillTrace(plan, budgetCents, protocol, [lag]);
  const earliest = trace(0);
  const replay = {
    fixedAtArrival: 1,
    dropAtArrival: isDrop(days[0]) ? 1 : 0,
    fixedAtChoice: choice === null ? 0 : choice + 1,
    dropAtChoice: choice !== null && isDrop(days[choice]) ? choice + 1 : 0
  };
  const outcomes = Object.fromEntries(Object.entries(replay).map(([policy, lag]) => [policy, lag ? trace(lag) : earliest]));
  if (Object.values(outcomes).some(({ invested }) => invested !== budgetCents)) return null;
  const scored = Object.fromEntries(Object.entries(outcomes).map(([policy, result]) => {
    const shiftedCents = result.amounts.reduce((sum, value, i) => sum + Math.abs(value - earliest.amounts[i]), 0) / 2;
    return [policy, { lag: replay[policy], shiftedCents, edgePoints: (result.markedFundCents / earliest.markedFundCents - 1) * 100 }];
  }));
  const choiceOrder = outcomes.fixedAtChoice.amounts;
  const firstChanged = choiceOrder.findIndex((value, i) => value !== earliest.amounts[i]);
  if (firstChanged !== (choice ?? -1) || (choice !== null &&
    choiceOrder.slice(choice + 1).reduce((sum, value, i) => sum + value - earliest.amounts[choice + 1 + i], 0) !==
      earliest.amounts[choice] - choiceOrder[choice])) {
    throw new Error("The first-choice replay must preserve earlier fills and reconcile deferred principal");
  }
  return { choice, signalChanged: choice === null ? null : isDrop(days[choice]) !== isDrop(days[0]), policies: scored };
}

function summarize(rows) {
  const scores = Object.fromEntries(POLICIES.map((key) => {
    const cases = rows.map((row) => row.policies[key]);
    const changed = cases.filter(({ shiftedCents }) => shiftedCents > 0);
    return [key, { requestedWaits: cases.filter(({ lag }) => lag > 0).length, changedFills: changed.length,
      meanRetimedCents: mean(cases.map(({ shiftedCents }) => shiftedCents)),
      meanVsEarliestPoints: mean(cases.map(({ edgePoints }) => edgePoints)),
      meanWhenFillsChangePoints: mean(changed.map(({ edgePoints }) => edgePoints)),
      positiveChangedFills: changed.filter(({ edgePoints }) => edgePoints > EPS).length }];
  }));
  const later = rows.filter(({ choice }) => choice > 0);
  const subset = (selection) => ({ lots: selection.length,
    fixedAtChoiceVsEarliestPoints: mean(selection.map(({ policies }) => policies.fixedAtChoice.edgePoints)),
    dropAtChoiceVsArrivalSignalPoints: mean(selection.map(({ policies }) => policies.dropAtChoice.edgePoints - policies.dropAtArrival.edgePoints)) });
  return { lots: rows.length, choiceAtArrival: rows.filter(({ choice }) => choice === 0).length, choiceAfterArrival: later.length,
    noChoiceByDayFive: rows.filter(({ choice }) => choice === null).length,
    differentDropSignalAtLaterChoice: later.filter(({ signalChanged }) => signalChanged).length,
    laterChoices: subset(later), dropAtChoiceVsArrivalSignalPoints: subset(rows).dropAtChoiceVsArrivalSignalPoints, policies: scores };
}

function matchFirstFillChoices({ dated, unlimitedExtra, protocol }) {
  if (dated.length !== unlimitedExtra.length || dated.some(({ date, nav, minOrderCents, bucket }, i) => {
    const uncapped = unlimitedExtra[i];
    return uncapped.date !== date || uncapped.nav !== nav || uncapped.minOrderCents !== minOrderCents ||
      uncapped.bucket !== bucket || uncapped.headroom !== Infinity || (i > 0 && date <= dated[i - 1].date);
  })) throw new Error("Capacity scenarios must share a chronological calendar, NAV, minimum and signal");
  return dated.slice(0, -protocol.waitSessions).flatMap(({ date }, i) => {
    const price = (rows) => replayFirstFillChoice(rows.slice(i, i + protocol.waitSessions + 1), protocol);
    const a = price(dated), b = price(unlimitedExtra);
    return a && b ? [{ date, dated: a, unlimitedExtra: b }] : [];
  });
}

function summarizeFirstFillChoices(sample, matureLots) {
  const score = (rows) => Object.fromEntries(["dated", "unlimitedExtra"].map((key) => [key, summarize(rows.map((row) => row[key]))]));
  return { scope: "historical_single_lots_modeled_daily_capacity_not_account_headroom",
    excludedForUnequalDeployment: matureLots - sample.length,
    all: score(sample), byYear: Object.fromEntries([...new Set(sample.map(({ date }) => date.slice(0, 4)))]
      .map((year) => [year, score(sample.filter(({ date }) => date.startsWith(year)))])) };
}

module.exports = { replayFirstFillChoice, matchFirstFillChoices, summarizeFirstFillChoices };
