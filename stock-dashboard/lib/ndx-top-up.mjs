const STORAGE_KEY = "ndx-top-up-v1";
const LEVELS = [10, 15, 20];
const money = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });
const validCents = (value) => Number.isSafeInteger(value) && value >= 0;

export function getNdxTopUpRound(model) {
  const episode = model?.episodes[0];
  if (!episode || episode.recovery) return null;
  const firstHits = new Map();
  for (let i = model.daily.length - 1; i >= 0; i--) {
    const bar = model.daily[i];
    if (bar.date <= episode.peak.date) continue;
    for (const level of LEVELS) {
      if (!firstHits.has(level) && bar.close * 100 <= episode.peak.close * (100 - level)) {
        firstHits.set(level, bar.date);
      }
    }
  }
  if (!firstHits.has(10)) return null;
  return { id: episode.peak.date, since: firstHits.get(10), firstHits };
}

export function getNdxReviewSteps(round, reviewed = []) {
  return LEVELS.map((level) => {
    const date = round?.firstHits.get(level) ?? null;
    let status = "waiting";
    if (date) {
      if (level === 10) status = "reminder";
      else if (level === 15 && date === round.firstHits.get(20)) status = "combined";
      else status = reviewed.includes(level) ? "reviewed" : "pending";
    }
    return { level, date, status };
  });
}

export function getNdxReviewSummary(round, reviewed, quoteStatus = {}) {
  const { asOf, refreshFailed = false, checking = false, closeReference } = quoteStatus;
  if (!asOf) return "等待纳指 100 收盘数据。";
  if (checking) return "正在核对最新收盘。上次记录仍可查看，暂不复核或试算。";
  const steps = getNdxReviewSteps(round, reviewed);
  const pending = steps.filter(({ status }) => status === "pending").map(({ level }) => level + "%");
  const message = !round ? "尚未进入 10% 提醒区。" :
    pending.length ? "待复核：" + pending.join("、") + "。只核对本轮预算，不是买入信号。" :
      steps.some(({ status }) => status === "reviewed") ? "已触及的复核档位已处理，同轮不重复提醒。" :
        "10% 已触及，仅提醒；尚未触及复核档。";
  const dateNote = "截至 " + asOf + " 美股收盘：" + message;
  if (refreshFailed) return "更新失败，以下是上次记录。请重新刷新后再复核或试算。 " + dateNote;
  if (!canUpdateNdxTopUp(quoteStatus)) {
    const expectedDate = /^\d{4}-\d{2}-\d{2}$/.test(closeReference?.expectedDate) ? closeReference.expectedDate : null;
    const issueDate = /^\d{4}-\d{2}-\d{2}$/.test(closeReference?.issueDate) ? closeReference.issueDate : null;
    if (closeReference?.status === "close_history_unconfirmed" && issueDate) {
      const detail = closeReference.issue === "missing_session" ? "缺少交易日收盘 " : "收盘记录与交易日历冲突 ";
      return detail + issueDate + "。回撤历史仅供查看，暂不复核或试算。";
    }
    const reason = closeReference?.status === "latest_close_unconfirmed" && expectedDate
      ? "尚未核对 " + expectedDate + " 美股收盘。" : "最新美股收盘待重新核对。";
    return reason + "暂不复核或试算。 " + dateNote;
  }
  return dateNote;
}

export function canUpdateNdxTopUp({ asOf, refreshFailed = false, checking = false, closeReference } = {}, now = Date.now()) {
  return Boolean(asOf && !refreshFailed && !checking && closeReference?.status === "current" &&
    closeReference.expectedDate === asOf && Date.parse(closeReference.validUntil) > now);
}

export function parseNdxTopUpAmount(input) {
  const value = input.trim();
  if (!value) return null;
  if (!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value)) return undefined;
  const [whole, decimal = ""] = value.split(".");
  const cents = Number(whole) * 100 + Number(decimal.padEnd(2, "0"));
  return validCents(cents) ? cents : undefined;
}

export function getNdxTopUpBalance(budgetCents, spentCents) {
  if (!validCents(budgetCents)) return { remaining: null, over: 0 };
  return { remaining: Math.max(0, budgetCents - spentCents), over: Math.max(0, spentCents - budgetCents) };
}

export function getNdxReadyCashPreview({ readyCents, pendingCents, hasRound, budgetCents, spentCents }) {
  if (readyCents === null) return { status: "empty", insideBudgetCents: null };
  if (!validCents(readyCents)) return { status: "invalid", insideBudgetCents: null };
  if (readyCents === 0) return { status: "no_cash", insideBudgetCents: 0 };
  if (!hasRound || !validCents(budgetCents) || !validCents(spentCents)) {
    return { status: "no_round_budget", insideBudgetCents: null };
  }
  if (pendingCents === null) return { status: "pending_unknown", insideBudgetCents: null };
  if (!validCents(pendingCents)) return { status: "pending_invalid", insideBudgetCents: null };
  const { remaining } = getNdxTopUpBalance(budgetCents, spentCents);
  return { status: "capped", insideBudgetCents: Math.min(readyCents, Math.max(0, remaining - pendingCents)) };
}

const localClockTime = (value) => typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const shanghaiClock = new Intl.DateTimeFormat("en", { timeZone: "Asia/Shanghai", year: "numeric",
  month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function getNdxShanghaiClock(date) {
  const p = Object.fromEntries(shanghaiClock.formatToParts(date).map(({ type, value }) => [type, value]));
  return { date: p.year + "-" + p.month + "-" + p.day, time: p.hour + ":" + p.minute };
}

export function getNdxManualChannelAvailability({ channelState, freshDay, nowLocal, cutoffLocal, headroomCents, minOrderCents }) {
  if (!freshDay || !["open", "closed"].includes(channelState)) return { status: "unverified", cents: null };
  if (channelState === "closed") return { status: "closed", cents: 0 };
  if (!localClockTime(nowLocal) || !localClockTime(cutoffLocal)) return { status: "cutoff_unknown", cents: null };
  if (nowLocal >= cutoffLocal) return { status: "cutoff", cents: 0 };
  if (!validCents(headroomCents) || !validCents(minOrderCents) || minOrderCents === 0) {
    return { status: "capacity_unknown", cents: null };
  }
  if (headroomCents === 0) return { status: "none", cents: 0 };
  if (headroomCents < minOrderCents) return { status: "below_minimum", cents: 0 };
  return { status: "available", cents: null };
}

export function getNdxManualChannelPreview(inputs) {
  const availability = getNdxManualChannelAvailability(inputs);
  if (availability.status !== "available") return availability;
  if (!validCents(inputs.budgetBoundCents)) return { status: "budget_unknown", cents: null };
  const cents = Math.min(inputs.budgetBoundCents, inputs.headroomCents);
  if (cents === 0) return { status: "none", cents: 0 };
  if (cents < inputs.minOrderCents) return { status: "below_minimum", cents: 0 };
  return { status: "modeled", cents };
}

export function readNdxTopUpState(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { /* Ignore malformed or obsolete local data. */ }
  const rounds = {};
  for (const [id, saved] of Object.entries(data?.rounds ?? {})) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(id) || !validCents(saved?.spentCents)) continue;
    const reviewed = Array.isArray(saved.reviewed) ? saved.reviewed : [];
    rounds[id] = { spentCents: saved.spentCents, reviewed: [15, 20].filter((level) => reviewed.includes(level)) };
  }
  return { budgetCents: validCents(data?.budgetCents) ? data.budgetCents : null, rounds };
}

const AMOUNT_FIELDS = ["budgetCents", "spentCents"];

export function mergeNdxTopUpDraft(basis, draft, latest) {
  const amounts = { ...latest };
  const conflicts = [];
  for (const field of AMOUNT_FIELDS) {
    if (draft[field] === basis[field]) continue;
    if (latest[field] !== basis[field] && latest[field] !== draft[field]) conflicts.push(field);
    else amounts[field] = draft[field];
  }
  return { amounts, conflicts };
}

export function withNdxTopUpWrite(task, locks = globalThis.navigator?.locks) {
  return typeof locks?.request === "function" ? locks.request(STORAGE_KEY, task) : Promise.resolve().then(task);
}

const stepLabels = {
  waiting: "未触及", reminder: "已触及 · 仅提醒", pending: "待复核",
  reviewed: "已复核", combined: "同日跨档 · 并入 20%"
};

export function initNdxTopUp(root) {
  if (!root) return () => {};
  const find = (name) => root.querySelector("[data-top-up-" + name + "]");
  const form = find("form");
  const submit = form.querySelector('button[type="submit"]');
  const reload = find("reload");
  const budget = find("budget");
  const spent = find("spent");
  const feedback = find("feedback");
  const reviewSummary = find("review-summary");
  const ready = find("ready");
  const pending = find("pending");
  const pendingError = find("pending-error");
  const readyResult = find("ready-result");
  const channel = find("channel"), channelState = find("channel-state"), cutoff = find("channel-cutoff");
  const headroom = find("channel-headroom"), minimum = find("channel-minimum"), channelResult = find("channel-result");
  const channelFields = Boolean(channel && channelState && cutoff && headroom && minimum && channelResult);
  let state = readNdxTopUpState(null);
  try {
    state = readNdxTopUpState(localStorage.getItem(STORAGE_KEY));
  } catch {
    feedback.textContent = "此浏览器无法读取本机记录。";
  }
  let round = null;
  let quoteStatus = {};
  let shownRoundId;
  let checkedDate = null;
  let channelTimer;
  let referenceTimer;
  let saving = false;
  let editBasis = null;

  const amount = (cents) => cents === null ? "--" : money.format(cents / 100);
  const inputValue = (cents) => cents === null ? "" : (cents / 100).toFixed(2);
  const record = (state) => state.rounds[round.id] ?? { spentCents: 0, reviewed: [] };
  const fields = { budgetCents: budget, spentCents: spent };
  const storedAmounts = (snapshot) => ({ budgetCents: snapshot.budgetCents, spentCents: round ? record(snapshot).spentCents : null });
  const draftAmounts = () => ({ budgetCents: parseNdxTopUpAmount(budget.value), spentCents: round ? parseNdxTopUpAmount(spent.value) : null });
  const conflictMessage = "另一标签页已保存同一项。当前输入仍保留，未保存。请核对后载入已保存的冲突项。";

  function clearChannel() {
    if (!channelFields) return;
    checkedDate = null;
    channelState.value = "unverified";
    cutoff.value = headroom.value = minimum.value = "";
  }

  function adoptSnapshot(snapshot) {
    const latest = storedAmounts(snapshot);
    const prior = storedAmounts(state);
    state = snapshot;
    if (editBasis) {
      const draft = draftAmounts();
      for (const field of AMOUNT_FIELDS) {
        if (editBasis[field] !== latest[field] && (draft[field] === editBasis[field] || draft[field] === latest[field])) {
          fields[field].value = inputValue(latest[field]);
          editBasis[field] = latest[field];
        }
      }
    }
    if (pending && latest.spentCents !== prior.spentCents) {
      pending.value = "";
      clearChannel();
      return true;
    }
    return false;
  }

  function refreshDraftControls() {
    if (!reload || !editBasis) return;
    reload.hidden = !mergeNdxTopUpDraft(editBasis, draftAmounts(), storedAmounts(state)).conflicts.length;
    reload.disabled = saving;
  }

  function paintChannel(budgetBoundCents) {
    if (!channelFields) return;
    const now = getNdxShanghaiClock(new Date());
    if (checkedDate && checkedDate !== now.date) clearChannel();
    const canUpdate = canUpdateNdxTopUp(quoteStatus);
    const open = channelState.value === "open";
    cutoff.disabled = headroom.disabled = minimum.disabled = !open;
    const headroomCents = parseNdxTopUpAmount(headroom.value), minOrderCents = parseNdxTopUpAmount(minimum.value);
    headroom.setAttribute("aria-invalid", String(open && headroomCents === undefined));
    minimum.setAttribute("aria-invalid", String(open && (minOrderCents === undefined || minOrderCents === 0)));
    const limit = getNdxManualChannelPreview({ channelState: channelState.value, freshDay: checkedDate === now.date,
      nowLocal: now.time, cutoffLocal: cutoff.value, headroomCents, minOrderCents, budgetBoundCents });
    const message = {
      unverified: "渠道未核对，不显示今日上限。",
      closed: "按所填条件，今天暂停申购。试算上限为 0。",
      cutoff_unknown: "先填写已核对的上海时间截止点。",
      cutoff: "已到所填截止时间。试算上限为 0。",
      budget_unknown: "按手填条件，渠道开放、未到截止且余量达到起购额。" + (!canUpdate
        ? "收盘记录未核对，不显示金额。" : !round
          ? "当前没有本轮预算，不显示金额；核对渠道无需等到 10%。" : "未完成本轮预算试算，不显示金额。"),
      capacity_unknown: "余量填非负金额，起购额须大于 0，均最多两位小数。",
      none: "按所填条件，预算或渠道没有余量。试算上限为 0。",
      below_minimum: "预算和渠道共同允许的金额低于起购额。试算上限为 0。",
      modeled: "按手填条件的今日上限：" + amount(limit.cents) + "。提交前请重新核对。"
    }[limit.status];
    if (channelResult.textContent !== message) channelResult.textContent = message;
  }

  function paintPreview() {
    if (!ready || !readyResult) return;
    if (!canUpdateNdxTopUp(quoteStatus)) {
      const message = "暂不试算，待收盘记录核对后恢复。";
      if (readyResult.textContent !== message) readyResult.textContent = message;
      paintChannel(null);
      return;
    }
    if (!pending) {
      readyResult.textContent = "请刷新看板后再使用试算。";
      return;
    }
    const readyCents = parseNdxTopUpAmount(ready.value), pendingCents = parseNdxTopUpAmount(pending.value);
    const preview = getNdxReadyCashPreview({ readyCents, pendingCents, hasRound: Boolean(round),
      budgetCents: state.budgetCents, spentCents: round ? record(state).spentCents : null });
    ready.setAttribute("aria-invalid", String(readyCents === undefined));
    pending.setAttribute("aria-invalid", String(pendingCents === undefined));
    if (pendingError) pendingError.hidden = pendingCents !== undefined;
    const message = {
      empty: "不填金额就不试算。",
      invalid: "请输入非负金额，最多两位小数。",
      no_cash: "没有已安排的额外现金。定投照常。",
      no_round_budget: !round ? "当前没有本轮预算，暂不计算金额；这不表示已安排的资金必须等到 10%。"
        : "没有可用于计算的本轮预算。已填现金不等于现在可申购。",
      pending_unknown: "还未核对待确认金额，暂不显示上限。确认没有待确认订单时填 0。",
      pending_invalid: "请更正待确认金额后再试算。",
      capped: "扣除待确认后的预算内上限：" + amount(preview.insideBudgetCents) + "。不是今日可申购额。"
    }[preview.status];
    if (readyResult.textContent !== message) readyResult.textContent = message;
    paintChannel(preview.insideBudgetCents);
  }

  function paint(resetInputs = false) {
    const canUpdate = canUpdateNdxTopUp(quoteStatus);
    const canWrite = canUpdate && !saving;
    const current = round ? record(state) : null;
    const balance = getNdxTopUpBalance(state.budgetCents, current?.spentCents ?? 0);
    find("round").textContent = round
      ? "本轮 " + round.since + " 起 · 前高 " + round.id + " · 收复前高后重置"
      : "暂无触及 10% 的未收复回撤。";
    find("spent-value").textContent = amount(current?.spentCents ?? null);
    find("remaining").textContent = amount(round ? balance.remaining : null);
    find("limit-note").textContent = round && balance.over
      ? "超过本轮额度 " + amount(balance.over)
      : state.budgetCents === null ? "尚未设定单轮额度" : "单轮额度 " + amount(state.budgetCents);
    budget.disabled = !canWrite;
    spent.disabled = !round || !canWrite;
    spent.required = Boolean(round && canWrite);
    if (submit) submit.disabled = !canWrite;
    form.setAttribute("aria-busy", String(saving));
    if (ready) ready.disabled = !canUpdate;
    if (pending) pending.disabled = !round || !canUpdate;
    if (resetInputs) {
      editBasis = storedAmounts(state);
      for (const field of AMOUNT_FIELDS) fields[field].value = inputValue(editBasis[field]);
    }
    for (const step of getNdxReviewSteps(round, current?.reviewed)) {
      const row = root.querySelector('[data-top-up-level="' + step.level + '"]');
      row.dataset.stepStatus = step.status;
      row.querySelector("[data-top-up-step-status]").textContent = stepLabels[step.status];
      row.querySelector("[data-top-up-date]").textContent = step.date ? "首次收盘触及 " + step.date : "";
      const button = row.querySelector("button");
      if (button) {
        button.hidden = step.status !== "pending";
        button.disabled = !canWrite;
      }
    }
    const summary = getNdxReviewSummary(round, current?.reviewed, quoteStatus);
    if (reviewSummary && reviewSummary.textContent !== summary) reviewSummary.textContent = summary;
    refreshDraftControls();
    paintPreview();
  }

  async function save(change, message, resetInputs = false) {
    if (saving || !canUpdateNdxTopUp(quoteStatus)) return false;
    const roundId = round?.id, asOf = quoteStatus.asOf;
    let saved = false;
    saving = true;
    paint();
    try {
      const result = await withNdxTopUpWrite(() => {
        if (round?.id !== roundId || quoteStatus.asOf !== asOf || !canUpdateNdxTopUp(quoteStatus)) return null;
        const current = readNdxTopUpState(localStorage.getItem(STORAGE_KEY));
        if (change(current) === false) return { conflict: true, snapshot: current };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
        return { conflict: false, snapshot: current };
      });
      if (!result) {
        feedback.textContent = "收盘状态已变化，刚才的修改未保存。请核对当前轮次后重试。";
        return false;
      }
      const cleared = adoptSnapshot(result.snapshot);
      if (result.conflict) {
        feedback.textContent = conflictMessage;
        return false;
      }
      saved = true;
      feedback.textContent = message + (cleared ? "累计已确认金额已更新，请重新核对待确认金额。" : "");
      return true;
    } catch {
      feedback.textContent = "当前浏览器无法保存记录，修改未保存。";
      return false;
    } finally {
      saving = false;
      paint(saved && resetInputs);
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (saving || !editBasis || !canUpdateNdxTopUp(quoteStatus)) return;
    const draft = draftAmounts(), basis = { ...editBasis };
    if (draft.budgetCents === undefined || (round && !validCents(draft.spentCents))) {
      feedback.textContent = "请输入非负金额，最多两位小数。";
      return;
    }
    void save((current) => {
      const { amounts, conflicts } = mergeNdxTopUpDraft(basis, draft, storedAmounts(current));
      if (conflicts.length) return false;
      current.budgetCents = amounts.budgetCents;
      if (round) current.rounds[round.id] = { ...record(current), spentCents: amounts.spentCents };
    }, "已保存到当前浏览器。", true);
  });
  for (const field of Object.values(fields)) field.addEventListener("input", refreshDraftControls);
  reload?.addEventListener("click", () => {
    try {
      const cleared = adoptSnapshot(readNdxTopUpState(localStorage.getItem(STORAGE_KEY)));
      const latest = storedAmounts(state);
      const { conflicts } = mergeNdxTopUpDraft(editBasis, draftAmounts(), latest);
      for (const field of conflicts) {
        fields[field].value = inputValue(latest[field]);
        editBasis[field] = latest[field];
      }
      paint();
      fields[conflicts[0]]?.focus();
      feedback.textContent = cleared ? "已载入保存值，请重新核对待确认金额。" : "已载入冲突项，其他输入仍保留。";
    } catch {
      feedback.textContent = "此浏览器无法读取本机记录。";
    }
  });
  window.addEventListener("storage", (event) => {
    try {
      if (event.storageArea !== localStorage || (event.key !== STORAGE_KEY && event.key !== null)) return;
      const cleared = adoptSnapshot(readNdxTopUpState(localStorage.getItem(STORAGE_KEY)));
      paint();
      feedback.textContent = reload && !reload.hidden ? conflictMessage : cleared ?
        "另一标签页已更新累计，请重新核对待确认金额。" : "已同步此浏览器其他标签页的记录。";
    } catch {
      feedback.textContent = "此浏览器无法读取本机记录。";
    }
  });
  ready?.addEventListener("input", paintPreview);
  pending?.addEventListener("input", () => {
    clearChannel();
    paintPreview();
  });
  if (channelFields) {
    channelState.addEventListener("change", () => {
      const next = channelState.value;
      clearChannel();
      channelState.value = next;
      checkedDate = getNdxShanghaiClock(new Date()).date;
      paintPreview();
    });
    for (const field of [cutoff, headroom, minimum]) field.addEventListener("input", paintPreview);
    function refreshChannelClock() {
      clearTimeout(channelTimer);
      paintPreview();
      if (channel.open && !document.hidden) {
        channelTimer = setTimeout(refreshChannelClock, 60000 - Date.now() % 60000);
      }
    }
    channel.addEventListener("toggle", refreshChannelClock);
    document.addEventListener("visibilitychange", refreshChannelClock);
    root.addEventListener("focusin", paintPreview);
  }

  for (const button of root.querySelectorAll("[data-top-up-review]")) {
    button.addEventListener("click", async () => {
      if (!canUpdateNdxTopUp(quoteStatus)) return;
      const level = Number(button.dataset.topUpReview);
      const step = getNdxReviewSteps(round, round ? record(state).reviewed : []).find((item) => item.level === level);
      if (step?.status !== "pending") return;
      if (await save((current) => {
        const saved = record(current);
        current.rounds[round.id] = { ...saved, reviewed: [...new Set([...saved.reviewed, level])] };
      }, "已标记 " + level + "% 档复核，未修改追加金额。")) {
        button.closest("[data-top-up-level]").querySelector("[data-top-up-step-status]").focus();
      }
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && quoteStatus.closeReference?.status === "current" && !canUpdateNdxTopUp(quoteStatus)) paint();
  });

  return (nextRound, nextQuoteStatus = {}) => {
    clearTimeout(referenceTimer);
    round = nextRound;
    quoteStatus = nextQuoteStatus;
    const id = round?.id ?? null;
    if (id !== shownRoundId) {
      if (pending) pending.value = "";
      clearChannel();
    }
    if (quoteStatus.refreshFailed) clearChannel();
    paint(id !== shownRoundId);
    shownRoundId = id;
    if (canUpdateNdxTopUp(quoteStatus)) {
      const expiresIn = Date.parse(quoteStatus.closeReference.validUntil) - Date.now();
      referenceTimer = setTimeout(() => paint(), Math.min(Math.max(1, expiresIn), 2147483647));
    }
  };
}
