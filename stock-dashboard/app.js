import { loadState, saveState, upsertItem, removeItem, collectGroups } from "./storage.js";
import { fetchQuotes, missingQuoteSymbols } from "./quotes.js";
import { hasHoldingValue } from "./holding-display.mjs";
import { renderSparkline, renderTrendChart } from "./chart.js";
import { buildPersonalObservations, mergePersonalObservations } from "./personal-observations.mjs";
import { createDecisionLog, deleteDecisionLog, getActiveDecisionLogs, mergeDecisionLogs, needsDecisionLogWriteBack, normalizeDecisionLogs, applyOutcome, DECISION_LOG_ACTIONS, DECISION_LOG_OUTCOMES } from "./decision-logs.mjs";
import { buildDecisionReview, buildDecisionSnapshotComparison } from "./decision-review.mjs";
import { getPwaInstallPresentation, requestPwaInstall } from "./pwa-install.mjs";
import { getEarningsTimingPresentation, getEarningsViewCopy, getEarningsViewRange, normalizeEarningsViewMode, selectEarningsForView } from "./lib/earnings-display.mjs";
import { getSimilarMatchComponents } from "./lib/similar-display.mjs";
import { canLoadSimilarDays, getSimilarDaysUnavailableMessage } from "./lib/calendar-similarity-display.mjs";
import { WORKSPACE_IDS, getWorkspace, normalizeWorkspace, resolveWorkspaceHash } from "./lib/workspace-navigation.mjs";
import { initVxnTrend } from "./lib/vxn-trend.mjs";
import { initNdxDrawdown } from "./lib/ndx-drawdown.mjs";
import {
  buildBeginnerReading,
  getBeginnerReadingView,
  renderBeginnerReadingMarkup
} from "./lib/beginner-reading.mjs";
import { GLOSSARY, annotateGlossaryTerms, getGlossaryEntry, getDailyConcept, SECTION_INTROS, getSectionIntro } from "./lib/glossary.mjs";
import {
  loadCloudConfig,
  saveCloudConfig,
  createCloudClient,
  getCloudUser,
  sendMagicLink,
  signOutCloud,
  onCloudAuthChange,
  loadRemoteState,
  saveRemoteState,
  saveMarketEventHistory
} from "./cloud.js";

const els = {
  stockForm: document.getElementById("stockForm"),
  symbolInput: document.getElementById("symbolInput"),
  nameInput: document.getElementById("nameInput"),
  groupInput: document.getElementById("groupInput"),
  noteInput: document.getElementById("noteInput"),
  costBasisInput: document.getElementById("costBasisInput"),
  sharesInput: document.getElementById("sharesInput"),
  holdingTypeInput: document.getElementById("holdingTypeInput"),
  refreshBtn: document.getElementById("refreshBtn"),
  installAppBtn: document.getElementById("installAppBtn"),
  addStockBtn: document.getElementById("addStockBtn"),
  addStockInlineBtn: document.getElementById("addStockInlineBtn"),
  toggleCloudBtn: document.getElementById("toggleCloudBtn"),
  toggleToolsBtn: document.getElementById("toggleToolsBtn"),
  stockFormPanel: document.getElementById("stockForm"),
  cloudPanel: document.getElementById("cloudPanel"),
  toolsPanel: document.getElementById("toolsPanel"),
  supabaseUrlInput: document.getElementById("supabaseUrlInput"),
  supabaseAnonKeyInput: document.getElementById("supabaseAnonKeyInput"),
  cloudEmailInput: document.getElementById("cloudEmailInput"),
  saveCloudConfigBtn: document.getElementById("saveCloudConfigBtn"),
  sendMagicLinkBtn: document.getElementById("sendMagicLinkBtn"),
  loadCloudBtn: document.getElementById("loadCloudBtn"),
  syncCloudBtn: document.getElementById("syncCloudBtn"),
  logoutCloudBtn: document.getElementById("logoutCloudBtn"),
  cloudStatus: document.getElementById("cloudStatus"),
  groupFilter: document.getElementById("groupFilter"),
  performanceFilter: document.getElementById("performanceFilter"),
  searchInput: document.getElementById("searchInput"),
  sortSelect: document.getElementById("sortSelect"),
  sortDirection: document.getElementById("sortDirection"),
  autoRefreshSelect: document.getElementById("autoRefreshSelect"),
  clearFiltersBtn: document.getElementById("clearFiltersBtn"),
  notifyToggleBtn: document.getElementById("notifyToggleBtn"),
  pageSizeSelect: document.getElementById("pageSizeSelect"),
  prevPageBtn: document.getElementById("prevPageBtn"),
  nextPageBtn: document.getElementById("nextPageBtn"),
  pageInfo: document.getElementById("pageInfo"),
  pagination: document.getElementById("pagination"),
  statusDot: document.getElementById("statusDot"),
  statusText: document.getElementById("statusText"),
  stockTableBody: document.getElementById("stockTableBody"),
  lastUpdated: document.getElementById("lastUpdated"),
  actionQueueBody: document.getElementById("actionQueueBody"),
  observationsBody: document.getElementById("observationsBody"),
  observationsHint: document.getElementById("observationsHint"),
  decisionLogForm: document.getElementById("decisionLogForm"),
  decisionSymbolInput: document.getElementById("decisionSymbolInput"),
  decisionActionInput: document.getElementById("decisionActionInput"),
  decisionRationaleInput: document.getElementById("decisionRationaleInput"),
  decisionLinkedInput: document.getElementById("decisionLinkedInput"),
  decisionReviewBody: document.getElementById("decisionReviewBody"),
  decisionLogBody: document.getElementById("decisionLogBody"),
  decisionLogHint: document.getElementById("decisionLogHint"),
  marketEventsBody: document.getElementById("marketEventsBody"),
  marketNewsFeed: document.getElementById("marketNewsFeed"),
  marketEventsHint: document.getElementById("marketEventsHint"),
  upcomingEarningsBody: document.getElementById("upcomingEarningsBody"),
  upcomingEarningsHint: document.getElementById("upcomingEarningsHint"),
  upcomingEarningsModes: document.getElementById("upcomingEarningsModes"),
  marketHistoryBody: document.getElementById("marketHistoryBody"),
  marketHistoryHint: document.getElementById("marketHistoryHint"),
  calendarPrevBtn: document.getElementById("calendarPrevBtn"),
  calendarNextBtn: document.getElementById("calendarNextBtn"),
  calendarTodayBtn: document.getElementById("calendarTodayBtn"),
  calendarJumpForm: document.getElementById("calendarJumpForm"),
  calendarDateInput: document.getElementById("calendarDateInput"),
  calendarMonthLabel: document.getElementById("calendarMonthLabel"),
  calendarHint: document.getElementById("calendarHint"),
  calendarViewControls: document.getElementById("calendarViewControls"),
  calendarListFilters: document.getElementById("calendarListFilters"),
  calendarEventTypeFilters: document.getElementById("calendarEventTypeFilters"),
  calendarSymbolFilters: document.getElementById("calendarSymbolFilters"),
  calendarWeekdays: document.getElementById("calendarWeekdays"),
  calendarGrid: document.getElementById("calendarGrid"),
  calendarBeginnerReading: document.getElementById("calendarBeginnerReading"),
  calendarDetail: document.getElementById("calendarDetail"),
  beginnerReadingHome: document.getElementById("beginnerReadingHome"),
  glossaryPopover: document.getElementById("glossaryPopover"),
  refreshResearchReplayBtn: document.getElementById("refreshResearchReplayBtn"),
  researchReplayHint: document.getElementById("researchReplayHint"),
  researchReplayList: document.getElementById("researchReplayList"),
  researchReplayDetail: document.getElementById("researchReplayDetail"),
  refreshModelReviewBtn: document.getElementById("refreshModelReviewBtn"),
  modelReviewHint: document.getElementById("modelReviewHint"),
  modelReviewBody: document.getElementById("modelReviewBody"),
  refreshResearchHealthBtn: document.getElementById("refreshResearchHealthBtn"),
  researchHealthHint: document.getElementById("researchHealthHint"),
  researchHealthBody: document.getElementById("researchHealthBody"),
  refreshResearchQualityBtn: document.getElementById("refreshResearchQualityBtn"),
  researchQualityHint: document.getElementById("researchQualityHint"),
  researchQualityBody: document.getElementById("researchQualityBody"),
  refreshResearchTasksBtn: document.getElementById("refreshResearchTasksBtn"),
  researchTasksHint: document.getElementById("researchTasksHint"),
  researchTasksBody: document.getElementById("researchTasksBody"),
  refreshEventReviewBtn: document.getElementById("refreshEventReviewBtn"),
  eventReviewHint: document.getElementById("eventReviewHint"),
  eventReviewBody: document.getElementById("eventReviewBody"),
  eventReviewPagination: document.getElementById("eventReviewPagination"),
  refreshDailyReportsBtn: document.getElementById("refreshDailyReportsBtn"),
  dailyReportsHint: document.getElementById("dailyReportsHint"),
  dailyReportsBody: document.getElementById("dailyReportsBody"),
  dailyReportsPagination: document.getElementById("dailyReportsPagination"),
  loadMoreDailyReportsBtn: document.getElementById("loadMoreDailyReportsBtn"),
  refreshWeeklyReportsBtn: document.getElementById("refreshWeeklyReportsBtn"),
  weeklyReportsHint: document.getElementById("weeklyReportsHint"),
  weeklyReportsBody: document.getElementById("weeklyReportsBody"),
  rowTemplate: document.getElementById("rowTemplate"),
  countStat: document.getElementById("countStat"),
  upStat: document.getElementById("upStat"),
  downStat: document.getElementById("downStat"),
  flatStat: document.getElementById("flatStat"),
  marketPulseBody: document.getElementById("marketPulseBody"),
  mag7SnapshotBody: document.getElementById("mag7SnapshotBody"),
  ndxSnapshotStatusBody: document.getElementById("ndxSnapshotStatusBody"),
  leadersBody: document.getElementById("leadersBody"),
  currentScenarioBody: document.getElementById("currentScenarioBody"),
  refreshCurrentScenarioBtn: document.getElementById("refreshCurrentScenarioBtn"),
  portfolioSnapshotBody: document.getElementById("portfolioSnapshotBody"),
  decisionWorkspaceBody: document.getElementById("decisionWorkspaceBody"),
  emptyState: document.getElementById("emptyState"),
  mobileList: document.getElementById("mobileList"),
  listHint: document.getElementById("listHint"),
  strategyRulesInput: document.getElementById("strategyRulesInput"),
  saveStrategyBtn: document.getElementById("saveStrategyBtn"),
  strategyHint: document.getElementById("strategyHint"),
  signalSummary: document.getElementById("signalSummary"),
  signalList: document.getElementById("signalList"),
  broadcastHint: document.getElementById("broadcastHint"),
  dropAlertEnabled: document.getElementById("dropAlertEnabled"),
  dropThresholdInput: document.getElementById("dropThresholdInput"),
  dropAlertVoice: document.getElementById("dropAlertVoice"),
  dropAlertSound: document.getElementById("dropAlertSound"),
  dropAlertNotify: document.getElementById("dropAlertNotify"),
  testBroadcastBtn: document.getElementById("testBroadcastBtn"),
  dropSummary: document.getElementById("dropSummary"),
  dropList: document.getElementById("dropList"),
  detailOverlay: document.getElementById("detailOverlay")
};

const state = {
  items: [],
  preferences: {
    selectedGroup: "all",
    performanceFilter: "all",
    searchKeyword: "",
    sortKey: "changePercent",
    sortDirection: "desc",
    autoRefreshSec: 0,
    pageSize: 10,
    currentPage: 1,
    strategyRulesText: "8:20,12:30,18:50",
    notifyOnTarget: false
  },
  quotes: {},
  usPeaks: {},
  marketEvents: [],
  observations: [],
  decisionLogs: [],
  activeWorkspace: "today",
  workspaceLoaded: Object.fromEntries(WORKSPACE_IDS.map(function (id) { return [id, false]; })),
  workspaceLoading: Object.create(null),
  marketEventsLoading: false,
  marketEventsError: "",
  marketEventsFetchedAt: 0,
  upcomingEarnings: {
    events: [],
    mode: "upcoming",
    startDate: "",
    endDate: "",
    loading: false,
    error: "",
    requestId: 0
  },
  marketHistory: [],
  marketHistoryLoading: false,
  marketHistoryError: "",
  marketHistoryRange: 30,
  marketCalendar: {
    month: getNewYorkMonth(),
    today: "",
    days: [],
    selectedDate: "",
    view: "month",
    weekDays: [],
    weekLoading: false,
    weekError: "",
    monthCache: Object.create(null),
    listFilter: "all",
    eventTypeFilter: "",
    symbolFilter: "",
    loading: false,
    error: "",
    detailLoading: false,
    detailError: "",
    detail: null,
    similarityLoading: false,
    similarityError: "",
    similarity: null,
    requestId: 0,
    weekRequestId: 0,
    detailRequestId: 0,
    similarityRequestId: 0
  },
  researchReplay: {
    snapshots: [],
    selectedId: "",
    selectedFingerprint: "",
    loading: false,
    error: "",
    detail: null,
    detailLoading: false,
    detailError: "",
    flow: null,
    narratives: [],
    narrativesLoading: false,
    narrativeError: "",
    requestId: 0,
    detailRequestId: 0
  },
  modelReview: {
    review: null,
    candidates: [],
    selectedEvaluationVersion: "qqq-logistic-evaluation-v1",
    failureRegime: "all",
    loading: false,
    error: "",
    requestId: 0
  },
  researchHealth: { value: null, loading: false, error: "" },
  researchQuality: { value: null, loading: false, error: "" },
  currentScenario: { value: null, loading: false, error: "" },
  beginnerReading: {
    home: null,
    homeInput: null,
    calendar: null,
    calendarInput: null,
    calendarDate: ""
  },
  researchTasks: { runs: [], loading: false, error: "" },
  eventReview: { queue: null, filter: "needs_attention", page: 1, pageSize: 12, loading: false, error: "" },
  dailyReports: { reports: [], loading: false, error: "", hasMore: false, requestId: 0 },
  weeklyReports: { reports: [], loading: false, error: "" },
  targetHits: new Set(),
  dropAlerted: new Set(),
  audioCtx: null,
  detail: {
    symbol: null,
    loading: false,
    error: "",
    data: null
  },
  loading: false,
  autoRefreshTimer: null,
  lastSuccessAt: null,
  cloud: {
    client: null,
    user: null,
    syncing: false,
    unsubscribeAuth: null
  }
};

const NASDAQ_BENCHMARK_SYMBOL = "QQQ";
const MAG7_ETF_SYMBOL = "MAGS";
// Mirrored from lib/nasdaq-universe.js so quotes can start before the API responds.
const NASDAQ_FOCUS_SYMBOLS = ["QQQ", "MAGS", "NVDA", "AAPL", "MU", "MSFT", "AMD", "AMZN", "TSLA", "GOOGL", "GOOG", "INTC", "META", "AVGO"];
const NASDAQ_CORE_SYMBOLS = ["NVDA", "AAPL", "MU", "MSFT", "AMD", "AMZN", "TSLA", "GOOGL", "INTC", "META", "AVGO"];
let deferredPwaInstallPrompt = null;
let pageMinimapCleanup = null;
let vxnTrend = null;
let cloudInitRequest = 0;

init();

async function init() {
  const saved = loadState();
  const cloudConfig = loadCloudConfig();
  state.items = saved.items;
  state.preferences = saved.preferences;
  state.usPeaks = saved.usPeaks || {};
  state.marketEvents = saved.marketEvents || [];
  state.observations = saved.observations || [];
  state.decisionLogs = saved.decisionLogs || [];
  initWorkspaces();
  bindEvents();
  vxnTrend = initVxnTrend(document.getElementById("vxnTrend"));
  initNdxDrawdown(document.getElementById("ndxDrawdown"));
  initPageMinimap();
  setupPwa();
  injectSectionIntros();
  renderHomeBeginnerReading();
  renderCalendarBeginnerReading();
  syncCloudConfigInputs(cloudConfig);
  syncControls();
  renderGroupFilter();
  configureAutoRefresh();
  setStatus("neutral", "等待刷新");
  setCloudStatus("未连接云端");
  updateCloudButtons();
  await initCloud(cloudConfig);
  await refreshQuotes();
  await loadWorkspace(state.activeWorkspace);
}

function openGlossaryPopover(chip) {
  if (!els.glossaryPopover || !chip) return;
  const entry = getGlossaryEntry(chip.getAttribute("data-glossary"));
  if (!entry) return;
  els.glossaryPopover.innerHTML = [
    '<div class="glossary-popover-head"><strong>' + escapeHtml(entry.title) + "</strong>",
    '<button type="button" class="glossary-close" aria-label="关闭">×</button></div>',
    "<p>" + escapeHtml(entry.body) + "</p>",
    '<small>名词解释 · 帮助理解，不构成投资建议</small>'
  ].join("");
  els.glossaryPopover.classList.remove("hidden");
  // Position near the clicked chip, kept within the viewport.
  const rect = chip.getBoundingClientRect();
  const pop = els.glossaryPopover;
  const width = Math.min(300, window.innerWidth - 24);
  pop.style.width = width + "px";
  let left = rect.left + window.scrollX;
  if (left + width > window.scrollX + window.innerWidth - 12) {
    left = window.scrollX + window.innerWidth - width - 12;
  }
  left = Math.max(window.scrollX + 12, left);
  pop.style.left = left + "px";
  pop.style.top = (rect.bottom + window.scrollY + 8) + "px";
  const closeBtn = pop.querySelector(".glossary-close");
  if (closeBtn) closeBtn.addEventListener("click", closeGlossaryPopover);
}

function closeGlossaryPopover() {
  if (els.glossaryPopover) els.glossaryPopover.classList.add("hidden");
}

// Insert a one-line "beginner view" intro under the heading of each hardcore
// research/ops panel, so complex sections become a learning entry point instead
// of noise. Terms inside the intro are glossary-annotated too.
function injectSectionIntros() {
  Object.keys(SECTION_INTROS).forEach(function (sectionId) {
    const section = document.getElementById(sectionId);
    if (!section || section.querySelector(".section-intro")) return;
    const heading = section.querySelector(".section-heading, .overview-head, .replay-heading");
    if (!heading) return;
    const intro = document.createElement("p");
    intro.className = "section-intro";
    intro.innerHTML = '<span class="section-intro-tag">新手视角</span>'
      + annotateGlossaryTerms(getSectionIntro(sectionId), escapeHtml);
    heading.insertAdjacentElement("afterend", intro);
  });
}

function getNewYorkMonth(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit"
  }).format(now).slice(0, 7);
}

function getNewYorkDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(now).reduce(function (result, part) {
    result[part.type] = part.value;
    return result;
  }, {});
  return parts.year + "-" + parts.month + "-" + parts.day;
}

function shiftMarketDate(date, offset) {
  const parsed = new Date(date + "T12:00:00.000Z");
  parsed.setUTCDate(parsed.getUTCDate() + offset);
  return parsed.toISOString().slice(0, 10);
}

function isAShareSymbol(symbol) {
  return /^(6|0|3|8)\d{5}$/.test(String(symbol || "").trim().toUpperCase());
}

function isGlobalStockSymbol(symbol) {
  return /^[A-Z][A-Z0-9.-]{0,9}$/.test(String(symbol || "").trim().toUpperCase());
}

function buildAShareDetailUrl(symbol) {
  return "./api/a-share/detail?symbol=" + encodeURIComponent(String(symbol || "").trim().toUpperCase());
}

function buildGlobalDetailUrl(symbol) {
  return "./api/global-stock/detail?symbol=" + encodeURIComponent(String(symbol || "").trim().toUpperCase());
}

function buildDailyMarketEventsUrl(symbols, benchmarkChange) {
  const params = new URLSearchParams();
  params.set("mode", "nasdaq-focus-v1");
  if (Array.isArray(symbols) && symbols.length) params.set("symbols", symbols.join(","));
  if (Number.isFinite(Number(benchmarkChange))) params.set("benchmarkChange", String(benchmarkChange));
  return "./api/global-stock/daily-events?" + params.toString();
}

function getWorkspaceView(workspaceId) {
  return document.querySelector('[data-workspace-view="' + normalizeWorkspace(workspaceId) + '"]');
}

function updateWorkspaceTabs() {
  document.querySelectorAll("[data-workspace-tab]").forEach(function (button) {
    const active = button.getAttribute("data-workspace-tab") === state.activeWorkspace;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-selected", String(active));
    button.tabIndex = active ? 0 : -1;
  });
}

function applyWorkspaceVisibility() {
  WORKSPACE_IDS.forEach(function (workspaceId) {
    const view = getWorkspaceView(workspaceId);
    if (!view) return;
    const active = workspaceId === state.activeWorkspace;
    view.hidden = !active;
    view.setAttribute("aria-hidden", String(!active));
  });
  document.body.dataset.workspace = state.activeWorkspace;
  updateWorkspaceTabs();
}

function initWorkspaces() {
  WORKSPACE_IDS.forEach(function (workspaceId) {
    const workspace = getWorkspace(workspaceId);
    const view = getWorkspaceView(workspaceId);
    if (!view) return;
    workspace.sections.forEach(function (section) {
      const element = document.getElementById(section.id);
      if (element && element.parentElement !== view) view.appendChild(element);
    });
  });

  const initial = resolveWorkspaceHash(window.location.hash);
  state.activeWorkspace = initial.workspaceId;
  applyWorkspaceVisibility();

  if (initial.sectionId) {
    window.requestAnimationFrame(function () {
      document.getElementById(initial.sectionId)?.scrollIntoView({ behavior: "auto", block: "start" });
    });
  }

  window.addEventListener("hashchange", function () {
    const destination = resolveWorkspaceHash(window.location.hash);
    if (destination.workspaceId === state.activeWorkspace && !destination.sectionId) return;
    void activateWorkspace(destination.workspaceId, {
      updateHistory: false,
      sectionId: destination.sectionId,
      scrollToTop: false
    });
  });
}

async function loadWorkspace(workspaceId) {
  const id = normalizeWorkspace(workspaceId);
  if (state.workspaceLoaded[id]) return;
  if (state.workspaceLoading[id]) return state.workspaceLoading[id];

  const loaders = {
    today: function () {
      return Promise.all([refreshUpcomingEarnings(), refreshCurrentMarketScenario()]);
    },
    calendar: function () {
      return Promise.all([refreshMarketCalendar(), refreshMarketHistory()]);
    },
    portfolio: function () {
      render();
      return Promise.resolve();
    },
    research: function () {
      return Promise.all([
        refreshResearchReplay(),
        refreshModelReview(),
        refreshResearchHealth(),
        refreshResearchQuality(),
        refreshResearchTasks(),
        refreshEventReview(),
        refreshDailyReports(),
        refreshWeeklyReports()
      ]);
    }
  };
  const load = loaders[id] || loaders.today;
  const promise = Promise.resolve().then(load).then(function () {
    state.workspaceLoaded[id] = true;
  }).finally(function () {
    delete state.workspaceLoading[id];
  });
  state.workspaceLoading[id] = promise;
  return promise;
}

async function activateWorkspace(workspaceId, options = {}) {
  const id = normalizeWorkspace(workspaceId);
  const changed = state.activeWorkspace !== id;
  state.activeWorkspace = id;
  applyWorkspaceVisibility();
  initPageMinimap();

  if (options.updateHistory !== false) {
    window.history.pushState({}, "", "#" + id);
  }
  await loadWorkspace(id);

  const target = options.sectionId ? document.getElementById(options.sectionId) : null;
  if (target) {
    target.scrollIntoView({ behavior: options.behavior || "smooth", block: "start" });
  } else if (changed && options.scrollToTop !== false) {
    getWorkspaceView(id)?.scrollIntoView({ behavior: options.behavior || "smooth", block: "start" });
  }
}


function initPageMinimap() {
  if (pageMinimapCleanup) pageMinimapCleanup();
  const root = document.getElementById("pageMinimap");
  const track = document.getElementById("pageMinimapTrack");
  const viewport = document.getElementById("pageMinimapViewport");
  const progressEl = document.getElementById("pageMinimapProgress");
  const fab = document.getElementById("pageMinimapFab");
  const fabProgress = document.getElementById("pageMinimapFabProgress");
  if (!root || !track) return;

  const workspace = getWorkspace(state.activeWorkspace);
  const sections = workspace.sections
    .map(function (section) {
      const el = document.getElementById(section.id);
      if (!el) return null;
      return { id: section.id, el: el, label: section.label };
    })
    .filter(Boolean);

  if (!sections.length) {
    root.hidden = true;
    return;
  }

  root.hidden = false;
  document.body.classList.add("has-page-minimap");
  track.innerHTML = "";
  const itemById = new Map();
  const events = new AbortController();

  sections.forEach(function (section) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "page-minimap-item";
    item.setAttribute("data-scroll-target", section.id);
    item.textContent = section.label;
    item.addEventListener("click", function () {
      setActiveScrollTarget(section.id);
      section.el.scrollIntoView({ behavior: "smooth", block: "start" });
      if (window.matchMedia("(max-width: 1179px)").matches) {
        root.classList.remove("is-open");
        if (fab) fab.setAttribute("aria-expanded", "false");
      }
    }, { signal: events.signal });
    track.appendChild(item);
    itemById.set(section.id, item);
  });

  if (fab) {
    fab.addEventListener("click", function (event) {
      event.stopPropagation();
      const open = !root.classList.contains("is-open");
      root.classList.toggle("is-open", open);
      fab.setAttribute("aria-expanded", open ? "true" : "false");
    }, { signal: events.signal });
    document.addEventListener("click", function (event) {
      if (!root.classList.contains("is-open")) return;
      if (root.contains(event.target)) return;
      root.classList.remove("is-open");
      fab.setAttribute("aria-expanded", "false");
    }, { signal: events.signal });
  }

  function setProgress() {
    const doc = document.documentElement;
    const max = Math.max(1, doc.scrollHeight - window.innerHeight);
    const ratio = Math.min(1, Math.max(0, window.scrollY / max));
    const label = Math.round(ratio * 100) + "%";
    if (progressEl) progressEl.textContent = label;
    if (fabProgress) fabProgress.textContent = label;
    if (viewport) {
      const trackHeight = track.clientHeight || 1;
      const thumbHeight = Math.max(28, (window.innerHeight / doc.scrollHeight) * trackHeight);
      const maxTop = Math.max(0, trackHeight - thumbHeight);
      viewport.style.height = thumbHeight + "px";
      viewport.style.top = (ratio * maxTop) + "px";
    }
  }

  let activeId = null;
  function paintActive(id) {
    if (!id || id === activeId) return;
    activeId = id;
    itemById.forEach(function (item, key) {
      item.classList.toggle("is-active", key === id);
    });
    const activeItem = itemById.get(id);
    if (activeItem && track.scrollHeight > track.clientHeight) {
      const top = activeItem.offsetTop - (track.clientHeight - activeItem.offsetHeight) / 2;
      track.scrollTop = Math.max(0, top);
    }
  }

  function setActiveScrollTarget(id) {
    paintActive(id);
  }

  const visibility = new Map();
  const observer = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      visibility.set(entry.target.id, {
        ratio: entry.intersectionRatio,
        top: entry.boundingClientRect.top
      });
    });
    let bestId = activeId;
    let bestScore = -Infinity;
    sections.forEach(function (section) {
      const hit = visibility.get(section.id);
      if (!hit) return;
      // Prefer sections near the upper third of the viewport.
      const proximity = 1 - Math.min(1, Math.abs(hit.top - 96) / 480);
      const score = hit.ratio * 2 + proximity;
      if (score > bestScore) {
        bestScore = score;
        bestId = section.id;
      }
    });
    if (bestId) paintActive(bestId);
  }, {
    root: null,
    rootMargin: "-12% 0px -55% 0px",
    threshold: [0, 0.1, 0.25, 0.5, 0.75, 1]
  });

  sections.forEach(function (section) { observer.observe(section.el); });

  let ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(function () {
      setProgress();
      ticking = false;
    });
  }
  window.addEventListener("scroll", onScroll, { passive: true, signal: events.signal });
  window.addEventListener("resize", setProgress, { signal: events.signal });
  setProgress();
  paintActive(sections[0].id);
  pageMinimapCleanup = function () {
    events.abort();
    observer.disconnect();
    root.classList.remove("is-open");
    if (fab) fab.setAttribute("aria-expanded", "false");
  };
}

function bindEvents() {
  if (els.installAppBtn) {
    els.installAppBtn.addEventListener("click", async function () {
      try {
        const result = await requestPwaInstall(deferredPwaInstallPrompt);
        deferredPwaInstallPrompt = null;
        syncPwaInstallButton();
        if (result.status === "accepted") setStatus("positive", "应用已安装");
        if (result.status === "dismissed") setStatus("neutral", "已取消安装，可稍后再试");
      } catch (error) {
        deferredPwaInstallPrompt = null;
        syncPwaInstallButton();
        setStatus("negative", "安装失败：" + (error?.message || "未知错误"));
      }
    });
  }

  [els.addStockBtn, els.addStockInlineBtn].filter(Boolean).forEach(function (button) {
    button.addEventListener("click", async function () {
      await activateWorkspace("portfolio");
      revealPanel(els.stockFormPanel, els.symbolInput);
    });
  });

  if (els.toggleCloudBtn) {
    els.toggleCloudBtn.addEventListener("click", async function () {
      await activateWorkspace("portfolio");
      togglePanel(els.cloudPanel, els.toggleCloudBtn);
    });
  }

  if (els.toggleToolsBtn) {
    els.toggleToolsBtn.addEventListener("click", async function () {
      await activateWorkspace("portfolio");
      togglePanel(els.toolsPanel, els.toggleToolsBtn);
    });
  }

  document.querySelectorAll("[data-workspace-tab]").forEach(function (button) {
    button.addEventListener("click", function () {
      void activateWorkspace(button.getAttribute("data-workspace-tab"));
    });
  });

  document.querySelectorAll("[data-history-range]").forEach(function (button) {
    button.addEventListener("click", function () {
      const range = Number(button.getAttribute("data-history-range"));
      if (![30, 90, 180].includes(range) || range === state.marketHistoryRange) return;
      state.marketHistoryRange = range;
      void refreshMarketHistory();
    });
  });

  if (els.upcomingEarningsModes) {
    els.upcomingEarningsModes.addEventListener("click", function (event) {
      const button = event.target.closest("[data-earnings-mode]");
      if (!button) return;
      const mode = normalizeEarningsViewMode(button.getAttribute("data-earnings-mode"));
      if (mode === state.upcomingEarnings.mode) return;
      state.upcomingEarnings.mode = mode;
      void refreshUpcomingEarnings();
    });
  }

  if (els.calendarPrevBtn) {
    els.calendarPrevBtn.addEventListener("click", function () { void changeCalendarMonth(-1); });
  }
  if (els.calendarNextBtn) {
    els.calendarNextBtn.addEventListener("click", function () { void changeCalendarMonth(1); });
  }
  if (els.calendarTodayBtn) {
    els.calendarTodayBtn.addEventListener("click", function () {
      state.marketCalendar.month = getNewYorkMonth();
      setCalendarSelectedDate("");
      void refreshMarketCalendar();
    });
  }
  if (els.calendarJumpForm) {
    els.calendarJumpForm.addEventListener("submit", function (event) {
      event.preventDefault();
      void jumpToCalendarDate(els.calendarDateInput?.value);
    });
  }
  if (els.calendarViewControls) {
    els.calendarViewControls.addEventListener("click", function (event) {
      const view = event.target.closest("[data-calendar-view]")?.getAttribute("data-calendar-view");
      if (view !== "month" && view !== "week" && view !== "list") return;
      state.marketCalendar.view = view;
      if (view === "week") void refreshCalendarWeek();
      renderMarketCalendar();
    });
  }
  if (els.calendarListFilters) {
    els.calendarListFilters.addEventListener("click", function (event) {
      const filter = event.target.closest("[data-calendar-filter]")?.getAttribute("data-calendar-filter");
      if (!["all", "events", "earnings", "high-impact", "high-confidence"].includes(filter)) return;
      state.marketCalendar.listFilter = filter;
      state.marketCalendar.eventTypeFilter = "";
      state.marketCalendar.symbolFilter = "";
      state.marketCalendar.view = "list";
      renderMarketCalendar();
    });
  }
  if (els.calendarEventTypeFilters) {
    els.calendarEventTypeFilters.addEventListener("click", function (event) {
      const type = event.target.closest("[data-calendar-event-type]")?.getAttribute("data-calendar-event-type");
      if (!type) return;
      state.marketCalendar.eventTypeFilter = state.marketCalendar.eventTypeFilter === type ? "" : type;
      state.marketCalendar.listFilter = "events";
      state.marketCalendar.view = "list";
      renderMarketCalendar();
    });
  }
  if (els.calendarSymbolFilters) {
    els.calendarSymbolFilters.addEventListener("click", function (event) {
      const symbol = event.target.closest("[data-calendar-symbol]")?.getAttribute("data-calendar-symbol");
      if (!symbol) return;
      state.marketCalendar.symbolFilter = state.marketCalendar.symbolFilter === symbol ? "" : symbol;
      state.marketCalendar.listFilter = "events";
      state.marketCalendar.view = "list";
      renderMarketCalendar();
    });
  }
  if (els.calendarGrid) {
    els.calendarGrid.addEventListener("click", function (event) {
      const button = event.target.closest("[data-calendar-date]");
      if (!button) return;
      const date = button.getAttribute("data-calendar-date");
      setCalendarSelectedDate(date);
      syncCalendarDateInput();
      renderMarketCalendar();
      void refreshMarketDayDetail(date);
      if (state.marketCalendar.view === "week" && date.slice(0, 7) !== state.marketCalendar.month) {
        state.marketCalendar.month = date.slice(0, 7);
        void refreshMarketCalendar();
      }
    });
  }

  if (els.refreshResearchReplayBtn) {
    els.refreshResearchReplayBtn.addEventListener("click", function () { void refreshResearchReplay(); });
  }
  if (els.refreshModelReviewBtn) {
    els.refreshModelReviewBtn.addEventListener("click", function () { void refreshModelReview(); });
  }
  if (els.refreshResearchHealthBtn) els.refreshResearchHealthBtn.addEventListener("click", function () { void refreshResearchHealth(); });
  if (els.refreshResearchQualityBtn) els.refreshResearchQualityBtn.addEventListener("click", function () { void refreshResearchQuality(); });
  if (els.refreshCurrentScenarioBtn) els.refreshCurrentScenarioBtn.addEventListener("click", function () { void refreshCurrentMarketScenario(); });
  if (els.beginnerReadingHome) {
    els.beginnerReadingHome.addEventListener("click", function (event) {
      handleBeginnerReadingAction(event, "home");
    });
  }
  if (els.calendarBeginnerReading) {
    els.calendarBeginnerReading.addEventListener("click", function (event) {
      handleBeginnerReadingAction(event, "day");
    });
  }
  if (els.refreshResearchTasksBtn) els.refreshResearchTasksBtn.addEventListener("click", function () { void refreshResearchTasks(); });
  if (els.refreshEventReviewBtn) els.refreshEventReviewBtn.addEventListener("click", function () { void refreshEventReview(); });
  // Glossary: clicking any term chip anywhere on the page opens a plain-language card.
  document.addEventListener("click", function (event) {
    const chip = event.target.closest ? event.target.closest(".glossary-term") : null;
    if (chip) {
      event.preventDefault();
      event.stopPropagation();
      openGlossaryPopover(chip);
      return;
    }
    if (els.glossaryPopover && !els.glossaryPopover.classList.contains("hidden") && !event.target.closest(".glossary-popover")) {
      closeGlossaryPopover();
    }
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") closeGlossaryPopover();
  });
  document.querySelectorAll("[data-event-review-filter]").forEach(function (button) {
    button.addEventListener("click", function () {
      state.eventReview.filter = button.getAttribute("data-event-review-filter") || "needs_attention";
      state.eventReview.page = 1;
      renderEventReview();
    });
  });
  if (els.eventReviewPagination) {
    els.eventReviewPagination.addEventListener("click", function (event) {
      const button = event.target.closest("[data-event-review-page]");
      const page = Number(button?.getAttribute("data-event-review-page"));
      if (!Number.isInteger(page) || page < 1) return;
      state.eventReview.page = page;
      renderEventReview();
    });
  }
  if (els.eventReviewBody) {
    els.eventReviewBody.addEventListener("click", function (event) {
      const button = event.target.closest("[data-copy-review-command]");
      if (!button) return;
      const eventKey = button.getAttribute("data-event-review-key") || "";
      if (!eventKey) return;
      void copyEventReviewCommand(eventKey, button);
    });
  }
  if (els.refreshDailyReportsBtn) els.refreshDailyReportsBtn.addEventListener("click", function () { void refreshDailyReports(); });
  if (els.loadMoreDailyReportsBtn) els.loadMoreDailyReportsBtn.addEventListener("click", function () { void refreshDailyReports({ append: true }); });
  if (els.refreshWeeklyReportsBtn) els.refreshWeeklyReportsBtn.addEventListener("click", function () { void refreshWeeklyReports(); });
  if (els.dailyReportsBody) {
    els.dailyReportsBody.addEventListener("click", function (event) {
      const date = event.target.closest("[data-open-calendar-date]")?.getAttribute("data-open-calendar-date");
      if (date) void openReportCalendarDate(date);
    });
  }
  if (els.weeklyReportsBody) {
    els.weeklyReportsBody.addEventListener("click", function (event) {
      const date = event.target.closest("[data-open-calendar-date]")?.getAttribute("data-open-calendar-date");
      if (date) void openReportCalendarDate(date);
    });
  }
  if (els.modelReviewBody) {
    els.modelReviewBody.addEventListener("click", function (event) {
      const button = event.target.closest("[data-model-review-version]");
      if (button) {
        state.modelReview.selectedEvaluationVersion = button.getAttribute("data-model-review-version") || "";
        state.modelReview.failureRegime = "all";
        renderModelReview();
        return;
      }
      const filter = event.target.closest("[data-failure-regime]");
      if (!filter) return;
      state.modelReview.failureRegime = filter.getAttribute("data-failure-regime") || "all";
      renderModelReview();
    });
  }
  if (els.researchReplayList) {
    els.researchReplayList.addEventListener("click", function (event) {
      const button = event.target.closest("[data-research-snapshot-id]");
      if (!button) return;
      const snapshot = state.researchReplay.snapshots.find(function (item) {
        return item.id === button.getAttribute("data-research-snapshot-id");
      });
      if (snapshot) void selectResearchSnapshot(snapshot);
    });
  }

  els.stockForm.addEventListener("submit", async function (event) {
    event.preventDefault();

    const symbol = String(els.symbolInput.value || "").trim().toUpperCase();
    if (!symbol) return;

    state.items = upsertItem(state.items, {
      symbol,
      displayName: els.nameInput.value,
      group: els.groupInput.value,
      note: els.noteInput.value,
      costBasis: els.costBasisInput.value,
      shares: els.sharesInput.value,
      holdingType: els.holdingTypeInput.value,
      createdAt: new Date().toISOString()
    });

    persist();
    renderGroupFilter();
    syncControls();
    els.stockForm.reset();
    els.stockForm.classList.add("hidden");
    await refreshQuotes();
  });

  els.refreshBtn.addEventListener("click", async function () {
    void vxnTrend?.refresh();
    await refreshQuotes();
  });

  els.saveCloudConfigBtn.addEventListener("click", async function () {
    const config = readCloudConfigInputs();
    const normalized = saveCloudConfig(config);
    syncCloudConfigInputs(normalized);
    await initCloud(normalized);
  });

  els.sendMagicLinkBtn.addEventListener("click", async function () {
    const cloud = state.cloud;
    if (!cloud.client) {
      setCloudStatus("请先保存有效的 Supabase 配置");
      return;
    }

    toggleCloudButtons(true);
    const result = await sendMagicLink(cloud.client, els.cloudEmailInput.value);
    toggleCloudButtons(false);
    if (result.error) {
      setCloudStatus("发送失败：" + result.error);
      return;
    }
    setCloudStatus("登录链接已发送，请在邮箱点击后返回本页");
  });

  els.loadCloudBtn.addEventListener("click", async function () {
    await pullFromCloud({ overrideLocal: true });
  });

  els.syncCloudBtn.addEventListener("click", async function () {
    await pushToCloud("manual");
  });

  els.logoutCloudBtn.addEventListener("click", async function () {
    const { client, user } = state.cloud;
    if (!client) return;
    const result = await signOutCloud(client);
    if (client !== state.cloud.client || (state.cloud.user && user?.id !== state.cloud.user.id)) return;
    if (result.error) {
      setCloudStatus("退出失败：" + result.error);
      return;
    }
    state.cloud.user = null;
    void vxnTrend?.setAccount(client, null);
    setCloudStatus("已退出云端账号");
    updateCloudButtons();
  });

  els.groupFilter.addEventListener("change", function () {
    state.preferences.selectedGroup = els.groupFilter.value;
    state.preferences.currentPage = 1;
    persist();
    render();
  });

  els.performanceFilter.addEventListener("change", function () {
    state.preferences.performanceFilter = els.performanceFilter.value;
    state.preferences.currentPage = 1;
    persist();
    render();
  });

  els.searchInput.addEventListener("input", function () {
    state.preferences.searchKeyword = els.searchInput.value.trim();
    state.preferences.currentPage = 1;
    persist();
    render();
  });

  els.sortSelect.addEventListener("change", function () {
    state.preferences.sortKey = els.sortSelect.value;
    persist();
    render();
  });

  els.sortDirection.addEventListener("change", function () {
    state.preferences.sortDirection = els.sortDirection.value;
    persist();
    render();
  });

  els.autoRefreshSelect.addEventListener("change", function () {
    state.preferences.autoRefreshSec = Number(els.autoRefreshSelect.value) || 0;
    persist();
    configureAutoRefresh();
    renderListHint(getVisibleItems().length);
  });

  els.pageSizeSelect.addEventListener("change", function () {
    state.preferences.pageSize = Number(els.pageSizeSelect.value) || 10;
    state.preferences.currentPage = 1;
    persist();
    render();
  });

  els.saveStrategyBtn.addEventListener("click", function () {
    const text = String(els.strategyRulesInput.value || "").trim();
    const parsed = parseStrategyRules(text);
    if (!parsed.length) {
      els.strategyHint.textContent = "规则无效，请使用例如 8:20,12:30,18:50";
      return;
    }

    state.preferences.strategyRulesText = parsed.map(function (rule) {
      return rule.drawdown + ":" + rule.sellPercent;
    }).join(",");
    persist();
    syncControls();
    render();
  });

  els.notifyToggleBtn.addEventListener("click", async function () {
    const enabling = !state.preferences.notifyOnTarget;
    if (enabling) {
      if (typeof Notification === "undefined") {
        els.notifyToggleBtn.textContent = "到价提醒：不支持";
        return;
      }
      if (Notification.permission !== "granted") {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") {
          els.notifyToggleBtn.textContent = "到价提醒：需授权";
          return;
        }
      }
    }
    state.preferences.notifyOnTarget = enabling;
    persist();
    syncControls();
    render();
  });

  els.dropAlertEnabled.addEventListener("change", function () {
    state.preferences.dropAlertEnabled = els.dropAlertEnabled.checked;
    if (els.dropAlertEnabled.checked) {
      primeAudio();
    } else {
      state.dropAlerted.clear();
    }
    persist();
    render();
  });

  els.dropThresholdInput.addEventListener("change", function () {
    const value = Number(els.dropThresholdInput.value);
    if (Number.isFinite(value) && value > 0) {
      state.preferences.dropAlertThreshold = Math.min(50, Math.max(0.1, Number(value.toFixed(2))));
    }
    state.dropAlerted.clear();
    persist();
    syncControls();
    render();
  });

  els.dropAlertVoice.addEventListener("change", function () {
    state.preferences.dropAlertVoice = els.dropAlertVoice.checked;
    primeAudio();
    persist();
  });

  els.dropAlertSound.addEventListener("change", function () {
    state.preferences.dropAlertSound = els.dropAlertSound.checked;
    primeAudio();
    persist();
  });

  els.dropAlertNotify.addEventListener("change", async function () {
    if (els.dropAlertNotify.checked && typeof Notification !== "undefined" && Notification.permission === "default") {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        els.dropAlertNotify.checked = false;
      }
    }
    state.preferences.dropAlertNotify = els.dropAlertNotify.checked;
    persist();
  });

  els.testBroadcastBtn.addEventListener("click", function () {
    primeAudio();
    broadcastDrops([{ symbol: "TEST", name: "示例股票", changePercent: -3.21 }], { test: true });
  });

  els.clearFiltersBtn.addEventListener("click", function () {
    state.preferences.selectedGroup = "all";
    state.preferences.performanceFilter = "all";
    state.preferences.searchKeyword = "";
    state.preferences.currentPage = 1;
    persist();
    syncControls();
    render();
  });

  els.prevPageBtn.addEventListener("click", function () {
    if (state.preferences.currentPage > 1) {
      state.preferences.currentPage -= 1;
      persist();
      render();
    }
  });

  els.nextPageBtn.addEventListener("click", function () {
    const totalPages = getTotalPages(getVisibleItems().length, state.preferences.pageSize);
    if (state.preferences.currentPage < totalPages) {
      state.preferences.currentPage += 1;
      persist();
      render();
    }
  });

  async function handleDeleteClick(event) {
    const button = event.target.closest("button[data-symbol]");
    if (!button) return;
    const symbol = String(button.getAttribute("data-symbol") || "").trim().toUpperCase();
    state.items = removeItem(state.items, symbol);
    if (state.usPeaks[symbol]) {
      delete state.usPeaks[symbol];
    }
    persist();
    renderGroupFilter();
    await refreshQuotes();
  }

  function handleTargetChange(event) {
    const input = event.target.closest("input.target-input[data-symbol]");
    if (!input) return;
    const symbol = String(input.getAttribute("data-symbol") || "").trim().toUpperCase();
    const raw = String(input.value || "").trim();
    const value = Number(raw);
    const targetPrice = raw !== "" && Number.isFinite(value) && value > 0 ? value : null;

    state.items = state.items.map(function (item) {
      return item.symbol === symbol ? { ...item, targetPrice } : item;
    });
    state.targetHits.delete(symbol);
    persist();
    render();
  }

  els.stockTableBody.addEventListener("click", handleDeleteClick);
  els.mobileList.addEventListener("click", handleDeleteClick);
  els.stockTableBody.addEventListener("change", handleTargetChange);
  els.mobileList.addEventListener("change", handleTargetChange);
  els.stockTableBody.addEventListener("click", function (event) {
    const button = event.target.closest("[data-analyze-symbol]");
    if (!button) return;
    void openAnalysis(button.getAttribute("data-analyze-symbol"));
  });
  els.mobileList.addEventListener("click", function (event) {
    const button = event.target.closest("[data-analyze-symbol]");
    if (!button) return;
    void openAnalysis(button.getAttribute("data-analyze-symbol"));
  });
  els.actionQueueBody.addEventListener("click", function (event) {
    const button = event.target.closest("[data-analyze-symbol]");
    if (!button) return;
    void openAnalysis(button.getAttribute("data-analyze-symbol"));
  });
  if (els.observationsBody) {
    els.observationsBody.addEventListener("click", function (event) {
      const draftButton = event.target.closest("[data-draft-decision]");
      if (draftButton) {
        draftDecisionFromObservation(draftButton);
        return;
      }
      const button = event.target.closest("[data-analyze-symbol]");
      if (!button) return;
      void openAnalysis(button.getAttribute("data-analyze-symbol"));
    });
  }
  if (els.decisionLogForm) {
    els.decisionLogForm.addEventListener("submit", handleDecisionLogSubmit);
  }
  if (els.decisionLogBody) {
    els.decisionLogBody.addEventListener("click", function (event) {
      const deleteButton = event.target.closest("[data-decision-delete]");
      if (deleteButton) {
        removeDecisionLog(deleteButton.getAttribute("data-decision-delete"));
        return;
      }
      const outcomeButton = event.target.closest("[data-decision-outcome]");
      if (outcomeButton) {
        recordDecisionOutcome(outcomeButton.getAttribute("data-decision-outcome"));
        return;
      }
      const analyzeButton = event.target.closest("[data-analyze-symbol]");
      if (!analyzeButton) return;
      void openAnalysis(analyzeButton.getAttribute("data-analyze-symbol"));
    });
  }
  els.detailOverlay.addEventListener("click", function (event) {
    if (event.target.closest("[data-close-detail]")) {
      closeAnalysis();
    }
  });
}

function isPwaStandalone() {
  return window.matchMedia?.("(display-mode: standalone)")?.matches === true || window.navigator.standalone === true;
}

function syncPwaInstallButton() {
  const button = els.installAppBtn;
  if (!button) return;
  const presentation = getPwaInstallPresentation({
    isStandalone: isPwaStandalone(),
    promptAvailable: Boolean(deferredPwaInstallPrompt),
    serviceWorkerSupported: "serviceWorker" in navigator
  });
  button.hidden = !presentation.visible;
  button.disabled = !presentation.enabled;
  button.textContent = presentation.label;
  button.title = presentation.title;
}

function setupPwa() {
  syncPwaInstallButton();
  if ("serviceWorker" in navigator) {
    void navigator.serviceWorker.register("./sw.js", { type: "module" }).catch(function () {
      // PWA support is progressive: an unavailable worker must not block market data.
    });
  }
  window.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    deferredPwaInstallPrompt = event;
    syncPwaInstallButton();
  });
  window.addEventListener("appinstalled", function () {
    deferredPwaInstallPrompt = null;
    syncPwaInstallButton();
    setStatus("positive", "应用已安装");
  });
  window.matchMedia?.("(display-mode: standalone)")?.addEventListener?.("change", syncPwaInstallButton);
}

function revealPanel(panel, focusTarget) {
  if (!panel) return;
  panel.classList.remove("hidden");
  panel.scrollIntoView({ behavior: "smooth", block: "center" });
  if (focusTarget) {
    window.setTimeout(function () {
      focusTarget.focus();
    }, 250);
  }
}

function togglePanel(panel, button) {
  if (!panel) return;
  const willOpen = panel.classList.contains("hidden");
  panel.classList.toggle("hidden", !willOpen);
  if (button) {
    button.setAttribute("aria-expanded", String(willOpen));
  }
  if (willOpen) {
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function syncControls() {
  els.groupFilter.value = state.preferences.selectedGroup;
  els.performanceFilter.value = state.preferences.performanceFilter;
  els.searchInput.value = state.preferences.searchKeyword;
  els.sortSelect.value = state.preferences.sortKey;
  els.sortDirection.value = state.preferences.sortDirection;
  els.autoRefreshSelect.value = String(state.preferences.autoRefreshSec);
  els.pageSizeSelect.value = String(state.preferences.pageSize);
  els.strategyRulesInput.value = state.preferences.strategyRulesText;
  els.notifyToggleBtn.textContent = "到价提醒：" + (state.preferences.notifyOnTarget ? "开" : "关");
  els.dropAlertEnabled.checked = !!state.preferences.dropAlertEnabled;
  els.dropThresholdInput.value = String(state.preferences.dropAlertThreshold);
  els.dropAlertVoice.checked = !!state.preferences.dropAlertVoice;
  els.dropAlertSound.checked = !!state.preferences.dropAlertSound;
  els.dropAlertNotify.checked = !!state.preferences.dropAlertNotify;
}

function syncCloudConfigInputs(config) {
  els.supabaseUrlInput.value = String(config?.url || "");
  els.supabaseAnonKeyInput.value = String(config?.anonKey || "");
}

function readCloudConfigInputs() {
  return {
    url: String(els.supabaseUrlInput.value || "").trim(),
    anonKey: String(els.supabaseAnonKeyInput.value || "").trim()
  };
}

function setCloudStatus(text) {
  els.cloudStatus.textContent = text;
}

function toggleCloudButtons(disabled) {
  els.saveCloudConfigBtn.disabled = disabled;
  els.sendMagicLinkBtn.disabled = disabled;
  els.loadCloudBtn.disabled = disabled;
  els.syncCloudBtn.disabled = disabled;
  els.logoutCloudBtn.disabled = disabled;
}

function updateCloudButtons() {
  const hasClient = !!state.cloud.client;
  const hasUser = !!state.cloud.user;
  els.sendMagicLinkBtn.disabled = !hasClient;
  els.loadCloudBtn.disabled = !(hasClient && hasUser);
  els.syncCloudBtn.disabled = !(hasClient && hasUser) || state.cloud.syncing;
  els.logoutCloudBtn.disabled = !(hasClient && hasUser);
}

async function initCloud(config) {
  const request = ++cloudInitRequest;
  if (state.cloud.unsubscribeAuth) {
    state.cloud.unsubscribeAuth();
    state.cloud.unsubscribeAuth = null;
  }
  void vxnTrend?.setAccount(null, null);

  const result = await createCloudClient(config);
  if (request !== cloudInitRequest) return;
  if (result.error || !result.client) {
    state.cloud.client = null;
    state.cloud.user = null;
    setCloudStatus(result.error || "未连接云端");
    updateCloudButtons();
    return;
  }

  state.cloud.client = result.client;
  state.cloud.user = null;
  let authEvents = 0;
  state.cloud.unsubscribeAuth = onCloudAuthChange(result.client, async function (user) {
    if (request !== cloudInitRequest) return;
    ++authEvents;
    state.cloud.user = user;
    void vxnTrend?.setAccount(result.client, user?.id ?? null);
    if (user) {
      setCloudStatus("已登录：" + (user.email || user.id));
      await pullFromCloud({ overrideLocal: false });
    } else {
      setCloudStatus("已连接 Supabase，未登录");
    }
    updateCloudButtons();
  });

  const eventsBeforeCheck = authEvents;
  const userResult = await getCloudUser(result.client);
  if (request !== cloudInitRequest || authEvents !== eventsBeforeCheck) return;
  if (userResult.error) {
    setCloudStatus("云端已连接，登录状态检查失败");
  } else {
    state.cloud.user = userResult.user;
    void vxnTrend?.setAccount(result.client, userResult.user?.id ?? null);
    if (userResult.user) {
      setCloudStatus("已登录：" + (userResult.user.email || userResult.user.id));
      await pullFromCloud({ overrideLocal: false });
    } else {
      setCloudStatus("已连接 Supabase，未登录");
    }
  }

  updateCloudButtons();
}

async function pullFromCloud(options) {
  const cloud = state.cloud;
  if (!cloud.client || !cloud.user) {
    setCloudStatus("请先登录云端账号");
    return;
  }

  toggleCloudButtons(true);
  const remote = await loadRemoteState(cloud.client, cloud.user.id);
  if (remote.error) {
    toggleCloudButtons(false);
    setCloudStatus("拉取失败：" + remote.error);
    updateCloudButtons();
    return;
  }

  if (!remote.data) {
    const pushed = await pushToCloud("bootstrap");
    toggleCloudButtons(false);
    if (!pushed) return;
    setCloudStatus("云端为空，已自动迁移本地数据");
    updateCloudButtons();
    void refreshMarketHistory();
    return;
  }

  if (options?.overrideLocal !== false) {
    const needsWriteBack = applyRemoteState(remote.data);
    if (needsWriteBack) {
      const pushed = await pushToCloud("reconcile");
      setCloudStatus(pushed
        ? "已从云端拉取并覆盖本地，并把本地删除写回云端"
        : "已从云端拉取并覆盖本地；云端写回失败，将在下次同步重试");
    } else {
      setCloudStatus("已从云端拉取并覆盖本地");
    }
  } else {
    const localFingerprint = JSON.stringify({
      items: state.items,
      preferences: state.preferences,
      usPeaks: state.usPeaks,
      marketEvents: state.marketEvents,
      observations: state.observations,
      decisionLogs: state.decisionLogs
    });
    const remoteFingerprint = JSON.stringify({
      items: Array.isArray(remote.data.items) ? remote.data.items : [],
      preferences: remote.data.preferences && typeof remote.data.preferences === "object" ? remote.data.preferences : {},
      usPeaks: remote.data.us_peaks && typeof remote.data.us_peaks === "object" ? remote.data.us_peaks : {},
      marketEvents: Array.isArray(remote.data.market_events) ? remote.data.market_events : [],
      observations: Array.isArray(remote.data.observations) ? remote.data.observations : [],
      decisionLogs: Array.isArray(remote.data.decision_logs) ? remote.data.decision_logs : []
    });

    if (localFingerprint !== remoteFingerprint) {
      const needsWriteBack = applyRemoteState(remote.data);
      if (needsWriteBack) {
        const pushed = await pushToCloud("reconcile");
        setCloudStatus(pushed
          ? "已合并本地与云端决策记录，并写回云端"
          : "已合并到本地；云端写回失败，将在下次同步重试");
      } else {
        setCloudStatus("检测到云端有更新，已同步到本地");
      }
    } else {
      setCloudStatus("云端与本地已一致");
    }
  }

  toggleCloudButtons(false);
  updateCloudButtons();
  void refreshMarketHistory();
}

function applyRemoteState(remoteData) {
  state.items = Array.isArray(remoteData.items) ? remoteData.items : [];
  state.preferences = {
    ...state.preferences,
    ...(remoteData.preferences && typeof remoteData.preferences === "object" ? remoteData.preferences : {})
  };
  state.usPeaks = remoteData.us_peaks && typeof remoteData.us_peaks === "object" ? remoteData.us_peaks : {};
  state.marketEvents = Array.isArray(remoteData.market_events) ? remoteData.market_events : [];
  state.observations = mergePersonalObservations(state.observations, remoteData.observations);
  const remoteDecisionLogs = Array.isArray(remoteData.decision_logs) ? remoteData.decision_logs : [];
  state.decisionLogs = mergeDecisionLogs(state.decisionLogs, remoteDecisionLogs);
  const needsWriteBack = needsDecisionLogWriteBack(remoteDecisionLogs, state.decisionLogs);
  persist({ skipCloudSync: true });
  renderGroupFilter();
  syncControls();
  render();
  return needsWriteBack;
}

async function pushToCloud(reason) {
  const cloud = state.cloud;
  if (!cloud.client || !cloud.user) {
    if (reason === "manual") setCloudStatus("请先登录云端账号");
    return false;
  }
  if (cloud.syncing) return false;

  cloud.syncing = true;
  updateCloudButtons();
  const result = await saveRemoteState(cloud.client, cloud.user.id, {
    items: state.items,
    preferences: state.preferences,
    usPeaks: state.usPeaks,
    marketEvents: state.marketEvents,
    observations: state.observations,
    decisionLogs: state.decisionLogs
  });
  cloud.syncing = false;
  updateCloudButtons();

  if (result.error) {
    if (reason === "manual") setCloudStatus("同步失败：" + result.error);
    return false;
  }

  if (reason === "manual") setCloudStatus("已同步到云端");
  return true;
}

function renderGroupFilter() {
  const groups = collectGroups(state.items);
  const options = ['<option value="all">全部分组</option>'].concat(groups.map(function (group) {
    return '<option value="' + escapeHtml(group) + '">' + escapeHtml(group) + '</option>';
  }));
  els.groupFilter.innerHTML = options.join("");

  if (state.preferences.selectedGroup !== "all" && !groups.includes(state.preferences.selectedGroup)) {
    state.preferences.selectedGroup = "all";
    persist();
  }
  syncControls();
}

function configureAutoRefresh() {
  if (state.autoRefreshTimer) {
    clearInterval(state.autoRefreshTimer);
    state.autoRefreshTimer = null;
  }

  const intervalSec = Number(state.preferences.autoRefreshSec) || 0;
  if (!intervalSec) return;

  state.autoRefreshTimer = window.setInterval(async function () {
    if (state.loading) return;
    await refreshQuotes({ trigger: "auto" });
  }, intervalSec * 1000);
}

async function refreshQuotes(options) {
  const merged = options && options.trigger ? options : { trigger: "manual" };
  return refreshQuotesInternal(merged);
}

async function refreshQuotesInternal(options) {
  if (state.loading) return;
  state.loading = true;
  let refreshed = false;
  els.refreshBtn.disabled = true;
  setStatus("neutral", options.trigger === "auto" ? "自动刷新中..." : "正在刷新...");
  try {
    const quoteSymbols = Array.from(new Set(NASDAQ_FOCUS_SYMBOLS.concat(state.items.map(function (item) {
      return item.symbol;
    }))));
    state.quotes = await fetchQuotes(quoteSymbols);
    syncPeaksWithQuotes();
    capturePersonalObservations();
    persist();
    refreshed = true;
    state.lastSuccessAt = new Date();
    updateLastUpdated(state.lastSuccessAt);
    const missing = missingQuoteSymbols(quoteSymbols, state.quotes);
    setStatus(missing.length ? "neutral" : "positive", missing.length
      ? "部分行情缺失：" + missing.join("、")
      : options.trigger === "auto" ? "自动刷新成功" : "刷新成功");
  } catch (error) {
    console.error(error);
    setStatus("negative", error && error.message ? error.message : "刷新行情失败，请稍后重试。");
  } finally {
    state.loading = false;
    els.refreshBtn.disabled = false;
    render();
    if (refreshed) {
      void refreshDailyMarketEvents({ force: options.trigger !== "auto" });
    }
  }
}

async function refreshDailyMarketEvents(options) {
  if (state.marketEventsLoading) return;

  const now = Date.now();
  if (!options?.force && now - state.marketEventsFetchedAt < 10 * 60 * 1000) return;

  state.marketEventsLoading = true;
  state.marketEventsError = "";
  renderMarketEvents();

  try {
    const benchmarkChange = state.quotes[NASDAQ_BENCHMARK_SYMBOL]?.changePercent;
    const response = await fetch(buildDailyMarketEventsUrl([], benchmarkChange));
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "当日行情线索抓取失败");

    const incoming = Array.isArray(payload?.events) ? payload.events : [];
    state.marketEvents = applyLiveMarketFallbacks(mergeMarketEvents(state.marketEvents, incoming));
    state.marketEventsFetchedAt = Date.now();
    persist();
    void syncMarketEventsToHistory(incoming);
  } catch (error) {
    state.marketEventsError = error?.message || "当日行情线索抓取失败";
  } finally {
    state.marketEventsLoading = false;
    renderMarketEvents();
  }
}

async function syncMarketEventsToHistory(events) {
  const cloud = state.cloud;
  if (!cloud.client || !cloud.user || !Array.isArray(events) || !events.length) return;
  const result = await saveMarketEventHistory(cloud.client, cloud.user.id, events);
  if (result.error) return;
}

async function refreshUpcomingEarnings() {
  if (!els.upcomingEarningsBody || !els.upcomingEarningsHint) return;
  const earnings = state.upcomingEarnings;
  const requestId = ++earnings.requestId;
  const range = getEarningsViewRange(getNewYorkDate(), earnings.mode);
  if (!range) return;
  earnings.startDate = range.startDate;
  earnings.endDate = range.endDate;
  earnings.loading = true;
  earnings.error = "";
  renderUpcomingEarnings();
  try {
    const query = new URLSearchParams({ start: earnings.startDate, end: earnings.endDate, limit: "16" });
    if (normalizeEarningsViewMode(earnings.mode) === "reported") query.set("status", "reported");
    const response = await fetch("./api/nasdaq/earnings?" + query.toString());
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取官方财报日历失败");
    if (requestId !== earnings.requestId) return;
    earnings.events = Array.isArray(payload?.events) ? payload.events : [];
    earnings.loading = false;
    renderUpcomingEarnings();
  } catch (error) {
    if (requestId !== earnings.requestId) return;
    earnings.loading = false;
    earnings.error = error?.message || "读取官方财报日历失败";
    renderUpcomingEarnings();
  }
}

function renderUpcomingEarnings() {
  if (!els.upcomingEarningsBody || !els.upcomingEarningsHint) return;
  const earnings = state.upcomingEarnings;
  const mode = normalizeEarningsViewMode(earnings.mode);
  const copy = getEarningsViewCopy(mode);
  if (els.upcomingEarningsModes) {
    els.upcomingEarningsModes.querySelectorAll("[data-earnings-mode]").forEach(function (button) {
      const active = normalizeEarningsViewMode(button.getAttribute("data-earnings-mode")) === mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }
  if (earnings.loading && !earnings.events.length) {
    els.upcomingEarningsHint.textContent = copy.loadingHint;
    els.upcomingEarningsBody.innerHTML = '<article class="upcoming-earnings-empty"><strong>正在加载' + escapeHtml(copy.label) + '财报</strong><p>只显示已核对来源，不从新闻标题推测日期。</p></article>';
    return;
  }
  if (earnings.error) {
    els.upcomingEarningsHint.textContent = "暂时无法读取近期财报，已归档数据不会被客户端猜测补齐。";
    els.upcomingEarningsBody.innerHTML = '<article class="upcoming-earnings-empty is-error"><strong>财报日历暂不可用</strong><p>' + escapeHtml(earnings.error) + "</p></article>";
    return;
  }

  const visible = selectEarningsForView(earnings.events, mode, 8);
  els.upcomingEarningsHint.textContent = copy.label + " · " + visible.length + " " + copy.hintSuffix;
  if (!visible.length) {
    els.upcomingEarningsBody.innerHTML = '<article class="upcoming-earnings-empty"><strong>' + escapeHtml(copy.emptyTitle) + '</strong><p>' + escapeHtml(copy.emptyBody) + "</p></article>";
    return;
  }

  const sessionLabels = { before_market: "盘前", after_market: "盘后", during_market: "盘中", unknown: "时段未知" };
  const statusLabels = { scheduled: "预定", reported: "已公布", cancelled: "已取消" };
  els.upcomingEarningsBody.innerHTML = visible.map(function (event) {
    const source = event?.source || {};
    const symbol = String(event?.symbol || "--");
    const timing = getEarningsTimingPresentation(event);
    const scheduled = timing.kind === "published_at"
      ? "官方发布 " + formatDualMarketTime(timing.value)
      : timing.kind === "scheduled_at"
        ? formatDualMarketTime(timing.value)
        : (sessionLabels[timing.value] || "时段未知");
    const fiscalPeriod = event?.fiscalPeriod ? " · " + String(event.fiscalPeriod) : "";
    const sourceLink = source.canonicalUrl
      ? '<a href="' + escapeHtml(source.canonicalUrl) + '" target="_blank" rel="noreferrer">查看官方来源</a>'
      : '<span>来源链接待补充</span>';
    return [
      '<article class="upcoming-earnings-card">',
      '<div class="upcoming-earnings-date"><time datetime="' + escapeHtml(String(event?.marketDate || "")) + '">' + escapeHtml(formatMarketDate(event?.marketDate || earnings.startDate)) + '</time><span>' + escapeHtml(statusLabels[event?.status] || "未知") + "</span></div>",
      '<div class="upcoming-earnings-main"><strong>' + escapeHtml(symbol) + '</strong><p>' + escapeHtml(String(event?.displayName || "公司财报事项")) + escapeHtml(fiscalPeriod) + '</p></div>',
      '<div class="upcoming-earnings-meta"><span>' + escapeHtml(scheduled) + '</span><span>' + escapeHtml(source.provider || "官方来源") + '</span>' + sourceLink + '</div>',
      "</article>"
    ].join("");
  }).join("");
}

async function refreshMarketHistory(options) {
  if (!els.marketHistoryBody || !els.marketHistoryHint) return;
  if (state.marketHistoryLoading) return;

  state.marketHistoryLoading = true;
  if (!options?.silent) renderMarketHistory();
  try {
    const response = await fetch("./api/nasdaq/history?days=" + encodeURIComponent(state.marketHistoryRange));
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取 Nasdaq 公共历史失败");
    state.marketHistory = Array.isArray(payload?.history) ? payload.history : [];
    state.marketHistoryError = "";
  } catch (error) {
    state.marketHistoryError = error?.message || "读取 Nasdaq 公共历史失败";
  } finally {
    state.marketHistoryLoading = false;
    renderMarketHistory();
  }
}

async function refreshCurrentMarketScenario() {
  const scenario = state.currentScenario;
  if (!els.currentScenarioBody || scenario.loading) return;
  scenario.loading = true;
  scenario.error = "";
  renderCurrentMarketScenario();
  try {
    const response = await fetch("./api/nasdaq/current-scenario");
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取历史情景失败");
    scenario.value = payload?.scenario || null;
  } catch (error) {
    scenario.error = error?.message || "读取历史情景失败";
  } finally {
    scenario.loading = false;
    renderCurrentMarketScenario();
  }
}

function shiftCalendarMonth(month, offset) {
  const date = new Date(month + "-01T12:00:00.000Z");
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

function shiftCalendarDate(date, offset) {
  const value = new Date(date + "T12:00:00.000Z");
  value.setUTCDate(value.getUTCDate() + offset);
  return value.toISOString().slice(0, 10);
}

function calendarWeekBounds(date) {
  const anchor = normalizeCalendarJumpDate(date);
  if (!anchor) return null;
  const weekday = new Date(anchor + "T12:00:00.000Z").getUTCDay();
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday;
  const start = shiftCalendarDate(anchor, mondayOffset);
  return { start, end: shiftCalendarDate(start, 6) };
}

function calendarWeekLabel(bounds) {
  if (!bounds) return "周视图";
  const format = new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", timeZone: "UTC" });
  return format.format(new Date(bounds.start + "T12:00:00.000Z")) + " - " + format.format(new Date(bounds.end + "T12:00:00.000Z"));
}

function normalizeCalendarJumpDate(value) {
  const date = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const parsed = new Date(date + "T12:00:00.000Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

function syncCalendarDateInput() {
  if (!els.calendarDateInput || !state.marketCalendar.selectedDate) return;
  els.calendarDateInput.value = state.marketCalendar.selectedDate;
}

async function jumpToCalendarDate(value) {
  const date = normalizeCalendarJumpDate(value);
  if (!date) {
    if (els.calendarDateInput) {
      els.calendarDateInput.setCustomValidity("请输入有效的 YYYY-MM-DD 日期");
      els.calendarDateInput.reportValidity();
      els.calendarDateInput.setCustomValidity("");
    }
    return;
  }
  state.marketCalendar.month = date.slice(0, 7);
  setCalendarSelectedDate(date);
  syncCalendarDateInput();
  await refreshMarketCalendar();
}

async function changeCalendarMonth(offset) {
  state.marketCalendar.month = shiftCalendarMonth(state.marketCalendar.month, offset);
  setCalendarSelectedDate("");
  await refreshMarketCalendar();
}

async function openReportCalendarDate(value) {
  const date = normalizeCalendarJumpDate(value);
  if (!date) return;
  await jumpToCalendarDate(date);
  document.getElementById("marketCalendar")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

async function refreshMarketCalendar() {
  if (!els.calendarGrid || !els.calendarDetail) return;
  const calendar = state.marketCalendar;
  const requestId = ++calendar.requestId;
  calendar.loading = true;
  calendar.error = "";
  if (calendar.view === "week") {
    calendar.weekRequestId += 1;
    calendar.weekDays = [];
    calendar.weekError = "";
  }
  renderMarketCalendar();
  try {
    const response = await fetch("./api/nasdaq/calendar?month=" + encodeURIComponent(calendar.month));
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取市场日历失败");
    if (requestId !== calendar.requestId) return;
    calendar.today = payload.today || "";
    calendar.days = Array.isArray(payload.days) ? payload.days : [];
    calendar.monthCache[calendar.month] = payload;
    const currentSelection = calendar.days.find(function (day) { return day.date === calendar.selectedDate; });
    if (!currentSelection) {
      const candidates = calendar.days.filter(function (day) {
        return day.status === "trading" && (!calendar.today || day.date <= calendar.today);
      });
      setCalendarSelectedDate(candidates.at(-1)?.date || calendar.days[0]?.date || "");
    }
    syncCalendarDateInput();
    calendar.loading = false;
    calendar.detail = null;
    calendar.detailError = "";
    calendar.similarity = null;
    calendar.similarityError = "";
    renderMarketCalendar();
    if (calendar.view === "week") void refreshCalendarWeek();
    if (calendar.selectedDate) await refreshMarketDayDetail(calendar.selectedDate);
  } catch (error) {
    if (requestId !== calendar.requestId) return;
    calendar.loading = false;
    calendar.error = error?.message || "读取市场日历失败";
    renderMarketCalendar();
  }
}

async function refreshCalendarWeek() {
  if (!els.calendarGrid || !els.calendarDetail) return;
  const calendar = state.marketCalendar;
  const anchor = calendar.selectedDate || calendar.today || calendar.days[0]?.date;
  const bounds = calendarWeekBounds(anchor);
  if (!bounds) return;
  const requestId = ++calendar.weekRequestId;
  const months = Array.from(new Set([bounds.start.slice(0, 7), bounds.end.slice(0, 7)]));
  calendar.weekLoading = true;
  calendar.weekError = "";
  calendar.weekDays = [];
  renderMarketCalendar();
  try {
    const payloads = await Promise.all(months.map(async function (month) {
      if (calendar.monthCache[month]) return calendar.monthCache[month];
      const response = await fetch("./api/nasdaq/calendar?month=" + encodeURIComponent(month));
      const payload = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(payload?.error || "读取周视图日历失败");
      calendar.monthCache[month] = payload;
      return payload;
    }));
    if (requestId !== calendar.weekRequestId) return;
    calendar.weekDays = payloads.flatMap(function (payload) {
      return Array.isArray(payload?.days) ? payload.days : [];
    }).filter(function (day) {
      return day.date >= bounds.start && day.date <= bounds.end;
    }).sort(function (left, right) { return left.date.localeCompare(right.date); });
    calendar.weekLoading = false;
    renderMarketCalendar();
  } catch (error) {
    if (requestId !== calendar.weekRequestId) return;
    calendar.weekLoading = false;
    calendar.weekError = error?.message || "读取周视图日历失败";
    renderMarketCalendar();
  }
}

async function refreshMarketDayDetail(date) {
  const calendar = state.marketCalendar;
  const requestId = ++calendar.detailRequestId;
  calendar.detailLoading = true;
  calendar.detailError = "";
  renderMarketDayDetail();
  try {
    const response = await fetch("./api/nasdaq/calendar?date=" + encodeURIComponent(date));
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取单日详情失败");
    if (requestId !== calendar.detailRequestId || date !== calendar.selectedDate) return;
    calendar.detail = payload;
    calendar.detailLoading = false;
    calendar.similarityRequestId += 1;
    calendar.similarity = null;
    calendar.similarityError = "";
    calendar.similarityLoading = false;
    renderMarketDayDetail();
    if (canLoadSimilarDays(payload?.day)) void refreshSimilarDays(date);
  } catch (error) {
    if (requestId !== calendar.detailRequestId || date !== calendar.selectedDate) return;
    calendar.detailLoading = false;
    calendar.detailError = error?.message || "读取单日详情失败";
    renderMarketDayDetail();
  }
}

async function refreshResearchReplay() {
  if (!els.researchReplayList || !els.researchReplayDetail) return;
  const replay = state.researchReplay;
  const requestId = ++replay.requestId;
  replay.loading = true;
  replay.error = "";
  renderResearchReplay();
  try {
    const response = await fetch("./api/nasdaq/research-packet-snapshots?limit=12");
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取研究回放快照失败");
    if (requestId !== replay.requestId) return;
    replay.snapshots = Array.isArray(payload?.snapshots) ? payload.snapshots : [];
    replay.loading = false;
    const current = replay.snapshots.find(function (item) { return item.id === replay.selectedId; });
    renderResearchReplay();
    if (current) return;
    if (replay.snapshots[0]) await selectResearchSnapshot(replay.snapshots[0]);
    else {
      replay.detail = null;
      replay.flow = null;
      renderResearchReplay();
    }
  } catch (error) {
    if (requestId !== replay.requestId) return;
    replay.loading = false;
    replay.error = error?.message || "读取研究回放快照失败";
    renderResearchReplay();
  }
}

async function selectResearchSnapshot(snapshot) {
  const replay = state.researchReplay;
  replay.selectedId = snapshot.id || "";
  replay.selectedFingerprint = snapshot.packet_fingerprint || "";
  replay.detail = null;
  replay.detailError = "";
  replay.flow = null;
  replay.narratives = [];
  replay.narrativeError = "";
  const requestId = ++replay.detailRequestId;
  replay.detailLoading = true;
  replay.narrativesLoading = false;
  renderResearchReplay();
  try {
    const response = await fetch("./api/nasdaq/research-flow?snapshotId=" + encodeURIComponent(replay.selectedId));
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取完整研究流程失败");
    if (requestId !== replay.detailRequestId) return;
    replay.flow = payload?.flow || null;
    replay.detail = replay.flow?.snapshot || null;
    if (!replay.detail) throw new Error("找不到所选快照的完整输入");
    replay.narratives = Array.isArray(replay.flow?.stages?.modelNarrative?.narratives)
      ? replay.flow.stages.modelNarrative.narratives
      : [];
    replay.narrativeError = "";
    replay.detailLoading = false;
    replay.narrativesLoading = false;
    renderResearchReplay();
  } catch (error) {
    if (requestId !== replay.detailRequestId) return;
    replay.detailLoading = false;
    replay.narrativesLoading = false;
    replay.detailError = error?.message || "读取完整研究输入失败";
    renderResearchReplay();
  }
}

function renderResearchReplay() {
  if (!els.researchReplayList || !els.researchReplayDetail || !els.researchReplayHint) return;
  const replay = state.researchReplay;
  const snapshots = replay.snapshots;
  if (replay.loading && !snapshots.length) {
    els.researchReplayHint.textContent = "正在读取已归档的研究输入摘要…";
    els.researchReplayList.innerHTML = '<div class="replay-empty"><strong>正在加载快照</strong><span>完整输入只会在选择后按需读取。</span></div>';
    renderResearchReplayDetail();
    return;
  }
  if (replay.error && !snapshots.length) {
    els.researchReplayHint.textContent = "研究回放暂时不可用，其他看板功能不受影响。";
    els.researchReplayList.innerHTML = '<div class="replay-empty is-error"><strong>读取失败</strong><span>' + escapeHtml(replay.error) + "</span></div>";
    renderResearchReplayDetail();
    return;
  }
  if (!snapshots.length) {
    els.researchReplayHint.textContent = "还没有研究输入快照。下一次收盘归档成功后会自动保存；也可用本地命令手动补建。";
    els.researchReplayList.innerHTML = '<div class="replay-empty"><strong>暂无可回放输入</strong><span>系统不会把缺少 QQQ 市场状态的半成品输入保存为快照。</span></div>';
    renderResearchReplayDetail();
    return;
  }
  const selected = snapshots.find(function (item) { return item.id === replay.selectedId; }) || snapshots[0];
  els.researchReplayHint.textContent = "已归档 " + snapshots.length + " 个研究输入版本。选择版本后读取完整事实包；摘要中的来源统计不包含 URL 或密钥。";
  els.researchReplayList.innerHTML = [
    '<div class="replay-list-head"><span>INPUT SNAPSHOTS</span><strong>' + snapshots.length + " 个</strong></div>",
    '<div class="replay-snapshot-list">',
    snapshots.map(function (snapshot) { return renderResearchSnapshotItem(snapshot, snapshot.id === selected.id); }).join(""),
    "</div>"
  ].join("");
  renderResearchReplayDetail();
}

function renderResearchSnapshotItem(snapshot, selected) {
  const summary = snapshot.source_summary || {};
  const fingerprint = String(snapshot.packet_fingerprint || "");
  return [
    '<button type="button" class="replay-snapshot' + (selected ? " is-selected" : "") + '" data-research-snapshot-id="' + escapeHtml(snapshot.id || "") + '">',
    '<span class="replay-snapshot-date">' + escapeHtml(formatMarketDate(snapshot.market_date)) + "</span>",
    '<span class="replay-snapshot-meta"><b>' + Number(summary.eventCount || 0) + " 事件</b><b>" + Number(summary.similarDayCandidateCount || 0) + " 相似样本</b></span>",
    '<span class="replay-snapshot-fingerprint">' + escapeHtml(fingerprint ? fingerprint.slice(0, 12) + "…" : "--") + "</span>",
    '<span class="replay-snapshot-time">归档 ' + escapeHtml(formatDualMarketTime(snapshot.captured_at)) + "</span>",
    "</button>"
  ].join("");
}

function renderResearchReplayDetail() {
  if (!els.researchReplayDetail) return;
  const replay = state.researchReplay;
  if (replay.detailLoading) {
    els.researchReplayDetail.innerHTML = '<div class="replay-detail-empty"><span>FULL INPUT</span><strong>正在加载完整研究包</strong><p>只读取所选日期的已归档事实输入，不会请求模型。</p></div>';
    return;
  }
  if (replay.detailError) {
    els.researchReplayDetail.innerHTML = '<div class="replay-detail-empty is-error"><span>FULL INPUT</span><strong>读取失败</strong><p>' + escapeHtml(replay.detailError) + "</p></div>";
    return;
  }
  const snapshot = replay.detail;
  const packet = snapshot?.packet;
  if (!packet) {
    els.researchReplayDetail.innerHTML = '<div class="replay-detail-empty"><span>FULL INPUT</span><strong>选择一个快照</strong><p>左侧仅显示摘要；点击后才会读取该版本的完整输入。</p></div>';
    return;
  }
  const events = Array.isArray(packet.events) ? packet.events : [];
  const matches = Array.isArray(packet.historicalSimilarity?.matches) ? packet.historicalSimilarity.matches : [];
  const qqq = packet.marketState;
  const summary = snapshot.source_summary || {};
  els.researchReplayDetail.innerHTML = [
    '<div class="replay-detail-head">',
    '<div><span>REPLAYED INPUT · NEW YORK</span><h3>' + escapeHtml(formatMarketDate(packet.asOf?.marketDate)) + "</h3></div>",
    '<b>' + escapeHtml(String(packet.contractVersion || "--")) + "</b>",
    "</div>",
    '<div class="replay-metric-grid">',
    '<div><span>QQQ 收盘</span><strong>' + (Number.isFinite(Number(qqq?.adjustedClose)) ? escapeHtml(formatNumber(Number(qqq.adjustedClose))) : "--") + "</strong></div>",
    '<div><span>当日涨跌</span><strong class="' + replayTone(qqq?.changePercent) + '">' + (Number.isFinite(Number(qqq?.changePercent)) ? escapeHtml(formatSigned(Number(qqq.changePercent)) + "%") : "--") + "</strong></div>",
    '<div><span>可引用事件</span><strong>' + events.length + "</strong></div>",
    '<div><span>相似样本</span><strong>' + matches.length + "</strong></div>",
    "</div>",
    renderReplaySourceSummary(summary),
    renderReplayFlowTimeline(replay.flow),
    renderReplayNarrative(replay),
    renderReplayEvents(events),
    renderReplayMatches(matches),
    '<details class="replay-json"><summary>查看原始输入 JSON <span>' + escapeHtml(String(snapshot.packet_fingerprint || "").slice(0, 16)) + "…</span></summary><pre>" + escapeHtml(JSON.stringify(packet, null, 2)) + "</pre></details>",
    '<p class="replay-note">该包为已归档输入。它不包含模型输出、用户持仓、服务器密钥或请求头；已人工拒绝的事件不会进入此证据集。</p>'
  ].join("");
}

function renderReplayFlowTimeline(flow) {
  const stages = flow?.stages || {};
  const definitions = [
    ["RUN", "收盘运行", stages.captureRun],
    ["INPUT", "输入归档", stages.inputArchive],
    ["REPORT", "每日事实", stages.dailyFactReport],
    ["MODEL", "模型摘要", stages.modelNarrative],
    ["OUTCOME", "20 日结果", stages.outcomeEvaluation]
  ];
  return '<section class="replay-flow"><div class="replay-block-head"><strong>完整研究流程</strong><span>ARCHIVED ARTIFACTS</span></div><div class="replay-flow-stages">' + definitions.map(function ([label, name, value]) {
    const stage = value || {};
    const status = String(stage.status || "unknown");
    const note = replayFlowNote(status, stage);
    return '<article class="is-' + escapeHtml(status.replace(/_/g, "-")) + '"><span>' + escapeHtml(label) + '</span><b>' + escapeHtml(name) + '</b><strong>' + escapeHtml(replayFlowStatusLabel(status)) + '</strong><small>' + escapeHtml(note) + '</small></article>';
  }).join("") + "</div>" + renderReplayCaptureTaskSummary(stages.captureRun) + "</section>";
}

function renderReplayCaptureTaskSummary(captureRun) {
  if (captureRun?.status !== "linked" || !captureRun?.tasks || typeof captureRun.tasks !== "object") return "";
  const taskRows = Object.keys(researchTaskLabels).filter(function (kind) {
    return captureRun.tasks[kind] && typeof captureRun.tasks[kind] === "object";
  }).map(function (kind) {
    const task = captureRun.tasks[kind];
    const status = String(task.status || "unknown");
    return '<div><span>' + escapeHtml(researchTaskLabels[kind]) + '</span><b class="is-' + escapeHtml(status) + '">' + escapeHtml(taskStatusLabel(status)) + '</b><small>' + escapeHtml(replayCaptureTaskMetric(kind, task.details, task)) + "</small></div>";
  });
  if (!taskRows.length) return '<p class="replay-capture-tasks-empty">已关联本次收盘运行，但尚无已追加的阶段摘要。</p>';
  return '<div class="replay-capture-tasks"><span>同次收盘阶段</span><section>' + taskRows.join("") + "</section></div>";
}

function replayCaptureTaskMetric(kind, detail, task) {
  const values = detail && typeof detail === "object" ? detail : {};
  let metric = "--";
  if (kind === "market_collection") metric = "行情 " + Number(values.publicRowsWritten || 0) + " · 事件 " + Number(values.unifiedEventsWritten || 0) + " · 失败 " + Number(values.failedSymbolCount || 0);
  if (kind === "event_attribution") metric = "归因 " + Number(values.deterministicAttributions || 0) + " · 新增 " + Number(values.attributionsWritten || 0) + " · 证据 " + Number(values.evidenceSourcesLinked || 0);
  if (kind === "event_labeling") metric = "标签 " + Number(values.labelsWritten || 0) + " · 待核对 " + Number(values.requiresReviewCount || 0);
  if (kind === "weekly_fact_report") metric = "归档日 " + Number(values.archivedDailyReportCount || 0) + " / " + Number(values.expectedBusinessDateCount || 0);
  if (kind === "outcome_evaluation") metric = "新增结果 " + Number(values.matureOutcomesWritten || 0);
  if (["research_input_snapshot", "daily_fact_report", "model_recap"].includes(kind)) metric = values.created ? "本次新增" : "未新增";
  const attempts = Math.max(1, Number(task?.attemptCount || 1));
  const duration = Number(task?.durationMs);
  return metric + " · 尝试 " + attempts + " 次" + (Number.isFinite(duration) ? " · " + duration + "ms" : "");
}

function replayFlowStatusLabel(status) {
  return ({ linked: "已关联", not_linked: "未关联", archived: "已归档", accepted: "已验证", rejected: "已拒绝", evaluated: "已评估", not_generated: "未生成", not_archived: "未归档" })[status] || "未知";
}

function replayFlowNote(status, stage) {
  if (status === "archived") return stage.createdAt ? "归档 " + formatDualMarketTime(stage.createdAt) : (stage.capturedAt ? "采集 " + formatDualMarketTime(stage.capturedAt) : "已保存真实工件");
  if (status === "linked") return "关联 " + Number(stage.taskCount || 0) + " 个真实阶段 · " + Number(stage.attemptCount || 0) + " 次尝试";
  if (status === "accepted") return "通过校验 " + Number(stage.acceptedCount || 0) + " 份";
  if (status === "rejected") {
    const first = Array.isArray(stage.rejectionCodes) ? stage.rejectionCodes[0] : null;
    const reason = first ? replayNarrativeFailureLabel(first.code) + " " + Number(first.count || 0) + " 次" : "未分类历史拒绝 " + Number(stage.unclassifiedRejectedCount || 0) + " 次";
    return "拒绝 " + Number(stage.rejectedCount || 0) + " 次 · " + reason + "，未公开原始输出";
  }
  if (status === "evaluated") return "真实结果已追加";
  return stage.reason || "当前没有对应的已归档工件";
}

function replayNarrativeFailureLabel(code) {
  return ({
    model_response_incomplete: "模型响应未完整结束",
    model_response_empty: "模型响应为空",
    model_response_invalid_json: "模型响应不是有效 JSON",
    gateway_http_error: "网关 HTTP 响应异常",
    gateway_request_failed: "网关请求失败",
    narrative_contract_invalid: "输出未通过摘要契约"
  })[code] || "未分类历史拒绝";
}

function renderReplayNarrative(replay) {
  if (replay.narrativesLoading) {
    return '<section class="replay-block replay-narrative"><div class="replay-block-head"><strong>已验证摘要</strong><span>LOADING</span></div><p>正在检查该研究包是否已有通过引用与越权校验的模型摘要。</p></section>';
  }
  if (replay.narrativeError) {
    return '<section class="replay-block replay-narrative"><div class="replay-block-head"><strong>已验证摘要</strong><span>UNAVAILABLE</span></div><p>' + escapeHtml(replay.narrativeError) + '</p></section>';
  }
  const row = Array.isArray(replay.narratives) ? replay.narratives[0] : null;
  const narrative = row?.narrative && typeof row.narrative === "object" ? row.narrative : null;
  if (!narrative) {
    return '<section class="replay-block replay-narrative"><div class="replay-block-head"><strong>已验证摘要</strong><span>NOT GENERATED</span></div><p>该日期尚未归档通过校验的模型摘要。模型功能默认关闭，且不会由网页触发。</p></section>';
  }
  const claims = Array.isArray(narrative.claims) ? narrative.claims : [];
  const uncertainties = Array.isArray(narrative.uncertainties) ? narrative.uncertainties : [];
  return [
    '<section class="replay-block replay-narrative">',
    '<div class="replay-block-head"><strong>已验证摘要</strong><span>' + escapeHtml(String(row.provider || "MODEL").toUpperCase()) + " · " + escapeHtml(String(row.model || "--")) + "</span></div>",
    '<h4>' + escapeHtml(narrative.title || "市场摘要") + '</h4>',
    '<p>' + escapeHtml(narrative.recap || "") + '</p>',
    claims.length ? '<div class="replay-claims">' + claims.map(function (claim) {
      const citations = claim?.citations || {};
      const eventCount = Array.isArray(citations.eventKeys) ? citations.eventKeys.length : 0;
      const similarCount = Array.isArray(citations.candidateMarketDates) ? citations.candidateMarketDates.length : 0;
      const baselineCount = Array.isArray(citations.baselineKeys) ? citations.baselineKeys.length : 0;
      const chips = [];
      if (eventCount) chips.push('<i class="cite-chip cite-event">事件 ' + eventCount + "</i>");
      if (baselineCount) chips.push('<i class="cite-chip cite-baseline">行情基准 ' + baselineCount + "</i>");
      if (similarCount) chips.push('<i class="cite-chip cite-similar">相似日 ' + similarCount + "</i>");
      const chipHtml = chips.length ? '<span class="cite-chips">' + chips.join("") + "</span>" : '<span class="cite-chips cite-none">无引用</span>';
      return '<div><span>' + escapeHtml(claim?.text || "") + "</span>" + chipHtml + "</div>";
    }).join("") + "</div>" : "",
    uncertainties.length ? '<div class="replay-uncertainties"><b>不确定性</b><span>' + escapeHtml(uncertainties.join(" · ")) + "</span></div>" : "",
    '<small>此文本只在服务端通过固定输入、来源引用和非建议语言校验后才会显示，不构成投资建议。</small>',
    "</section>"
  ].join("");
}

function renderReplaySourceSummary(summary) {
  const providers = Object.entries(summary?.providers || {});
  const reviewStatuses = Object.entries(summary?.reviewStatuses || {});
  const providerText = providers.length ? providers.map(function ([name, count]) { return name + " " + count; }).join(" · ") : "暂无可引用来源";
  const reviewText = reviewStatuses.length ? reviewStatuses.map(function ([name, count]) { return name + " " + count; }).join(" · ") : "无事件审核状态";
  return '<section class="replay-source-summary"><div><span>来源汇总</span><strong>' + escapeHtml(providerText) + '</strong></div><div><span>审核状态</span><strong>' + escapeHtml(reviewText) + "</strong></div></section>";
}

function renderReplayEvents(events) {
  if (!events.length) return "";
  return [
    '<details class="replay-block replay-block-collapsible"><summary><div class="replay-block-head"><strong>可引用事件</strong><span>' + events.length + " 条</span></div></summary><div class=\"replay-event-list\">",
    events.map(function (event) {
      const review = event.review || {};
      const sources = Array.isArray(event.sources) ? event.sources : [];
      return '<article class="replay-event"><div><b>' + escapeHtml(event.eventType || "unknown") + '</b><strong>' + escapeHtml(event.title || event.eventKey || "Untitled event") + '</strong></div><p>' + escapeHtml(event.summary || "") + '</p><small>审核：' + escapeHtml(review.status || (review.requiresAttention ? "needs_attention" : "unreviewed")) + " · 来源 " + sources.length + "</small></article>";
    }).join(""),
    "</div></details>"
  ].join("");
}

function renderReplayMatches(matches) {
  if (!matches.length) return "";
  return [
    '<details class="replay-block replay-block-collapsible"><summary><div class="replay-block-head"><strong>历史相似日</strong><span>RESEARCH ONLY</span></div></summary><div class="replay-match-list">',
    matches.slice(0, 5).map(function (match) {
      return '<div><span>#' + Number(match.rank || 0) + " · " + escapeHtml(formatMarketDate(match.candidateMarketDate)) + '</span><strong>' + (Number.isFinite(Number(match.similarityScore)) ? Number(match.similarityScore).toFixed(0) + " 分" : "--") + "</strong></div>";
    }).join(""),
    "</div></details>"
  ].join("");
}

function replayTone(value) {
  const number = Number(value);
  return number > 0 ? "positive" : number < 0 ? "negative" : "neutral";
}

async function refreshResearchHealth() {
  if (!els.researchHealthBody || !els.researchHealthHint) return;
  const health = state.researchHealth;
  health.loading = true; health.error = ""; renderResearchHealth();
  try {
    const response = await fetch("./api/nasdaq/research-health");
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取研究健康状态失败");
    health.value = payload.health || null;
    if (!health.value) throw new Error("没有可用的研究健康状态");
  } catch (error) { health.error = error?.message || "读取研究健康状态失败"; }
  health.loading = false; renderResearchHealth();
}

function renderResearchHealth() {
  if (!els.researchHealthBody || !els.researchHealthHint) return;
  const stateHealth = state.researchHealth;
  if (stateHealth.loading && !stateHealth.value) { els.researchHealthBody.innerHTML = '<div class="research-health-empty">正在读取运行状态…</div>'; return; }
  if (stateHealth.error || !stateHealth.value) { els.researchHealthHint.textContent = "健康状态暂时不可用，其他研究功能不受影响。"; els.researchHealthBody.innerHTML = '<div class="research-health-empty is-error">' + escapeHtml(stateHealth.error || "暂无状态") + "</div>"; return; }
  const value = stateHealth.value; const run = value.latestCapture || {};
  els.researchHealthHint.textContent = "仅展示脱敏的公共研究运行状态，不包含运维错误正文、用户数据或密钥。";
  els.researchHealthBody.innerHTML = [
    renderResearchHealthMetric("最近采集", run.status || "暂无", run.marketDate || "尚无完成日期"),
    renderResearchHealthMetric("研究快照", value.snapshotCount, "已归档输入版本"),
    renderResearchHealthMetric("待到期评估", value.pendingOutcomeCount, "等待成熟 20 日标签"),
    renderResearchHealthMetric("研究模型", value.model?.enabled ? "已启用" : "未启用", value.model?.enabled ? "受预算和审计约束" : (value.model?.reason || "disabled")),
    renderResearchHealthAlerts(value.alerts)
  ].join("");
}

function renderResearchHealthMetric(label, value, note) { return '<article><span>' + escapeHtml(label) + "</span><strong>" + escapeHtml(String(value ?? "--")) + "</strong><small>" + escapeHtml(String(note || "--")) + "</small></article>"; }

function renderResearchHealthAlerts(alerts) {
  const rows = Array.isArray(alerts) ? alerts : [];
  if (!rows.length) return '<section class="research-health-alerts is-clear"><strong>运行状态正常</strong><span>当前没有需要公开提示的研究任务告警。</span></section>';
  return '<section class="research-health-alerts">' + rows.map(function (alert) { return '<article class="is-' + escapeHtml(String(alert?.severity || "info")) + '"><b>' + escapeHtml(String(alert?.severity || "info").toUpperCase()) + '</b><div><strong>' + escapeHtml(String(alert?.code || "research_alert")) + '</strong><span>' + escapeHtml(String(alert?.message || "")) + '</span></div></article>'; }).join("") + "</section>";
}

async function refreshResearchQuality() {
  if (!els.researchQualityBody || !els.researchQualityHint) return;
  const quality = state.researchQuality;
  quality.loading = true;
  quality.error = "";
  renderResearchQuality();
  try {
    const response = await fetch("./api/nasdaq/research-quality");
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取研究覆盖状态失败");
    quality.value = payload?.quality || null;
    if (!quality.value) throw new Error("没有可用的研究覆盖状态");
  } catch (error) {
    quality.error = error?.message || "读取研究覆盖状态失败";
  }
  quality.loading = false;
  renderResearchQuality();
  renderNdxSnapshotStatus();
}

function renderResearchQuality() {
  if (!els.researchQualityBody || !els.researchQualityHint) return;
  const qualityState = state.researchQuality;
  if (qualityState.loading && !qualityState.value) {
    els.researchQualityBody.innerHTML = '<div class="research-quality-empty">正在汇总已归档研究材料…</div>';
    return;
  }
  if (qualityState.error || !qualityState.value) {
    els.researchQualityHint.textContent = "研究覆盖状态暂时不可用，其他研究功能不受影响。";
    els.researchQualityBody.innerHTML = '<div class="research-quality-empty is-error">' + escapeHtml(qualityState.error || "暂无状态") + "</div>";
    return;
  }
  const quality = qualityState.value;
  const coverage = quality.coverage || {};
  const review = quality.review || {};
  const operations = quality.operations || {};
  const integrations = quality.integrations || {};
  const derivedData = quality.derivedData || {};
  const ndxConstituents = quality.ndxConstituents || {};
  const ndxPrices = quality.ndxPrices || {};
  const captureInputs = quality.captureInputs || {};
  const nextSteps = Array.isArray(quality.nextSteps) ? quality.nextSteps : [];
  const ledgerReady = operations.taskLedgerState === "recording";
  els.researchQualityHint.textContent = "只汇总真实已归档材料与待办事项：它不是数据质量认证，也不构成预测或交易建议。";
  els.researchQualityBody.innerHTML = [
    '<div class="research-quality-grid">',
    renderResearchQualityMetric("ARCHIVED INPUTS", coverage.researchSnapshots, "研究快照", "inputs"),
    renderResearchQualityMetric("FACT RECAPS", coverage.dailyFactReports, "日报 · 周报 " + Number(coverage.weeklyFactReports || 0), "reports"),
    renderResearchQualityMetric("OUTCOMES", coverage.matureOutcomeEvaluations + " / " + coverage.researchSnapshots, "待成熟 " + Number(coverage.pendingOutcomeEvaluations || 0), "outcomes"),
    renderResearchQualityMetric("REVIEW BACKLOG", review.needsAttention, "未审核 " + Number(review.unreviewed || 0), Number(review.needsAttention || 0) ? "review is-attention" : "review"),
    '</div>',
    '<div class="research-quality-notes">',
    '<article class="research-quality-ledger"><span>TASK LEDGER</span><strong class="' + (ledgerReady ? "is-ready" : "") + '">' + (ledgerReady ? "Recording real stages" : "Waiting for next close") + '</strong><p>' + (ledgerReady ? Number(operations.taskRunCount || 0) + " 条真实阶段运行已追加，不会从旧日志合成。" : "下一次完整收盘采集后才会写入真实阶段记录，历史运行不会被猜测性补齐。") + '</p></article>',
    renderResearchIntegrationReadiness(integrations),
    renderResearchCaptureInputFreshness(captureInputs),
    renderResearchNdxPriceFreshness(ndxPrices),
    renderResearchNdxConstituentFreshness(ndxConstituents),
    renderResearchDerivedDataFreshness(derivedData),
    renderResearchQualityNextSteps(nextSteps),
    '<article class="research-quality-limitations"><span>LIMITATIONS</span><ul>' + (Array.isArray(quality.limitations) ? quality.limitations.slice(0, 3) : []).map(function (item) { return "<li>" + escapeHtml(String(item)) + "</li>"; }).join("") + '</ul></article>',
    '</div>'
  ].join("");
}

function renderResearchQualityNextSteps(steps) {
  const labels = {
    review_latest_capture: {
      type: "受保护诊断",
      title: "核对最近一次收盘采集",
      detail: "有事实输入阶段失败。仅在受保护的运行诊断中查看脱敏状态后，再决定是否手动重跑。"
    },
    preview_derived_rebuild: {
      type: "仅预览",
      title: "预览 QQQ 派生数据重建",
      detail: "特征、未来标签或相似日与最新行情不同步。先在受控终端运行无写入预览，确认范围后才可显式批准写入。"
    },
    review_ndx_official_snapshot: {
      type: "官方证据",
      title: "复核 NDX 官方成分快照",
      detail: "当前快照不是新鲜状态。需要完整的 Nasdaq 官方名单和人工差异审核，页面不会自动替换。"
    },
    review_ndx_price_setup: {
      type: "受保护建表",
      title: "审核 NDX 原生价格迁移",
      detail: "数据库尚未登记 NDX。先在受控终端审核并执行项目迁移，再确认标的存在；网页不会写入数据库。"
    },
    review_ndx_price_capture: {
      type: "受保护诊断",
      title: "核对 NDX 原生价格刷新",
      detail: "NDX 已登记但没有与 QQQ 同步的日线。先检查受保护采集状态，再由维护者决定是否显式回填。"
    },
    review_earnings_calendar: {
      type: "官方证据",
      title: "复核公司 IR 财报日历",
      detail: "日历还不能作为完整的特征输入。只接收已公布且带精确官方发布时间的事项，并需显式导入。"
    },
    review_event_evidence: {
      type: "人工审核",
      title: "处理事件证据待办",
      detail: "存在待人工核对的事件。先审核来源和可知时间，不让未复核归因影响研究输入。"
    }
  };
  const rows = steps.map(function (step) {
    const item = labels[step?.id];
    if (!item) return "";
    return '<li><b class="is-' + escapeHtml(String(step?.kind || "manual")) + '">' + escapeHtml(item.type) + '</b><div><strong>' + escapeHtml(item.title) + '</strong><span>' + escapeHtml(item.detail) + '</span></div></li>';
  }).filter(Boolean);
  if (!rows.length) {
    rows.push('<li class="is-clear"><div><strong>当前没有新增维护提示</strong><span>这个状态不等于数据已完整或结论成立；仍应按既有收盘流程和来源规则核对。</span></div></li>');
  }
  return '<article class="research-quality-next-steps"><span>NEXT SAFE CHECKS</span><p>只读提示，不会从网页触发模型、导入、重建或数据库写入。</p><ul>' + rows.join("") + "</ul></article>";
}

function renderResearchCaptureInputFreshness(captureInputs) {
  const labels = { priceHistory: "QQQ 日线", secFilings: "SEC 披露", fredMacro: "FRED 宏观" };
  const rows = Object.keys(labels).map(function (key) {
    const status = String(captureInputs?.[key] || "unknown");
    const style = status === "succeeded" ? "current" : status === "failed" ? "stale" : status;
    return '<div><span>' + escapeHtml(labels[key]) + '</span><b class="is-' + escapeHtml(style) + '">' + escapeHtml(captureInputStatusLabel(status)) + '</b><small>' + escapeHtml(captureInputs?.marketDate ? formatMarketDate(captureInputs.marketDate) : "尚无收盘运行") + "</small></div>";
  }).join("");
  const captureStatus = String(captureInputs?.status || "awaiting_capture");
  const finishedAt = captureInputs?.finishedAt ? formatDualMarketTime(captureInputs.finishedAt) : "尚无完成时间";
  return '<article class="research-quality-derived research-quality-capture"><span>LAST CAPTURE INPUTS</span><p>展示最近一次收盘采集各事实输入的实际结果；“已配置”不等于这一次已成功写入。</p><section>' + rows + '</section><small class="research-quality-capture-note">运行：' + escapeHtml(captureInputStatusLabel(captureStatus)) + " · " + escapeHtml(finishedAt) + "</small></article>";
}

function captureInputStatusLabel(status) {
  return ({ succeeded: "已成功", partial: "部分完成", failed: "失败", skipped: "已跳过", disabled: "已关闭", pending: "等待中", running: "运行中", awaiting_capture: "尚无运行", unavailable: "暂不可用", unknown: "未记录" })[status] || "未记录";
}

function renderResearchNdxConstituentFreshness(freshness) {
  const status = String(freshness?.status || "awaiting_snapshot");
  const ageDays = Number(freshness?.ageDays);
  const effectiveDate = freshness?.effectiveDate;
  const sourceUrl = String(freshness?.sourceUrl || "");
  const asOfDate = freshness?.asOfDate;
  const count = Number(freshness?.constituentCount || 0);
  const ageText = Number.isFinite(ageDays) ? ageDays + " 天前" : "尚无可比较日期";
  const sourceLink = /^https:\/\//i.test(sourceUrl)
    ? '<a class="research-quality-source" href="' + escapeHtml(sourceUrl) + '" target="_blank" rel="noreferrer">官方来源</a>'
    : "";
  return '<article class="research-quality-derived research-quality-ndx"><span>NDX CONSTITUENT FRESHNESS</span><p>只提示最近已审核官方快照距参考日的时间，不会自动下载、替换成分或把旧权重伪装为当前数据。</p><section><div><span>最近官方快照</span><b class="is-' + escapeHtml(status) + '">' + escapeHtml(ndxFreshnessLabel(status)) + '</b><small>' + escapeHtml(effectiveDate ? formatMarketDate(effectiveDate) + " · " + count + " 个证券 · " + ageText + "（参考 " + formatMarketDate(asOfDate) + "）" : "尚未归档可用官方快照") + sourceLink + "</small></div></section></article>";
}

function renderResearchNdxPriceFreshness(freshness) {
  const status = String(freshness?.status || "not_registered");
  const ndxDate = freshness?.latestMarketDate;
  const qqqDate = freshness?.qqqMarketDate;
  const detail = status === "not_registered"
    ? "尚未执行 NDX 标的迁移；不会用 QQQ 或 ETF 代替。"
    : ndxDate
      ? "NDX " + formatMarketDate(ndxDate) + (qqqDate ? " · QQQ " + formatMarketDate(qqqDate) : " · QQQ 尚无基准日期")
      : "已登记 NDX，但尚无已保存日线。";
  return '<article class="research-quality-derived research-quality-ndx-price"><span>NDX PRICE SERIES</span><p>原生指数行情独立于成分权重快照和 QQQ 研究基准；此处只显示可观测的数据库状态，不触发采集或回填。</p><section><div><span>最新 NDX 日线</span><b class="is-' + escapeHtml(status) + '">' + escapeHtml(ndxPriceFreshnessLabel(status)) + '</b><small>' + escapeHtml(detail) + "</small></div></section></article>";
}

function ndxPriceFreshnessLabel(status) {
  return ({ current: "已同步", stale: "已滞后", not_registered: "待迁移", awaiting_prices: "待回填", awaiting_qqq_market_data: "等待 QQQ", inconsistent_future: "日期异常", unavailable: "暂不可用" })[status] || "未知";
}

function ndxFreshnessLabel(status) {
  return ({ current: "新鲜", aging: "待检查", stale: "已滞后", awaiting_snapshot: "未归档", awaiting_reference_date: "等待日期", inconsistent_future: "日期异常" })[status] || "未知";
}

function renderResearchDerivedDataFreshness(derivedData) {
  const labels = {
    dailyFeatures: "特征",
    forwardLabels: "未来标签",
    similarDays: "相似日"
  };
  const latestMarketDate = derivedData?.latestMarketDate;
  const rows = Object.keys(labels).map(function (key) {
    const item = derivedData?.[key] || {};
    const status = String(item.status || "not_materialized");
    const date = item.latestMarketDate || item.latestTargetMarketDate || null;
    return '<div><span>' + escapeHtml(labels[key]) + '</span><b class="is-' + escapeHtml(status) + '">' + escapeHtml(derivedFreshnessLabel(status)) + '</b><small>' + escapeHtml(date ? formatMarketDate(date) : "无可观测记录") + "</small></div>";
  }).join("");
  return '<article class="research-quality-derived"><span>DERIVED DATA FRESHNESS</span><p>基准行情日：' + escapeHtml(latestMarketDate ? formatMarketDate(latestMarketDate) : "尚无 QQQ 价格") + '。仅提示是否需要运行受控重建命令，不会自动计算。</p><section>' + rows + "</section></article>";
}

function derivedFreshnessLabel(status) {
  return ({ current: "最新", stale: "滞后", not_materialized: "未构建", not_observed: "未观测", awaiting_market_data: "等待行情", inconsistent_future: "日期异常" })[status] || "未知";
}

function renderResearchQualityMetric(label, value, note, tone) {
  return '<article class="research-quality-metric ' + escapeHtml(String(tone || "")) + '"><span>' + escapeHtml(label) + '</span><strong>' + escapeHtml(String(value ?? "--")) + '</strong><small>' + escapeHtml(String(note || "--")) + '</small></article>';
}

function renderResearchIntegrationReadiness(integrations) {
  const labels = {
    marketCollection: "市场收盘采集",
    earningsCalendar: "公司 IR 财报",
    secFilings: "SEC 公司披露",
    fredMacro: "FRED 宏观观测",
    modelNarrative: "模型研究摘要",
    modelGatewayCompatibility: "模型网关探针"
  };
  const rows = Object.keys(labels).map(function (key) {
    const status = String(integrations?.[key]?.status || "needs_configuration");
    return '<div><span>' + escapeHtml(labels[key]) + '</span><b class="is-' + escapeHtml(status) + '">' + escapeHtml(integrationReadinessLabel(status)) + "</b></div>";
  }).join("");
  return '<article class="research-quality-integrations"><span>INTEGRATION READINESS</span><p>状态只说明当前服务端能力是否可用，不公开配置值或密钥。</p><section>' + rows + "</section></article>";
}

function integrationReadinessLabel(status) {
  return ({ ready: "特征就绪", calendar_only: "仅日历", awaiting_import: "待导入", needs_database_setup: "待建表", disabled: "已关闭", data_approval_required: "待确认出站", needs_configuration: "待配置" })[status] || "待配置";
}

const researchTaskLabels = {
  market_collection: "市场采集",
  event_attribution: "事件归因",
  event_labeling: "事件标签",
  research_input_snapshot: "研究输入",
  daily_fact_report: "每日事实报告",
  weekly_fact_report: "冻结周报",
  model_recap: "模型摘要",
  outcome_evaluation: "到期评估"
};

async function refreshResearchTasks() {
  if (!els.researchTasksBody || !els.researchTasksHint) return;
  const researchTasks = state.researchTasks;
  researchTasks.loading = true;
  researchTasks.error = "";
  renderResearchTasks();
  try {
    const response = await fetch("./api/nasdaq/research-tasks?limit=20");
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取研究任务账本失败");
    researchTasks.runs = Array.isArray(payload?.runs) ? payload.runs : [];
  } catch (error) {
    researchTasks.error = error?.message || "读取研究任务账本失败";
  }
  researchTasks.loading = false;
  renderResearchTasks();
}

function renderResearchTasks() {
  if (!els.researchTasksBody || !els.researchTasksHint) return;
  const researchTasks = state.researchTasks;
  if (researchTasks.loading && !researchTasks.runs.length) {
    els.researchTasksBody.innerHTML = '<div class="research-task-empty">正在读取阶段运行记录…</div>';
    return;
  }
  if (researchTasks.error && !researchTasks.runs.length) {
    els.researchTasksHint.textContent = "研究任务账本暂时不可用，其他市场研究功能不受影响。";
    els.researchTasksBody.innerHTML = '<div class="research-task-empty is-error">' + escapeHtml(researchTasks.error) + "</div>";
    return;
  }
  if (!researchTasks.runs.length) {
    els.researchTasksHint.textContent = "暂无独立阶段记录。下一次成功进入收盘采集流程后，会追加真实的输入、日报、模型与评估阶段摘要。";
    els.researchTasksBody.innerHTML = '<div class="research-task-empty"><strong>尚无任务运行记录</strong><span>任务账本不会从旧日志猜测状态，也不会展示原始错误正文。</span></div>';
    return;
  }
  const latestByKind = new Map();
  researchTasks.runs.forEach(function (run) {
    if (!latestByKind.has(run.task_kind)) latestByKind.set(run.task_kind, run);
  });
  const taskCards = Object.keys(researchTaskLabels).map(function (kind) {
    return renderResearchTaskCard(kind, latestByKind.get(kind));
  }).join("");
  els.researchTasksHint.textContent = "显示每个阶段最近一次真实运行和最近 " + researchTasks.runs.length + " 条追加式账本记录。短暂网络故障最多自动重试一次；失败码经过收敛处理，不展示原始异常。";
  els.researchTasksBody.innerHTML = '<div class="research-task-grid">' + taskCards + '</div><div class="research-task-history"><div><span>RECENT APPEND-ONLY RUNS</span><strong>最近记录</strong></div><section>' + researchTasks.runs.slice(0, 8).map(renderResearchTaskHistory).join("") + "</section></div>";
}

function renderResearchTaskCard(kind, run) {
  const status = String(run?.status || "pending");
  const detail = run?.details || {};
  let metric = "--";
  if (Object.prototype.hasOwnProperty.call(detail, "publicRowsWritten")) metric = "行情 " + Number(detail.publicRowsWritten || 0) + " · 统一事件 " + Number(detail.unifiedEventsWritten || 0);
  if (Object.prototype.hasOwnProperty.call(detail, "deterministicAttributions")) metric = "归因 " + Number(detail.deterministicAttributions || 0) + " · 证据 " + Number(detail.evidenceSourcesLinked || 0);
  if (Object.prototype.hasOwnProperty.call(detail, "created")) metric = detail.created ? "本次新增" : "已存在 / 未新增";
  if (Object.prototype.hasOwnProperty.call(detail, "expectedBusinessDateCount")) metric = "归档日 " + Number(detail.archivedDailyReportCount || 0) + " / " + Number(detail.expectedBusinessDateCount || 0);
  if (Object.prototype.hasOwnProperty.call(detail, "matureOutcomesWritten")) metric = "新增 " + Number(detail.matureOutcomesWritten || 0) + " 条";
  const timing = run ? formatResearchTaskTiming(run) : "";
  return '<article class="research-task-card"><span>' + escapeHtml(researchTaskLabels[kind]) + '</span><b class="is-' + escapeHtml(status) + '">' + escapeHtml(taskStatusLabel(status)) + '</b><strong>' + escapeHtml(metric) + '</strong><small>' + (run ? escapeHtml(formatMarketDate(run.market_date)) + " · " + escapeHtml(formatDualMarketTime(run.created_at)) + (timing ? " · " + escapeHtml(timing) : "") : "等待下一次收盘采集") + "</small></article>";
}

function renderResearchTaskHistory(run) {
  const status = String(run?.status || "unknown");
  const timing = formatResearchTaskTiming(run);
  return '<article><b class="is-' + escapeHtml(status) + '">' + escapeHtml(taskStatusLabel(status)) + '</b><div><strong>' + escapeHtml(researchTaskLabels[run?.task_kind] || run?.task_kind || "未知任务") + '</strong><span>' + escapeHtml(formatMarketDate(run?.market_date)) + " · " + escapeHtml(String(run?.task_version || "--")) + '</span></div><small>' + escapeHtml(formatDualMarketTime(run?.created_at)) + (timing ? " · " + escapeHtml(timing) : "") + "</small></article>";
}

function formatResearchTaskTiming(run) {
  const attempt = Number(run?.attempt);
  const durationMs = Number(run?.duration_ms);
  const queueDelayMs = Number(run?.queue_delay_ms);
  const parts = [];
  if (Number.isInteger(attempt) && attempt > 1) parts.push("第 " + attempt + " 次");
  if (Number.isFinite(queueDelayMs) && queueDelayMs >= 1000) parts.push("排队 " + formatResearchTaskMilliseconds(queueDelayMs));
  if (Number.isFinite(durationMs) && durationMs >= 0) parts.push("耗时 " + formatResearchTaskMilliseconds(durationMs));
  return parts.join(" · ");
}

function formatResearchTaskMilliseconds(value) {
  const ms = Math.max(0, Number(value) || 0);
  return ms >= 60000 ? (ms / 60000).toFixed(1) + " 分" : Math.max(0.1, ms / 1000).toFixed(1) + " 秒";
}

function taskStatusLabel(status) {
  return ({ succeeded: "完成", partial: "部分完成", skipped: "跳过", failed: "失败", disabled: "关闭", pending: "等待" })[status] || "未知";
}

async function refreshEventReview() {
  if (!els.eventReviewBody || !els.eventReviewHint) return;
  const eventReview = state.eventReview;
  eventReview.loading = true;
  eventReview.error = "";
  renderEventReview();
  try {
    const response = await fetch("./api/nasdaq/review-queue?days=30");
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取归因审核队列失败");
    eventReview.queue = payload;
  } catch (error) {
    eventReview.error = error?.message || "读取归因审核队列失败";
  }
  eventReview.loading = false;
  renderEventReview();
}

function renderEventReview() {
  if (!els.eventReviewBody || !els.eventReviewHint) return;
  const eventReview = state.eventReview;
  document.querySelectorAll("[data-event-review-filter]").forEach(function (button) {
    button.classList.toggle("is-active", button.getAttribute("data-event-review-filter") === eventReview.filter);
  });
  if (eventReview.loading && !eventReview.queue) {
    els.eventReviewBody.innerHTML = '<div class="event-review-empty">正在读取归因审核队列…</div>';
    return;
  }
  if (eventReview.error && !eventReview.queue) {
    els.eventReviewHint.textContent = "审核队列暂时不可用，其他研究功能不受影响。";
    els.eventReviewBody.innerHTML = '<div class="event-review-empty is-error">' + escapeHtml(eventReview.error) + "</div>";
    return;
  }
  const queue = eventReview.queue || {};
  const allItems = Array.isArray(queue.items) ? queue.items : [];
  const priorityEventKeys = Array.isArray(queue.priorityEventKeys) ? queue.priorityEventKeys : [];
  const itemByKey = new Map(allItems.map(function (item) { return [item?.eventKey, item]; }));
  const items = eventReview.filter === "all"
    ? allItems
    : eventReview.filter === "priority"
      ? priorityEventKeys.map(function (eventKey) { return itemByKey.get(eventKey); }).filter(Boolean)
      : allItems.filter(function (item) { return item.queueState === eventReview.filter; });
  const priorityNote = eventReview.filter === "priority"
    ? "当前仅显示按规则风险优先排序的最多 " + priorityEventKeys.length + " 条。"
    : "审核决定只可通过本地受控命令写入。";
  els.eventReviewHint.textContent = "近 " + Number(queue.days || 30) + " 日：" + Number(queue.needsAttentionCount || 0) + " 条需核对，" + Number(queue.unreviewedCount || 0) + " 条未审核。" + priorityNote;
  if (!items.length) {
    els.eventReviewBody.innerHTML = '<div class="event-review-empty"><strong>当前筛选没有待展示事件</strong><span>未发现符合该状态的公开市场归因记录。</span></div>';
    if (els.eventReviewPagination) els.eventReviewPagination.innerHTML = "";
    return;
  }
  const pageSize = Math.max(1, Number(eventReview.pageSize) || 12);
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const page = Math.min(pageCount, Math.max(1, Number(eventReview.page) || 1));
  eventReview.page = page;
  const start = (page - 1) * pageSize;
  els.eventReviewBody.innerHTML = renderEventReviewTriage(queue.triage) + items.slice(start, start + pageSize).map(renderEventReviewItem).join("");
  if (els.eventReviewPagination) {
    const previous = page > 1 ? '<button type="button" data-event-review-page="' + (page - 1) + '">上一页</button>' : "";
    const next = page < pageCount ? '<button type="button" data-event-review-page="' + (page + 1) + '">下一页</button>' : "";
    els.eventReviewPagination.innerHTML = '<span>显示 ' + (start + 1) + "–" + Math.min(start + pageSize, items.length) + " / " + items.length + "</span>" + previous + '<b>第 ' + page + " / " + pageCount + " 页</b>" + next;
  }
}

function renderEventReviewTriage(triage) {
  const flags = Array.isArray(triage?.byFlag) ? triage.byFlag : [];
  const types = Array.isArray(triage?.byEventType) ? triage.byEventType : [];
  if (!flags.length && !types.length) return "";
  const flagRows = flags.map(function (item) {
    return '<span class="is-' + escapeHtml(String(item?.severity || "medium")) + '">' + escapeHtml(String(item?.code || "review_flag")) + " · " + Number(item?.count || 0) + "</span>";
  }).join("") || "<span>暂无风险标记</span>";
  const typeRows = types.map(function (item) {
    return "<span>" + escapeHtml(String(item?.eventType || "unknown")) + " · " + Number(item?.count || 0) + "</span>";
  }).join("") || "<span>暂无事件类型</span>";
  return '<section class="event-review-triage"><div><strong>优先风险标记</strong><p>' + flagRows + '</p></div><div><strong>待核对事件类型</strong><p>' + typeRows + "</p></div></section>";
}

function renderEventReviewItem(item) {
  const classification = item?.classification || {};
  const flags = Array.isArray(classification.flags) ? classification.flags : [];
  const sources = Array.isArray(item?.sources) ? item.sources : [];
  const primary = sources.find(function (source) { return source?.relationType === "primary"; }) || sources[0] || null;
  const primaryUrl = safeExternalHref(primary?.url);
  const stateLabel = ({ needs_attention: "需核对", unreviewed: "未审核", accepted: "已接受", rejected: "已拒绝" })[item?.queueState] || "未知";
  const eventKey = String(item?.eventKey || "");
  const commandTemplate = eventKey
    ? '<button type="button" class="event-review-copy" data-copy-review-command data-event-review-key="' + escapeHtml(eventKey) + '">复制审核命令</button>'
    : "";
  return [
    '<article class="event-review-item">',
    '<div class="event-review-item-head"><div><b class="is-' + escapeHtml(String(item?.queueState || "unknown")) + '">' + escapeHtml(stateLabel) + '</b><span>' + escapeHtml(formatMarketDate(item?.marketDate)) + " · " + escapeHtml(String(item?.eventType || "unknown")) + '</span></div><strong>' + (Number.isFinite(Number(item?.confidence)) ? Math.round(Number(item.confidence) * 100) + "%" : "--") + " 置信度</strong></div>",
    '<h3>' + escapeHtml(String(item?.title || "未命名事件")) + '</h3>',
    flags.length ? '<div class="event-review-flags">' + flags.map(function (flag) { return '<span class="is-' + escapeHtml(String(flag?.severity || "medium")) + '">' + escapeHtml(String(flag?.code || "review_flag")) + "</span>"; }).join("") + "</div>" : "",
    '<div class="event-review-source">' + (primary ? '<span>' + escapeHtml(String(primary.provider || "来源")) + '</span>' + (primaryUrl ? '<a href="' + escapeHtml(primaryUrl) + '" target="_blank" rel="noreferrer">查看原始来源</a>' : "<em>来源链接不可用</em>") : "<span>缺少可用来源</span>") + "</div>",
    '<div class="event-review-command"><small>结论只能由本机受控 CLI 追加；复制后补齐结论、审核人和备注。</small>' + commandTemplate + "</div>",
    "</article>"
  ].join("");
}

function shellQuote(value) {
  return "'" + String(value || "").replace(/'/g, "'\\\"'\\\"'") + "'";
}

function safeExternalHref(value) {
  try {
    const url = new URL(String(value || ""));
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch (_) {
    return "";
  }
}

function buildEventReviewCommand(eventKey) {
  return "npm run events:review -- decide " + shellQuote(eventKey) + " <accepted|rejected|needs_attention> <reviewer> " + shellQuote("review note");
}

async function copyEventReviewCommand(eventKey, button) {
  const command = buildEventReviewCommand(eventKey);
  const originalLabel = button.textContent;
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(command);
      copied = true;
    }
  } catch (_) {
    copied = false;
  }
  if (!copied) {
    const textarea = document.createElement("textarea");
    textarea.value = command;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.append(textarea);
    textarea.select();
    try {
      copied = document.execCommand("copy");
    } catch (_) {
      copied = false;
    }
    textarea.remove();
  }
  button.textContent = copied ? "已复制，去终端执行" : "复制失败，请手动查看命令";
  window.setTimeout(function () { button.textContent = originalLabel; }, 1800);
}

function dailyReportMarketDate(row) {
  return normalizeCalendarJumpDate(row?.market_date || row?.report?.marketDate);
}

function mergeDailyReports(existing, incoming) {
  const byIdentity = new Map();
  existing.concat(incoming).forEach(function (row) {
    const date = dailyReportMarketDate(row);
    const version = String(row?.report_version || row?.report?.reportVersion || "");
    const created = String(row?.created_at || "");
    if (!date) return;
    const key = date + "|" + version;
    const previous = byIdentity.get(key);
    if (!previous || String(previous.created_at || "") < created) byIdentity.set(key, row);
  });
  return Array.from(byIdentity.values()).sort(function (left, right) {
    return String(right.market_date || right?.report?.marketDate || "").localeCompare(String(left.market_date || left?.report?.marketDate || ""))
      || String(right.created_at || "").localeCompare(String(left.created_at || ""));
  });
}

async function refreshDailyReports(options = {}) {
  if (!els.dailyReportsBody || !els.dailyReportsHint) return;
  const dailyReports = state.dailyReports;
  if (dailyReports.loading) return;
  const append = options.append === true;
  const oldestDate = append ? dailyReportMarketDate(dailyReports.reports.at(-1)) : null;
  if (append && (!dailyReports.hasMore || !oldestDate)) return;
  const endDate = oldestDate ? shiftCalendarDate(oldestDate, -1) : "";
  const requestId = ++dailyReports.requestId;
  dailyReports.loading = true;
  dailyReports.error = "";
  renderDailyReports();
  try {
    const response = await fetch("./api/nasdaq/daily-reports?limit=7" + (endDate ? "&endDate=" + encodeURIComponent(endDate) : ""));
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取每日研究摘要失败");
    if (requestId !== dailyReports.requestId) return;
    const incoming = Array.isArray(payload?.reports) ? payload.reports : [];
    dailyReports.reports = append ? mergeDailyReports(dailyReports.reports, incoming) : incoming;
    dailyReports.hasMore = payload?.hasMore === true;
  } catch (error) {
    if (requestId !== dailyReports.requestId) return;
    dailyReports.error = error?.message || "读取每日研究摘要失败";
  }
  if (requestId !== dailyReports.requestId) return;
  dailyReports.loading = false;
  renderDailyReports();
}

function renderDailyReportsPagination() {
  if (!els.dailyReportsPagination || !els.loadMoreDailyReportsBtn) return;
  const dailyReports = state.dailyReports;
  const visible = dailyReports.reports.length > 0 && (dailyReports.hasMore || dailyReports.loading);
  els.dailyReportsPagination.hidden = !visible;
  els.loadMoreDailyReportsBtn.disabled = dailyReports.loading || !dailyReports.hasMore;
  els.loadMoreDailyReportsBtn.textContent = dailyReports.loading ? "正在读取更早日报…" : "加载更早日报";
}

function renderDailyReports() {
  if (!els.dailyReportsBody || !els.dailyReportsHint) return;
  const dailyReports = state.dailyReports;
  renderDailyReportsPagination();
  if (dailyReports.loading && !dailyReports.reports.length) {
    els.dailyReportsBody.innerHTML = '<div class="daily-reports-empty">正在读取已归档日报…</div>';
    return;
  }
  if (dailyReports.error && !dailyReports.reports.length) {
    els.dailyReportsHint.textContent = "每日事实摘要暂时不可用，其他研究功能不受影响。";
    els.dailyReportsBody.innerHTML = '<div class="daily-reports-empty is-error">' + escapeHtml(dailyReports.error) + "</div>";
    return;
  }
  if (!dailyReports.reports.length) {
    els.dailyReportsHint.textContent = "还没有日报。下一次收盘归档成功后，系统会在同一不可变研究快照基础上自动补建。";
    els.dailyReportsBody.innerHTML = '<div class="daily-reports-empty"><strong>暂无每日摘要</strong><span>日报不会主动调用模型，也不会输出交易结论。</span></div>';
    return;
  }
  els.dailyReportsHint.textContent = "已加载 " + dailyReports.reports.length + " 份日报，按日期由新到旧排列；它们均由不可变研究输入确定性生成，是回放和核对材料，不构成投资建议。";
  els.dailyReportsBody.innerHTML = dailyReports.reports.map(renderDailyReport).join("");
  renderDailyReportsPagination();
}

function renderDailyReport(row) {
  const report = row?.report && typeof row.report === "object" ? row.report : {};
  const market = report.market || {};
  const evidence = report.evidence || {};
  const marketDate = normalizeCalendarJumpDate(row.market_date || report.marketDate);
  const change = Number(market.changePercent);
  const hasChange = Number.isFinite(change);
  const sourceEntries = Object.entries(evidence.providers || {});
  const sourceText = sourceEntries.length
    ? sourceEntries.map(function ([provider, count]) { return provider + " " + count; }).join(" · ")
    : "暂无可引用来源";
  return [
    '<article class="daily-report-card">',
    '<div class="daily-report-head"><div><span>NEW YORK CLOSE</span><strong>' + escapeHtml(formatMarketDate(row.market_date || report.marketDate)) + '</strong></div><b class="' + replayTone(change) + '">' + (hasChange ? escapeHtml(formatSigned(change) + "%") : "--") + "</b></div>",
    '<div class="daily-report-metrics"><div><span>QQQ 收盘</span><strong>' + (Number.isFinite(Number(market.adjustedClose)) ? escapeHtml(formatNumber(Number(market.adjustedClose))) : "--") + '</strong></div><div><span>可引用事件</span><strong>' + Number(evidence.eventCount || 0) + '</strong></div><div><span>相似样本</span><strong>' + Number(evidence.similarDayCandidateCount || 0) + "</strong></div></div>",
    '<p><b>来源</b>' + escapeHtml(sourceText) + '</p>',
    marketDate ? '<button type="button" class="report-calendar-link" data-open-calendar-date="' + escapeHtml(marketDate) + '">查看当日证据 →</button>' : "",
    '<small>确定性事实摘要 · ' + escapeHtml(String(row.report_version || report.reportVersion || "--")) + "</small>",
    "</article>"
  ].join("");
}

async function refreshWeeklyReports() {
  if (!els.weeklyReportsBody || !els.weeklyReportsHint) return;
  const weeklyReports = state.weeklyReports;
  weeklyReports.loading = true;
  weeklyReports.error = "";
  renderWeeklyReports();
  try {
    const response = await fetch("./api/nasdaq/weekly-reports?limit=6");
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取每周研究汇总失败");
    weeklyReports.reports = Array.isArray(payload?.reports) ? payload.reports : [];
  } catch (error) {
    weeklyReports.error = error?.message || "读取每周研究汇总失败";
  }
  weeklyReports.loading = false;
  renderWeeklyReports();
}

function renderWeeklyReports() {
  if (!els.weeklyReportsBody || !els.weeklyReportsHint) return;
  const weeklyReports = state.weeklyReports;
  if (weeklyReports.loading && !weeklyReports.reports.length) {
    els.weeklyReportsBody.innerHTML = '<div class="weekly-reports-empty">正在聚合已归档日报…</div>';
    return;
  }
  if (weeklyReports.error && !weeklyReports.reports.length) {
    els.weeklyReportsHint.textContent = "每周汇总暂时不可用，其他研究功能不受影响。";
    els.weeklyReportsBody.innerHTML = '<div class="weekly-reports-empty is-error">' + escapeHtml(weeklyReports.error) + "</div>";
    return;
  }
  if (!weeklyReports.reports.length) {
    els.weeklyReportsHint.textContent = "还没有可聚合的日报。系统只会汇总已归档事实，不会把缺失日或假日补成数据。";
    els.weeklyReportsBody.innerHTML = '<div class="weekly-reports-empty"><strong>暂无每周汇总</strong><span>至少有一份已归档日报后才会显示事实覆盖范围。</span></div>';
    return;
  }
  els.weeklyReportsHint.textContent = "最近 " + weeklyReports.reports.length + " 个纽约自然周的事实汇总；已冻结周只来自完整五个归档工作日，其他周保持动态覆盖，不构成预测或投资建议。";
  els.weeklyReportsBody.innerHTML = weeklyReports.reports.map(renderWeeklyReport).join("");
}

function renderWeeklyReport(row) {
  const report = row?.report && typeof row.report === "object" ? row.report : {};
  const market = report.market || {};
  const evidence = report.evidence || {};
  const coverage = report.coverage || {};
  const change = Number(market.observedWindowChangePercent);
  const hasChange = Number.isFinite(change);
  const providers = Object.entries(evidence.providers || {});
  const providerText = providers.length ? providers.map(function ([name, count]) { return name + " " + count; }).join(" · ") : "暂无可引用来源";
  const observedEnd = normalizeCalendarJumpDate(report.observedEnd);
  return [
    '<article class="weekly-report-card">',
    '<div class="weekly-report-head"><div><span>WEEK OF</span><strong>' + escapeHtml(formatMarketDate(row.weekStart || report.weekStart)) + '</strong></div><b class="' + replayTone(change) + '">' + (hasChange ? escapeHtml(formatSigned(change) + "%") : "--") + "</b></div>",
    '<div class="weekly-report-meta"><b class="' + escapeHtml(String(coverage.status || "limited")) + '">' + escapeHtml(String(coverage.status || "limited").toUpperCase()) + '</b><span>' + Number(coverage.archivedDailyReports || 0) + " 个归档日 · " + escapeHtml(formatMarketDate(report.observedStart)) + " 至 " + escapeHtml(formatMarketDate(report.observedEnd)) + "</span></div>",
    '<div class="weekly-report-metrics"><div><span>期末 QQQ</span><strong>' + (Number.isFinite(Number(market.observedEndClose)) ? escapeHtml(formatNumber(Number(market.observedEndClose))) : "--") + '</strong></div><div><span>可引用事件</span><strong>' + Number(evidence.eventCount || 0) + '</strong></div><div><span>相似样本</span><strong>' + Number(evidence.similarDayCandidateCount || 0) + "</strong></div></div>",
    '<p><b>来源</b>' + escapeHtml(providerText) + '</p>',
    observedEnd ? '<button type="button" class="report-calendar-link is-weekly" data-open-calendar-date="' + escapeHtml(observedEnd) + '">查看期末日证据 →</button>' : "",
    '<small>' + (row?.archived ? "已冻结事实周报" : "动态事实汇总") + " · " + escapeHtml(String(report.reportVersion || "--")) + "</small>",
    "</article>"
  ].join("");
}

async function refreshModelReview() {
  if (!els.modelReviewBody || !els.modelReviewHint) return;
  const modelReview = state.modelReview;
  const requestId = ++modelReview.requestId;
  modelReview.loading = true;
  modelReview.error = "";
  renderModelReview();
  try {
    const response = await fetch("./api/nasdaq/evaluation-candidate-reviews");
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取模型复核失败");
    if (requestId !== modelReview.requestId) return;
    modelReview.candidates = Array.isArray(payload?.candidates) ? payload.candidates.filter(function (candidate) { return candidate?.review && typeof candidate.review === "object"; }) : [];
    const selected = modelReview.candidates.find(function (candidate) { return candidate.review.candidateEvaluationVersion === modelReview.selectedEvaluationVersion; });
    modelReview.review = selected?.review || modelReview.candidates[0]?.review || null;
    modelReview.selectedEvaluationVersion = modelReview.review?.candidateEvaluationVersion || "";
    if (!modelReview.review) throw new Error("模型复核没有返回有效结果");
    modelReview.loading = false;
    renderModelReview();
  } catch (error) {
    if (requestId !== modelReview.requestId) return;
    modelReview.loading = false;
    modelReview.error = error?.message || "读取模型复核失败";
    renderModelReview();
  }
}

function renderModelReview() {
  if (!els.modelReviewBody || !els.modelReviewHint) return;
  const modelReview = state.modelReview;
  if (modelReview.loading && !modelReview.review) {
    els.modelReviewHint.textContent = "正在读取冻结评估和固定治理门槛…";
    els.modelReviewBody.innerHTML = '<div class="model-review-empty"><strong>正在加载模型复核</strong><span>这不会请求模型或改变任何市场数据。</span></div>';
    return;
  }
  if (modelReview.error || !modelReview.review) {
    els.modelReviewHint.textContent = "模型复核暂时不可用，市场数据和研究回放不受影响。";
    els.modelReviewBody.innerHTML = '<div class="model-review-empty is-error"><strong>读取失败</strong><span>' + escapeHtml(modelReview.error || "没有可用的模型复核") + "</span></div>";
    return;
  }
  const review = modelReview.review;
  const candidates = modelReview.candidates;
  const selectedCandidate = candidates.find(function (candidate) { return candidate.review.candidateEvaluationVersion === review.candidateEvaluationVersion; });
  const observed = review.observed || {};
  const checks = Array.isArray(review.checks) ? review.checks : [];
  const failures = Array.isArray(review.failureLabels) ? review.failureLabels : [];
  const passedCount = checks.filter(function (item) { return item.passed; }).length;
  const isEligible = review.reviewStatus === "eligible_for_human_review";
  els.modelReviewHint.textContent = isEligible
    ? "该候选满足固定离线门槛，下一步仍需人工审阅；它没有被部署到实时市场链路。"
    : "当前候选未达到固定离线门槛，已保留失败原因供后续特征与模型迭代复盘。";
  els.modelReviewBody.innerHTML = [
    '<div class="model-review-hero">',
    '<div><span>OFFLINE CANDIDATE</span><h3>' + escapeHtml(String(selectedCandidate?.label || review.candidateEvaluationVersion || "--")) + "</h3><p>版本：" + escapeHtml(String(review.candidateEvaluationVersion || "--")) + " · 对照：" + escapeHtml(String(review.benchmarkEvaluationVersion || "--")) + "</p></div>",
    '<div class="model-review-status ' + (isEligible ? "is-eligible" : "is-blocked") + '"><b>' + (isEligible ? "可供人工复核" : "未获晋升") + "</b><span>Runtime: " + escapeHtml(String(review.runtimeStatus || "not_deployed")) + "</span></div>",
    "</div>",
    renderModelCandidateTabs(candidates, review.candidateEvaluationVersion),
    '<div class="model-review-metrics">',
    renderModelReviewMetric("冻结折", observed.foldCount, "要求 " + escapeHtml(String(review.policy?.minimumFoldCount || "--"))),
    renderModelReviewMetric("样本", observed.sampleCount, "要求 " + escapeHtml(String(review.policy?.minimumSampleCount || "--"))),
    renderModelReviewMetric("Brier 改善", formatModelDelta(observed.brierImprovement), "要求 ≥ " + escapeHtml(formatModelNumber(review.policy?.minimumBrierImprovement))),
    renderModelReviewMetric("平衡准确率改善", formatModelDelta(observed.balancedAccuracyImprovement), "要求 ≥ " + escapeHtml(formatModelNumber(review.policy?.minimumBalancedAccuracyImprovement))),
    renderModelReviewMetric("最坏校准误差", formatModelNumber(observed.worstCalibrationError), "要求 ≤ " + escapeHtml(formatModelNumber(review.policy?.calibration?.maximumAbsoluteError))),
    "</div>",
    '<div class="model-review-checks">',
    '<div class="model-review-checks-head"><strong>固定门槛</strong><span>' + passedCount + "/" + checks.length + " 通过" + (failures.length ? " · " + failures.length + " 项待改进" : "") + "</span></div>",
    checks.map(renderModelReviewCheck).join(""),
    "</div>",
    renderModelFailureCases(review.failureCaseSummary, modelReview.failureRegime),
    '<p class="model-review-note">' + escapeHtml(String(review.promotionBoundary || "该评估仅供研究复核。")) + "</p>"
  ].join("");
}

function renderModelCandidateTabs(candidates, selectedVersion) {
  if (!candidates.length) return "";
  return '<div class="model-candidate-tabs">' + candidates.map(function (candidate) {
    const review = candidate.review || {};
    const selected = review.candidateEvaluationVersion === selectedVersion;
    return '<button type="button" class="model-candidate-tab' + (selected ? " is-selected" : "") + '" data-model-review-version="' + escapeHtml(String(review.candidateEvaluationVersion || "")) + '"><span>' + escapeHtml(String(candidate.label || review.candidateEvaluationVersion || "--")) + "</span><b>" + (review.reviewStatus === "eligible_for_human_review" ? "可复核" : "未晋升") + "</b></button>";
  }).join("") + "</div>";
}

function renderModelReviewMetric(label, value, note) {
  return '<div><span>' + escapeHtml(label) + "</span><strong>" + escapeHtml(value === null || value === undefined || value === "" ? "--" : String(value)) + "</strong><small>" + note + "</small></div>";
}

function renderModelReviewCheck(item) {
  return '<div class="model-review-check ' + (item?.passed ? "is-passed" : "is-failed") + '"><b>' + (item?.passed ? "通过" : "未通过") + "</b><div><strong>" + escapeHtml(String(item?.id || "unknown")) + "</strong><p>" + escapeHtml(String(item?.detail || "")) + "</p></div></div>";
}

const regimeLabels = {
  stress_drawdown: "压力回撤",
  volatile: "高波动",
  strong_uptrend: "强上行",
  strong_downtrend: "强下行",
  range_bound: "区间震荡",
  mixed: "混合阶段",
  unavailable: "不可用"
};

function renderModelFailureCases(summary, selectedRegime) {
  const cases = Array.isArray(summary?.cases) ? summary.cases : [];
  if (!cases.length) return "";
  const availableRegimes = Object.keys(summary?.regimeCounts || {}).filter(function (label) { return label !== "unavailable"; });
  const currentRegime = availableRegimes.includes(selectedRegime) ? selectedRegime : "all";
  const filteredCases = currentRegime === "all" ? cases : cases.filter(function (item) { return item?.posthocRegime?.label === currentRegime; });
  return [
    '<section class="model-failure-cases">',
    '<div class="model-failure-cases-head"><div><span>FAILURE CASES</span><strong>阶段级失败案例</strong></div><small>' + filteredCases.length + " / " + Number(summary.failureCaseCount || 0) + " 条显示 · " + Number(summary.evaluatedFoldCount || 0) + " 个冻结折</small></div>",
    '<p>按验证期聚合比较候选与条件动量基线；阶段标签仅来自该已完成区间的事后 QQQ 价格路径，不参与训练、晋升或实时输出。</p>',
    '<div class="model-failure-regime-filters"><button type="button" class="' + (currentRegime === "all" ? "is-active" : "") + '" data-failure-regime="all">全部阶段</button>' + availableRegimes.map(function (label) { return '<button type="button" class="' + (currentRegime === label ? "is-active" : "") + '" data-failure-regime="' + escapeHtml(label) + '">' + escapeHtml(regimeLabels[label] || label) + " · " + Number(summary.regimeCounts?.[label] || 0) + "</button>"; }).join("") + "</div>",
    '<div class="model-failure-case-list">',
    filteredCases.map(function (item) {
      const evaluation = item?.evaluation || {};
      const labels = Array.isArray(item?.labels) ? item.labels : [];
      const regime = item?.posthocRegime || {};
      const metrics = regime.metrics || {};
      const regimeCard = regime.label
        ? '<div class="model-failure-regime"><b>' + escapeHtml(regimeLabels[regime.label] || regime.label) + '</b><span>区间 ' + escapeHtml(formatSigned(Number(metrics.observedReturnPercent)) + "%") + " · 回撤 " + escapeHtml(formatSigned(Number(metrics.maximumDrawdownPercent)) + "%") + " · 波动 " + escapeHtml(formatModelNumber(metrics.annualizedVolatilityPercent)) + "%</span></div>"
        : "";
      return '<article><div><b>' + escapeHtml(String(item?.foldId || "--")) + "</b><span>" + escapeHtml(formatMarketDate(evaluation.startDate)) + " - " + escapeHtml(formatMarketDate(evaluation.endDate)) + "</span></div><div class=\"model-failure-tags\">" + labels.map(function (label) { return "<i>" + escapeHtml(label) + "</i>"; }).join("") + "</div>" + regimeCard + "<dl><div><dt>Brier 差距</dt><dd>" + escapeHtml(formatModelDelta(item?.probabilityGap)) + "</dd></div><div><dt>平衡准确率差距</dt><dd>" + escapeHtml(formatModelDelta(item?.directionGap)) + "</dd></div></dl></article>";
    }).join(""),
    "</div>",
    "</section>"
  ].join("");
}

function formatModelNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toFixed(3) : "--";
}

function formatModelDelta(value) {
  const number = Number(value);
  return Number.isFinite(number) ? (number > 0 ? "+" : "") + number.toFixed(3) : "--";
}

async function refreshSimilarDays(date) {
  const calendar = state.marketCalendar;
  const requestId = ++calendar.similarityRequestId;
  calendar.similarityLoading = true;
  calendar.similarityError = "";
  calendar.similarity = null;
  renderMarketDayDetail();
  try {
    const response = await fetch("./api/nasdaq/similar-days?date=" + encodeURIComponent(date) + "&limit=5");
    const payload = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(payload?.error || "读取历史相似日失败");
    if (requestId !== calendar.similarityRequestId || date !== calendar.selectedDate) return;
    calendar.similarity = payload;
    calendar.similarityLoading = false;
    renderMarketDayDetail();
  } catch (error) {
    if (requestId !== calendar.similarityRequestId || date !== calendar.selectedDate) return;
    calendar.similarityLoading = false;
    calendar.similarityError = error?.message || "读取历史相似日失败";
    renderMarketDayDetail();
  }
}

function mergeMarketEvents(existing, incoming) {
  const merged = new Map();
  (existing || []).concat(incoming || []).forEach(function (entry) {
    const key = String(entry?.date || "") + ":" + String(entry?.symbol || "").toUpperCase();
    if (!key || key === ":") return;
    const current = merged.get(key);
    if (!current || new Date(entry?.capturedAt || 0).getTime() >= new Date(current?.capturedAt || 0).getTime()) {
      merged.set(key, entry);
    }
  });
  return Array.from(merged.values()).sort(function (left, right) {
    return new Date(right.capturedAt || 0).getTime() - new Date(left.capturedAt || 0).getTime();
  });
}

function applyLiveMarketFallbacks(events) {
  const latestDate = (events || []).reduce(function (current, entry) {
    return !current || String(entry?.date || "") > current ? String(entry.date) : current;
  }, "");
  const benchmarkChange = Number(state.quotes[NASDAQ_BENCHMARK_SYMBOL]?.changePercent);
  if (!latestDate || !Number.isFinite(benchmarkChange)) return events;

  return (events || []).map(function (entry) {
    if (entry?.date !== latestDate || typeof entry?.benchmarkChangePercent === "number") return entry;
    const change = Number(entry?.changePercent);
    const benchmarkReason = "QQQ 当日 " + formatSigned(benchmarkChange) + "%；该股 " + (Number.isFinite(change) ? formatSigned(change) + "%" : "涨跌幅暂不可用") + "。";
    const reasons = Array.isArray(entry?.reasons) ? entry.reasons.slice() : [];
    const missingIndex = reasons.findIndex(function (reason) { return /QQQ 基准数据暂不可用/.test(reason); });
    if (missingIndex >= 0) reasons[missingIndex] = benchmarkReason;
    else reasons.unshift(benchmarkReason);
    return {
      ...entry,
      benchmarkChangePercent: Number(benchmarkChange.toFixed(2)),
      reasons
    };
  });
}

async function openAnalysis(symbol) {
  const normalized = String(symbol || "").trim().toUpperCase();
  let detailUrl = "";
  if (isAShareSymbol(normalized)) {
    detailUrl = buildAShareDetailUrl(normalized);
  } else if (isGlobalStockSymbol(normalized)) {
    detailUrl = buildGlobalDetailUrl(normalized);
  } else {
    setStatus("neutral", "当前分析入口先支持 A 股和美股代码。");
    return;
  }

  state.detail.symbol = normalized;
  state.detail.loading = true;
  state.detail.error = "";
  state.detail.data = null;
  render();

  try {
    const response = await fetch(detailUrl, {
      headers: { Accept: "application/json" }
    });
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data && data.error ? data.error : "加载分析失败");
    }
    state.detail.data = data.detail || null;
  } catch (error) {
    state.detail.error = error && error.message ? error.message : "加载分析失败";
  } finally {
    state.detail.loading = false;
    render();
  }
}

function closeAnalysis() {
  state.detail.symbol = null;
  state.detail.loading = false;
  state.detail.error = "";
  state.detail.data = null;
  render();
}

function updateLastUpdated(now) {
  els.lastUpdated.textContent = now.getHours().toString().padStart(2, "0") + ":" + now.getMinutes().toString().padStart(2, "0") + ":" + now.getSeconds().toString().padStart(2, "0");
}

function render() {
  const rows = getVisibleItems();
  const pagination = getPagination(rows.length, state.preferences.pageSize, state.preferences.currentPage);
  state.preferences.currentPage = pagination.currentPage;
  const pageRows = rows.slice(pagination.startIndex, pagination.endIndex);
  const strategySignals = buildStrategySignals(rows);

  renderStats(rows);
  renderActionQueue();
  renderPersonalObservations();
  renderDecisionLog();
  renderMarketEvents();
  renderMarketHistory();
  renderMarketCalendar();
  renderOverview();
  els.stockTableBody.innerHTML = "";
  els.mobileList.innerHTML = "";
  els.emptyState.classList.toggle("hidden", rows.length > 0);
  els.mobileList.classList.toggle("hidden", rows.length === 0);
  els.pagination.classList.toggle("hidden", rows.length === 0);

  for (const item of pageRows) {
    const quote = state.quotes[item.symbol] || null;
    const fragment = els.rowTemplate.content.cloneNode(true);
    const row = fragment.querySelector("tr");
    const symbolNode = row.querySelector(".stock-symbol");
    const nameNode = row.querySelector(".stock-name");
    const metaNode = row.querySelector(".stock-meta");
    symbolNode.textContent = item.symbol;
    nameNode.textContent = quote && quote.name ? quote.name : item.displayName;
    metaNode.innerHTML = renderHoldingMeta(item, quote);
    row.querySelector(".remove-btn").setAttribute("data-symbol", item.symbol);
    row.querySelector(".analyze-btn").setAttribute("data-analyze-symbol", item.symbol);

    const priceCell = row.querySelector(".price-cell");
    const percentCell = row.querySelector(".percent-cell");
    const relativeCell = row.querySelector(".relative-cell");
    const drawdownCell = row.querySelector(".drawdown-cell");
    const adviceCell = row.querySelector(".advice-cell");

    fillQuoteCells({
      priceCell,
      percentCell,
      sparklineTarget: row.querySelector(".sparkline")
    }, quote);
    fillRelativeCell(relativeCell, item, quote);
    fillDrawdownCell(drawdownCell, item, quote);
    fillAdviceCell(adviceCell, item, quote);

    els.stockTableBody.appendChild(fragment);
    els.mobileList.appendChild(createMobileCard(item, quote));
  }

  updatePagination(pagination, rows.length);
  renderListHint(rows.length);
  renderStrategyPanel(strategySignals);
  renderDetailOverlay();
  checkTargetNotifications();
  checkDropAlerts();
}

function fillQuoteCells(cells, quote) {
  if (!quote || quote.price === null || quote.change === null || quote.changePercent === null) {
    if (cells.priceCell) cells.priceCell.textContent = "--";
    if (cells.changeCell) cells.changeCell.textContent = "--";
    if (cells.percentCell) cells.percentCell.textContent = "--";
    if (cells.prevOpenCell) cells.prevOpenCell.textContent = "--";
    if (cells.rangeCell) cells.rangeCell.textContent = "--";
    renderSparkline(cells.sparklineTarget, quote ? quote.sparkline : [], 0);
    return;
  }

  if (cells.priceCell) cells.priceCell.textContent = formatNumber(quote.price);
  if (cells.changeCell) {
    cells.changeCell.textContent = formatSigned(quote.change);
    applyTone(cells.changeCell, quote.change);
  }
  if (cells.percentCell) {
    cells.percentCell.textContent = formatSigned(quote.changePercent) + "%";
    applyTone(cells.percentCell, quote.changePercent);
  }
  if (cells.prevOpenCell) cells.prevOpenCell.textContent = formatPair(quote.previousClose, quote.open);
  if (cells.rangeCell) cells.rangeCell.textContent = formatRange(quote.low, quote.high);
  renderSparkline(cells.sparklineTarget, quote.sparkline, quote.changePercent);
}

function renderOverview() {
  renderMarketPulse();
  renderNdxSnapshotStatus();
  renderMag7Snapshot();
  renderRelativeLeaders();
  renderCurrentMarketScenario();
  renderPortfolioSnapshot();
  renderDecisionWorkspace();
}

function renderNdxSnapshotStatus() {
  if (!els.ndxSnapshotStatusBody) return;
  const quality = state.researchQuality;
  if (quality.loading && !quality.value) {
    els.ndxSnapshotStatusBody.innerHTML = '<div class="ndx-snapshot-note is-loading"><span>NDX 成分核对</span><strong>正在读取已审核快照…</strong></div>';
    return;
  }
  if (!quality.value?.ndxConstituents) {
    els.ndxSnapshotStatusBody.innerHTML = '<div class="ndx-snapshot-note is-unknown"><span>NDX 成分核对</span><strong>快照状态暂不可用</strong><small>核心卡片不会把本地观察篮子声明为完整当前成分。</small></div>';
    return;
  }
  const freshness = quality.value.ndxConstituents;
  const status = String(freshness.status || "awaiting_snapshot");
  const label = ndxFreshnessLabel(status);
  const age = Number(freshness.ageDays);
  const effectiveDate = freshness.effectiveDate;
  const count = Number(freshness.constituentCount || 0);
  const detail = effectiveDate
    ? formatMarketDate(effectiveDate) + " · " + count + " 个证券" + (Number.isFinite(age) ? " · " + age + " 天前" : "")
    : "尚无可用官方快照";
  const caution = status === "current"
    ? "核心雷达基于已审核官方快照；不会自动改写历史权重。"
    : status === "aging"
      ? "快照接近维护阈值，仍需从官方来源核对下一份候选。"
      : "快照不能被当作当前完整成分；系统不会从新闻或非官方名单补齐。";
  els.ndxSnapshotStatusBody.innerHTML = '<div class="ndx-snapshot-note is-' + escapeHtml(status) + '"><div><span>NDX 成分核对</span><strong>' + escapeHtml(label) + '</strong></div><p>' + escapeHtml(detail) + '</p><small>' + escapeHtml(caution) + '</small></div>';
}

function renderCurrentMarketScenario() {
  if (!els.currentScenarioBody) return;
  const scenario = state.currentScenario;
  if (els.refreshCurrentScenarioBtn) els.refreshCurrentScenarioBtn.disabled = scenario.loading;
  if (scenario.loading && !scenario.value) {
    els.currentScenarioBody.innerHTML = '<p class="muted current-scenario-empty">正在读取 QQQ 的已成熟历史相似样本…</p>';
    return;
  }
  if (scenario.error) {
    els.currentScenarioBody.innerHTML = '<p class="muted current-scenario-empty">历史情景暂不可用：' + escapeHtml(scenario.error) + "</p>";
    return;
  }
  const value = scenario.value;
  if (!value || value.status === "awaiting_target") {
    els.currentScenarioBody.innerHTML = '<p class="muted current-scenario-empty">尚未有可用的 QQQ 日度特征，无法建立当前历史情景。</p>';
    return;
  }
  if (value.status !== "ready") {
    els.currentScenarioBody.innerHTML = '<p class="muted current-scenario-empty">截至 ' + escapeHtml(formatMarketDate(value?.asOf?.marketDate)) + " 的已成熟相似日样本不足，暂不展示经验分布。</p>";
    return;
  }
  const sample = value.sample || {};
  const outcomes = value.outcomes || {};
  const formatPercent = function (number) {
    return Number.isFinite(Number(number)) ? formatSigned(Number(number)) + "%" : "--";
  };
  const formatRate = function (number) {
    return Number.isFinite(Number(number)) ? Number(number).toFixed(0) + "%" : "--";
  };
  const tone = function (number) {
    return Number(number) > 0 ? "positive" : Number(number) < 0 ? "negative" : "neutral";
  };
  const return5d = outcomes.return5d || {};
  const return20d = outcomes.return20d || {};
  const drawdown20d = outcomes.maxDrawdown20d || {};
  const reading = value.reading || {};
  const sampleNote = sample.isSmallSample ? "小样本，仅作线索" : "已成熟历史样本";
  const readingObservations = Array.isArray(reading.observations) ? reading.observations : [];
  const readingMarkup = reading.headline
    ? '<section class="current-scenario-reading"><strong>如何阅读</strong><p>' + escapeHtml(String(reading.headline)) + "</p>"
      + (readingObservations.length ? "<ul>" + readingObservations.map(function (observation) { return "<li>" + escapeHtml(String(observation)) + "</li>"; }).join("") + "</ul>" : "")
      + (reading.caution ? "<small>" + escapeHtml(String(reading.caution)) + "</small>" : "") + "</section>"
    : "";
  els.currentScenarioBody.innerHTML = [
    '<div class="current-scenario-meta"><span>截至 ' + escapeHtml(formatMarketDate(value?.asOf?.marketDate)) + '</span><span>' + Number(sample.candidateCount || 0) + " / " + Number(sample.maximumCandidateCount || 5) + " 个样本</span></div>",
    '<div class="current-scenario-grid">',
    '<article><span>历史后 5 日</span><strong class="' + tone(return5d.medianPercent) + '">' + escapeHtml(formatPercent(return5d.medianPercent)) + '</strong><small>正收益频率 ' + escapeHtml(formatRate(return5d.positiveRatePercent)) + "</small></article>",
    '<article><span>历史后 20 日</span><strong class="' + tone(return20d.medianPercent) + '">' + escapeHtml(formatPercent(return20d.medianPercent)) + '</strong><small>正收益频率 ' + escapeHtml(formatRate(return20d.positiveRatePercent)) + "</small></article>",
    '<article><span>历史 20 日回撤</span><strong class="' + tone(drawdown20d.medianPercent) + '">' + escapeHtml(formatPercent(drawdown20d.medianPercent)) + '</strong><small>样本最差 ' + escapeHtml(formatPercent(drawdown20d.worstPercent)) + "</small></article>",
    "</div>",
    readingMarkup,
    '<p class="current-scenario-note">' + escapeHtml(sampleNote) + "。这是相似历史状态的描述统计，不是当前预测、概率或交易指令。</p>"
  ].join("");
}

function renderMarketPulse() {
  if (!els.marketPulseBody) return;
  const qqqQuote = state.quotes[NASDAQ_BENCHMARK_SYMBOL] || null;
  const magsQuote = state.quotes[MAG7_ETF_SYMBOL] || null;
  const qqqDrawdown = getDrawdownPercent({ symbol: NASDAQ_BENCHMARK_SYMBOL }, qqqQuote);
  const magsExcess = getRelativeToBenchmark(MAG7_ETF_SYMBOL);

  els.marketPulseBody.innerHTML = [
    renderOverviewMetric(
      "QQQ",
      qqqQuote && qqqQuote.changePercent !== null ? formatSigned(qqqQuote.changePercent) + "%" : "--",
      qqqQuote && qqqQuote.price !== null ? "现价 " + formatNumber(qqqQuote.price) : "等待行情"
    ),
    renderOverviewMetric(
      "MAGS",
      magsQuote && magsQuote.changePercent !== null ? formatSigned(magsQuote.changePercent) + "%" : "--",
      magsQuote && magsQuote.price !== null ? "现价 " + formatNumber(magsQuote.price) : "等待行情"
    ),
    renderOverviewMetric(
      "MAGS 相对 QQQ",
      magsExcess === null ? "--" : formatSigned(magsExcess) + "%",
      magsExcess === null ? "等待基准行情" : magsExcess >= 0 ? "七巨头篮子跑赢纳指" : "七巨头篮子跑输纳指"
    ),
    renderOverviewMetric(
      "QQQ 本地回撤",
      qqqDrawdown === null ? "--" : formatUnsignedPercent(qqqDrawdown),
      qqqDrawdown === null ? "等待峰值数据" : "基于本地跟踪峰值"
    ),
    '<div class="overview-trends">',
    renderTrendCard("QQQ 日内走势", NASDAQ_BENCHMARK_SYMBOL, qqqQuote),
    renderTrendCard("MAGS 日内走势", MAG7_ETF_SYMBOL, magsQuote),
    "</div>"
  ].join("");

  renderOverviewTrendChart(els.marketPulseBody, NASDAQ_BENCHMARK_SYMBOL);
  renderOverviewTrendChart(els.marketPulseBody, MAG7_ETF_SYMBOL);
}

function renderMag7Snapshot() {
  if (!els.mag7SnapshotBody) return;
  const members = getMag7Members();
  const validMembers = members.filter(function (entry) {
    return entry.quote && typeof entry.quote.changePercent === "number";
  });

  if (!validMembers.length) {
    els.mag7SnapshotBody.innerHTML = '<p class="muted">等待核心成分行情后生成总览。</p>';
    return;
  }

  const avgChange = validMembers.reduce(function (sum, entry) {
    return sum + Number(entry.quote.changePercent || 0);
  }, 0) / validMembers.length;
  const upCount = validMembers.filter(function (entry) {
    return Number(entry.quote.changePercent) > 0;
  }).length;
  const downCount = validMembers.filter(function (entry) {
    return Number(entry.quote.changePercent) < 0;
  }).length;
  const qqqChange = getBenchmarkChangePercent();
  const outperformCount = validMembers.filter(function (entry) {
    const relative = getRelativeToBenchmark(entry.item.symbol);
    return relative !== null && relative > 0;
  }).length;
  const leader = validMembers.slice().sort(function (left, right) {
    return Number(right.quote.changePercent || 0) - Number(left.quote.changePercent || 0);
  })[0];
  const laggard = validMembers.slice().sort(function (left, right) {
    return Number(left.quote.changePercent || 0) - Number(right.quote.changePercent || 0);
  })[0];

  els.mag7SnapshotBody.innerHTML = [
    renderOverviewMetric("核心成分均值", formatSigned(avgChange) + "%", qqqChange === null ? "等待 QQQ 基准" : "相对 QQQ " + formatSigned(avgChange - qqqChange) + "%"),
    renderOverviewMetric("上涨 / 下跌", upCount + " / " + downCount, "广度越高，板块越整齐"),
    renderOverviewMetric("跑赢 QQQ", String(outperformCount) + " / " + String(validMembers.length), "衡量内部强弱扩散"),
    renderOverviewMetric("最强 / 最弱", (leader ? leader.item.symbol : "--") + " / " + (laggard ? laggard.item.symbol : "--"), "快速定位领涨与拖累"),
    '<div class="strength-bars">',
    validMembers
      .slice()
      .sort(function (left, right) {
        return Number(right.quote.changePercent || 0) - Number(left.quote.changePercent || 0);
      })
      .map(function (entry) {
        return renderStrengthRow(entry.item.symbol, entry.quote.changePercent, "当日涨跌");
      })
      .join(""),
    "</div>"
  ].join("");
}

function renderRelativeLeaders() {
  if (!els.leadersBody) return;
  const ranked = getMag7RelativeRanking();
  if (!ranked.length) {
    els.leadersBody.innerHTML = '<p class="muted">等待 QQQ 与七巨头行情后生成强弱排序。</p>';
    return;
  }

  const top = ranked.slice(0, 3);
  const bottom = ranked.slice(-3).reverse();
  els.leadersBody.innerHTML = [
    '<div class="focus-list">',
    '<div><p class="muted focus-title">领跑</p>' + top.map(renderRelativeFocusItem).join("") + "</div>",
    '<div><p class="muted focus-title">掉队</p>' + bottom.map(renderRelativeFocusItem).join("") + "</div>",
    "</div>",
    '<div class="strength-bars relative-bars">',
    ranked.map(function (entry) {
      return renderStrengthRow(entry.symbol, entry.relative, "相对 QQQ");
    }).join(""),
    "</div>"
  ].join("");
}

function renderRelativeFocusItem(entry) {
  const relative = Number(entry.relative || 0);
  const tone = relative > 0 ? "positive" : relative < 0 ? "negative" : "neutral";
  return [
    '<article class="focus-item">',
    '<strong>' + escapeHtml(entry.symbol) + '</strong>',
    '<span class="' + tone + '">' + formatSigned(relative) + '%</span>',
    '<span class="muted">当日 ' + formatSigned(entry.changePercent) + "%</span>",
    "</article>"
  ].join("");
}

function renderOverviewMetric(label, value, note) {
  return [
    '<article class="overview-metric">',
    '<span class="muted">' + escapeHtml(label) + "</span>",
    '<strong>' + escapeHtml(value) + "</strong>",
    '<span class="muted">' + escapeHtml(note) + "</span>",
    "</article>"
  ].join("");
}

function renderTrendCard(label, symbol, quote) {
  const latestText = quote && quote.price !== null ? "现价 " + formatNumber(quote.price) : "等待行情";
  const changeText = quote && quote.changePercent !== null ? formatSigned(quote.changePercent) + "%" : "--";
  const tone = quote && typeof quote.changePercent === "number" && quote.changePercent !== 0
    ? quote.changePercent > 0 ? "positive" : "negative"
    : "neutral";

  return [
    '<article class="trend-card">',
    '<div class="trend-card-head">',
    '<div><strong>' + escapeHtml(label) + '</strong><p class="muted">' + escapeHtml(latestText) + "</p></div>",
    '<span class="' + tone + '">' + escapeHtml(changeText) + "</span>",
    "</div>",
    '<div class="overview-trend-chart" data-trend-symbol="' + escapeHtml(symbol) + '"></div>',
    "</article>"
  ].join("");
}

function renderOverviewTrendChart(scope, symbol) {
  if (!scope) return;
  const target = scope.querySelector('[data-trend-symbol="' + String(symbol || "").trim().toUpperCase() + '"]');
  if (!target) return;
  const quote = state.quotes[String(symbol || "").trim().toUpperCase()];
  renderTrendChart(target, quote && Array.isArray(quote.sparkline) ? quote.sparkline : [], quote && typeof quote.changePercent === "number" ? quote.changePercent : 0);
}

function renderStrengthRow(label, value, metaLabel) {
  const amount = Number(value);
  const safeValue = Number.isFinite(amount) ? amount : 0;
  const width = Math.min(100, Math.max(8, Math.abs(safeValue) * 6));
  const tone = safeValue > 0 ? "positive" : safeValue < 0 ? "negative" : "neutral";

  return [
    '<article class="strength-row">',
    '<div class="strength-copy"><strong>' + escapeHtml(label) + '</strong><span class="muted">' + escapeHtml(metaLabel) + '</span></div>',
    '<div class="strength-track"><span class="strength-fill ' + tone + '" style="width:' + width + '%"></span></div>',
    '<span class="strength-value ' + tone + '">' + (Number.isFinite(amount) ? escapeHtml(formatSigned(amount) + "%") : "--") + "</span>",
    "</article>"
  ].join("");
}

function renderPortfolioSnapshot() {
  if (!els.portfolioSnapshotBody) return;
  const positions = state.items.map(function (item) {
    return {
      item,
      quote: state.quotes[item.symbol] || null,
      position: getPositionInfo(item, state.quotes[item.symbol] || null)
    };
  }).filter(function (entry) {
    return entry.position !== null;
  });

  if (!positions.length) {
    els.portfolioSnapshotBody.innerHTML = [
      '<p class="muted">还没有填写持仓成本和股数。先给核心持仓补上成本价与股数，后续 AI 才能真正给出你的仓位建议。</p>'
    ].join("");
    return;
  }

  const marketValue = positions.reduce(function (sum, entry) {
    return sum + Number(entry.position.marketValue || 0);
  }, 0);
  const costValue = positions.reduce(function (sum, entry) {
    return sum + Number(entry.position.costValue || 0);
  }, 0);
  const pnl = marketValue - costValue;
  const pnlPct = costValue > 0 ? (pnl / costValue) * 100 : null;
  const coreCount = positions.filter(function (entry) {
    return entry.item.holdingType === "core";
  }).length;
  const tradingCount = positions.filter(function (entry) {
    return entry.item.holdingType === "trading";
  }).length;

  els.portfolioSnapshotBody.innerHTML = [
    '<div class="workspace-metrics">',
    renderWorkspaceMetric("持仓市值", formatMoney(marketValue), "按当前行情估算"),
    renderWorkspaceMetric("持仓盈亏", formatMoneySigned(pnl), pnlPct === null ? "等待成本数据" : formatSigned(pnlPct) + "%"),
    renderWorkspaceMetric("核心仓数量", String(coreCount), "适合长期跟踪"),
    renderWorkspaceMetric("交易仓数量", String(tradingCount), "适合节奏管理"),
    "</div>",
    '<div class="workspace-position-list">',
    positions
      .slice()
      .sort(function (left, right) {
        return Number(right.position.marketValue || 0) - Number(left.position.marketValue || 0);
      })
      .slice(0, 5)
      .map(function (entry) {
        return renderPositionRow(entry.item, entry.position);
      })
      .join(""),
    "</div>"
  ].join("");
}

function renderDecisionWorkspace() {
  if (!els.decisionWorkspaceBody) return;
  const entries = state.items.map(function (item) {
    const quote = state.quotes[item.symbol] || null;
    return {
      item,
      quote,
      position: getPositionInfo(item, quote),
      relativeQqq: getRelativeToBenchmark(item.symbol),
      targetInfo: getTargetInfo(item, quote),
      strategySignal: getStrategySignal(item, quote)
    };
  });

  const notes = [];
  const candidateTrim = entries
    .filter(function (entry) {
      return entry.position && entry.position.pnlPercent !== null;
    })
    .slice()
    .sort(function (left, right) {
      return Number(right.position.pnlPercent || 0) - Number(left.position.pnlPercent || 0);
    })[0];
  if (candidateTrim && candidateTrim.position.pnlPercent > 15) {
    notes.push({
      tone: "positive",
      title: "优先复盘止盈",
      text: candidateTrim.item.symbol + " 当前浮盈 " + formatSigned(candidateTrim.position.pnlPercent) + "%，适合先对照你的分批止盈纪律。"
    });
  }

  const riskEntry = entries
    .filter(function (entry) {
      return entry.strategySignal && entry.position;
    })
    .slice()
    .sort(function (left, right) {
      return Number(getDrawdownPercent(left.item, left.quote) || 0) - Number(getDrawdownPercent(right.item, right.quote) || 0);
    })[0];
  if (riskEntry) {
    notes.push({
      tone: "negative",
      title: "回撤纪律触发",
      text: riskEntry.item.symbol + " 已触发回撤规则，建议先判断是减仓执行，还是基本面仍支持继续持有。"
    });
  }

  const strongEntry = entries
    .filter(function (entry) {
      return entry.relativeQqq !== null;
    })
    .slice()
    .sort(function (left, right) {
      return Number(right.relativeQqq || 0) - Number(left.relativeQqq || 0);
    })[0];
  if (strongEntry) {
    notes.push({
      tone: strongEntry.relativeQqq > 0 ? "positive" : "neutral",
      title: "相对强弱焦点",
      text: strongEntry.item.symbol + " 当前相对 QQQ " + formatSigned(strongEntry.relativeQqq) + "%，是今天最值得先看的强弱代表。"
    });
  }

  const targetEntry = entries
    .filter(function (entry) {
      return entry.targetInfo && !entry.targetInfo.hit;
    })
    .slice()
    .sort(function (left, right) {
      return Math.abs(Number(left.targetInfo.distancePercent || 0)) - Math.abs(Number(right.targetInfo.distancePercent || 0));
    })[0];
  if (targetEntry) {
    notes.push({
      tone: "neutral",
      title: "临近目标价",
      text: targetEntry.item.symbol + " 距目标价仅 " + formatUnsignedPercent(Math.abs(targetEntry.targetInfo.distancePercent)) + "，可提前想好到价后的动作。"
    });
  }

  if (!notes.length) {
    els.decisionWorkspaceBody.innerHTML = '<p class="muted">先补持仓成本、股数、目标价后，这里会自动给你生成更贴近你仓位的决策摘要。</p>';
    return;
  }

  els.decisionWorkspaceBody.innerHTML = [
    '<div class="workspace-notes">',
    notes.slice(0, 4).map(renderDecisionNote).join(""),
    "</div>"
  ].join("");
}

function renderWorkspaceMetric(label, value, note) {
  return [
    '<article class="workspace-metric">',
    '<span class="muted">' + escapeHtml(label) + "</span>",
    '<strong>' + escapeHtml(value) + "</strong>",
    '<span class="muted">' + escapeHtml(note) + "</span>",
    "</article>"
  ].join("");
}

function renderPositionRow(item, position) {
  return [
    '<article class="position-row">',
    '<div><strong>' + escapeHtml(item.symbol) + '</strong><span class="muted"> ' + escapeHtml(describeHoldingType(item.holdingType)) + "</span></div>",
    '<div class="position-grid">',
    '<span class="muted">股数 ' + escapeHtml(formatShareCount(item.shares)) + "</span>",
    '<span class="muted">成本 ' + escapeHtml(formatMoney(item.costBasis)) + "</span>",
    '<span class="' + (position.pnl >= 0 ? "positive" : "negative") + '">浮盈 ' + escapeHtml(formatMoneySigned(position.pnl)) + " (" + formatSigned(position.pnlPercent) + '%)</span>',
    "</div>",
    "</article>"
  ].join("");
}

function renderDecisionNote(note) {
  const tone = note?.tone === "positive" || note?.tone === "negative" ? note.tone : "neutral";
  return [
    '<article class="decision-note ' + tone + '">',
    '<strong>' + escapeHtml(note?.title || "--") + "</strong>",
    '<p class="muted">' + escapeHtml(note?.text || "--") + "</p>",
    "</article>"
  ].join("");
}

function renderHoldingMeta(item, quote) {
  const position = getPositionInfo(item, quote);
  const segments = [
    '<span class="holding-pill ' + escapeHtml(item.holdingType || "watchlist") + '">' + escapeHtml(describeHoldingType(item.holdingType)) + "</span>"
  ];

  if (hasHoldingValue(item?.costBasis)) {
    segments.push('<span class="holding-meta-text">成本 ' + escapeHtml(formatMoney(item.costBasis)) + "</span>");
  }

  if (hasHoldingValue(item?.shares)) {
    segments.push('<span class="holding-meta-text">股数 ' + escapeHtml(formatShareCount(item.shares)) + "</span>");
  }

  if (position && position.pnlPercent !== null) {
    segments.push(
      '<span class="holding-meta-text ' + (position.pnl >= 0 ? "positive" : "negative") + '">浮盈 ' +
      escapeHtml(formatMoneySigned(position.pnl)) +
      " (" +
      escapeHtml(formatSigned(position.pnlPercent)) +
      "%)</span>"
    );
  }

  return segments.join("");
}

function getPositionInfo(item, quote) {
  const costBasis = Number(item?.costBasis);
  const shares = Number(item?.shares);
  const price = Number(quote?.price);
  if (!Number.isFinite(costBasis) || costBasis <= 0 || !Number.isFinite(shares) || shares <= 0 || !Number.isFinite(price) || price <= 0) {
    return null;
  }

  const costValue = costBasis * shares;
  const marketValue = price * shares;
  const pnl = marketValue - costValue;
  const pnlPercent = costValue > 0 ? (pnl / costValue) * 100 : null;
  return {
    costValue: Number(costValue.toFixed(2)),
    marketValue: Number(marketValue.toFixed(2)),
    pnl: Number(pnl.toFixed(2)),
    pnlPercent: pnlPercent === null ? null : Number(pnlPercent.toFixed(2))
  };
}

function describeHoldingType(type) {
  if (type === "core") return "核心仓";
  if (type === "trading") return "交易仓";
  return "观察仓";
}

function formatShareCount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "--";
  return amount >= 100 ? amount.toFixed(0) : amount.toFixed(2);
}

function formatSignedShareCount(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return "--";
  const formatted = formatShareCount(Math.abs(amount));
  return amount > 0 ? "+" + formatted : amount < 0 ? "-" + formatted : formatted;
}

function getBenchmarkChangePercent() {
  const quote = state.quotes[NASDAQ_BENCHMARK_SYMBOL];
  return quote && typeof quote.changePercent === "number" ? quote.changePercent : null;
}

function getRelativeToBenchmark(symbol) {
  const benchmark = getBenchmarkChangePercent();
  const quote = state.quotes[String(symbol || "").trim().toUpperCase()];
  const current = quote && typeof quote.changePercent === "number" ? quote.changePercent : null;
  if (benchmark === null || current === null) return null;
  return Number((current - benchmark).toFixed(2));
}

function getMag7Members() {
  return NASDAQ_CORE_SYMBOLS.map(function (symbol) {
    const quote = state.quotes[symbol] || null;
    return {
      item: {
        symbol,
        displayName: quote?.name || symbol
      },
      quote
    };
  });
}

function setCalendarSelectedDate(date) {
  const next = String(date || "");
  if (state.marketCalendar.selectedDate !== next) {
    state.beginnerReading.calendar = null;
    state.beginnerReading.calendarInput = null;
    state.beginnerReading.calendarDate = next;
    renderCalendarBeginnerReading();
  }
  state.marketCalendar.selectedDate = next;
}

function beginnerReadingModeForDate(date) {
  const today = getNewYorkDate();
  if (date && date < today) return "close";
  if (date && date > today) return "intraday";
  const hourText = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    hour: "2-digit",
    hourCycle: "h23"
  }).format(new Date());
  const hour = Number(String(hourText).replace(/[^\d]/g, "").slice(0, 2));
  return Number.isFinite(hour) && hour >= 16 ? "close" : "intraday";
}

function uniqueNewsItems(items) {
  const seen = new Map();
  (Array.isArray(items) ? items : []).forEach(function (item) {
    const title = String(item?.title || "").trim();
    const url = String(item?.url || "").trim();
    if (!title || !url) return;
    const key = title.toLowerCase().replace(/\s+/g, " ");
    if (!seen.has(key)) seen.set(key, { title, url, driverType: item.driverType || item.classification || "unclear" });
  });
  return Array.from(seen.values());
}

function newsFromMarketEvents(events, marketDate) {
  const items = [];
  (Array.isArray(events) ? events : []).forEach(function (event) {
    if (marketDate && event?.date && event.date !== marketDate) return;
    (Array.isArray(event?.news) ? event.news : []).forEach(function (news) {
      items.push({
        title: news?.title,
        url: news?.url,
        driverType: event?.driverType || "unclear"
      });
    });
  });
  return uniqueNewsItems(items);
}

function newsFromUnifiedEvents(events) {
  const items = [];
  (Array.isArray(events) ? events : []).forEach(function (event) {
    if (String(event?.event_type || "") === "market_move_attribution") return;
    const sources = Array.isArray(event?.sources) ? event.sources : [];
    const source = sources.find(function (item) { return item?.canonical_url || item?.url; }) || sources[0];
    const url = source?.canonical_url || source?.url;
    const title = event?.title || source?.title;
    if (!title || !url) return;
    items.push({
      title,
      url,
      driverType: event?.driverType || "unclear"
    });
  });
  return uniqueNewsItems(items);
}

function mapSimilarDaysToScenario(payload) {
  const summary = payload?.summary || {};
  const candidateCount = Number(summary.candidateCount || 0);
  if (!payload?.target) {
    return { status: candidateCount > 0 ? "ready" : "awaiting_target" };
  }
  if (candidateCount <= 0) return { status: "insufficient_samples" };
  return {
    status: "ready",
    sample: {
      candidateCount,
      maximumCandidateCount: 5,
      isSmallSample: candidateCount < 5
    },
    outcomes: {
      return5d: summary.return5d || {},
      return20d: summary.return20d || {},
      maxDrawdown20d: summary.maxDrawdown20d || {}
    }
  };
}

function observationsForReading(marketDate) {
  const qqq = state.quotes[NASDAQ_BENCHMARK_SYMBOL];
  const qqqChange = qqq && typeof qqq.changePercent === "number" ? qqq.changePercent : null;
  return (Array.isArray(state.observations) ? state.observations : []).filter(function (item) {
    return item?.marketDate === marketDate;
  }).map(function (item) {
    const quote = state.quotes[item.symbol] || null;
    const changePercent = quote && typeof quote.changePercent === "number" ? quote.changePercent : null;
    let alignedWithQqq = null;
    if (changePercent !== null && qqqChange !== null) {
      alignedWithQqq = (changePercent > 0 && qqqChange > 0) || (changePercent < 0 && qqqChange < 0) || (changePercent === 0 && qqqChange === 0);
    }
    return {
      symbol: item.symbol,
      kind: item.kind,
      priority: item.priority,
      alignedWithQqq
    };
  });
}

function assembleHomeBeginnerReadingInput() {
  const marketDate = getNewYorkDate();
  const qqq = state.quotes[NASDAQ_BENCHMARK_SYMBOL];
  const mags = state.quotes[MAG7_ETF_SYMBOL];
  const driverBySymbol = {};
  (state.marketEvents || []).forEach(function (event) {
    if (event?.date === marketDate && event?.symbol) driverBySymbol[event.symbol] = event.driverType || "unclear";
  });
  return {
    marketDate,
    mode: beginnerReadingModeForDate(marketDate),
    qqqChangePercent: qqq && typeof qqq.changePercent === "number" ? qqq.changePercent : null,
    magsChangePercent: mags && typeof mags.changePercent === "number" ? mags.changePercent : null,
    volatilityLevel: null,
    components: getMag7RelativeRanking().map(function (entry) {
      return {
        symbol: entry.symbol,
        changePercent: entry.changePercent,
        relativeToQqq: entry.relative,
        driverType: driverBySymbol[entry.symbol] || "unclear"
      };
    }),
    news: newsFromMarketEvents(state.marketEvents, marketDate),
    earnings: (state.upcomingEarnings.events || []).map(function (event) {
      return {
        symbol: event.symbol,
        marketDate: event.marketDate,
        status: event.status,
        fiscalPeriod: event.fiscalPeriod
      };
    }),
    scenario: state.currentScenario.value || { status: "awaiting_target" },
    observations: observationsForReading(marketDate)
  };
}

function assembleCalendarBeginnerReadingInput() {
  const date = state.marketCalendar.selectedDate;
  const detail = state.marketCalendar.detail;
  const day = detail?.day;
  const qqq = day?.qqq;
  return {
    marketDate: date || getNewYorkDate(),
    mode: beginnerReadingModeForDate(date),
    qqqChangePercent: qqq && typeof qqq.changePercent === "number" ? qqq.changePercent : null,
    magsChangePercent: null,
    volatilityLevel: qqq?.volatilityLevel || null,
    components: [],
    news: newsFromUnifiedEvents(detail?.events),
    earnings: (Array.isArray(detail?.earningsEvents) ? detail.earningsEvents : []).map(function (event) {
      return {
        symbol: event.symbol,
        marketDate: event.marketDate,
        status: event.status,
        fiscalPeriod: event.fiscalPeriod
      };
    }),
    scenario: mapSimilarDaysToScenario(state.marketCalendar.similarity),
    observations: observationsForReading(date)
  };
}

function renderHomeBeginnerReading() {
  if (!els.beginnerReadingHome) return;
  els.beginnerReadingHome.innerHTML = renderBeginnerReadingMarkup(getBeginnerReadingView(state.beginnerReading.home, "home"));
  injectDailyConcept(els.beginnerReadingHome);
  annotateGlossaryInReading(els.beginnerReadingHome);
}

// Insert a small "concept of the day" card into the guided-reading panel so a
// beginner learns one term daily even without generating the market reading.
function injectDailyConcept(container) {
  if (!container || container.querySelector(".daily-concept")) return;
  const concept = getDailyConcept(getNewYorkDate());
  if (!concept) return;
  const anchor = container.querySelector(".beginner-reading-actions") || container.querySelector(".beginner-reading-hint");
  if (!anchor) return;
  const card = document.createElement("div");
  card.className = "daily-concept";
  card.innerHTML = [
    '<div class="daily-concept-head"><span>📚 每日一课</span><b>' + escapeHtml(concept.title) + "</b></div>",
    "<p>" + escapeHtml(concept.body) + "</p>"
  ].join("");
  anchor.insertAdjacentElement("afterend", card);
}

function renderCalendarBeginnerReading() {
  if (!els.calendarBeginnerReading) return;
  els.calendarBeginnerReading.innerHTML = renderBeginnerReadingMarkup(getBeginnerReadingView(state.beginnerReading.calendar, "day"));
  annotateGlossaryInReading(els.calendarBeginnerReading);
}

// Annotate glossary terms inside already-rendered reading paragraphs. Operates on
// each paragraph's text so we never break existing markup or citation links.
function annotateGlossaryInReading(container) {
  if (!container) return;
  container.querySelectorAll(".beginner-reading-section p").forEach(function (paragraph) {
    if (paragraph.querySelector(".glossary-term")) return;
    const annotated = annotateGlossaryTerms(paragraph.textContent, escapeHtml);
    if (annotated !== escapeHtml(paragraph.textContent)) paragraph.innerHTML = annotated;
  });
}

function generateHomeBeginnerReading() {
  const input = assembleHomeBeginnerReadingInput();
  state.beginnerReading.homeInput = input;
  state.beginnerReading.home = buildBeginnerReading(input, { now: new Date() });
  renderHomeBeginnerReading();
}

async function generateCalendarBeginnerReading() {
  const date = state.marketCalendar.selectedDate;
  if (date && (!state.marketCalendar.detail || state.marketCalendar.detail.day?.date !== date)) {
    await refreshMarketDayDetail(date);
  }
  if (date && !state.marketCalendar.similarity && !state.marketCalendar.similarityError) {
    await refreshSimilarDays(date);
  }
  const input = assembleCalendarBeginnerReadingInput();
  state.beginnerReading.calendarInput = input;
  state.beginnerReading.calendar = buildBeginnerReading(input, { now: new Date() });
  state.beginnerReading.calendarDate = date || "";
  renderCalendarBeginnerReading();
}

function handleBeginnerReadingAction(event, variant) {
  const action = event.target.closest("[data-beginner-reading-action]")?.getAttribute("data-beginner-reading-action");
  if (action === "collapse") {
    if (variant === "day") {
      state.beginnerReading.calendar = null;
      state.beginnerReading.calendarInput = null;
      renderCalendarBeginnerReading();
    } else {
      state.beginnerReading.home = null;
      state.beginnerReading.homeInput = null;
      renderHomeBeginnerReading();
    }
    return;
  }
  if (action === "interpret" || action === "polish") {
    openBeginnerReadingInterpretConfirm(variant);
    return;
  }
  if (action === "interpret-cancel") {
    cancelBeginnerReadingInterpret(variant);
    return;
  }
  if (action === "interpret-confirm") {
    void interpretBeginnerReading(variant);
    return;
  }
  if (action !== "generate") return;
  if (variant === "day") void generateCalendarBeginnerReading();
  else generateHomeBeginnerReading();
}

function interpretErrorMessage(result) {
  if (result?.reason === "disabled") return "当前未开启 AI 解读，上面的五段事实仍在。";
  if (result?.reason === "daily_request_limit") return "今日解读次数已用完，上面的五段事实仍在。";
  if (result?.reason === "invalid_reading_input") return "当前解读输入不完整，上面的五段事实仍在。";
  return "AI 解读未通过校验，上面的五段事实仍在。";
}

function currentBeginnerReading(variant) {
  return variant === "day" ? state.beginnerReading.calendar : state.beginnerReading.home;
}

function renderBeginnerReading(variant) {
  if (variant === "day") renderCalendarBeginnerReading();
  else renderHomeBeginnerReading();
}

function openBeginnerReadingInterpretConfirm(variant) {
  const current = currentBeginnerReading(variant);
  if (!current || current.interpretState === "loading") return;
  current.interpretState = "confirm";
  current.interpretError = null;
  renderBeginnerReading(variant);
}

function cancelBeginnerReadingInterpret(variant) {
  const current = currentBeginnerReading(variant);
  if (!current || current.interpretState === "loading") return;
  const hasInterpretation = current.interpretation && Array.isArray(current.interpretation.paragraphs) && current.interpretation.paragraphs.length;
  current.interpretState = hasInterpretation ? "applied" : null;
  current.interpretError = null;
  renderBeginnerReading(variant);
}

async function interpretBeginnerReading(variant) {
  const isDay = variant === "day";
  const current = isDay ? state.beginnerReading.calendar : state.beginnerReading.home;
  const input = isDay ? state.beginnerReading.calendarInput : state.beginnerReading.homeInput;
  if (!current || !input || current.interpretState === "loading") return;
  current.interpretState = "loading";
  current.interpretError = null;
  current.interpretation = null;
  if (isDay) renderCalendarBeginnerReading();
  else renderHomeBeginnerReading();
  try {
    const response = await fetch("./api/beginner-reading/polish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input })
    });
    const result = await response.json().catch(function () { return {}; });
    const paragraphs = result && result.interpretation && Array.isArray(result.interpretation.paragraphs)
      ? result.interpretation.paragraphs
      : [];
    if (result && result.interpreted && paragraphs.length) {
      current.interpretState = "applied";
      current.interpretError = null;
      current.interpretation = result.interpretation;
    } else {
      current.interpretState = "failed";
      current.interpretError = interpretErrorMessage(result);
    }
  } catch (_error) {
    current.interpretState = "failed";
    current.interpretError = "AI 解读请求失败，上面的五段事实仍在。";
  }
  if (isDay) renderCalendarBeginnerReading();
  else renderHomeBeginnerReading();
}

function getMag7RelativeRanking() {
  return getMag7Members().map(function (entry) {
    const changePercent = entry.quote && typeof entry.quote.changePercent === "number" ? entry.quote.changePercent : null;
    const relative = getRelativeToBenchmark(entry.item.symbol);
    return {
      symbol: entry.item.symbol,
      displayName: entry.item.displayName,
      changePercent,
      relative
    };
  }).filter(function (entry) {
    return entry.relative !== null && entry.changePercent !== null;
  }).sort(function (left, right) {
    return Number(right.relative) - Number(left.relative);
  });
}

function fillDrawdownCell(cell, item, quote) {
  const drawdown = getDrawdownPercent(item, quote);
  cell.classList.remove("positive", "negative", "neutral");

  if (drawdown === null) {
    cell.textContent = "--";
    cell.classList.add("neutral");
    cell.title = "等待更多价格数据后开始计算";
    return;
  }

  cell.textContent = formatUnsignedPercent(drawdown);
  cell.classList.add(drawdown === 0 ? "neutral" : "negative");
  const peak = state.usPeaks[item.symbol];
  cell.title = peak ? "跟踪峰值 " + formatNumber(peak.peakPrice) : "";
}

function fillRelativeCell(cell, item, quote) {
  if (!cell) return;
  const relative = getRelativeToBenchmark(item.symbol);
  cell.classList.remove("positive", "negative", "neutral");

  if (relative === null) {
    cell.textContent = "--";
    cell.classList.add("neutral");
    cell.title = "等待 QQQ 与个股行情后计算";
    return;
  }

  cell.textContent = formatSigned(relative) + "%";
  cell.classList.add(relative > 0 ? "positive" : relative < 0 ? "negative" : "neutral");
  cell.title = "当日涨跌相对 QQQ：" + formatSigned(relative) + "%";
}

function fillAdviceCell(cell, item, quote) {
  const signal = getStrategySignal(item, quote);
  cell.classList.remove("positive", "negative", "neutral");

  if (!signal) {
    cell.textContent = "观察";
    cell.classList.add("neutral");
    return;
  }

  cell.textContent = "回撤≥" + signal.drawdown + "% 卖出 " + signal.sellPercent + "%";
  cell.classList.add("negative");
}

function getTargetInfo(item, quote) {
  const target = Number(item?.targetPrice);
  const price = Number(quote?.price);
  if (!Number.isFinite(target) || target <= 0 || !Number.isFinite(price) || price <= 0) {
    return null;
  }

  const ref = Number(quote?.previousClose);
  const baseline = Number.isFinite(ref) && ref > 0 ? ref : price;
  const direction = target >= baseline ? "up" : "down";
  const hit = direction === "up" ? price >= target : price <= target;
  const distancePercent = Number((((target - price) / price) * 100).toFixed(2));
  return { target, price, direction, hit, distancePercent };
}

function fillTargetCell(row, cell, item, quote) {
  if (!cell) return;
  const input = cell.querySelector(".target-input");
  const distanceNode = cell.querySelector(".target-distance");

  input.setAttribute("data-symbol", item.symbol);
  input.value = item.targetPrice === null || item.targetPrice === undefined ? "" : String(item.targetPrice);

  distanceNode.classList.remove("positive", "negative", "neutral");
  if (row) row.classList.remove("target-hit");

  const info = getTargetInfo(item, quote);
  if (!info) {
    distanceNode.textContent = item.targetPrice ? "等待行情" : "";
    distanceNode.classList.add("neutral");
    return;
  }

  if (info.hit) {
    distanceNode.textContent = info.direction === "up" ? "✓ 已突破" : "✓ 已跌破";
    distanceNode.classList.add(info.direction === "up" ? "positive" : "negative");
    if (row) row.classList.add("target-hit");
    return;
  }

  distanceNode.textContent = "距 " + formatSigned(info.distancePercent) + "%";
  distanceNode.classList.add("neutral");
}

function checkTargetNotifications() {
  const canNotify = state.preferences.notifyOnTarget
    && typeof Notification !== "undefined"
    && Notification.permission === "granted";

  for (const item of state.items) {
    const quote = state.quotes[item.symbol];
    const info = getTargetInfo(item, quote);

    if (!info || !info.hit) {
      state.targetHits.delete(item.symbol);
      continue;
    }

    if (state.targetHits.has(item.symbol)) continue;
    state.targetHits.add(item.symbol);

    if (canNotify) {
      const name = quote && quote.name ? quote.name : item.displayName;
      new Notification("到价提醒 · " + item.symbol, {
        body: name + " 现价 " + formatNumber(info.price) + "，已" + (info.direction === "up" ? "突破" : "跌破") + "目标 " + formatNumber(info.target)
      });
    }
  }
}

function createMobileCard(item, quote) {
  const card = document.createElement("article");
  card.className = "mobile-card";

  const toneClass = !quote || quote.changePercent === null ? "neutral" : quote.changePercent > 0 ? "positive" : quote.changePercent < 0 ? "negative" : "neutral";
  const percentText = quote && quote.changePercent !== null ? formatSigned(quote.changePercent) + "%" : "--";
  const changeText = quote && quote.change !== null ? formatSigned(quote.change) : "--";
  const priceText = quote && quote.price !== null ? formatNumber(quote.price) : "--";
  const displayName = quote && quote.name ? quote.name : item.displayName;
  const drawdown = getDrawdownPercent(item, quote);
  const drawdownText = drawdown === null ? "--" : formatUnsignedPercent(drawdown);
  const drawdownTone = drawdown === null || drawdown === 0 ? "neutral" : "negative";
  const strategySignal = getStrategySignal(item, quote);
  const strategyText = strategySignal
    ? "建议：回撤≥" + strategySignal.drawdown + "%，卖出 " + strategySignal.sellPercent + "%"
    : "建议：继续观察";
  const strategyTone = strategySignal ? "negative" : "neutral";
  const targetInfo = getTargetInfo(item, quote);
  const holdingMeta = renderHoldingMeta(item, quote);
  const targetValue = item.targetPrice === null || item.targetPrice === undefined ? "" : String(item.targetPrice);
  let targetText;
  let targetTone;
  if (!targetInfo) {
    targetText = item.targetPrice ? "等待行情" : "未设置";
    targetTone = "neutral";
  } else if (targetInfo.hit) {
    targetText = targetInfo.direction === "up" ? "✓ 已突破" : "✓ 已跌破";
    targetTone = targetInfo.direction === "up" ? "positive" : "negative";
  } else {
    targetText = "距 " + formatSigned(targetInfo.distancePercent) + "%";
    targetTone = "neutral";
  }
  if (targetInfo && targetInfo.hit) {
    card.classList.add("target-hit");
  }

  card.innerHTML = [
    '<div class="mobile-card-top">',
    '<div class="stock-cell"><strong class="stock-symbol">' + escapeHtml(item.symbol) + '</strong><span class="stock-name">' + escapeHtml(displayName) + '</span></div>',
    '<div class="mobile-side-tags"><span class="market-badge">' + escapeHtml(quote && quote.market ? quote.market : "--") + '</span><span class="group-badge">' + escapeHtml(item.group) + '</span></div>',
    '</div>',
    '<div class="mobile-position">' + holdingMeta + '</div>',
    '<div class="mobile-metrics">',
    '<div><span class="muted">最新价</span><strong>' + priceText + '</strong></div>',
    '<div><span class="muted">涨跌额</span><strong class="' + toneClass + '">' + changeText + '</strong></div>',
    '<div><span class="muted">涨跌幅</span><strong class="' + toneClass + '">' + percentText + '</strong></div>',
    '<div><span class="muted">昨收 / 今开</span><strong>' + formatPair(quote && quote.previousClose, quote && quote.open) + '</strong></div>',
    '<div><span class="muted">日内区间</span><strong>' + formatRange(quote && quote.low, quote && quote.high) + '</strong></div>',
    '<div><span class="muted">更新时间</span><strong>' + formatQuoteTime(quote && quote.updatedAt) + '</strong></div>',
    '</div>',
    '<p class="mobile-drawdown"><span class="muted">较峰值回撤</span> <strong class="' + drawdownTone + '">' + drawdownText + '</strong></p>',
    '<p class="mobile-drawdown"><span class="muted">止盈建议</span> <strong class="' + strategyTone + '">' + strategyText + '</strong></p>',
    '<p class="mobile-drawdown mobile-target"><span class="muted">目标价</span> <input type="number" class="target-input" data-symbol="' + escapeHtml(item.symbol) + '" value="' + escapeHtml(targetValue) + '" step="0.01" min="0" inputmode="decimal" placeholder="设目标" /> <strong class="' + targetTone + '">' + targetText + '</strong></p>',
    '<div class="mobile-chart"></div>',
    '<p class="mobile-note">' + escapeHtml(item.note || "暂无备注") + '</p>',
    '<div class="mobile-actions"><button type="button" class="btn btn-ghost analyze-btn" data-analyze-symbol="' + escapeHtml(item.symbol) + '">分析</button><button type="button" class="btn btn-ghost remove-btn" data-symbol="' + escapeHtml(item.symbol) + '">删除</button></div>'
  ].join("");

  renderSparkline(card.querySelector(".mobile-chart"), quote && quote.sparkline ? quote.sparkline : [], quote && quote.changePercent !== null ? quote.changePercent : 0);
  return card;
}

function renderDetailOverlay() {
  const detail = state.detail;
  if (!els.detailOverlay) return;

  if (!detail.symbol) {
    els.detailOverlay.classList.add("hidden");
    els.detailOverlay.innerHTML = "";
    return;
  }

  els.detailOverlay.classList.remove("hidden");

  if (detail.loading) {
    els.detailOverlay.innerHTML = [
      '<div class="detail-backdrop" data-close-detail="true"></div>',
      '<section class="detail-modal">',
      '<div class="detail-head"><div><p class="eyebrow">Stock Detail</p><h2>加载中</h2></div><button type="button" class="btn btn-ghost" data-close-detail="true">关闭</button></div>',
      '<p class="muted">正在拉取股票详情、估值和近期资讯…</p>',
      "</section>"
    ].join("");
    return;
  }

  if (detail.error) {
    els.detailOverlay.innerHTML = [
      '<div class="detail-backdrop" data-close-detail="true"></div>',
      '<section class="detail-modal">',
      '<div class="detail-head"><div><p class="eyebrow">Stock Detail</p><h2>' + escapeHtml(detail.symbol) + '</h2></div><button type="button" class="btn btn-ghost" data-close-detail="true">关闭</button></div>',
      '<p class="negative">' + escapeHtml(detail.error) + '</p>',
      "</section>"
    ].join("");
    return;
  }

  const data = detail.data;
  if (!data) return;

  const reports = Array.isArray(data.reports) ? data.reports : [];
  const metrics = Array.isArray(data.metrics) ? data.metrics : [];
  const decision = data.decision && typeof data.decision === "object" ? data.decision : null;
  els.detailOverlay.innerHTML = [
    '<div class="detail-backdrop" data-close-detail="true"></div>',
    '<section class="detail-modal">',
    '<div class="detail-head">',
    '<div><p class="eyebrow">Stock Detail</p><h2>' + escapeHtml(data.name || data.symbol) + " · " + escapeHtml(data.symbol) + '</h2><p class="muted">' + escapeHtml(data.market || "") + " ｜ " + escapeHtml(data.summary || data.note || "") + '</p></div>',
    '<button type="button" class="btn btn-ghost" data-close-detail="true">关闭</button>',
    "</div>",
    decision ? renderDecisionSection(decision) : "",
    '<div class="detail-grid">',
    metrics.map(function (entry) {
      return renderDetailMetric(entry?.label || "--", entry?.value, entry?.suffix || "");
    }).join(""),
    "</div>",
    '<section class="detail-section"><h3>' + escapeHtml(data.itemsTitle || "近期资讯") + "</h3>",
    reports.length
      ? reports
          .map(function (report) {
            const linkHtml = report.url
              ? '<a href="' + escapeHtml(report.url) + '" target="_blank" rel="noreferrer">查看</a>'
              : '<span class="muted">无链接</span>';
            return [
              '<article class="report-item">',
              '<strong>' + escapeHtml(report.title) + "</strong>",
              '<div class="report-meta"><span>' + escapeHtml(report.institution || "未知机构") + '</span><span>' + escapeHtml(report.rating || "--") + '</span><span>' + escapeHtml(report.reportDate || "--") + "</span>" + linkHtml + "</div>",
              "</article>"
            ].join("");
          })
          .join("")
      : '<p class="muted">' + escapeHtml(data.itemsEmptyText || "暂无近期资讯。") + "</p>",
    "</section>",
    '<section class="detail-section"><h3>数据来源</h3><p class="muted">' + escapeHtml((data.sourceNames || []).join(" / ")) + "。 " + escapeHtml(data.note || "") + "</p></section>",
    "</section>"
  ].join("");
}

function renderDecisionSection(decision) {
  const score = Number.isFinite(Number(decision.score)) ? Number(decision.score) : null;
  const stance = decision.stance || "中性观察";
  const summary = decision.summary || "";
  const signals = Array.isArray(decision.signals) ? decision.signals : [];
  const caveats = Array.isArray(decision.caveats) ? decision.caveats : [];

  return [
    '<section class="detail-section decision-section">',
    '<div class="decision-hero">',
    '<div class="decision-score-wrap">',
    '<span class="muted">结构化观察分</span>',
    '<strong class="decision-score">' + (score === null ? "--" : String(score)) + "</strong>",
    "</div>",
    '<div class="decision-copy">',
    '<h3>' + escapeHtml(stance) + "</h3>",
    '<p class="muted">' + escapeHtml(summary) + "</p>",
    "</div>",
    "</div>",
    signals.length
      ? '<div class="decision-signals">' + signals.map(renderDecisionSignal).join("") + "</div>"
      : "",
    caveats.length
      ? '<div class="decision-caveats">' + caveats.map(function (entry) {
          return '<p class="muted">- ' + escapeHtml(entry) + "</p>";
        }).join("") + "</div>"
      : "",
    "</section>"
  ].join("");
}

function renderDecisionSignal(signal) {
  const tone = signal?.tone === "positive" || signal?.tone === "negative" ? signal.tone : "neutral";
  return [
    '<article class="decision-signal ' + tone + '">',
    '<span class="muted">' + escapeHtml(signal?.label || "--") + "</span>",
    '<strong>' + escapeHtml(signal?.text || "--") + "</strong>",
    "</article>"
  ].join("");
}

function renderDetailMetric(label, value, suffix) {
  const display = Number.isFinite(Number(value)) ? formatNumber(Number(value)) + suffix : "--";
  return '<article class="detail-metric"><span class="muted">' + label + "</span><strong>" + display + "</strong></article>";
}

function renderStats(rows) {
  let up = 0;
  let down = 0;
  let flat = 0;

  for (const item of rows) {
    const quote = state.quotes[item.symbol];
    if (!quote || quote.changePercent === null || quote.changePercent === 0) {
      flat += 1;
    } else if (quote.changePercent > 0) {
      up += 1;
    } else {
      down += 1;
    }
  }

  els.countStat.textContent = String(rows.length);
  els.upStat.textContent = String(up);
  els.downStat.textContent = String(down);
  els.flatStat.textContent = String(flat);
}

function renderActionQueue() {
  if (!els.actionQueueBody) return;
  const entries = buildActionQueue();

  if (!state.items.length) {
    els.actionQueueBody.innerHTML = [
      '<article class="action-queue-empty">',
      '<strong>先添加 QQQ、MAGS 或七巨头</strong>',
      '<p class="muted">添加后这里会按回撤、目标价、相对 QQQ 和当日跌幅整理今日信号。</p>',
      "</article>"
    ].join("");
    return;
  }

  if (!entries.length) {
    els.actionQueueBody.innerHTML = [
      '<article class="action-queue-empty">',
      '<strong>当前没有高优先级处理项</strong>',
      '<p class="muted">规则没有触发时，这里会保持安静。刷新行情后会重新计算。</p>',
      "</article>"
    ].join("");
    return;
  }

  els.actionQueueBody.innerHTML = entries.slice(0, 6).map(renderActionQueueCard).join("");
}

function renderPersonalObservations() {
  if (!els.observationsBody || !els.observationsHint) return;

  const observations = state.observations.slice(0, 8);
  els.observationsHint.textContent = observations.length
    ? "行情刷新后自动保留触发时的价格事实与个人阈值，最多 90 天；它不是买卖指令。"
    : "刷新行情后，达到个人回撤纪律、目标价或显著弱势时会自动留下可回看记录。";

  if (!observations.length) {
    els.observationsBody.innerHTML = [
      '<article class="personal-observation-empty">',
      '<strong>还没有自动观察记录</strong>',
      '<p class="muted">添加目标价或回撤规则后刷新行情；记录只在条件真实触发时创建。</p>',
      "</article>"
    ].join("");
    return;
  }

  els.observationsBody.innerHTML = observations.map(renderPersonalObservationCard).join("");
}

function renderPersonalObservationCard(entry) {
  const kindLabels = {
    drawdown_rule: "回撤纪律",
    target_hit: "目标已到",
    target_near: "临近目标",
    relative_weakness: "相对弱势",
    daily_drop: "单日波动"
  };
  const tone = entry.kind === "target_hit" && entry.metrics?.targetDirection === "up"
    ? "positive"
    : entry.kind === "target_near" ? "neutral" : "negative";
  const capturedAt = new Date(entry.capturedAt);
  const timeText = Number.isFinite(capturedAt.getTime()) ? formatDualMarketTime(entry.capturedAt) : "时间未知";

  return [
    '<article class="personal-observation-card ' + tone + '">',
    '<div class="personal-observation-head"><span>' + escapeHtml(kindLabels[entry.kind] || "观察") + '</span><strong>' + escapeHtml(entry.symbol) + "</strong></div>",
    '<h3>' + escapeHtml(entry.title) + "</h3>",
    '<p class="personal-observation-name">' + escapeHtml(entry.displayName || entry.symbol) + "</p>",
    '<p class="personal-observation-detail">' + escapeHtml(entry.detail) + "</p>",
    '<div class="personal-observation-foot"><time datetime="' + escapeHtml(entry.capturedAt) + '">' + escapeHtml(formatMarketDate(entry.marketDate)) + " · " + escapeHtml(timeText) + '</time><span class="personal-observation-actions"><button type="button" class="btn btn-ghost" data-draft-decision="' + escapeHtml(entry.symbol) + '" data-draft-name="' + escapeHtml(entry.displayName || entry.symbol) + '" data-draft-observation="' + escapeHtml(entry.id) + '" data-draft-market-date="' + escapeHtml(entry.marketDate) + '">记录决策</button><button type="button" class="btn btn-ghost" data-analyze-symbol="' + escapeHtml(entry.symbol) + '">查看分析</button></span></div>',
    "</article>"
  ].join("");
}

const DECISION_ACTION_LABELS = {
  bought: "买入",
  added: "加仓",
  trimmed: "减仓",
  sold: "清仓",
  hold: "继续持有",
  watch: "观望",
  skip: "放弃"
};

const DECISION_ACTION_TONE = {
  bought: "positive",
  added: "positive",
  hold: "neutral",
  watch: "neutral",
  trimmed: "negative",
  sold: "negative",
  skip: "negative"
};

const DECISION_OUTCOME_LABELS = {
  pending: "待复盘",
  worked: "结果符合",
  mixed: "喜忧参半",
  wrong: "判断有误"
};

function renderDecisionLog() {
  if (!els.decisionLogBody || !els.decisionLogHint) return;

  const logs = getActiveDecisionLogs(state.decisionLogs).slice(0, 12);
  renderDecisionReview();
  els.decisionLogHint.textContent = logs.length
    ? "只保存你已经做过的决定与理由，随账号云同步；系统不生成任何买卖建议。"
    : "在上方表单或某条观察记录上记录你的实际决定与理由，之后可补录结果复盘。";

  if (!logs.length) {
    els.decisionLogBody.innerHTML = [
      '<article class="decision-log-empty">',
      '<strong>还没有决策记录</strong>',
      '<p class="muted">选择标的与动作、写下理由后提交；也可以从“自动观察记录”卡片一键起草。</p>',
      "</article>"
    ].join("");
    return;
  }

  els.decisionLogBody.innerHTML = logs.map(renderDecisionLogCard).join("");
}

function renderDecisionReview() {
  if (!els.decisionReviewBody) return;
  const review = buildDecisionReview(state.decisionLogs);
  if (!review.total) {
    els.decisionReviewBody.innerHTML = "";
    return;
  }
  const actionSummary = review.actions.slice(0, 4).map(function (item) {
    return escapeHtml(DECISION_ACTION_LABELS[item.key] || item.key) + " " + item.total + " 条";
  }).join(" · ");
  const symbolSummary = review.symbols.slice(0, 3).map(function (item) {
    return '<li><strong>' + escapeHtml(item.key) + "</strong><span>" + item.total + " 条记录 · 已复盘 " + item.reviewed + "</span></li>";
  }).join("");
  els.decisionReviewBody.innerHTML = [
    '<section class="decision-review" aria-label="个人复盘统计">',
    '<div class="decision-review-head"><div><p class="eyebrow">PERSONAL REVIEW</p><h3>个人复盘概览</h3></div><p>仅汇总你亲自补录的记录，不评价策略，也不生成下一步动作。</p></div>',
    '<div class="decision-review-metrics">',
    renderDecisionReviewMetric("已记录", review.total),
    renderDecisionReviewMetric("待复盘", review.outcomes.pending),
    renderDecisionReviewMetric("已补录结果", review.reviewed),
    renderDecisionReviewMetric("结果符合", review.outcomes.worked),
    "</div>",
    '<div class="decision-review-foot"><p><strong>记录动作：</strong>' + actionSummary + "</p>",
    symbolSummary ? '<ul class="decision-review-symbols">' + symbolSummary + "</ul>" : "",
    "</div>",
    renderDecisionComparisonSummary(review.comparisons),
    "</section>"
  ].join("");
}

function renderDecisionReviewMetric(label, value) {
  return '<div class="decision-review-metric"><span>' + escapeHtml(label) + "</span><strong>" + escapeHtml(String(value)) + "</strong></div>";
}

function renderDecisionComparisonSummary(comparisons) {
  const value = comparisons || {};
  if (!value.completed) return '<p class="decision-review-context muted">补录结果后，如记录时与补录时都留有快照，这里会显示前后价格和持仓的事实对照。</p>';
  if (!value.snapshotComparable) return '<p class="decision-review-context muted">已有 ' + Number(value.completed) + ' 条补录结果，但尚无前后都完整的快照可做事实对照。旧记录不会被猜测性回填。</p>';
  const priceText = value.priceComparable
    ? '价格对照 ' + Number(value.priceComparable) + ' 条（后价上涨 ' + Number(value.priceUp) + ' / 下跌 ' + Number(value.priceDown) + ' / 不变 ' + Number(value.priceFlat) + '）'
    : "暂无前后价格对照";
  const sharesText = value.sharesComparable ? '持仓对照 ' + Number(value.sharesComparable) + " 条" : "暂无前后持仓对照";
  return '<p class="decision-review-context"><strong>前后快照：</strong>' + escapeHtml(priceText + " · " + sharesText) + "。仅描述记录事实，不评价策略。</p>";
}

function renderDecisionLogCard(entry) {
  const actionLabel = DECISION_ACTION_LABELS[entry.action] || entry.action;
  const tone = DECISION_ACTION_TONE[entry.action] || "neutral";
  const updatedAt = new Date(entry.updatedAt);
  const timeText = Number.isFinite(updatedAt.getTime()) ? formatDualMarketTime(entry.updatedAt) : "时间未知";
  const rationale = entry.rationale
    ? '<p class="decision-log-detail">' + escapeHtml(entry.rationale) + "</p>"
    : '<p class="decision-log-detail muted">（未填写理由）</p>';
  const linked = entry.linkedObservationId
    ? '<p class="decision-log-linked muted">关联观察：' + escapeHtml(entry.linkedObservationId) + "</p>"
    : "";
  const outcomeLabel = DECISION_OUTCOME_LABELS[entry.outcome] || DECISION_OUTCOME_LABELS.pending;
  const outcomeNote = entry.outcomeNote
    ? '<p class="decision-log-outcome-note">' + escapeHtml(entry.outcomeNote) + "</p>"
    : "";
  const decisionContext = renderDecisionSnapshot(entry.snapshot, "记录时");
  const outcomeContext = entry.outcome !== "pending" ? renderDecisionSnapshot(entry.outcomeSnapshot, "补录时") : "";
  const snapshotComparison = renderDecisionSnapshotComparison(entry);

  return [
    '<article class="decision-log-card ' + tone + '" data-decision-id="' + escapeHtml(entry.id) + '">',
    '<div class="decision-log-head"><span>' + escapeHtml(actionLabel) + '</span><strong>' + escapeHtml(entry.symbol) + "</strong></div>",
    '<p class="decision-log-name">' + escapeHtml(entry.displayName || entry.symbol) + "</p>",
    rationale,
    linked,
    decisionContext,
    '<div class="decision-log-outcome outcome-' + escapeHtml(entry.outcome) + '"><span>结果：' + escapeHtml(outcomeLabel) + "</span></div>",
    outcomeNote,
    outcomeContext,
    snapshotComparison,
    '<div class="decision-log-foot"><time datetime="' + escapeHtml(entry.updatedAt) + '">' + escapeHtml(formatMarketDate(entry.marketDate)) + " · " + escapeHtml(timeText) + '</time><span class="decision-log-actions"><button type="button" class="btn btn-ghost" data-decision-outcome="' + escapeHtml(entry.id) + '">补录结果</button><button type="button" class="btn btn-ghost" data-analyze-symbol="' + escapeHtml(entry.symbol) + '">查看分析</button><button type="button" class="btn btn-ghost" data-decision-delete="' + escapeHtml(entry.id) + '">删除</button></span></div>',
    "</article>"
  ].join("");
}

function renderDecisionSnapshotComparison(entry) {
  const comparison = buildDecisionSnapshotComparison(entry);
  if (!comparison) return "";
  const details = [];
  if (comparison.price) {
    const percent = Number.isFinite(Number(comparison.price.changePercent))
      ? "（" + formatSigned(comparison.price.changePercent) + "%）"
      : "";
    details.push("价格 " + formatMoney(comparison.price.from) + " → " + formatMoney(comparison.price.to) + " · " + formatMoneySigned(comparison.price.change) + percent);
  }
  if (comparison.shares) details.push("股数 " + formatShareCount(comparison.shares.from) + " → " + formatShareCount(comparison.shares.to) + " · " + formatSignedShareCount(comparison.shares.change));
  if (comparison.costBasis) details.push("成本 " + formatMoney(comparison.costBasis.from) + " → " + formatMoney(comparison.costBasis.to));
  if (!details.length) return "";
  return '<p class="decision-log-context decision-log-comparison"><strong>前后事实：</strong>' + escapeHtml(details.join(" ｜ ")) + "</p>";
}

function renderDecisionSnapshot(snapshot, label) {
  if (!snapshot || typeof snapshot !== "object") {
    return label === "记录时" ? '<p class="decision-log-context muted">这条记录没有可用的价格或持仓快照。</p>' : "";
  }
  // Guard against null/undefined/"" — Number(null) and Number("") are 0, which
  // Number.isFinite accepts, so an un-captured field would render as a fake 0.
  const hasNumber = function (value) {
    return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
  };
  const details = [];
  if (hasNumber(snapshot.price)) details.push("价格 " + formatNumber(snapshot.price));
  if (hasNumber(snapshot.changePercent)) details.push("日变 " + formatSigned(snapshot.changePercent) + "%");
  if (hasNumber(snapshot.peakPrice)) details.push("峰值 " + formatNumber(snapshot.peakPrice));
  if (hasNumber(snapshot.shares)) details.push("股数 " + formatShareCount(snapshot.shares));
  if (hasNumber(snapshot.costBasis)) details.push("成本 " + formatMoney(snapshot.costBasis));
  if (snapshot.holdingType) details.push(describeHoldingType(snapshot.holdingType));
  if (!details.length) return "";
  return '<p class="decision-log-context"><strong>' + escapeHtml(label) + "：</strong>" + escapeHtml(details.join(" · ")) + "</p>";
}

function findDisplayName(symbol) {
  const item = (state.items || []).find(function (entry) { return entry.symbol === symbol; });
  if (item) return item.displayName || symbol;
  const quote = state.quotes[symbol];
  return (quote && quote.name) || symbol;
}

function draftDecisionFromObservation(button) {
  if (!els.decisionLogForm) return;
  const symbol = String(button.getAttribute("data-draft-decision") || "").trim().toUpperCase();
  if (!symbol) return;
  if (els.decisionSymbolInput) els.decisionSymbolInput.value = symbol;
  if (els.decisionLinkedInput) els.decisionLinkedInput.value = String(button.getAttribute("data-draft-observation") || "");
  if (els.decisionActionInput && !els.decisionActionInput.value) els.decisionActionInput.value = "watch";
  revealPanel(els.decisionLogForm, els.decisionRationaleInput);
}

function handleDecisionLogSubmit(event) {
  event.preventDefault();
  const symbol = String(els.decisionSymbolInput?.value || "").trim().toUpperCase();
  const action = String(els.decisionActionInput?.value || "").trim();
  if (!symbol || !DECISION_LOG_ACTIONS.has(action)) {
    setDecisionLogHint("请先选择标的与动作再提交。");
    return;
  }

  const now = new Date();
  const entry = createDecisionLog({
    marketDate: getNewYorkDate(now),
    symbol,
    displayName: findDisplayName(symbol),
    action,
    rationale: els.decisionRationaleInput?.value || "",
    linkedObservationId: els.decisionLinkedInput?.value || "",
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
    snapshot: buildCurrentDecisionSnapshot(symbol, now)
  });
  if (!entry) {
    setDecisionLogHint("提交内容无法保存，请检查标的与动作。");
    return;
  }

  state.decisionLogs = mergeDecisionLogs(state.decisionLogs, [entry]);
  persist();
  renderDecisionLog();
  els.decisionLogForm.reset();
  if (els.decisionLinkedInput) els.decisionLinkedInput.value = "";
}

function setDecisionLogHint(message) {
  if (els.decisionLogHint) els.decisionLogHint.textContent = message;
}

function removeDecisionLog(id) {
  const key = String(id || "");
  if (!key) return;
  const entry = getActiveDecisionLogs(state.decisionLogs).find(function (item) { return item.id === key; });
  if (!entry) return;
  if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm("删除这条决策记录？")) return;
  const tombstone = deleteDecisionLog(entry, new Date());
  if (!tombstone) return;
  state.decisionLogs = mergeDecisionLogs(state.decisionLogs, [tombstone]);
  persist();
  renderDecisionLog();
}

function recordDecisionOutcome(id) {
  const key = String(id || "");
  const entry = getActiveDecisionLogs(state.decisionLogs).find(function (item) { return item.id === key; });
  if (!entry) return;

  const outcomeText = typeof window !== "undefined" && typeof window.prompt === "function"
    ? window.prompt("结果如何？输入 worked / mixed / wrong / pending（符合 / 喜忧参半 / 有误 / 待复盘）", entry.outcome || "pending")
    : null;
  if (outcomeText === null) return;
  const outcome = String(outcomeText || "").trim().toLowerCase();
  if (!DECISION_LOG_OUTCOMES.has(outcome)) {
    setDecisionLogHint("结果只能是 worked / mixed / wrong / pending。");
    return;
  }

  let outcomeNote = entry.outcomeNote || "";
  if (outcome !== "pending" && typeof window !== "undefined" && typeof window.prompt === "function") {
    const noteText = window.prompt("补充一句复盘（可留空）", entry.outcomeNote || "");
    if (noteText !== null) outcomeNote = noteText;
  }

  const now = new Date();
  const updated = applyOutcome(entry, {
    outcome,
    outcomeNote,
    now: now.toISOString(),
    outcomeSnapshot: buildCurrentDecisionSnapshot(entry.symbol, now)
  });
  if (!updated) return;
  state.decisionLogs = mergeDecisionLogs(state.decisionLogs, [updated]);
  persist();
  renderDecisionLog();
}

function buildCurrentDecisionSnapshot(symbol, now = new Date()) {
  const key = String(symbol || "").trim().toUpperCase();
  const item = (state.items || []).find(function (entry) { return entry.symbol === key; }) || null;
  const quote = state.quotes[key] || null;
  const peak = state.usPeaks[key] || null;
  return {
    capturedAt: now.toISOString(),
    marketDate: getNewYorkDate(now),
    price: quote?.price,
    changePercent: quote?.changePercent,
    peakPrice: peak?.peakPrice,
    peakAt: peak?.peakAt,
    targetPrice: item?.targetPrice,
    costBasis: item?.costBasis,
    shares: item?.shares,
    holdingType: item?.holdingType
  };
}

function renderMarketEvents() {
  if (!els.marketEventsBody || !els.marketEventsHint) return;
  if (state.marketEventsLoading) {
    els.marketEventsHint.textContent = "正在抓取当日行情与公开资讯，不会阻塞看板刷新。";
  } else if (state.marketEventsError) {
    els.marketEventsHint.textContent = "本次抓取失败，暂时展示最近一次已保存的事件。";
  } else {
    els.marketEventsHint.textContent = "自动记录显著行情与关联资讯；新闻是线索，不等于唯一因果。";
  }

  const latestDate = state.marketEvents.reduce(function (current, entry) {
    return !current || String(entry?.date || "") > current ? String(entry.date) : current;
  }, "");
  const events = state.marketEvents.filter(function (entry) {
    return entry?.date === latestDate && NASDAQ_FOCUS_SYMBOLS.includes(String(entry?.symbol || "").toUpperCase());
  }).sort(function (left, right) {
    return Math.abs(Number(right?.changePercent || 0)) - Math.abs(Number(left?.changePercent || 0));
  });

  renderMarketNewsFeed(events);

  if (!events.length) {
    els.marketEventsBody.innerHTML = [
      '<article class="market-event-empty">',
      '<strong>' + (state.marketEventsLoading ? "正在建立今日事件记录" : "还没有可展示的当日线索") + "</strong>",
      '<p class="muted">' + (state.marketEventsError
        ? escapeHtml(state.marketEventsError)
        : "刷新行情后会自动抓取 Nasdaq 核心成分、QQQ 对照和公开资讯。") + "</p>",
      "</article>"
    ].join("");
    return;
  }

  els.marketEventsBody.innerHTML = events.slice(0, 9).map(renderMarketEventCard).join("");
}

function renderMarketNewsFeed(events) {
  if (!els.marketNewsFeed) return;
  const deduped = new Map();
  (events || []).forEach(function (event) {
    (Array.isArray(event?.news) ? event.news : []).forEach(function (item) {
      const title = String(item?.title || "").trim();
      const url = String(item?.url || "").trim();
      if (!title || !url) return;
      const key = title.toLowerCase().replace(/\s+/g, " ");
      const current = deduped.get(key);
      const candidate = {
        symbol: String(event?.symbol || "NDX"),
        title,
        url,
        publisher: String(item?.publisher || "资讯来源"),
        publishedAt: String(item?.publishedAt || "")
      };
      if (!current || new Date(candidate.publishedAt).getTime() > new Date(current.publishedAt).getTime()) {
        deduped.set(key, candidate);
      }
    });
  });
  const news = Array.from(deduped.values()).sort(function (left, right) {
    return new Date(right.publishedAt || 0).getTime() - new Date(left.publishedAt || 0).getTime();
  }).slice(0, 8);

  if (!news.length) {
    els.marketNewsFeed.innerHTML = '<div class="news-wire-empty"><strong>新闻雷达等待更新</strong><span>有可复核的新来源后会按发布时间展示。</span></div>';
    return;
  }

  els.marketNewsFeed.innerHTML = [
    '<div class="news-wire-head"><div><span class="eyebrow">LIVE NEWS WIRE</span><strong>Nasdaq 关联动态</strong></div><span class="muted">近 36 小时 · 去重后 ' + news.length + " 条</span></div>",
    '<div class="news-wire-grid">',
    news.map(function (item) {
      return [
        '<a class="news-wire-item" href="' + escapeHtml(item.url) + '" target="_blank" rel="noreferrer">',
        '<span class="news-wire-symbol">' + escapeHtml(item.symbol) + "</span>",
        '<strong>' + escapeHtml(item.title) + "</strong>",
        '<span class="news-wire-meta">' + escapeHtml(item.publisher) + " · " + escapeHtml(formatNewsTime(item.publishedAt)) + "</span>",
        "</a>"
      ].join("");
    }).join(""),
    "</div>"
  ].join("");
}

function formatNewsTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function renderMarketEventCard(event) {
  const typeLabels = {
    market: "市场同向",
    company: "个股线索",
    mixed: "市场 + 个股",
    unclear: "证据不足"
  };
  const type = typeLabels[event.driverType] || typeLabels.unclear;
  const change = Number(event.changePercent);
  const changeText = Number.isFinite(change) ? formatSigned(change) + "%" : "--";
  const tone = Number.isFinite(change) && change > 0 ? "positive" : Number.isFinite(change) && change < 0 ? "negative" : "neutral";
  const reasons = Array.isArray(event.reasons) ? event.reasons : [];
  const news = Array.isArray(event.news) ? event.news : [];

  return [
    '<article class="market-event-card ' + tone + '">',
    '<div class="market-event-head"><span class="market-event-type">' + escapeHtml(type) + '</span><strong>' + escapeHtml(event.symbol || "--") + "</strong></div>",
    '<div class="market-event-move ' + tone + '">' + escapeHtml(changeText) + "</div>",
    '<p class="market-event-name">' + escapeHtml(event.name || event.symbol || "--") + "</p>",
    '<p class="market-event-summary">' + escapeHtml(event.summary || "暂无明确的当日驱动证据。") + "</p>",
    reasons.length ? '<ul class="market-event-reasons">' + reasons.map(function (reason) {
      return "<li>" + escapeHtml(reason) + "</li>";
    }).join("") + "</ul>" : "",
    news.length ? '<div class="market-event-news">' + news.map(function (item) {
      const link = item.url
        ? '<a href="' + escapeHtml(item.url) + '" target="_blank" rel="noreferrer">原文</a>'
        : "";
      return '<p><span>' + escapeHtml(item.publisher || "资讯来源") + "</span>" + link + "</p>";
    }).join("") + "</div>" : "",
    "</article>"
  ].join("");
}

function renderMarketHistory() {
  if (!els.marketHistoryBody || !els.marketHistoryHint) return;
  document.querySelectorAll("[data-history-range]").forEach(function (button) {
    button.classList.toggle("is-active", Number(button.getAttribute("data-history-range")) === state.marketHistoryRange);
  });

  const historyEntries = getAvailableMarketHistory();
  const usingPublicHistory = state.marketHistory.length > 0;

  if (state.marketHistoryLoading && !historyEntries.length) {
    els.marketHistoryHint.textContent = "正在读取历史收盘快照…";
    els.marketHistoryBody.innerHTML = '<article class="market-history-empty"><strong>正在加载历史</strong><p class="muted">按交易日整理涨跌、QQQ 对照和新闻证据。</p></article>';
    return;
  }

  if (state.marketHistoryError && !historyEntries.length) {
    els.marketHistoryHint.textContent = "历史表尚未可用或本次加载失败。";
    els.marketHistoryBody.innerHTML = [
      '<article class="market-history-empty">',
      "<strong>暂时无法读取历史</strong>",
      '<p class="muted">' + escapeHtml(state.marketHistoryError) + "</p>",
      '<p class="muted">公共历史 API 暂时不可用，页面会继续保留本机最近 14 天记录。</p>',
      "</article>"
    ].join("");
    return;
  }

  if (!historyEntries.length) {
    els.marketHistoryHint.textContent = "刷新后会先保留本机最近 14 天；云端历史将在后续持续补齐。";
    els.marketHistoryBody.innerHTML = '<article class="market-history-empty"><strong>还没有历史快照</strong><p class="muted">完成第一次 Nasdaq 新闻雷达刷新后，这里会开始形成日度脉络。</p></article>';
    return;
  }

  els.marketHistoryHint.textContent = usingPublicHistory
    ? "已加载最近 " + state.marketHistoryRange + " 天公共市场记录。展开交易日可查看涨跌线索与原文证据。"
    : "正在展示本机最近 14 天的 Nasdaq 雷达记录；无需登录即可使用。";
  const byDate = new Map();
  historyEntries.forEach(function (entry) {
    const date = String(entry?.market_date || "").slice(0, 10);
    if (!date) return;
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(entry);
  });
  const groups = Array.from(byDate.entries()).sort(function (left, right) {
    return right[0].localeCompare(left[0]);
  });
  els.marketHistoryBody.innerHTML = groups.map(function (group, index) {
    return renderMarketHistoryDay(group[0], group[1], index === 0);
  }).join("");
}

function getAvailableMarketHistory() {
  if (state.marketHistory.length) return state.marketHistory;
  return state.marketEvents.filter(function (entry) {
    return NASDAQ_FOCUS_SYMBOLS.includes(String(entry?.symbol || "").toUpperCase());
  }).map(function (entry) {
    return {
      market_date: entry.date,
      symbol: entry.symbol,
      display_name: entry.name,
      change_percent: entry.changePercent,
      benchmark_change_percent: entry.benchmarkChangePercent,
      driver_type: entry.driverType,
      confidence: entry.confidence,
      summary: entry.summary,
      reasons: entry.reasons,
      news: entry.news,
      captured_at: entry.capturedAt
    };
  });
}

function renderMarketHistoryDay(date, entries, open) {
  const up = entries.filter(function (entry) { return Number(entry.change_percent) > 0; }).length;
  const down = entries.filter(function (entry) { return Number(entry.change_percent) < 0; }).length;
  const sorted = entries.slice().sort(function (left, right) {
    return Math.abs(Number(right.change_percent || 0)) - Math.abs(Number(left.change_percent || 0));
  });
  return [
    '<details class="market-history-day"' + (open ? " open" : "") + ">",
    "<summary>",
    '<span class="history-date"><strong>' + escapeHtml(date) + '</strong><span>上涨 ' + up + " / 下跌 " + down + "</span></span>",
    '<span class="history-count">' + entries.length + " 只</span>",
    "</summary>",
    '<div class="history-event-grid">' + sorted.map(renderMarketHistoryEvent).join("") + "</div>",
    "</details>"
  ].join("");
}

function renderMarketHistoryEvent(entry) {
  const typeLabels = {
    market: "市场同向",
    company: "个股线索",
    mixed: "市场 + 个股",
    unclear: "证据不足"
  };
  const type = typeLabels[entry.driver_type] || typeLabels.unclear;
  const change = entry.change_percent === null || entry.change_percent === undefined ? null : Number(entry.change_percent);
  const benchmark = entry.benchmark_change_percent === null || entry.benchmark_change_percent === undefined ? null : Number(entry.benchmark_change_percent);
  const tone = Number.isFinite(change) && change > 0 ? "positive" : Number.isFinite(change) && change < 0 ? "negative" : "neutral";
  const news = Array.isArray(entry.news) ? entry.news : [];
  const firstNews = news.find(function (item) { return item?.url; });
  return [
    '<article class="history-event ' + tone + '">',
    '<div class="history-event-head"><strong>' + escapeHtml(entry.symbol || "--") + '</strong><span class="market-event-type">' + escapeHtml(type) + "</span></div>",
    '<p class="history-event-name">' + escapeHtml(entry.display_name || entry.symbol || "--") + "</p>",
    '<div class="history-event-metrics"><strong class="' + tone + '">' + (Number.isFinite(change) ? escapeHtml(formatSigned(change) + "%") : "--") + '</strong><span>QQQ ' + (Number.isFinite(benchmark) ? escapeHtml(formatSigned(benchmark) + "%") : "--") + "</span></div>",
    '<p class="history-event-summary">' + escapeHtml(entry.summary || "暂无明确的当日驱动证据。") + "</p>",
    firstNews ? '<a class="history-source" href="' + escapeHtml(firstNews.url) + '" target="_blank" rel="noreferrer">查看证据 · ' + escapeHtml(firstNews.publisher || "资讯来源") + "</a>" : '<span class="history-source muted">无可复核新闻链接</span>',
    "</article>"
  ].join("");
}

function renderMarketCalendar() {
  if (!els.calendarGrid || !els.calendarDetail) return;
  const calendar = state.marketCalendar;
  const isListView = calendar.view === "list";
  const isWeekView = calendar.view === "week";
  const weekBounds = isWeekView ? calendarWeekBounds(calendar.selectedDate || calendar.today || calendar.days[0]?.date) : null;
  const [year, month] = calendar.month.split("-");
  els.calendarMonthLabel.textContent = isWeekView ? calendarWeekLabel(weekBounds) : year + " 年 " + Number(month) + " 月";
  els.calendarTodayBtn.classList.toggle("is-active", calendar.month === getNewYorkMonth());
  document.querySelectorAll("[data-calendar-view]").forEach(function (button) {
    const active = button.getAttribute("data-calendar-view") === calendar.view;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  document.querySelectorAll("[data-calendar-filter]").forEach(function (button) {
    const active = button.getAttribute("data-calendar-filter") === calendar.listFilter;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  if (els.calendarListFilters) els.calendarListFilters.hidden = !isListView;
  renderCalendarEventTypeFilters(calendar, isListView);
  renderCalendarSymbolFilters(calendar, isListView);
  if (els.calendarWeekdays) els.calendarWeekdays.hidden = isListView;
  els.calendarGrid.classList.toggle("is-list-view", isListView);
  els.calendarGrid.classList.toggle("is-week-view", isWeekView);

  if (calendar.loading && !calendar.days.length) {
    els.calendarHint.textContent = "正在对齐 QQQ 行情、统一事件与研究结果…";
    els.calendarGrid.innerHTML = '<div class="calendar-empty"><strong>正在加载市场记忆</strong><span>日期统一按 America/New_York 交易日处理。</span></div>';
    renderMarketDayDetail();
    return;
  }
  if (calendar.error && !calendar.days.length) {
    els.calendarHint.textContent = "市场日历暂时不可用，其他看板功能不受影响。";
    els.calendarGrid.innerHTML = '<div class="calendar-empty is-error"><strong>读取失败</strong><span>' + escapeHtml(calendar.error) + "</span></div>";
    renderMarketDayDetail();
    return;
  }
  if (isWeekView && calendar.weekLoading && !calendar.weekDays.length) {
    els.calendarHint.textContent = "正在读取所选日期所在的美东周…";
    els.calendarGrid.innerHTML = '<div class="calendar-empty"><strong>正在加载周视图</strong><span>跨月时仅补读相邻月份的公开日历数据。</span></div>';
    renderMarketDayDetail();
    return;
  }
  if (isWeekView && calendar.weekError && !calendar.weekDays.length) {
    els.calendarHint.textContent = "周视图暂时不可用；月历与单日详情仍可使用。";
    els.calendarGrid.innerHTML = '<div class="calendar-empty is-error"><strong>读取失败</strong><span>' + escapeHtml(calendar.weekError) + "</span></div>";
    renderMarketDayDetail();
    return;
  }

  const displayDays = isWeekView ? calendar.weekDays : calendar.days;
  const tradingCount = displayDays.filter(function (day) { return day.status === "trading"; }).length;
  const eventCount = displayDays.reduce(function (sum, day) { return sum + Number(day.eventSummary?.count || 0); }, 0);
  const listCount = calendar.days.filter(function (day) { return calendarListMatches(day, calendar.listFilter, calendar.eventTypeFilter, calendar.symbolFilter); }).length;
  els.calendarHint.textContent = isListView
    ? "事件列表 · 当前筛选 " + listCount + " 天；点击任意行查看同一份单日证据与研究材料。"
    : isWeekView
      ? "周视图 · 美东周内已入库 " + tradingCount + " 个交易日 · " + eventCount + " 条结构化事件。"
      : "美东交易日 · 本月已入库 " + tradingCount + " 个交易日 · " + eventCount + " 条结构化事件。";
  if (isListView) {
    const days = calendar.days.filter(function (day) { return calendarListMatches(day, calendar.listFilter, calendar.eventTypeFilter, calendar.symbolFilter); }).slice().reverse();
    els.calendarGrid.innerHTML = days.length
      ? days.map(renderCalendarListDay).join("")
      : '<div class="calendar-empty"><strong>当前筛选没有日期</strong><span>筛选只读取本月已加载的结构化事件和财报计数，不会补写原因。</span></div>';
    renderMarketDayDetail();
    return;
  }
  if (isWeekView) {
    els.calendarGrid.innerHTML = displayDays.map(renderCalendarDay).join("");
    renderMarketDayDetail();
    return;
  }
  const firstDate = calendar.days[0]?.date;
  const weekday = firstDate ? new Date(firstDate + "T12:00:00.000Z").getUTCDay() : 1;
  const leading = (weekday + 6) % 7;
  const placeholders = Array.from({ length: leading }, function () {
    return '<span class="calendar-placeholder" aria-hidden="true"></span>';
  }).join("");
  els.calendarGrid.innerHTML = placeholders + calendar.days.map(renderCalendarDay).join("");
  renderMarketDayDetail();
}

function calendarListMatches(day, filter, eventTypeFilter, symbolFilter) {
  const summary = day?.eventSummary || {};
  const types = Array.isArray(summary.types) ? summary.types : [];
  const symbols = Array.isArray(summary.symbols) ? summary.symbols : [];
  if (eventTypeFilter && !types.includes(eventTypeFilter)) return false;
  if (symbolFilter && !symbols.includes(symbolFilter)) return false;
  if (filter === "events") return Number(summary.count || 0) > 0;
  if (filter === "earnings") return Number(summary.earningsCount || 0) > 0;
  if (filter === "high-impact") return summary.highestImpact === "high";
  if (filter === "high-confidence") return Number(summary.highestEventConfidence) >= 0.8;
  return true;
}

function renderCalendarSymbolFilters(calendar, isListView) {
  if (!els.calendarSymbolFilters) return;
  const counts = new Map();
  (calendar.days || []).forEach(function (day) {
    (Array.isArray(day?.eventSummary?.symbols) ? day.eventSummary.symbols : []).forEach(function (symbol) {
      const value = String(symbol || "").trim().toUpperCase();
      if (value) counts.set(value, (counts.get(value) || 0) + 1);
    });
  });
  const entries = Array.from(counts.entries()).sort(function (left, right) {
    return right[1] - left[1] || left[0].localeCompare(right[0]);
  }).slice(0, 12);
  els.calendarSymbolFilters.hidden = !isListView || !entries.length;
  els.calendarSymbolFilters.innerHTML = entries.map(function ([symbol, count]) {
    const active = symbol === calendar.symbolFilter;
    return '<button type="button" class="' + (active ? "is-active" : "") + '" data-calendar-symbol="' + escapeHtml(symbol) + '" aria-pressed="' + String(active) + '">' + escapeHtml(symbol) + " · " + count + "</button>";
  }).join("");
}

function renderCalendarEventTypeFilters(calendar, isListView) {
  if (!els.calendarEventTypeFilters) return;
  const counts = new Map();
  (calendar.days || []).forEach(function (day) {
    (Array.isArray(day?.eventSummary?.types) ? day.eventSummary.types : []).forEach(function (type) {
      const value = String(type || "").trim();
      if (value) counts.set(value, (counts.get(value) || 0) + 1);
    });
  });
  const entries = Array.from(counts.entries()).sort(function (left, right) {
    return right[1] - left[1] || left[0].localeCompare(right[0]);
  }).slice(0, 8);
  els.calendarEventTypeFilters.hidden = !isListView || !entries.length;
  els.calendarEventTypeFilters.innerHTML = entries.map(function ([type, count]) {
    const active = type === calendar.eventTypeFilter;
    return '<button type="button" class="' + (active ? "is-active" : "") + '" data-calendar-event-type="' + escapeHtml(type) + '" aria-pressed="' + String(active) + '">' + escapeHtml(calendarEventTypeLabel(type)) + " · " + count + "</button>";
  }).join("");
}

function calendarEventTypeLabel(type) {
  const labels = {
    sec_filing: "SEC 披露",
    fred_macro_observation: "宏观观测",
    market_move_attribution: "市场归因",
    earnings_reported: "已公布财报"
  };
  return labels[type] || String(type || "事件").replace(/_/g, " ");
}

function renderCalendarListDay(day) {
  const change = Number(day?.qqq?.changePercent);
  const ndxChange = Number(day?.ndx?.changePercent);
  const tone = Number.isFinite(change) && change > 0 ? "positive" : Number.isFinite(change) && change < 0 ? "negative" : "neutral";
  const summary = day?.eventSummary || {};
  const eventCount = Number(summary.count || 0);
  const earningsCount = Number(summary.earningsCount || 0);
  const highestEventConfidence = Number(summary.highestEventConfidence);
  const types = Array.isArray(summary.types) ? summary.types.slice(0, 3).map(calendarEventTypeLabel) : [];
  const selected = day?.date === state.marketCalendar.selectedDate;
  const status = day?.status === "trading" ? "交易日" : ({ weekend: "周末", "market-holiday": "NYSE 全天休市", upcoming: "未来", "closed-or-missing": "缺失 / 未确认休市" })[day?.status] || "无数据";
  return [
    '<button type="button" class="calendar-list-day ' + escapeHtml(tone) + (selected ? " is-selected" : "") + '" data-calendar-date="' + escapeHtml(String(day?.date || "")) + '">',
    '<div class="calendar-list-date"><strong>' + escapeHtml(formatMarketDate(day?.date)) + '</strong><span>' + escapeHtml(status) + "</span></div>",
    '<div class="calendar-list-move"><span>QQQ</span><b class="' + tone + '">' + (Number.isFinite(change) ? escapeHtml(formatSigned(change) + "%") : "--") + "</b>" + (Number.isFinite(ndxChange) ? '<small>NDX ' + escapeHtml(formatSigned(ndxChange) + "%") + "</small>" : "") + "</div>",
    '<div class="calendar-list-events"><strong>' + eventCount + " 事件</strong>" + (earningsCount ? "<span>" + earningsCount + " 财报</span>" : "") + (summary.highestImpact === "high" ? "<em>高影响</em>" : "") + (Number.isFinite(highestEventConfidence) ? '<span class="calendar-event-confidence">事件置信 ' + Math.round(highestEventConfidence * 100) + "%</span>" : "") + (types.length ? "<small>" + escapeHtml(types.join(" · ")) + "</small>" : "") + "</div>",
    '<span class="calendar-list-arrow" aria-hidden="true">→</span>',
    "</button>"
  ].join("");
}

function renderCalendarDay(day) {
  const change = Number(day.qqq?.changePercent);
  const ndxChange = Number(day.ndx?.changePercent);
  const tone = Number.isFinite(change) && change > 0 ? "positive" : Number.isFinite(change) && change < 0 ? "negative" : "neutral";
  const selected = day.date === state.marketCalendar.selectedDate;
  const today = day.date === state.marketCalendar.today;
  const eventCount = Number(day.eventSummary?.count || 0);
  const earningsCount = Number(day.eventSummary?.earningsCount || 0);
  const dayNumber = Number(day.date.slice(-2));
  const statusLabels = {
    trading: "交易日",
    weekend: "周末",
    "market-holiday": "NYSE 全天休市",
    "closed-or-missing": "未确认休市 / 缺失",
    upcoming: "未来"
  };
  const volatilityLabels = { calm: "低波动", normal: "常态", elevated: "高波动", unknown: "" };
  return [
    '<button type="button" class="calendar-day ' + escapeHtml(day.status) + " " + tone + (selected ? " is-selected" : "") + (today ? " is-today" : "") + '" data-calendar-date="' + escapeHtml(day.date) + '" aria-label="' + escapeHtml(day.date + " " + (statusLabels[day.status] || "")) + '">',
    '<span class="calendar-day-top"><strong>' + dayNumber + "</strong>" + (today ? '<em>今日</em>' : "") + "</span>",
    day.qqq
      ? '<span class="calendar-move ' + tone + '">' + escapeHtml(formatSigned(change) + "%") + "</span>"
      : '<span class="calendar-status">' + escapeHtml(statusLabels[day.status] || "无数据") + "</span>",
    '<span class="calendar-day-meta">' + (eventCount ? '<b>' + eventCount + " 事件</b>" : "<span>无事件</span>") + (earningsCount ? '<i class="calendar-earnings">' + earningsCount + " 财报</i>" : Number.isFinite(ndxChange) ? "<i>NDX " + escapeHtml(formatSigned(ndxChange) + "%") + "</i>" : day.qqq?.volatilityLevel && day.qqq.volatilityLevel !== "unknown" ? "<i>" + escapeHtml(volatilityLabels[day.qqq.volatilityLevel]) + "</i>" : "") + "</span>",
    "</button>"
  ].join("");
}

function renderMarketDayDetail() {
  if (!els.calendarDetail) return;
  const calendar = state.marketCalendar;
  if (calendar.detailLoading) {
    els.calendarDetail.innerHTML = '<div class="calendar-detail-empty"><span class="calendar-detail-kicker">DAY BRIEF</span><strong>正在读取 ' + escapeHtml(calendar.selectedDate) + '</strong><p>正在关联行情、事件证据和事后验证结果。</p></div>';
    return;
  }
  if (calendar.detailError) {
    els.calendarDetail.innerHTML = '<div class="calendar-detail-empty is-error"><span class="calendar-detail-kicker">DAY BRIEF</span><strong>详情读取失败</strong><p>' + escapeHtml(calendar.detailError) + "</p></div>";
    return;
  }
  const detail = calendar.detail;
  const day = detail?.day;
  if (!day) {
    els.calendarDetail.innerHTML = '<div class="calendar-detail-empty"><span class="calendar-detail-kicker">DAY BRIEF</span><strong>选择一个日期</strong><p>点击左侧日期查看当日行情、事件时间线与来源。</p></div>';
    return;
  }

  const statusLabels = {
    trading: "交易日",
    weekend: "周末",
    "market-holiday": "NYSE 全天休市",
    "closed-or-missing": "未确认休市或行情缺失",
    upcoming: "未来日期"
  };
  const qqq = day.qqq;
  const ndx = day.ndx;
  const ndxVsQqq = day.ndxVsQqq;
  const events = Array.isArray(detail.events) ? detail.events : [];
  const earningsEvents = Array.isArray(detail.earningsEvents) ? detail.earningsEvents : [];
  const outcome = day.researchOutcome;
  els.calendarDetail.innerHTML = [
    '<div class="calendar-detail-head">',
    '<div><span class="calendar-detail-kicker">DAY BRIEF · NEW YORK</span><h3>' + escapeHtml(formatMarketDate(day.date)) + '</h3></div>',
    '<span class="calendar-status-chip ' + escapeHtml(day.status) + '">' + escapeHtml(statusLabels[day.status] || day.status) + "</span>",
    "</div>",
    qqq ? renderDayMarketMetrics(qqq, ndx, ndxVsQqq, day.eventSummary) : renderDayNoMarketData(day),
    renderDayEarningsEvents(earningsEvents),
    events.length ? '<div class="day-timeline"><div class="day-section-title"><strong>事件时间线</strong><span>' + events.length + " 条</span></div>" + events.map(renderUnifiedDayEvent).join("") + "</div>" : '<div class="day-empty-block"><strong>暂无结构化事件</strong><p>价格存在不代表已经找到可靠原因；系统不会无证据补写归因。</p></div>',
    renderResearchOutcome(outcome),
    renderSimilarDays(),
    renderNdxSnapshotSummary(detail.ndxSnapshot),
    "<p class=\"calendar-time-note\">市场日期按美东归属；事件时间同时显示美东和北京时间。事后标签不会作为当天判断输入。</p>"
  ].join("");
}

function renderDayNoMarketData(day) {
  const copy = {
    weekend: {
      title: "周末没有 QQQ 常规交易数据",
      detail: "周末不期待常规收盘行情；事件仍会按美东市场日期单独列出。"
    },
    "market-holiday": {
      title: "NYSE 已公布全天休市",
      detail: "该日期来自项目内 2026–2028 年官方全天休市日历，因此不期待 QQQ 收盘行情；提前收盘不属于此状态。"
    },
    upcoming: {
      title: "未来日期尚无收盘行情",
      detail: "未来日期可显示已归档日历事项，但不会把未发生的行情或结果当成数据缺失。"
    },
    "closed-or-missing": {
      title: "没有确认的 QQQ 交易数据",
      detail: "这是过去的非周末工作日，但当前没有价格记录；未覆盖年份或未知日期不会被自动宣称为法定休市。"
    }
  };
  const item = copy[day?.status] || copy["closed-or-missing"];
  return '<div class="day-no-session"><strong>' + escapeHtml(item.title) + '</strong><p>' + escapeHtml(item.detail) + "</p></div>";
}

function renderDayEarningsEvents(events) {
  if (!events.length) return "";
  const sessionLabels = { before_market: "盘前", after_market: "盘后", during_market: "盘中", unknown: "时段未知" };
  const statusLabels = { scheduled: "预定", reported: "已公布", cancelled: "已取消" };
  return [
    '<div class="day-earnings"><div class="day-section-title"><strong>财报日历</strong><span>' + events.length + " 项</span></div>",
    '<p>这是已归档官方来源的预定/已公布事项，不等同于当日涨跌归因。</p>',
    '<div class="day-earnings-list">' + events.map(function (event) {
      const source = event.source || {};
      const label = sessionLabels[event.session] || "时段未知";
      const status = statusLabels[event.status] || "未知";
      const time = event.scheduledAt ? formatDualMarketTime(event.scheduledAt) : label;
      return '<article><div><strong>' + escapeHtml(event.symbol || "--") + '</strong><span>' + escapeHtml(event.fiscalPeriod || status) + '</span></div><p>' + escapeHtml(time) + " · " + escapeHtml(status) + '</p>' + (source.canonicalUrl ? '<a href="' + escapeHtml(source.canonicalUrl) + '" target="_blank" rel="noreferrer">' + escapeHtml(source.provider || "官方来源") + "</a>" : "") + "</article>";
    }).join("") + "</div></div>"
  ].join("");
}

function renderSimilarDays() {
  const calendar = state.marketCalendar;
  const day = calendar.detail?.day;
  if (day && !canLoadSimilarDays(day)) {
    return '<div class="similar-days is-unavailable"><div class="day-section-title"><strong>历史相似日</strong><span>RESEARCH ONLY</span></div><p>' + escapeHtml(getSimilarDaysUnavailableMessage(day)) + "</p></div>";
  }
  if (calendar.similarityLoading) {
    return '<div class="similar-days"><div class="day-section-title"><strong>历史相似日</strong><span>RESEARCH ONLY</span></div><p>正在读取严格按当时可知信息生成的历史样本…</p></div>';
  }
  if (calendar.similarityError) {
    return '<div class="similar-days is-error"><div class="day-section-title"><strong>历史相似日暂不可用</strong><span>RESEARCH ONLY</span></div><p>' + escapeHtml(calendar.similarityError) + "</p></div>";
  }
  const result = calendar.similarity;
  if (!result) return "";
  const matches = Array.isArray(result.matches) ? result.matches : [];
  if (!matches.length) {
    const message = result.target
      ? "该日期可用历史样本不足，或没有已成熟且不重复的候选日。"
      : "该日期不是已入库的 QQQ 交易日，无法建立价格状态匹配。";
    return '<div class="similar-days"><div class="day-section-title"><strong>历史相似日</strong><span>RESEARCH ONLY</span></div><p>' + escapeHtml(message) + "</p></div>";
  }
  return [
    '<div class="similar-days">',
    '<div class="day-section-title"><strong>历史相似日</strong><span>RESEARCH ONLY</span></div>',
    '<p>使用目标日之前的价格、风险、成交活跃度与当时已知事件计数拟合；候选日的后续表现仅作历史研究，不构成预测。</p>',
    renderSimilarDayDistribution(result.summary),
    '<div class="similar-day-list">',
    matches.map(function (match) {
      const score = Number(match.similarity_score);
      const outcome5d = Number(match.candidate_return_5d_percent);
      const outcome20d = Number(match.candidate_return_20d_percent);
      const scoreText = Number.isFinite(score) ? score.toFixed(0) + " 分" : "--";
      const outcome5dText = Number.isFinite(outcome5d) ? formatSigned(outcome5d) + "%" : "待成熟";
      const outcome20dText = Number.isFinite(outcome20d) ? formatSigned(outcome20d) + "%" : "待成熟";
      const tone5d = outcome5d > 0 ? "positive" : outcome5d < 0 ? "negative" : "neutral";
      const tone20d = outcome20d > 0 ? "positive" : outcome20d < 0 ? "negative" : "neutral";
      const componentText = getSimilarMatchComponents(match).map(function (component) {
        return component.label + " " + Number(component.score).toFixed(0);
      }).join(" · ");
      return [
        '<article class="similar-day-card">',
        '<div class="similar-day-head"><span>#' + Number(match.rank || 0) + " · " + escapeHtml(formatMarketDate(match.candidate_market_date)) + '</span><strong>' + escapeHtml(scoreText) + "</strong></div>",
        '<div class="similar-day-outcomes"><span>后 5 日 <b class="' + tone5d + '">' + escapeHtml(outcome5dText) + '</b></span><span>后 20 日 <b class="' + tone20d + '">' + escapeHtml(outcome20dText) + "</b></span></div>",
        componentText ? '<p class="similar-day-components">匹配：' + escapeHtml(componentText) + "</p>" : "",
        '</article>'
      ].join("");
    }).join(""),
    "</div>",
    "</div>"
  ].join("");
}

function renderSimilarDayDistribution(summary) {
  const candidateCount = Number(summary?.candidateCount || 0);
  if (!candidateCount) return "";
  const formatPercent = function (value) {
    const number = Number(value);
    return Number.isFinite(number) ? formatSigned(number) + "%" : "--";
  };
  const formatRate = function (value) {
    const number = Number(value);
    return Number.isFinite(number) ? number.toFixed(0) + "%" : "--";
  };
  const return5d = summary?.return5d || {};
  const return20d = summary?.return20d || {};
  const drawdown = summary?.maxDrawdown20d || {};
  const tone = function (value) {
    const number = Number(value);
    return number > 0 ? "positive" : number < 0 ? "negative" : "neutral";
  };
  const caution = candidateCount < 5
    ? "样本不足 5 个，结果只作线索。"
    : "只统计当前前 " + candidateCount + " 个已成熟历史候选。";
  return [
    '<section class="similar-distribution">',
    '<div class="similar-distribution-head"><strong>候选结果分布</strong><span>样本 ' + candidateCount + "</span></div>",
    '<div class="similar-distribution-grid">',
    '<div><span>后 5 日胜率</span><strong>' + escapeHtml(formatRate(return5d.positiveRatePercent)) + '</strong><small>中位 <b class="' + tone(return5d.medianPercent) + '">' + escapeHtml(formatPercent(return5d.medianPercent)) + "</b></small></div>",
    '<div><span>后 20 日胜率</span><strong>' + escapeHtml(formatRate(return20d.positiveRatePercent)) + '</strong><small>中位 <b class="' + tone(return20d.medianPercent) + '">' + escapeHtml(formatPercent(return20d.medianPercent)) + "</b></small></div>",
    '<div><span>20 日回撤</span><strong class="' + tone(drawdown.medianPercent) + '">' + escapeHtml(formatPercent(drawdown.medianPercent)) + '</strong><small>最差 <b class="negative">' + escapeHtml(formatPercent(drawdown.worstPercent)) + "</b></small></div>",
    '</div>',
    '<p class="similar-distribution-note">' + escapeHtml(caution) + " 胜率不等于预测概率。</p>",
    '</section>'
  ].join("");
}

function renderDayMarketMetrics(qqq, ndx, ndxVsQqq, summary) {
  const change = Number(qqq.changePercent);
  const tone = change > 0 ? "positive" : change < 0 ? "negative" : "neutral";
  const volatilityLabels = { calm: "低波动", normal: "常态波动", elevated: "高波动", unknown: "待计算" };
  const impactLabels = { high: "高", medium: "中", low: "低", unknown: "暂无" };
  const highestEventConfidence = Number(summary?.highestEventConfidence);
  const confidenceText = Number.isFinite(highestEventConfidence) && highestEventConfidence >= 0 && highestEventConfidence <= 1
    ? Math.round(highestEventConfidence * 100) + "%"
    : "--";
  return [
    '<div class="day-metric-grid">',
    '<div><span>QQQ 涨跌</span><strong class="' + tone + '">' + escapeHtml(formatSigned(change) + "%") + "</strong></div>",
    '<div><span>调整收盘</span><strong>' + escapeHtml(formatNumber(Number(qqq.adjustedClose))) + "</strong></div>",
    ndx ? '<div><span>NDX 指数</span><strong class="' + (Number(ndx.changePercent) > 0 ? "positive" : Number(ndx.changePercent) < 0 ? "negative" : "neutral") + '">' + (Number.isFinite(Number(ndx.changePercent)) ? escapeHtml(formatSigned(Number(ndx.changePercent)) + "%") : "--") + '<small>' + escapeHtml(formatNumber(Number(ndx.adjustedClose))) + " 收盘</small></strong></div>" : "",
    ndxVsQqq ? '<div><span>NDX 相对 QQQ</span><strong class="' + (Number(ndxVsQqq.ndxMinusQqqChangePercent) > 0 ? "positive" : Number(ndxVsQqq.ndxMinusQqqChangePercent) < 0 ? "negative" : "neutral") + '">' + escapeHtml(formatSigned(Number(ndxVsQqq.ndxMinusQqqChangePercent)) + " 个百分点") + '<small>同日涨跌差，不代表原因</small></strong></div>' : "",
    '<div><span>20 日后视波动</span><strong>' + (Number.isFinite(Number(qqq.trailingVolatility20dPercent)) ? escapeHtml(Number(qqq.trailingVolatility20dPercent).toFixed(1) + "%") : "--") + '<small>' + escapeHtml(volatilityLabels[qqq.volatilityLevel] || "") + "</small></strong></div>",
    '<div><span>事件 / 最高影响</span><strong>' + Number(summary?.count || 0) + '<small>' + escapeHtml(impactLabels[summary?.highestImpact] || "暂无") + "</small></strong></div>",
    '<div><span>最高事件置信度</span><strong>' + escapeHtml(confidenceText) + '<small>事件字段</small></strong></div>',
    "</div>"
  ].join("");
}

function renderUnifiedDayEvent(event) {
  const tickers = Array.isArray(event.tickers) ? event.tickers : [];
  const sources = Array.isArray(event.sources) ? event.sources : [];
  const evidence = sources.filter(function (source) { return source.relationType === "evidence"; }).slice(0, 3);
  const primary = sources.find(function (source) { return source.relationType === "primary"; });
  const timeValue = event.event_time || event.available_at;
  const timeLabel = event.event_time ? "事件时间" : "系统可用时间";
  const confidence = Number(event.confidence);
  const confidenceLabel = Number.isFinite(confidence) && confidence >= 0 && confidence <= 1
    ? "结构化置信度 " + Math.round(confidence * 100) + "%"
    : "结构化置信度未提供";
  return [
    '<article class="day-event-card impact-' + escapeHtml(event.impact_level || "unknown") + '">',
    '<div class="day-event-head"><div><span>' + escapeHtml(tickers.join(" · ") || "MARKET") + '</span><strong>' + escapeHtml(event.event_type === "market_move_attribution" ? "当日走势归因假设" : event.title) + '</strong></div><em>' + escapeHtml(event.impact_level || "unknown") + "</em></div>",
    '<p class="day-event-time">' + escapeHtml(timeLabel + " · " + formatDualMarketTime(timeValue)) + "</p>",
    '<p class="day-event-confidence">' + escapeHtml(confidenceLabel) + " · 仅描述此结构化事件，不代表整日市场归因结论。</p>",
    '<p class="day-event-summary">' + escapeHtml(event.summary || "暂无摘要") + "</p>",
    '<div class="day-event-sources">',
    evidence.length ? evidence.map(function (source) {
      return '<a href="' + escapeHtml(source.canonical_url) + '" target="_blank" rel="noreferrer">' + escapeHtml(source.provider || "来源") + " · " + escapeHtml(source.title || "查看证据") + "</a>";
    }).join("") : primary ? '<a href="' + escapeHtml(primary.canonical_url) + '" target="_blank" rel="noreferrer">查看主行情来源</a>' : '<span>暂无来源链接</span>',
    "</div>",
    "</article>"
  ].join("");
}

function renderResearchOutcome(outcome) {
  if (!outcome) return '<div class="day-empty-block research"><strong>事后验证尚不可用</strong><p>该日期没有对应的成熟研究标签。</p></div>';
  const metrics = [
    ["后 1 日", outcome.return1dPercent],
    ["后 3 日", outcome.return3dPercent],
    ["后 5 日", outcome.return5dPercent],
    ["后 20 日", outcome.return20dPercent]
  ];
  return [
    '<div class="research-outcome">',
    '<div class="day-section-title"><strong>事后验证</strong><span>RESEARCH ONLY</span></div>',
    '<p>以下结果在当日并不可知，仅用于复盘和未来回测。</p>',
    '<div class="outcome-grid">' + metrics.map(function (item) {
      const value = item[1];
      const tone = Number(value) > 0 ? "positive" : Number(value) < 0 ? "negative" : "neutral";
      const mature = value !== null && value !== undefined && Number.isFinite(Number(value));
      return '<div><span>' + item[0] + '</span><strong class="' + tone + '">' + (mature ? escapeHtml(formatSigned(Number(value)) + "%") : "待成熟") + "</strong></div>";
    }).join("") + "</div>",
    "</div>"
  ].join("");
}

function renderNdxSnapshotSummary(snapshot) {
  if (!snapshot) return "";
  const members = Array.isArray(snapshot.topMembers) ? snapshot.topMembers.slice(0, 5) : [];
  const changeSummary = snapshot.constituentChanges || {};
  return [
    '<div class="day-snapshot">',
    '<div class="day-section-title"><strong>当时有效的 NDX 快照</strong><a href="' + escapeHtml(snapshot.sourceUrl) + '" target="_blank" rel="noreferrer">官方来源</a></div>',
    '<p>生效 ' + escapeHtml(snapshot.effectiveDate) + " · " + Number(snapshot.constituentCount || 0) + " 个证券 · 权重合计 " + escapeHtml(Number(snapshot.totalWeightPercent).toFixed(2)) + "%</p>",
    '<div class="snapshot-members">' + members.map(function (member) {
      return '<span><b>' + escapeHtml(member.instruments?.symbol || "--") + "</b> " + escapeHtml(Number(member.weight_percent).toFixed(2)) + "%</span>";
    }).join("") + "</div>",
    renderNdxConstituentChanges(changeSummary),
    "</div>"
  ].join("");
}

function renderNdxConstituentChanges(result) {
  const status = String(result?.status || "no_snapshot");
  const summary = result?.summary || {};
  const changes = Array.isArray(result?.changes) ? result.changes.slice(0, 6) : [];
  if (status === "first_snapshot") {
    return '<div class="snapshot-change-empty"><strong>成分变更：等待下一份已审核快照</strong><p>这是当前可比较的首份快照，系统不会从市场新闻或今天的名单猜测加入、移除或权重变化。</p></div>';
  }
  if (status === "no_recorded_change") {
    return '<div class="snapshot-change-empty"><strong>成分变更：未记录差异</strong><p>相较 ' + escapeHtml(formatMarketDate(result?.baselineEffectiveDate)) + ' 的基线快照，没有已保存的加入、移除或权重调整。</p></div>';
  }
  if (status !== "changes_recorded") return "";
  const labels = {
    membership_added: "加入",
    membership_removed: "移除",
    weight_changed: "权重调整"
  };
  return [
    '<div class="snapshot-changes">',
    '<div class="snapshot-change-head"><strong>相对 ' + escapeHtml(formatMarketDate(result.baselineEffectiveDate)) + ' 的成分变更</strong><span>' + Number(summary.total || 0) + ' 条</span></div>',
    '<p>加入 ' + Number(summary.membershipAdded || 0) + ' · 移除 ' + Number(summary.membershipRemoved || 0) + ' · 权重调整 ' + Number(summary.weightChanged || 0) + '；仅显示已审核导入后的追加式记录。</p>',
    '<div class="snapshot-change-list">' + changes.map(function (change) {
      const previous = Number(change.previousWeightPercent);
      const current = Number(change.currentWeightPercent);
      const weight = change.changeKind === "weight_changed"
        ? (Number.isFinite(previous) ? previous.toFixed(2) : "--") + "% → " + (Number.isFinite(current) ? current.toFixed(2) : "--") + "%"
        : change.changeKind === "membership_added"
          ? "权重 " + (Number.isFinite(current) ? current.toFixed(2) : "--") + "%"
          : "原权重 " + (Number.isFinite(previous) ? previous.toFixed(2) : "--") + "%";
      return '<div><b class="' + escapeHtml(change.changeKind) + '">' + escapeHtml(labels[change.changeKind] || "变更") + '</b><strong>' + escapeHtml(change.symbol) + '</strong><span>' + escapeHtml(weight) + '</span></div>';
    }).join("") + "</div>",
    "</div>"
  ].join("");
}

function formatMarketDate(value) {
  const date = new Date(value + "T12:00:00.000Z");
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "short", timeZone: "UTC" }).format(date);
}

function formatDualMarketTime(value) {
  if (!value) return "时间未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未知";
  const options = { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  const newYork = new Intl.DateTimeFormat("zh-CN", { ...options, timeZone: "America/New_York" }).format(date);
  const beijing = new Intl.DateTimeFormat("zh-CN", { ...options, timeZone: "Asia/Shanghai" }).format(date);
  return "美东 " + newYork + " / 北京 " + beijing;
}

function buildActionQueue() {
  return state.items.map(function (item) {
    const quote = state.quotes[item.symbol] || null;
    const strategySignal = getStrategySignal(item, quote);
    const targetInfo = getTargetInfo(item, quote);
    const relativeQqq = getRelativeToBenchmark(item.symbol);
    const dailyChange = quote && typeof quote.changePercent === "number" ? quote.changePercent : null;
    const drawdown = getDrawdownPercent(item, quote);

    if (strategySignal) {
      return {
        priority: 100,
        tone: "negative",
        symbol: item.symbol,
        name: quote && quote.name ? quote.name : item.displayName,
        kind: "回撤纪律",
        title: "检查减仓规则",
        metric: "回撤 " + formatUnsignedPercent(drawdown),
        detail: "已触发回撤≥" + strategySignal.drawdown + "%，规则动作是卖出 " + strategySignal.sellPercent + "%。"
      };
    }

    if (targetInfo && targetInfo.hit) {
      return {
        priority: 90,
        tone: targetInfo.direction === "up" ? "positive" : "negative",
        symbol: item.symbol,
        name: quote && quote.name ? quote.name : item.displayName,
        kind: "目标已到",
        title: targetInfo.direction === "up" ? "已突破目标价" : "已跌破目标价",
        metric: formatNumber(targetInfo.price) + " / " + formatNumber(targetInfo.target),
        detail: "当前价已" + (targetInfo.direction === "up" ? "突破" : "跌破") + "你设置的目标，需要决定是否执行原计划。"
      };
    }

    if (targetInfo && Math.abs(targetInfo.distancePercent) <= 3) {
      return {
        priority: 70,
        tone: "neutral",
        symbol: item.symbol,
        name: quote && quote.name ? quote.name : item.displayName,
        kind: "临近目标",
        title: "接近目标价",
        metric: "差 " + formatUnsignedPercent(Math.abs(targetInfo.distancePercent)),
        detail: "距离目标价很近，可以提前写好到价后的动作，避免临盘犹豫。"
      };
    }

    if (relativeQqq !== null && relativeQqq <= -2) {
      return {
        priority: 60,
        tone: "negative",
        symbol: item.symbol,
        name: quote && quote.name ? quote.name : item.displayName,
        kind: "相对弱势",
        title: "明显跑输 QQQ",
        metric: formatSigned(relativeQqq) + "%",
        detail: "当日表现弱于 QQQ 2% 以上，适合检查是否是个股问题还是短期波动。"
      };
    }

    if (dailyChange !== null && dailyChange <= -3) {
      return {
        priority: 50,
        tone: "negative",
        symbol: item.symbol,
        name: quote && quote.name ? quote.name : item.displayName,
        kind: "当日大跌",
        title: "跌幅超过 3%",
        metric: formatSigned(dailyChange) + "%",
        detail: "单日跌幅较大，建议结合持仓成本、回撤和新闻事件确认是否需要处理。"
      };
    }

    return null;
  }).filter(Boolean).sort(function (left, right) {
    if (left.priority !== right.priority) return right.priority - left.priority;
    return left.symbol.localeCompare(right.symbol);
  });
}

function renderActionQueueCard(entry) {
  return [
    '<article class="action-card ' + escapeHtml(entry.tone) + '">',
    '<div class="action-card-head">',
    '<span class="action-kind">' + escapeHtml(entry.kind) + "</span>",
    '<strong class="action-symbol">' + escapeHtml(entry.symbol) + "</strong>",
    "</div>",
    '<h3>' + escapeHtml(entry.title) + "</h3>",
    '<p class="action-name">' + escapeHtml(entry.name || entry.symbol) + "</p>",
    '<strong class="action-metric">' + escapeHtml(entry.metric) + "</strong>",
    '<p class="muted">' + escapeHtml(entry.detail) + "</p>",
    '<button type="button" class="btn btn-ghost" data-analyze-symbol="' + escapeHtml(entry.symbol) + '">查看分析</button>',
    "</article>"
  ].join("");
}

function getVisibleItems() {
  const selectedGroup = state.preferences.selectedGroup;
  const performanceFilter = state.preferences.performanceFilter;
  const searchKeyword = state.preferences.searchKeyword.trim().toLowerCase();
  const rows = state.items.filter(function (item) {
    if (selectedGroup !== "all" && item.group !== selectedGroup) return false;
    if (!matchesPerformance(item, performanceFilter)) return false;
    if (!searchKeyword) return true;

    const haystack = [
      item.symbol,
      item.displayName,
      item.group,
      item.note,
      describeHoldingType(item.holdingType)
    ].join(" ").toLowerCase();

    return haystack.includes(searchKeyword);
  });

  const sortKey = state.preferences.sortKey;
  const direction = state.preferences.sortDirection === "asc" ? 1 : -1;

  return rows.slice().sort(function (left, right) {
    const leftValue = getSortValue(left, sortKey);
    const rightValue = getSortValue(right, sortKey);

    if (leftValue === null && rightValue === null) return left.symbol.localeCompare(right.symbol);
    if (leftValue === null) return 1;
    if (rightValue === null) return -1;

    if (leftValue < rightValue) return -1 * direction;
    if (leftValue > rightValue) return 1 * direction;
    return left.symbol.localeCompare(right.symbol) * direction;
  });
}

function getSortValue(item, sortKey) {
  const quote = state.quotes[item.symbol];
  if (sortKey === "price") return quote && typeof quote.price === "number" ? quote.price : null;
  if (sortKey === "changePercent") return quote && typeof quote.changePercent === "number" ? quote.changePercent : null;
  if (sortKey === "relativeQqq") return getRelativeToBenchmark(item.symbol);
  if (sortKey === "drawdownPercent") return getDrawdownPercent(item, quote);
  if (sortKey === "targetDistance") {
    const info = getTargetInfo(item, quote);
    return info ? Math.abs(info.distancePercent) : null;
  }
  if (sortKey === "displayName") return item.displayName.toUpperCase();
  return item.symbol;
}

function matchesPerformance(item, performanceFilter) {
  if (performanceFilter === "all") return true;
  const quote = state.quotes[item.symbol];
  if (!quote || quote.changePercent === null || typeof quote.changePercent !== "number") {
    return performanceFilter === "flat";
  }
  if (performanceFilter === "up") return quote.changePercent > 0;
  if (performanceFilter === "down") return quote.changePercent < 0;
  return quote.changePercent === 0;
}

function getTotalPages(totalItems, pageSize) {
  return Math.max(1, Math.ceil(totalItems / pageSize));
}

function getPagination(totalItems, pageSize, currentPage) {
  const safePageSize = Math.max(1, Number(pageSize) || 10);
  const totalPages = getTotalPages(totalItems, safePageSize);
  const safeCurrentPage = Math.min(Math.max(1, Number(currentPage) || 1), totalPages);
  const startIndex = (safeCurrentPage - 1) * safePageSize;
  const endIndex = startIndex + safePageSize;

  return {
    totalPages,
    currentPage: safeCurrentPage,
    pageSize: safePageSize,
    startIndex,
    endIndex
  };
}

function updatePagination(pagination, totalItems) {
  els.pageInfo.textContent = "第 " + pagination.currentPage + " / " + pagination.totalPages + " 页 · 共 " + totalItems + " 条";
  els.prevPageBtn.disabled = pagination.currentPage <= 1;
  els.nextPageBtn.disabled = pagination.currentPage >= pagination.totalPages;
}

function renderListHint(filteredCount) {
  const total = state.items.length;
  const usTrackedCount = Object.keys(state.usPeaks).length;
  const autoRefreshText = state.preferences.autoRefreshSec > 0
    ? "自动刷新：每 " + describeSeconds(state.preferences.autoRefreshSec)
    : "自动刷新：已关闭";
  const freshnessText = state.lastSuccessAt
    ? "上次成功刷新：" + formatRelativeTime(state.lastSuccessAt)
    : "还没有成功刷新记录";
  els.listHint.textContent = "共 " + total + " 只，筛选后 " + filteredCount + " 只。已跟踪峰值 " + usTrackedCount + " 只。 " + autoRefreshText + "。 " + freshnessText + "。";
}

function parseStrategyRules(text) {
  const raw = String(text || "").trim();
  if (!raw) return [];

  const parsed = raw.split(",").map(function (entry) {
    const parts = entry.split(":");
    if (parts.length !== 2) return null;
    const drawdown = Number(parts[0].trim());
    const sellPercent = Number(parts[1].trim());
    if (!Number.isFinite(drawdown) || !Number.isFinite(sellPercent)) return null;
    if (drawdown <= 0 || sellPercent <= 0) return null;
    return {
      drawdown: Number(drawdown.toFixed(2)),
      sellPercent: Number(sellPercent.toFixed(2))
    };
  }).filter(Boolean);

  const map = new Map();
  for (const rule of parsed) {
    map.set(rule.drawdown, rule);
  }

  return Array.from(map.values()).sort(function (a, b) {
    return a.drawdown - b.drawdown;
  });
}

function getStrategySignal(item, quote) {
  const drawdown = getDrawdownPercent(item, quote);
  if (drawdown === null) return null;

  const rules = parseStrategyRules(state.preferences.strategyRulesText);
  if (!rules.length) return null;

  let matched = null;
  for (const rule of rules) {
    if (drawdown >= rule.drawdown) {
      matched = rule;
    }
  }
  return matched;
}

function buildStrategySignals(rows) {
  const signals = [];
  for (const item of rows) {
    const quote = state.quotes[item.symbol];
    const signal = getStrategySignal(item, quote);
    if (!signal) continue;
    const drawdown = getDrawdownPercent(item, quote);
    signals.push({
      symbol: item.symbol,
      displayName: item.displayName,
      drawdown: drawdown,
      signal: signal
    });
  }

  return signals.sort(function (left, right) {
    return Number(right.drawdown || 0) - Number(left.drawdown || 0);
  });
}

function renderStrategyPanel(signals) {
  const rules = parseStrategyRules(state.preferences.strategyRulesText);
  if (!rules.length) {
    els.strategyHint.textContent = "规则无效，请使用例如 8:20,12:30,18:50";
  } else {
    els.strategyHint.textContent = "当前规则：" + rules.map(function (rule) {
      return "回撤≥" + rule.drawdown + "% 卖 " + rule.sellPercent + "%";
    }).join(" ｜ ");
  }

  if (!signals.length) {
    els.signalSummary.textContent = "当前无触发建议";
    els.signalList.innerHTML = "";
    return;
  }

  els.signalSummary.textContent = "触发建议 " + signals.length + " 条";
  els.signalList.innerHTML = signals.map(function (entry) {
    return [
      '<article class="signal-item">',
      '<strong>' + escapeHtml(entry.symbol) + " / " + escapeHtml(entry.displayName) + "</strong>",
      '<span class="muted">当前回撤 ' + formatUnsignedPercent(entry.drawdown) + "，建议卖出 " + entry.signal.sellPercent + "%</span>",
      "</article>"
    ].join("");
  }).join("");
}

function checkDropAlerts() {
  const threshold = Math.abs(Number(state.preferences.dropAlertThreshold) || 0);
  const triggers = [];

  for (const item of state.items) {
    const quote = state.quotes[item.symbol];
    const changePercent = quote && typeof quote.changePercent === "number" ? quote.changePercent : null;
    if (changePercent === null) continue;
    if (changePercent <= -threshold) {
      triggers.push({
        symbol: item.symbol,
        name: quote.name || item.displayName,
        changePercent
      });
    }
  }

  triggers.sort(function (left, right) {
    return left.changePercent - right.changePercent;
  });
  renderDropPanel(triggers, threshold);

  if (!state.preferences.dropAlertEnabled) {
    state.dropAlerted.clear();
    return;
  }

  const currentSymbols = new Set(triggers.map(function (entry) {
    return entry.symbol;
  }));
  for (const symbol of Array.from(state.dropAlerted)) {
    if (!currentSymbols.has(symbol)) {
      state.dropAlerted.delete(symbol);
    }
  }

  const fresh = triggers.filter(function (entry) {
    return !state.dropAlerted.has(entry.symbol);
  });
  if (!fresh.length) return;

  fresh.forEach(function (entry) {
    state.dropAlerted.add(entry.symbol);
  });
  broadcastDrops(fresh);
}

function renderDropPanel(triggers, threshold) {
  els.broadcastHint.textContent = state.preferences.dropAlertEnabled
    ? "已开启：当日跌幅达到 " + threshold + "% 时" + describeBroadcastChannels() + "。开启自动刷新后可持续盯盘。"
    : "已关闭。开启后当日跌幅达到阈值会自动提醒。";

  if (!triggers.length) {
    els.dropSummary.textContent = "当前无下跌触发";
    els.dropList.innerHTML = "";
    return;
  }

  els.dropSummary.textContent = "当前触发 " + triggers.length + " 只（跌幅≥" + threshold + "%）";
  els.dropList.innerHTML = triggers.map(function (entry) {
    return [
      '<article class="signal-item">',
      '<strong>' + escapeHtml(entry.symbol) + " / " + escapeHtml(entry.name) + "</strong>",
      '<span class="negative">当日 ' + formatSigned(entry.changePercent) + "%</span>",
      "</article>"
    ].join("");
  }).join("");
}

function describeBroadcastChannels() {
  const channels = [];
  if (state.preferences.dropAlertVoice) channels.push("语音");
  if (state.preferences.dropAlertSound) channels.push("提示音");
  if (state.preferences.dropAlertNotify) channels.push("桌面通知");
  return channels.length ? "通过 " + channels.join(" / ") + " 提醒" : "提醒（未选播报方式）";
}

function broadcastDrops(items, options) {
  if (state.preferences.dropAlertSound) {
    playBeep();
  }

  if (state.preferences.dropAlertVoice) {
    const text = "下跌提醒：" + items.map(function (entry) {
      return (entry.name || entry.symbol) + " 下跌 " + Math.abs(entry.changePercent).toFixed(2) + "%";
    }).join("，");
    speak(text);
  }

  if (!options?.test && state.preferences.dropAlertNotify && typeof Notification !== "undefined" && Notification.permission === "granted") {
    const body = items.map(function (entry) {
      return entry.symbol + " " + formatSigned(entry.changePercent) + "%";
    }).join("\n");
    new Notification("下跌提醒", { body });
  }
}

function primeAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) {
      if (!state.audioCtx) state.audioCtx = new Ctx();
      if (state.audioCtx.state === "suspended") state.audioCtx.resume();
    }
  } catch (_) {}

  if (typeof speechSynthesis !== "undefined") {
    try {
      speechSynthesis.resume();
    } catch (_) {}
  }
}

function playBeep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!state.audioCtx) state.audioCtx = new Ctx();
    const ctx = state.audioCtx;
    if (ctx.state === "suspended") ctx.resume();

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = "sine";
    osc.frequency.value = 660;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.22, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch (_) {}
}

function speak(text) {
  if (typeof speechSynthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") return;
  try {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = "zh-CN";
    utterance.rate = 1;
    speechSynthesis.speak(utterance);
  } catch (_) {}
}

function setStatus(type, text) {
  els.statusDot.classList.remove("positive", "negative", "neutral");
  if (type === "positive") {
    els.statusDot.classList.add("positive");
  } else if (type === "negative") {
    els.statusDot.classList.add("negative");
  } else {
    els.statusDot.classList.add("neutral");
  }
  els.statusText.textContent = text;
}

function applyTone(node, value) {
  node.classList.remove("positive", "negative", "neutral");
  if (value > 0) node.classList.add("positive");
  else if (value < 0) node.classList.add("negative");
  else node.classList.add("neutral");
}

function persist(options) {
  saveState({
    items: state.items,
    preferences: state.preferences,
    usPeaks: state.usPeaks,
    marketEvents: state.marketEvents,
    observations: state.observations,
    decisionLogs: state.decisionLogs
  });

  if (!options?.skipCloudSync) {
    void pushToCloud("auto");
  }
}

function formatNumber(value) {
  return Number(value).toFixed(2);
}

function formatMoney(value) {
  if (!Number.isFinite(Number(value))) return "--";
  return "$" + Number(value).toFixed(2);
}

function formatMoneySigned(value) {
  if (!Number.isFinite(Number(value))) return "--";
  const amount = Number(value);
  return (amount > 0 ? "+$" : amount < 0 ? "-$" : "$") + Math.abs(amount).toFixed(2);
}

function formatSigned(value) {
  const text = Number(value).toFixed(2);
  return value > 0 ? "+" + text : text;
}

function formatPair(left, right) {
  if (!Number.isFinite(left) && !Number.isFinite(right)) return "--";
  return [Number.isFinite(left) ? formatNumber(left) : "--", Number.isFinite(right) ? formatNumber(right) : "--"].join(" / ");
}

function formatRange(low, high) {
  if (!Number.isFinite(low) && !Number.isFinite(high)) return "--";
  return [Number.isFinite(low) ? formatNumber(low) : "--", Number.isFinite(high) ? formatNumber(high) : "--"].join(" - ");
}

function formatQuoteTime(value) {
  if (!value) return "--";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "--";
  return date.getHours().toString().padStart(2, "0") + ":" + date.getMinutes().toString().padStart(2, "0") + ":" + date.getSeconds().toString().padStart(2, "0");
}

function formatUnsignedPercent(value) {
  return Number(value).toFixed(2) + "%";
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function describeSeconds(seconds) {
  if (seconds % 60 === 0) return String(seconds / 60) + " 分钟";
  return String(seconds) + " 秒";
}

function formatRelativeTime(date) {
  const diffMs = Date.now() - date.getTime();
  const diffSec = Math.max(0, Math.floor(diffMs / 1000));
  if (diffSec < 60) return diffSec + " 秒前";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return diffMin + " 分钟前";
  const diffHour = Math.floor(diffMin / 60);
  return diffHour + " 小时前";
}

function syncPeaksWithQuotes() {
  const activeSymbols = new Set();

  for (const item of state.items) {
    const symbol = item.symbol;
    if (!symbol) continue;
    activeSymbols.add(symbol);
    const quote = state.quotes[symbol];
    const price = Number(quote?.price);
    if (!Number.isFinite(price) || price <= 0) continue;

    const current = state.usPeaks[symbol];
    if (!current || price > Number(current.peakPrice || 0)) {
      state.usPeaks[symbol] = {
        peakPrice: Number(price.toFixed(3)),
        peakAt: new Date().toISOString()
      };
    }
  }

  for (const symbol of Object.keys(state.usPeaks)) {
    if (!activeSymbols.has(symbol)) {
      delete state.usPeaks[symbol];
    }
  }
}

function capturePersonalObservations() {
  const candidates = buildPersonalObservations({
    marketDate: getNewYorkDate(),
    capturedAt: new Date().toISOString(),
    items: state.items,
    quotes: state.quotes,
    peaks: state.usPeaks,
    strategyRules: parseStrategyRules(state.preferences.strategyRulesText)
  });
  state.observations = mergePersonalObservations(state.observations, candidates);
}

function getDrawdownPercent(item, quote) {
  const currentPrice = Number(quote?.price);
  const peak = state.usPeaks[item.symbol];
  const peakPrice = Number(peak?.peakPrice);
  if (!Number.isFinite(currentPrice) || currentPrice <= 0 || !Number.isFinite(peakPrice) || peakPrice <= 0) {
    return null;
  }
  const drawdown = ((peakPrice - currentPrice) / peakPrice) * 100;
  return Number(Math.max(0, drawdown).toFixed(3));
}
