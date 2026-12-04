const DAY_MS = 86_400_000;
const MAX_CSV_BYTES = 512 * 1024;
const STORAGE_KEY = "nasdaq-intelligence:vxn-csv:v1";
const PRIVACY_NOTE = "文件只保存在当前浏览器，不上传，也不跨设备同步。";

export function parseVxnCsv(csv) {
  return parseClosingCsv(csv, ["OBSERVATION_DATE", "DATE"], "VXNCLS", "请选用 FRED VXNCLS CSV（日期列和 VXNCLS 列）。");
}

export function parseAuthorizedVxnCsv(csv) {
  return parseClosingCsv(csv, ["DATE"], "CLOSE", "授权数据的 CSV 表头必须为 date,close。");
}

function parseClosingCsv(csv, dateHeaders, closeHeader, headerError) {
  if (new TextEncoder().encode(csv).length > MAX_CSV_BYTES) throw new Error("CSV 不能超过 512 KB。");

  const lines = csv.replace(/^\uFEFF/, "").trim().split(/\r?\n/);
  const fields = (line) => line.split(",").map((field) => field.trim().replace(/^"([^"]*)"$/, "$1"));
  const [dateHeader, valueHeader, ...extraHeaders] = fields(lines[0]);
  if (!dateHeaders.includes(dateHeader.toUpperCase()) ||
      valueHeader?.toUpperCase() !== closeHeader || extraHeaders.length) {
    throw new Error(headerError);
  }

  const byDate = new Map();
  for (let index = 1; index < lines.length; index++) {
    if (!lines[index].trim()) continue;
    const [date, raw, ...extra] = fields(lines[index]);
    const time = Date.parse(date + "T00:00:00Z");
    const rowError = () => new Error("CSV 第 " + (index + 1) + " 行的日期或数值无效。");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(time) ||
        new Date(time).toISOString().slice(0, 10) !== date || raw === undefined || extra.length) throw rowError();
    if (raw === "" || raw === ".") continue;
    const value = Number(raw);
    if (!/^\d{1,4}(?:\.\d{1,8})?$/.test(raw) || value <= 0) throw rowError();
    if (byDate.has(date) && byDate.get(date).value !== value) {
      throw new Error("CSV 第 " + (index + 1) + " 行与同日观测的数值冲突。");
    }
    byDate.set(date, { date, time, value });
  }
  if (!byDate.size) throw new Error("CSV 没有有效的 VXN 收盘数据。");
  return [...byDate.values()].sort((a, b) => a.time - b.time);
}

export function validateVxnSourceName(name) {
  const source = typeof name === "string" ? name.trim() : "";
  if (!source || source.length > 80 || /[\x00-\x1f\x7f]/.test(source) || /\bfred\b|vxncls|st[.]?\s*louis fed/i.test(source)) {
    throw new Error("请填写获授权的数据源名称（1 至 80 字符）；FRED 仅支持本机导入。");
  }
  return source;
}

export async function readAccountVxn(client, userId) {
  const { data, error } = await client.from("stock_vxn_history")
    .select("series_csv,source_name").eq("user_id", userId).maybeSingle();
  if (error) {
    if (error.code === "PGRST205" || error.code === "42P01") return { kind: "unconfigured" };
    throw new Error("VXN cloud read failed");
  }
  if (!data) return { kind: "empty" };
  return {
    kind: "ready",
    observations: parseAuthorizedVxnCsv(data.series_csv),
    source: validateVxnSourceName(data.source_name)
  };
}

export function createVxnCloudReader(read, notify) {
  let activeClient = null;
  let activeUserId = null;
  let request = 0;

  async function refresh() {
    if (!activeClient || !activeUserId) return;
    const currentRequest = ++request;
    const client = activeClient;
    const userId = activeUserId;
    try {
      // Supabase Auth callbacks must finish before calling back into the client.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (currentRequest !== request) return;
      const result = await read(client, userId);
      if (currentRequest === request) notify(result);
    } catch {
      if (currentRequest === request) notify({ kind: "error" });
    }
  }

  return {
    setAccount(client, userId) {
      if (client === activeClient && userId === activeUserId) return;
      ++request;
      activeClient = client;
      activeUserId = userId;
      notify({ kind: client && userId ? "loading" : "offline" });
      return refresh();
    },
    refresh
  };
}

export function summarizeVxnTrend(observations, days) {
  if (!observations.length) return null;

  const latest = observations.at(-1);
  const previous = observations.at(-2);
  const windowStart = latest.time - (days - 1) * DAY_MS;
  const points = observations.filter(({ time }) => time >= windowStart);
  const low = Math.min(...points.map(({ value }) => value));
  const high = Math.max(...points.map(({ value }) => value));
  // Round plot limits outwards so a narrow or flat range still has clear axis marks.
  const step = Math.max(1, Math.ceil(((high - low) || 1) / 3));
  const bottom = Math.max(0, Math.floor(low / step) * step - step);
  const top = Math.ceil(high / step) * step + step;
  const span = latest.time - points[0].time;
  const coordinates = points.map(({ time, value }) => [
    span ? 1000 * (time - points[0].time) / span : 500,
    160 * (top - value) / (top - bottom)
  ]);
  return { latest, previous, points, low, high, bottom, top, coordinates };
}

export function initVxnTrend(root) {
  if (!root) return;
  const select = (name) => root.querySelector("[data-vxn-" + name + "]");
  const file = select("file");
  const clear = select("clear");
  const range = select("range");
  const status = select("status");
  const cloudStatus = select("cloud-status");
  const sourcePicker = select("source");
  let cloud = { kind: "offline" };
  let observations = [];

  function render() {
    const hasRemote = cloud.kind === "ready";
    const remoteSelected = hasRemote && (!observations.length || sourcePicker?.value !== "local");
    const data = summarizeVxnTrend(remoteSelected ? cloud.observations : observations, Number(range.value));
    select("empty").hidden = Boolean(data);
    select("content").hidden = !data;
    clear.hidden = !observations.length;
    if (sourcePicker) sourcePicker.parentElement.hidden = !(hasRemote && observations.length);
    if (!data) {
      for (const field of ["date", "close", "change", "chart-source", "summary"]) {
        const node = select(field);
        if (node) node.textContent = "";
      }
      select("date").removeAttribute("datetime");
      clearPlot();
      return;
    }

    const { latest, previous, points, low, high, top, bottom, coordinates } = data;
    const chartSource = select("chart-source");
    if (chartSource) chartSource.textContent = remoteSelected ? "云端 · " + cloud.source : "本机 CSV · Cboe 经 FRED";
    select("date").textContent = select("date").dateTime = latest.date;
    select("close").textContent = latest.value.toFixed(2);
    const delta = previous ? Number((latest.value - previous.value).toFixed(2)) : null;
    select("change").textContent = delta === null ? "没有上一笔可比较的收盘记录" :
      "较上一笔收盘 " + (delta > 0 ? "+" : "") + delta.toFixed(2) + " 点";

    const chart = select("chart");
    const showPlot = points.length > 1;
    chart.parentElement.hidden = !showPlot;
    if (showPlot) {
      const line = coordinates.map(([x, y]) => x.toFixed(2) + "," + y.toFixed(2)).join(" ");
      select("line").setAttribute("points", line);
      select("area").setAttribute("d", "M0,160 L" + line + " L1000,160 Z");
      select("axis").replaceChildren(...Array.from({ length: 4 }, (_, index) =>
        axisLabel(Number((top - (top - bottom) * index / 3).toFixed(1)))));
      select("dates").replaceChildren(axisLabel(points[0].date), axisLabel(latest.date));
    } else clearPlot();
    select("summary").textContent = showPlot ?
      points[0].date + " 至 " + latest.date + " · " + points.length + " 笔收盘 · 区间 " +
        low.toFixed(2) + "–" + high.toFixed(2) + " 点" :
      "所选周期只有 1 笔收盘记录，暂不画趋势线。";
  }

  function clearPlot() {
    select("line").removeAttribute("points");
    select("area").removeAttribute("d");
    select("axis").replaceChildren();
    select("dates").replaceChildren();
  }

  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) observations = parseVxnCsv(saved);
  } catch {
    status.textContent = "无法读取本机保存的数据，可以重新导入 CSV。";
  }
  render();
  range.addEventListener("change", render);
  sourcePicker?.addEventListener("change", render);

  file.addEventListener("change", async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    file.disabled = clear.disabled = true;
    status.textContent = "正在读取 CSV…";
    try {
      if (selected.size > MAX_CSV_BYTES) throw new Error("CSV 不能超过 512 KB。");
      const csv = await selected.text();
      observations = parseVxnCsv(csv);
      if (sourcePicker) sourcePicker.value = "local";
      render();
      try {
        localStorage.setItem(STORAGE_KEY, csv);
        status.textContent = "已导入 " + observations.length + " 笔收盘记录。" + PRIVACY_NOTE;
      } catch {
        // Do not leave a prior import looking like it was the one just saved.
        try { localStorage.removeItem(STORAGE_KEY); } catch {}
        status.textContent = "已导入，但无法保存到本机。刷新后可能需要重新导入。";
      }
    } catch (error) {
      status.textContent = (error instanceof Error ? error.message : "无法读取 CSV。") +
        (observations.length ? " 已保留上次导入的数据。" : "");
    } finally {
      file.value = "";
      file.disabled = clear.disabled = false;
    }
  });

  clear.addEventListener("click", () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
      status.textContent = "已清除本机数据。" + PRIVACY_NOTE;
    } catch {
      status.textContent = "已关闭图表，但无法清除浏览器存储；可在浏览器设置中清除。";
    }
    observations = [];
    render();
    file.focus();
  });

  if (!cloudStatus || !sourcePicker) return;
  return createVxnCloudReader(readAccountVxn, (result) => {
    cloud = result;
    if (result.kind !== "ready") sourcePicker.value = "cloud";
    cloudStatus.textContent = {
      offline: "登录云端账号后可查看该账号已接入的 VXN 日线。",
      loading: "正在读取账号的 VXN 日线…",
      empty: "此账号尚未接入获授权的 VXN 日线。",
      unconfigured: "云端 VXN 数据表尚未配置，仍可查看本机数据。",
      error: "云端 VXN 日线读取失败。可用「刷新行情」重试。",
      ready: "已读取账号的 VXN 日线；不会同步本机 CSV。"
    }[result.kind];
    render();
  });
}

function axisLabel(text) {
  const label = document.createElement("span");
  label.textContent = text;
  return label;
}
