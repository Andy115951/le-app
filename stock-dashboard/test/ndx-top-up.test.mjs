import assert from "node:assert/strict";
import test from "node:test";
import { buildNdxDrawdown } from "../lib/ndx-drawdown.mjs";
import {
  getNdxReviewSteps, getNdxReviewSummary, getNdxTopUpBalance, getNdxTopUpRound, getNdxReadyCashPreview,
  getNdxManualChannelAvailability, getNdxManualChannelPreview,
  getNdxShanghaiClock, parseNdxTopUpAmount, readNdxTopUpState, canUpdateNdxTopUp, mergeNdxTopUpDraft, withNdxTopUpWrite
} from "../lib/ndx-top-up.mjs";
import { APP_SHELL } from "../pwa-app-shell.mjs";

const day = (index) => "2030-01-" + String(index + 1).padStart(2, "0");
const round = (...closes) => getNdxTopUpRound(buildNdxDrawdown(closes.map((close, i) => ({ date: day(i), close }))));
const statuses = (round, reviewed) => getNdxReviewSteps(round, reviewed).map((step) => step.status);
const reference = { asOf: day(4), closeReference: { status: "current", expectedDate: day(4), validUntil: "2030-01-08T21:00:00.000Z" } };

test("10% is a reminder only; deeper reviews retain the first close that triggered them", () => {
  assert.equal(round(100, 91), null);
  assert.deepEqual(statuses(round(100, 90)), ["reminder", "waiting", "waiting"]);
  const active = round(100, 90, 85, 96, 84, 80, 92, 79);
  assert.equal(active.since, day(1));
  assert.deepEqual([...active.firstHits], [[10, day(1)], [15, day(2)], [20, day(5)]]);
  assert.deepEqual(statuses(active, [15]), ["reminder", "reviewed", "pending"]);
});

test("a same-session first crossing of 15% and 20% offers only the deeper review", () => {
  assert.deepEqual(statuses(round(100, 88, 78)), ["reminder", "combined", "pending"]);
  assert.deepEqual(statuses(round(100, 88, 78, 90, 80), [20]), ["reminder", "combined", "reviewed"]);
});

test("recovery at the old peak closes the round and the next round uses a new key", () => {
  const first = round(100, 80, 93);
  assert.equal(first.id, day(0));
  assert.equal(round(100, 80, 93, 100, 96), null);
  const next = round(100, 80, 93, 100, 91, 85);
  assert.equal(next.id, day(3));
  assert.deepEqual(statuses(next), ["reminder", "pending", "waiting"]);
});

test("review summary distinguishes remembered reviews, combined crossings and failed quote refresh", () => {
  const quote = reference;
  assert.equal(getNdxReviewSummary(null), "等待纳指 100 收盘数据。");
  assert.match(getNdxReviewSummary(null, [], quote), /尚未进入 10% 提醒区/);
  assert.match(getNdxReviewSummary(round(100, 90), [], quote), /10% 已触及，仅提醒/);
  assert.match(getNdxReviewSummary(round(100, 85, 80), [], quote), /待复核：15%、20%/);
  const combined = round(100, 78, 91);
  const summary = getNdxReviewSummary(combined, [], quote);
  assert.match(summary, /截至 2030-01-05 美股收盘：待复核：20%/);
  assert.match(summary, /不是买入信号/);
  assert.doesNotMatch(summary, /15%/);
  assert.match(getNdxReviewSummary(combined, [20], { ...quote, refreshFailed: true }),
    /^更新失败，以下是上次记录。.*已处理，同轮不重复提醒/);
});

test("prior reviews remain visible but current-round actions require a successful history check", () => {
  assert.equal(canUpdateNdxTopUp(), false);
  const quote = reference;
  assert.equal(canUpdateNdxTopUp(quote), true);
  assert.equal(canUpdateNdxTopUp({ ...quote, checking: true }), false);
  assert.equal(canUpdateNdxTopUp({ ...quote, refreshFailed: true }), false);
  const open = round(100, 80, 91);
  assert.match(getNdxReviewSummary(open, [], { ...quote, checking: true }), /暂不复核或试算/);
  assert.match(getNdxReviewSummary(open, [20], { ...quote, refreshFailed: true }), /已触及的复核档位已处理/);
});

test("an HTTP success with old or unverified closes cannot unlock amounts; an open page expires", () => {
  const { asOf, closeReference } = reference;
  const stale = { asOf, closeReference: { status: "latest_close_unconfirmed", expectedDate: day(7) } };
  assert.equal(canUpdateNdxTopUp({ asOf }), false);
  assert.equal(canUpdateNdxTopUp(stale), false);
  assert.equal(canUpdateNdxTopUp({ asOf: day(3), closeReference }), false);
  assert.equal(canUpdateNdxTopUp(reference, Date.parse(closeReference.validUntil)), false);
  assert.equal(canUpdateNdxTopUp(reference, Date.parse(closeReference.validUntil) - 1), true);
  assert.match(getNdxReviewSummary(null, [], stale), /尚未核对 2030-01-08 美股收盘。暂不复核或试算/);
});

test("a gap with the latest close still present blocks review and names the missing session", () => {
  const quote = { asOf: day(4), closeReference: { status: "close_history_unconfirmed", expectedDate: day(4),
    issueDate: day(2), issue: "missing_session", validUntil: reference.closeReference.validUntil } };
  assert.equal(canUpdateNdxTopUp(quote), false);
  assert.match(getNdxReviewSummary(round(100, 80), [], quote), /^缺少交易日收盘 2030-01-03。/);
  assert.doesNotMatch(getNdxReviewSummary(round(100, 80), [], quote), /待复核：/);
});

test("amounts use integer cents and distinguish an empty cap from zero", () => {
  assert.equal(parseNdxTopUpAmount(""), null);
  assert.equal(parseNdxTopUpAmount("0"), 0);
  assert.equal(parseNdxTopUpAmount(".05"), 5);
  assert.equal(parseNdxTopUpAmount("18.09"), 1809);
  for (const value of ["-1", "x", "1e2", "1.002", "999999999999999999999"]) {
    assert.equal(parseNdxTopUpAmount(value), undefined);
  }
  assert.deepEqual(getNdxTopUpBalance(null, 99), { remaining: null, over: 0 });
  assert.deepEqual(getNdxTopUpBalance(100, 99), { remaining: 1, over: 0 });
  assert.deepEqual(getNdxTopUpBalance(100, 100), { remaining: 0, over: 0 });
  assert.deepEqual(getNdxTopUpBalance(0, 99), { remaining: 0, over: 99 });
});

test("stored rounds retain their own totals and only accept the two review levels", () => {
  assert.deepEqual(readNdxTopUpState("not json"), { budgetCents: null, rounds: {} });
  const stored = readNdxTopUpState(JSON.stringify({
    budgetCents: 0, rounds: {
      [day(0)]: { spentCents: 1250, reviewed: [10, 15, 15] },
      [day(3)]: { spentCents: 500, reviewed: [20] },
      invalid: { spentCents: 10, reviewed: [] },
      [day(5)]: { spentCents: -1, reviewed: [] }
    }
  }));
  assert.deepEqual(stored, {
    budgetCents: 0, rounds: {
      [day(0)]: { spentCents: 1250, reviewed: [15] },
      [day(3)]: { spentCents: 500, reviewed: [20] }
    }
  });
  assert.equal(APP_SHELL.includes("./lib/ndx-top-up.mjs"), true);
});

test("saving only a changed budget preserves another tab's newer confirmed amount", () => {
  const basis = { budgetCents: 900, spentCents: 100 };
  const latest = { budgetCents: 900, spentCents: 250 };
  assert.deepEqual(mergeNdxTopUpDraft(basis, { ...basis, budgetCents: 800 }, latest),
    { amounts: { budgetCents: 800, spentCents: 250 }, conflicts: [] });
  assert.deepEqual(mergeNdxTopUpDraft(basis, latest, latest), { amounts: latest, conflicts: [] });
});

test("a stale edit of the same field reports the conflict without changing saved data", () => {
  const basis = { budgetCents: null, spentCents: 200 };
  const draft = { budgetCents: 1000, spentCents: 250 };
  const latest = { budgetCents: 900, spentCents: 230 };
  const copy = { ...latest };
  assert.deepEqual(mergeNdxTopUpDraft(basis, draft, latest), { amounts: latest, conflicts: ["budgetCents", "spentCents"] });
  assert.deepEqual(latest, copy);
});

test("the write runs through the origin's lock when supported and retains best-effort local writes otherwise", async () => {
  const stages = [];
  const locks = { request: async (name, work) => {
    assert.equal(name, "ndx-top-up-v1");
    stages.push("locked");
    const answer = await work();
    stages.push("released");
    return answer;
  } };
  assert.equal(await withNdxTopUpWrite(() => { stages.push("written"); return 4; }, locks), 4);
  assert.deepEqual(stages, ["locked", "written", "released"]);
  assert.equal(await withNdxTopUpWrite(() => 5, null), 5);
});

test("preview requires explicitly assigned money; it never treats unused budget as available cash", () => {
  const input = { hasRound: true, budgetCents: 1000, spentCents: 400, pendingCents: 0 };
  assert.deepEqual(getNdxReadyCashPreview({ ...input, readyCents: null }), { status: "empty", insideBudgetCents: null });
  assert.deepEqual(getNdxReadyCashPreview({ ...input, readyCents: 0 }), { status: "no_cash", insideBudgetCents: 0 });
  for (const readyCents of [undefined, 1.25, -1]) {
    assert.deepEqual(getNdxReadyCashPreview({ ...input, readyCents }), { status: "invalid", insideBudgetCents: null });
  }
  assert.deepEqual(getNdxReadyCashPreview({ ...input, readyCents: 100 }), { status: "capped", insideBudgetCents: 100 });
  assert.deepEqual(getNdxReadyCashPreview({ ...input, readyCents: 999 }), { status: "capped", insideBudgetCents: 600 });
});

test("an exhausted budget and unavailable round or budget are different states", () => {
  const input = { readyCents: 250, hasRound: true, budgetCents: 1500, spentCents: 1600, pendingCents: 0 };
  assert.deepEqual(getNdxReadyCashPreview(input), { status: "capped", insideBudgetCents: 0 });
  for (const change of [{ hasRound: false }, { budgetCents: null }, { spentCents: null }]) {
    assert.deepEqual(getNdxReadyCashPreview({ ...input, ...change }), { status: "no_round_budget", insideBudgetCents: null });
  }
});

test("pending orders occupy the round budget and unknown is not accepted as zero", () => {
  const input = { readyCents: 600, hasRound: true, budgetCents: 1200, spentCents: 350 };
  assert.deepEqual(getNdxReadyCashPreview({ ...input, pendingCents: null }), { status: "pending_unknown", insideBudgetCents: null });
  assert.deepEqual(getNdxReadyCashPreview({ ...input, pendingCents: -1 }), { status: "pending_invalid", insideBudgetCents: null });
  assert.deepEqual(getNdxReadyCashPreview({ ...input, pendingCents: 0 }), { status: "capped", insideBudgetCents: 600 });
  assert.deepEqual(getNdxReadyCashPreview({ ...input, pendingCents: 500 }), { status: "capped", insideBudgetCents: 350 });
  assert.deepEqual(getNdxReadyCashPreview({ ...input, pendingCents: 1000 }), { status: "capped", insideBudgetCents: 0 });
});

test("today's channel is unknown until checked; closure and cutoff produce zero without guessing amounts", () => {
  const current = { channelState: "open", freshDay: true, nowLocal: "14:59", cutoffLocal: "15:00",
    headroomCents: 180, minOrderCents: 12, budgetBoundCents: 300 };
  assert.deepEqual(getNdxManualChannelPreview({ ...current, freshDay: false }), { status: "unverified", cents: null });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, channelState: "closed" }), { status: "closed", cents: 0 });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, nowLocal: "15:00" }), { status: "cutoff", cents: 0 });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, cutoffLocal: "" }), { status: "cutoff_unknown", cents: null });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, budgetBoundCents: null }), { status: "budget_unknown", cents: null });
});

test("channel check takes the smaller of cash within budget and net capacity, without rounding up to minimum", () => {
  const current = { channelState: "open", freshDay: true, nowLocal: "14:59", cutoffLocal: "15:00",
    headroomCents: 180, minOrderCents: 12, budgetBoundCents: 300 };
  assert.deepEqual(getNdxManualChannelPreview(current), { status: "modeled", cents: 180 });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, budgetBoundCents: 50 }), { status: "modeled", cents: 50 });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, headroomCents: 0 }), { status: "none", cents: 0 });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, headroomCents: 10 }), { status: "below_minimum", cents: 0 });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, minOrderCents: 0 }), { status: "capacity_unknown", cents: null });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, minOrderCents: null }), { status: "capacity_unknown", cents: null });
});

test("channel facts remain visible without a per-round budget but never imply a positive amount", () => {
  const current = { channelState: "open", freshDay: true, nowLocal: "14:59", cutoffLocal: "15:00",
    headroomCents: 180, minOrderCents: 12, budgetBoundCents: null };
  assert.deepEqual(getNdxManualChannelAvailability(current), { status: "available", cents: null });
  assert.deepEqual(getNdxManualChannelPreview(current), { status: "budget_unknown", cents: null });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, headroomCents: 10 }), { status: "below_minimum", cents: 0 });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, headroomCents: null }), { status: "capacity_unknown", cents: null });
  assert.deepEqual(getNdxManualChannelPreview({ ...current, channelState: "closed" }), { status: "closed", cents: 0 });
});

test("the verification day and minute use Shanghai time rather than the browser time zone", () => {
  assert.deepEqual(getNdxShanghaiClock(new Date("2030-01-05T15:59:59Z")), { date: "2030-01-05", time: "23:59" });
  assert.deepEqual(getNdxShanghaiClock(new Date("2030-01-05T16:00:00Z")), { date: "2030-01-06", time: "00:00" });
});
