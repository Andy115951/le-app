import { getNdxTopUpRound, initNdxTopUp } from "./ndx-top-up.mjs";

const DAY_MS = 86_400_000;
const points = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero" });

function dateMs(date) {
  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN;
  const time = Date.parse(date + "T00:00:00Z");
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time : NaN;
}

function difference(close, base) {
  if (!base) return null;
  const change = close - base.close;
  return { points: change, percent: change / base.close * 100 };
}

function calendarDays(from, to) {
  return (dateMs(to) - dateMs(from)) / DAY_MS;
}

export function normalizeNdxCloses(input) {
  const byDate = new Map();
  for (const row of Array.isArray(input) ? input : []) {
    const date = row?.market_date;
    const raw = row?.close;
    if (!Number.isFinite(dateMs(date)) || !["number", "string"].includes(typeof raw)) continue;
    const close = Number(raw);
    if (!Number.isFinite(close) || close <= 0) continue;
    if (byDate.has(date) && byDate.get(date).close !== close) {
      throw new Error("Conflicting NDX closes for one market date");
    }
    byDate.set(date, { date, close, source: typeof row.source === "string" ? row.source.trim() : "" });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function reconcileNdxCloses(previous, incoming) {
  if (!previous.length) return incoming;
  if (!incoming.length || incoming.at(-1).date < previous.at(-1).date || incoming[0].date > previous.at(-1).date) {
    throw new Error("NDX refresh does not continue the previous closing history");
  }
  const start = incoming[0].date;
  const received = new Map(incoming.map(({ date, close }) => [date, close]));
  if (previous.some(({ date, close }) => date >= start && received.get(date) !== close)) {
    throw new Error("NDX refresh omitted or changed a previously seen close");
  }
  // The endpoint's rolling limit can drop the peak of an ongoing drawdown.
  return [...previous.filter(({ date }) => date < start), ...incoming];
}

export function buildNdxDrawdown(bars, lookback = bars.length) {
  if (!bars.length) return null;
  const start = Math.max(0, bars.length - Math.max(1, Math.trunc(lookback) || bars.length));
  const latest = bars.at(-1);
  const daily = [];
  const episodes = [];
  let peak = null;
  let low = null;

  function closeEpisode(recovery = null) {
    episodes.push({
      peak,
      low,
      percent: difference(low.close, peak).percent,
      declineDays: calendarDays(peak.date, low.date),
      recovery,
      recoveryDays: recovery ? calendarDays(low.date, recovery.date) : null
    });
    low = null;
  }

  for (let index = start; index < bars.length; index++) {
    const bar = bars[index];
    // A new close at or above the old high ends the episode, including an exact tie.
    if (!peak || bar.close >= peak.close) {
      if (low) closeEpisode(bar);
      peak = bar;
    } else if (!low || bar.close < low.close) {
      low = bar;
    }
    daily.push({
      ...bar,
      change: difference(bar.close, bars[index - 1]),
      drawdown: difference(bar.close, peak)
    });
  }

  if (low) closeEpisode();
  const latestDay = new Date(dateMs(latest.date));
  const dayOfWeek = (latestDay.getUTCDay() + 6) % 7;
  const monday = new Date(latestDay.getTime() - dayOfWeek * DAY_MS).toISOString().slice(0, 10);
  const since = (date) => difference(latest.close, bars.findLast((bar) => bar.date < date));

  return {
    first: bars[start],
    latest,
    peak,
    drawdown: daily.at(-1).drawdown,
    period: {
      week: since(monday),
      month: since(latest.date.slice(0, 7) + "-01"),
      year: since(latest.date.slice(0, 4) + "-01-01")
    },
    daily: daily.reverse(),
    episodes: episodes.reverse()
  };
}

function percent(value) {
  return value == null ? "--" : signed.format(value) + "%";
}

function showPoints(value, showSign = false) {
  return value == null ? "--" : (showSign ? signed : points).format(value);
}

function tone(value) {
  return value > 0 ? "is-up" : value < 0 ? "is-down" : "";
}

function rowOf(values) {
  const row = document.createElement("tr");
  values.forEach((value, index) => {
    const cell = document.createElement(index === 0 ? "th" : "td");
    if (index === 0) cell.scope = "row";
    const [label, className] = Array.isArray(value) ? value : [value, ""];
    cell.textContent = label;
    if (className) cell.className = className;
    row.appendChild(cell);
  });
  return row;
}

export function initNdxDrawdown(root) {
  if (!root) return;
  const control = (name) => root.querySelector("[data-ndx-" + name + "]");
  const body = control("body");
  const status = control("status");
  const refreshButton = control("refresh");
  const renderTopUp = initNdxTopUp(root.querySelector("[data-ndx-top-up]"));
  let bars = [];
  let topUpRound = null;
  let loading = false;

  function render() {
    const model = buildNdxDrawdown(bars, control("lookback").value === "252" ? 252 : bars.length);
    body.hidden = !model;
    if (!model) return;
    const { first, latest, peak, drawdown, period, daily, episodes } = model;
    const set = (field, value) => { control(field).textContent = value; };
    set("as-of", "截至 " + latest.date + " 美股收盘" + (latest.source ? " · " + latest.source : ""));
    set("coverage", "回撤参考范围：" + first.date + " 至 " + latest.date + " · " + daily.length + " 笔有效收盘");
    set("drawdown", percent(drawdown.percent));
    set("gap", showPoints(drawdown.points, true) + " 点");
    set("close", showPoints(latest.close));
    set("peak", showPoints(peak.close));
    set("peak-date", peak.date);
    Object.entries(period).forEach(([key, change]) => {
      const cell = control(key);
      cell.textContent = percent(change?.percent);
      cell.className = tone(change?.percent);
    });

    control("daily-rows").replaceChildren(...daily.slice(0, Number(control("daily-limit").value)).map((row) => rowOf([
      row.date,
      showPoints(row.close),
      [showPoints(row.change?.points, true), tone(row.change?.points)],
      [percent(row.change?.percent), tone(row.change?.percent)],
      [percent(row.drawdown.percent), tone(row.drawdown.percent)]
    ])));

    const threshold = Number(control("threshold").value);
    const filtered = episodes.filter((episode) => episode.low.close <= episode.peak.close * (1 - threshold / 100));
    const shown = filtered.slice(0, 30);
    set("episode-count", filtered.length + " 轮" + (shown.length < filtered.length ? " · 显示最近 30 轮" : ""));
    control("episode-empty").hidden = Boolean(filtered.length);
    control("episode-table").hidden = !filtered.length;
    control("episode-rows").replaceChildren(...shown.map((episode) => rowOf([
      episode.peak.date,
      episode.low.date,
      [percent(episode.percent), "is-down"],
      episode.declineDays + " 天",
      episode.recovery ? episode.recovery.date : "未收复",
      episode.recoveryDays === null ? "--" : episode.recoveryDays + " 天"
    ])));
  }

  async function refresh() {
    if (loading) return;
    loading = refreshButton.disabled = true;
    status.textContent = "正在读取 NDX 收盘日线…";
    if (bars.length) renderTopUp(topUpRound, { asOf: bars.at(-1).date, checking: true });
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch("./api/nasdaq/prices?symbol=NDX&limit=2600", { signal: controller.signal, cache: "no-store" });
      if (response.status === 400 && !bars.length) {
        status.textContent = "NDX 日线尚未在行情库登记，暂时无法计算回撤。这里不会用 QQQ 替代。";
        return;
      }
      if (!response.ok) throw new Error("NDX history unavailable");
      const payload = await response.json();
      if (payload.instrument?.symbol !== "NDX" || !Array.isArray(payload.prices)) {
        throw new Error("Unexpected price series");
      }
      const loaded = reconcileNdxCloses(bars, normalizeNdxCloses(payload.prices));
      const nextRound = getNdxTopUpRound(buildNdxDrawdown(loaded));
      bars = loaded;
      render();
      topUpRound = nextRound;
      renderTopUp(topUpRound, { asOf: bars.at(-1)?.date, closeReference: payload.closeReference });
      status.textContent = bars.length ? "" : "行情库尚未收录 NDX 收盘日线，暂时无法计算回撤。";
    } catch {
      status.textContent = bars.length ? "未能核对本次返回的收盘日线，仍显示上次记录。请重新刷新。" : "暂时无法读取 NDX 日线，请稍后重试。";
      if (bars.length) renderTopUp(topUpRound, { asOf: bars.at(-1)?.date, refreshFailed: true });
    } finally {
      clearTimeout(timeout);
      loading = refreshButton.disabled = false;
    }
  }

  refreshButton.addEventListener("click", refresh);
  ["lookback", "daily-limit", "threshold"].forEach((name) => control(name).addEventListener("change", render));
  if (typeof IntersectionObserver === "function") {
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void refresh();
    }, { rootMargin: "320px" });
    observer.observe(root);
  } else {
    void refresh();
  }
}
