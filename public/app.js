import { describeConflict, detectDayConflicts, shiftStopsFrom } from "./schedule.js";

const DAY_COLORS = ["#b8482f", "#2f6f68", "#a9762a", "#6b5b95", "#5b6b7a", "#8a5a44", "#4a6fa5"];
const STOP_KINDS = ["start", "sight", "food", "hotel", "transport", "other"];

const els = {
  log: document.getElementById("chat-log"),
  welcome: document.getElementById("welcome"),
  composer: document.getElementById("composer"),
  input: document.getElementById("input"),
  send: document.getElementById("send"),
  suggestions: document.getElementById("suggestions"),
  conn: document.getElementById("conn"),
  connText: document.getElementById("conn-text"),
  newSession: document.getElementById("new-session"),
  mapStage: document.getElementById("map-stage"),
  mapNote: document.getElementById("map-note"),
  mapLegend: document.getElementById("map-legend"),
  daySwitch: document.getElementById("day-switch"),
  tabs: document.getElementById("tabs"),
  planBody: document.getElementById("plan-body"),
  planCount: document.getElementById("plan-count"),
  toast: document.getElementById("toast"),
  placePhoto: document.getElementById("place-photo"),
  placePhotoImg: document.getElementById("place-photo-img"),
  placePhotoName: document.getElementById("place-photo-name"),
  placePhotoAddr: document.getElementById("place-photo-addr"),
  placePhotoNote: document.getElementById("place-photo-note"),
  placePhotoThumbs: document.getElementById("place-photo-thumbs"),
  placePhotoClose: document.getElementById("place-photo-close"),
  photoLightbox: document.getElementById("photo-lightbox"),
  photoLightboxImg: document.getElementById("photo-lightbox-img"),
  photoLightboxName: document.getElementById("photo-lightbox-name"),
  photoLightboxNote: document.getElementById("photo-lightbox-note"),
  photoLightboxCount: document.getElementById("photo-lightbox-count"),
  photoLightboxPrev: document.getElementById("photo-lightbox-prev"),
  photoLightboxNext: document.getElementById("photo-lightbox-next"),
  photoLightboxClose: document.getElementById("photo-lightbox-close"),
};

const state = {
  sessionId: null,
  config: null,
  plans: [],
  activePlanId: null,
  activeDayIndex: 0,
  adoptedPlanId: null,
  skipped: new Set(),
  busy: false,
  eventSource: null,
  current: null,
  toolChips: new Map(),
  mapMode: "svg",
  amap: null,
  amapMap: null,
  mapHost: null,
  toastTimer: null,
  connMode: "connecting",
  ready: Promise.resolve(),
  markReady: null,
  editingPlanId: null,
  draftPlan: null,
  saveTimer: null,
  ignorePlanRenderUntil: 0,
  lastCity: localStorage.getItem("travel.lastCity") || "",
  selectedStopId: null,
  markerEls: new Map(),
  mapObserver: null,
  mapResizeBound: false,
  legsCache: new Map(),
  legsLoading: new Set(),
  fittedKey: null,
  /** 参与避让的地图标签、每段路的折线、停靠点坐标（避让时当作障碍物） */
  mapLabels: [],
  legOverlays: new Map(),
  pinPoints: [],
  selectedLegKey: null,
  labelFrame: null,
  /** 地点图片：按「名称 + 坐标」缓存；photoToken 用于丢弃过期的并发响应 */
  photoCache: new Map(),
  photoToken: 0,
  photoStop: null,
  /** 当前卡片里的地点图片集合，供缩略图和大图预览复用 */
  place: null,
  placePhotoIndex: 0,
};

const welcomeHTML = els.log.innerHTML;

/* ---------------- 启动 ---------------- */

init();

async function init() {
  bindEvents();
  autoGrow();
  try {
    state.config = await fetchJson("/api/config");
  } catch {
    setConn("offline");
    appendNotice("无法连接服务端，请确认 npm run web 已启动。");
    return;
  }

  const querySession = new URLSearchParams(location.search).get("session");
  const storedSession = querySession || readStoredSession();
  const resumed = storedSession ? await tryResume(storedSession) : false;
  if (!resumed) {
    if (querySession) history.replaceState(null, "", location.pathname);
    await createSession();
  }
  loadMapEngine().then(() => renderMap());
}

/** 刷新页面时尝试接回原会话；服务端重启后 404，就退回新建 */
async function tryResume(sessionId) {
  try {
    const response = await fetch(`/api/sessions/${sessionId}`);
    if (!response.ok) return false;
    const data = await response.json();
    state.sessionId = data.sessionId;
    state.plans = data.plans ?? [];
    state.activePlanId = data.selectedPlanId ?? null;
    storeSession(sessionId);
    renderHistory(data.history);
    connectEvents();
    renderPlans();
    renderMap();
    return true;
  } catch {
    return false;
  }
}

async function createSession() {
  const response = await fetch("/api/sessions", { method: "POST" });
  if (!response.ok) throw new Error(`创建会话失败（${response.status}）`);
  const data = await response.json();
  state.sessionId = data.sessionId;
  state.plans = data.plans ?? [];
  state.activePlanId = data.selectedPlanId ?? null;
  storeSession(data.sessionId);
  connectEvents();
  renderPlans();
  renderMap();
}

function connectEvents() {
  if (state.eventSource) state.eventSource.close();
  state.ready = new Promise((resolve) => {
    state.markReady = resolve;
  });
  const source = new EventSource(`/api/sessions/${state.sessionId}/events`);
  state.eventSource = source;
  source.onopen = () => setConn("online");
  source.onerror = () => setConn("reconnecting");
  source.onmessage = (message) => {
    try {
      handleEvent(JSON.parse(message.data));
    } catch (error) {
      console.error("无法解析 SSE 事件", error, message.data);
    }
  };
}

/* ---------------- 事件分发 ---------------- */

function handleEvent(event) {
  switch (event.type) {
    case "ready":
      state.sessionId = event.sessionId;
      state.plans = event.plans ?? [];
      state.activePlanId = event.selectedPlanId ?? null;
      setBusy(event.busy);
      renderPlans();
      renderMap();
      setConn("online");
      if (state.markReady) {
        state.markReady();
        state.markReady = null;
      }
      break;
    case "status":
      setBusy(event.busy);
      if (event.note) showToast(event.note, 5000);
      break;
    case "assistant_start":
      beginAssistant();
      break;
    case "delta":
      appendDelta(event.text);
      break;
    case "thinking":
      appendThinking(event.text);
      break;
    case "tool_start":
      addToolChip(event);
      break;
    case "tool_end":
      finishToolChip(event);
      break;
    case "plan_saved": {
      const localEdit = Date.now() < state.ignorePlanRenderUntil;
      upsertPlan(event.plan);
      if (!localEdit) {
        renderMap();
        renderPlans();
        showToast(`方案《${event.plan.title}》已更新`, 2600);
      }
      break;
    }
    case "plan_selected":
      state.activePlanId = event.planId;
      renderPlans();
      renderMap();
      break;
    case "done":
      finishAssistant();
      break;
    case "error":
      appendNotice(event.message || "服务端返回错误");
      finishAssistant();
      break;
    default:
      break;
  }
}

/* ---------------- 对话渲染 ---------------- */

function beginAssistant() {
  finishAssistant();
  const wrap = el("div", "msg msg-assistant");
  const tools = el("div", "msg-tools");
  const card = el("div", "assistant-card");
  const body = el("div", "md");
  body.dataset.streaming = "1";
  card.append(body);
  wrap.append(tools, card);
  els.log.append(wrap);
  state.current = { wrap, tools, body, text: "", thinking: null };
  scrollToBottom();
}

function appendDelta(text) {
  if (!state.current) beginAssistant();
  const current = state.current;
  current.text += text;
  current.body.textContent = current.text;
  scrollToBottom();
}

function appendThinking(text) {
  if (!state.current) beginAssistant();
  const current = state.current;
  if (!current.thinking) {
    current.thinking = el("div", "thinking");
    current.wrap.prepend(current.thinking);
  }
  current.thinking.textContent = (current.thinking.textContent + text).slice(-240);
  scrollToBottom();
}

function finishAssistant() {
  const current = state.current;
  if (!current) return;
  state.current = null;
  delete current.body.dataset.streaming;
  if (current.text.trim()) {
    current.body.innerHTML = renderMarkdown(current.text);
  } else {
    current.body.remove();
    const hasNotice = current.wrap.querySelector(".notice");
    if (!current.tools.childElementCount && !hasNotice) current.wrap.remove();
  }
  scrollToBottom();
}

function appendUser(text) {
  const wrap = el("div", "msg msg-user");
  wrap.append(el("div", "bubble-user", text));
  els.log.append(wrap);
  scrollToBottom();
}

function appendNotice(message) {
  if (!state.current) beginAssistant();
  const notice = el("div", "notice", message);
  state.current.body.after(notice);
  scrollToBottom();
}

/** 恢复刷新前的对话：只重放文本，工具调用卡片不还原 */
function renderHistory(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  els.log.innerHTML = "";
  for (const item of items) {
    if (item.role === "user") {
      appendUser(item.text);
      continue;
    }
    const wrap = el("div", "msg msg-assistant");
    const card = el("div", "assistant-card");
    const body = el("div", "md");
    body.innerHTML = renderMarkdown(item.text);
    card.append(body);
    wrap.append(card);
    els.log.append(wrap);
  }
  scrollToBottom();
}

function addToolChip(event) {
  if (!state.current) beginAssistant();
  const chip = el("span", "tool-chip");
  chip.dataset.id = event.toolCallId;
  const spin = el("span", "spin");
  const label = el("span", "tool-label", event.label || event.toolName);
  const detail = el("span", "tool-detail", event.detail || "");
  chip.append(spin, label, detail);
  state.current.tools.append(chip);
  state.toolChips.set(event.toolCallId, chip);
  scrollToBottom();
}

function finishToolChip(event) {
  const chip = state.toolChips.get(event.toolCallId);
  if (!chip) return;
  chip.classList.add(event.ok ? "is-done" : "is-error");
  const seconds = (event.durationMs / 1000).toFixed(event.durationMs >= 1000 ? 1 : 2);
  chip.append(el("span", "tool-time", ` · ${seconds}s`));
  state.toolChips.delete(event.toolCallId);
}

/* ---------------- 状态 ---------------- */

function setBusy(busy) {
  state.busy = busy;
  els.send.disabled = busy || !state.sessionId;
  updateConn();
  document.querySelectorAll(".refine-btn").forEach((button) => {
    button.disabled = busy;
  });
}

function setConn(mode) {
  if (["online", "busy", "connecting", "reconnecting", "offline"].includes(mode)) {
    state.connMode = mode;
  }
  updateConn();
}

function updateConn() {
  const mode = state.busy ? "busy" : state.connMode ?? "reconnecting";
  const labels = {
    online: "已连接",
    busy: "生成中",
    connecting: "连接中",
    reconnecting: "重连中",
    offline: "未连接",
  };
  els.connText.textContent = labels[mode] ?? "连接中";
  els.conn.className = `conn${mode === "online" ? " is-online" : ""}${mode === "busy" ? " is-busy" : ""}`;
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    els.log.scrollTop = els.log.scrollHeight;
  });
}

/* ---------------- 发送 ---------------- */

function bindEvents() {
  els.composer.addEventListener("submit", (event) => {
    event.preventDefault();
    send(els.input.value);
  });

  els.input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      send(els.input.value);
    }
  });

  els.input.addEventListener("input", autoGrow);

  els.suggestions.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-prompt]");
    if (!button) return;
    send(button.dataset.prompt);
  });

  els.newSession.addEventListener("click", async () => {
    if (state.busy && !window.confirm("当前回复还在生成，确定要新建会话吗？")) return;
    const previous = state.sessionId;
    resetUi();
    if (previous) {
      fetch(`/api/sessions/${previous}`, { method: "DELETE" }).catch(() => {});
    }
    try {
      await createSession();
    } catch (error) {
      appendNotice(error.message);
    }
  });

  els.tabs.addEventListener("click", (event) => {
    const tab = event.target.closest(".tab");
    if (!tab) return;
    selectPlan(tab.dataset.planId, true);
  });

  els.planBody.addEventListener("change", (event) => {
    const input = event.target.closest('input[type="checkbox"][data-stop-id]');
    if (!input) return;
    const stopId = input.dataset.stopId;
    if (input.checked) state.skipped.delete(stopId);
    else state.skipped.add(stopId);
    renderPlans();
    renderMap();
  });

  els.planBody.addEventListener("click", (event) => {
    const exportBtn = event.target.closest("[data-export]");
    if (exportBtn) {
      void downloadPlan(exportBtn.dataset.export);
      return;
    }
    const adopt = event.target.closest("[data-adopt]");
    if (adopt) {
      adoptPlan(adopt.dataset.adopt);
      return;
    }
    const refine = event.target.closest("[data-refine]");
    if (refine) {
      const plan = getActivePlan();
      if (plan) send(buildRefineMessage(plan));
      return;
    }
    if (event.target.closest("input, label, button, textarea")) return;
    const stop = event.target.closest(".stop");
    if (stop) focusStop(stop.dataset.stopId);
  });

  els.placePhotoClose.addEventListener("click", closePlacePhoto);
  els.placePhotoImg.addEventListener("click", openPhotoLightbox);
  els.photoLightboxPrev.addEventListener("click", () => stepPlacePhoto(-1));
  els.photoLightboxNext.addEventListener("click", () => stepPlacePhoto(1));
  els.photoLightboxClose.addEventListener("click", closePhotoLightbox);
  els.photoLightbox.addEventListener("click", (event) => {
    if (event.target === els.photoLightbox) closePhotoLightbox();
  });
  els.photoLightboxImg.addEventListener("error", () => {
    els.photoLightboxNote.textContent = "图片加载失败，可能已被高德下架";
  });
  document.addEventListener("keydown", (event) => {
    if (els.photoLightbox.hidden) return;
    if (event.key === "Escape") closePhotoLightbox();
    else if (event.key === "ArrowLeft") stepPlacePhoto(-1);
    else if (event.key === "ArrowRight") stepPlacePhoto(1);
  });
  els.placePhotoImg.addEventListener("error", () => {
    els.placePhotoImg.hidden = true;
    els.placePhotoNote.textContent = "图片加载失败，可能已被高德下架";
  });
}

async function send(rawText) {
  const text = String(rawText ?? "").trim();
  if (!text || !state.sessionId || state.busy) return;

  // 等 SSE 建连（最多 1.5s），否则极快的第一条消息可能错过流式事件
  await Promise.race([state.ready, new Promise((resolve) => setTimeout(resolve, 1500))]);
  if (!state.sessionId) return;

  appendUser(text);
  els.input.value = "";
  autoGrow();
  setBusy(true);

  try {
    const response = await fetch(`/api/sessions/${state.sessionId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.error || `发送失败（${response.status}）`);
    }
  } catch (error) {
    setBusy(false);
    appendNotice(error.message);
  }
}

/* ---------------- 方案渲染 ---------------- */

function upsertPlan(plan) {
  const index = state.plans.findIndex((item) => item.id === plan.id);
  if (index >= 0) state.plans[index] = plan;
  else state.plans.push(plan);
  state.plans.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (state.activePlanId !== plan.id) state.activeDayIndex = 0;
  state.activePlanId = plan.id;
}

function getActivePlan() {
  return state.plans.find((plan) => plan.id === state.activePlanId) ?? state.plans[0] ?? null;
}

function selectPlan(planId, notifyServer) {
  closePlacePhoto();
  state.activePlanId = planId;
  state.activeDayIndex = 0;
  state.selectedStopId = null;
  state.editingPlanId = null;
  state.draftPlan = null;
  renderPlans();
  renderMap();
  if (notifyServer && state.sessionId) {
    fetch(`/api/sessions/${state.sessionId}/plans/${planId}/select`, { method: "POST" }).catch(() => {});
  }
}

async function adoptPlan(planId) {
  if (!state.sessionId) return;
  state.adoptedPlanId = planId;
  try {
    await fetch(`/api/sessions/${state.sessionId}/plans/${planId}/select`, { method: "POST" });
    showToast("已采纳这套方案");
  } catch {
    showToast("采纳状态未能同步到服务端");
  }
  renderPlans();
}

/** 一键下载：当天路线图 PNG + 行程方案 Markdown/JSON 压缩包 */
async function downloadPlan(planId) {
  if (!state.sessionId) return;
  const plan = state.plans.find((item) => item.id === planId);
  const button = els.planBody.querySelector(`[data-export="${cssEscape(planId)}"]`);
  const label = button?.textContent;
  if (button) {
    button.disabled = true;
    button.textContent = "打包中…";
  }
  showToast("正在生成行程图和行程单…", 4000);

  try {
    const response = await fetch(`/api/sessions/${state.sessionId}/plans/${planId}/export`);
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(data?.error || `下载失败（${response.status}）`);
    }
    const blob = await response.blob();
    const filename =
      parseFilename(response.headers.get("Content-Disposition")) ||
      `行迹-${plan?.title ?? "行程"}.zip`;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast("压缩包已开始下载");
  } catch (error) {
    showToast(error.message || "下载失败", 5000);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = label || "下载";
    }
  }
}

function parseFilename(header) {
  if (!header) return null;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1]);
    } catch {
      return null;
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain?.[1] ?? null;
}

function renderPlans() {
  const plan = getActivePlan();
  state.activePlanId = plan?.id ?? null;
  els.planCount.textContent = state.plans.length ? `${state.plans.length} 套方案` : "";

  els.tabs.innerHTML = "";
  for (const item of state.plans) {
    const tab = el("button", "tab", item.title);
    tab.type = "button";
    tab.dataset.planId = item.id;
    tab.setAttribute("role", "tab");
    const active = item.id === state.activePlanId;
    tab.setAttribute("aria-selected", String(active));
    tab.classList.toggle("is-active", active);
    if (item.id === state.adoptedPlanId) tab.append(el("span", "tab-badge", "已采纳"));
    els.tabs.append(tab);
  }

  renderDaySwitch(plan);

  els.planBody.innerHTML = "";
  if (!plan) {
    state.editingPlanId = null;
    state.draftPlan = null;
    const empty = el("div", "empty");
    empty.append(
      el("p", null, "还没有结构化方案。"),
      el("p", null, "在左边描述需求，Agent 会把行程写到这里；要求「给我两套方案」时会出现多个标签页。"),
    );
    els.planBody.append(empty);
    return;
  }

  const editing = state.editingPlanId === plan.id && state.draftPlan !== null;
  const view = editing ? state.draftPlan : plan;
  const dayIndex = clampDayIndex(view);
  const day = view.days[dayIndex];
  const dayConflicts = day ? detectDayConflicts(day) : [];
  const conflictsByStop = new Map(dayConflicts.map((conflict) => [conflict.stopId, conflict]));
  const root = el("div", `plan${state.adoptedPlanId === plan.id ? " is-adopted" : ""}`);

  root.append(renderPlanHead(plan, view, editing, dayConflicts.length));
  if (day) {
    if (!editing) root.append(renderDayRoute(view, dayIndex));
    root.append(renderDay(plan, view, day, dayIndex, editing, conflictsByStop));
  }
  root.append(renderPlanFoot(plan, view, editing, day));
  els.planBody.append(root);
}

function clampDayIndex(plan) {
  const last = Math.max(0, (plan?.days.length ?? 1) - 1);
  if (state.activeDayIndex > last) state.activeDayIndex = last;
  if (state.activeDayIndex < 0) state.activeDayIndex = 0;
  return state.activeDayIndex;
}

function renderDaySwitch(plan) {
  const host = els.daySwitch;
  if (!host) return;
  host.innerHTML = "";
  if (!plan || plan.days.length <= 1) {
    host.hidden = true;
    return;
  }
  host.hidden = false;
  const index = clampDayIndex(plan);
  plan.days.forEach((day, dayIndex) => {
    const tab = el("button", "day-tab", day.label || `第 ${dayIndex + 1} 天`);
    tab.type = "button";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(dayIndex === index));
    tab.classList.toggle("is-active", dayIndex === index);
    if (day.date) tab.append(el("span", "day-tab-date", day.date));
    tab.addEventListener("click", () => {
      if (state.activeDayIndex === dayIndex) return;
      closePlacePhoto();
      state.activeDayIndex = dayIndex;
      state.selectedLegKey = null;
      renderPlans();
      renderMap();
    });
    host.append(tab);
  });
}

/** 当前这一天的路线概览；数据还没算好时返回加载提示 */
function renderDayRoute(view, dayIndex) {
  const data = state.legsCache.get(`${view.id}:${view.revision}`);
  const legs = data?.days[dayIndex]?.legs;
  const wrap = el("div", "day-route");
  const stops = indexStops(view);

  if (!legs) {
    wrap.append(el("p", "day-route-empty", "正在规划这一天的路线…"));
    return wrap;
  }
  if (legs.length === 0) return wrap;

  for (const leg of legs) {
    const style = SEGMENT_STYLES[MODE_TO_SEGMENT[leg.mode]] ?? SEGMENT_STYLES.walk;
    const legKey = `${leg.fromStopId}>${leg.toStopId}`;
    const row = el("button", `route-leg${state.selectedLegKey === legKey ? " is-active" : ""}`);
    row.type = "button";
    row.dataset.legKey = legKey;
    row.style.setProperty("--seg-color", style.color);

    const head = el("div", "route-leg-head");
    head.append(el("span", "route-leg-icon", style.icon));
    const rides = (leg.segments ?? []).filter((segment) => segment.mode !== "walk");
    if (rides.length > 0) {
      for (const ride of rides) {
        const rideStyle = SEGMENT_STYLES[ride.mode] ?? style;
        const rideColor =
          ride.mode === "subway" ? (metroColor(ride.lineName) ?? rideStyle.color) : rideStyle.color;
        const badge = el("span", "route-badge", shortLine(ride.lineName) || style.label);
        badge.style.background = rideColor;
        head.append(badge);
      }
    } else {
      const badge = el("span", "route-badge", style.label);
      badge.style.background = style.color;
      head.append(badge);
      if (leg.distanceMeters) head.append(el("span", "route-leg-meta", shortDistance(leg.distanceMeters)));
    }
    if (leg.durationSeconds > 0) head.append(el("span", "route-leg-meta", shortDuration(leg.durationSeconds)));
    if (leg.costYuan) head.append(el("span", "route-leg-meta", `¥${Math.round(leg.costYuan)}`));

    const detail = el("div", "route-leg-detail");
    const rails = rides.filter((segment) => segment.lineName);
    if (rails.length > 0) {
      const first = rails[0];
      const last = rails[rails.length - 1];
      const stopsCount = rails.reduce((sum, segment) => sum + (segment.stopCount ?? 0), 0);
      const board = `${first.fromStop ?? "上车站"}${first.entrance ? ` ${first.entrance}进` : ""}`;
      const alight = `${last.toStop ?? "下车站"}${last.exit ? ` ${last.exit}出` : ""}`;
      detail.textContent = `${board} → ${alight}${stopsCount ? ` · ${stopsCount} 站` : ""}`;
    } else {
      const from = stops.get(leg.fromStopId);
      const to = stops.get(leg.toStopId);
      const parts = [];
      if (from && to) parts.push(`${shortLabel(from.name)} → ${shortLabel(to.name)}`);
      if (leg.note) parts.push(leg.note);
      detail.textContent = parts.join(" · ");
    }

    row.append(head);
    if (detail.textContent) row.append(detail);
    row.addEventListener("click", () => {
      selectLeg(legKey);
      zoomToLeg(legKey);
    });
    wrap.append(row);
  }
  return wrap;
}

function renderPlanHead(plan, view, editing, conflictCount) {
  const head = el("div", "plan-head");
  const left = el("div", "plan-head-main");

  if (editing) {
    const title = document.createElement("input");
    title.type = "text";
    title.className = "edit-title";
    title.maxLength = 60;
    title.value = view.title;
    title.setAttribute("aria-label", "方案标题");
    title.addEventListener("input", () => {
      view.title = title.value;
    });
    left.append(title);

    const summary = document.createElement("textarea");
    summary.className = "edit-summary";
    summary.rows = 2;
    summary.maxLength = 240;
    summary.placeholder = "一句话概括这版方案";
    summary.value = view.summary ?? "";
    summary.addEventListener("input", () => {
      view.summary = summary.value.trim() || undefined;
    });
    left.append(summary);
  } else {
    left.append(el("h4", "plan-title", view.title));
    if (view.summary) left.append(el("p", "plan-summary", view.summary));
  }

  const meta = el("div", "plan-meta");
  meta.append(el("span", null, `${view.days.length} 天`));
  const totalStops = view.days.reduce((sum, day) => sum + day.stops.length, 0);
  meta.append(el("span", null, `${totalStops} 个地点`));
  if (conflictCount > 0) {
    meta.append(el("span", "conflict-count", `⚠ ${conflictCount} 处时间冲突`));
  }

  if (editing) {
    const budget = el("label", "budget-field");
    budget.append(el("span", null, "预算"));
    const input = document.createElement("input");
    input.type = "number";
    input.min = "0";
    input.step = "50";
    input.className = "budget-input";
    input.placeholder = "未设置";
    input.value = view.budgetYuan ?? "";
    input.addEventListener("input", () => {
      if (input.value === "") {
        view.budgetYuan = undefined;
        return;
      }
      const value = Number(input.value);
      view.budgetYuan = Number.isFinite(value) ? Math.max(0, Math.round(value)) : undefined;
    });
    budget.append(input, el("span", null, "元"));
    meta.append(budget);
  } else {
    meta.append(
      el("span", "budget-text", view.budgetYuan != null ? `预算 ¥${view.budgetYuan}` : "未设预算"),
    );
  }
  left.append(meta);

  const right = el("div", "plan-head-right");
  const badge = el("span", "save-badge");
  badge.dataset.saveBadge = plan.id;
  right.append(badge);

  if (editing) {
    const cancel = el("button", "plan-btn", "取消");
    cancel.type = "button";
    cancel.addEventListener("click", cancelEdit);
    const save = el("button", "plan-btn is-primary", "保存方案");
    save.type = "button";
    save.addEventListener("click", () => {
      void saveDraft(plan);
    });
    right.append(cancel, save);
  } else {
    const download = el("button", "plan-btn", "下载");
    download.type = "button";
    download.dataset.export = plan.id;
    download.title = "下载行程图和行程单压缩包";

    const edit = el("button", "plan-btn", "编辑");
    edit.type = "button";
    edit.addEventListener("click", () => startEdit(plan));
    const adopt = el(
      "button",
      `adopt-btn${state.adoptedPlanId === plan.id ? " is-adopted" : ""}`,
      state.adoptedPlanId === plan.id ? "已采纳" : "采纳此方案",
    );
    adopt.type = "button";
    adopt.dataset.adopt = plan.id;
    right.append(download, edit, adopt);
  }

  head.append(left, right);
  return head;
}

function renderDay(plan, view, day, dayIndex, editing, conflictsByStop) {
  const section = el("section", "day");
  const head = el("div", "day-head");
  head.append(el("span", "day-label", day.label));
  if (day.date) head.append(el("span", "day-date", day.date));
  if (editing) {
    const add = el("button", "add-stop", "＋ 添加地点");
    add.type = "button";
    add.addEventListener("click", () => openPlaceSearch(day, add));
    head.append(add);
  }
  section.append(head);

  const list = el("ul", `stops${editing ? " stops-editable" : ""}`);
  day.stops.forEach((stop, stopIndex) => {
    if (!editing && stopIndex > 0) {
      const leg = findLegTo(stop.id);
      if (leg) list.append(renderLegRow(leg));
    }
    list.append(
      editing
        ? renderStopEditor(view, day, stop, stopIndex, dayIndex, conflictsByStop.get(stop.id))
        : renderStopReadonly(plan, stop, stopIndex, dayIndex, conflictsByStop.get(stop.id)),
    );
  });
  section.append(list);
  return section;
}

function renderStopReadonly(plan, stop, index, dayIndex, conflict) {
  const item = el("li", "stop");
  item.dataset.stopId = stop.id;
  if (state.skipped.has(stop.id)) item.classList.add("is-skipped");
  if (state.selectedStopId === stop.id) item.classList.add("is-selected");
  if (conflict) item.classList.add("is-conflict");
  item.addEventListener("click", (event) => {
    if (event.target.closest("input, label, button")) return;
    selectStop(stop.id);
  });

  item.append(el("span", "stop-time", stop.time));
  item.append(el("span", `stop-dot kind-${kindOf(stop.kind)}`, String(index + 1)));

  const body = el("div", "stop-body");
  body.append(el("p", "stop-name", stop.name));
  if (stop.note) body.append(el("p", "stop-note", stop.note));
  if (stop.stayMinutes) body.append(el("p", "stop-stay", `建议停留 ${stop.stayMinutes} 分钟`));
  if (conflict) {
    body.append(renderConflictTip(conflict, () => startEditWithShift(plan, dayIndex, conflict)));
  }
  item.append(body);

  item.append(renderIncludeCheck(stop));
  return item;
}

/** 在当前方案已算好的路线里找「到达这一站」的那段 */
function findLegTo(stopId) {
  const plan = getActivePlan();
  if (!plan) return null;
  const data = state.legsCache.get(`${plan.id}:${plan.revision}`);
  for (const day of data?.days ?? []) {
    for (const leg of day.legs) if (leg.toStopId === stopId) return leg;
  }
  return null;
}

/** 方案面板里每站上方的一行交通说明，点击后在地图上高亮这段路 */
function renderLegLink(leg) {
  const style = SEGMENT_STYLES[MODE_TO_SEGMENT[leg.mode]] ?? SEGMENT_STYLES.walk;
  const legKey = `${leg.fromStopId}>${leg.toStopId}`;
  const link = el("button", `stop-leg${state.selectedLegKey === legKey ? " is-active" : ""}`);
  link.type = "button";
  link.dataset.legKey = legKey;
  link.style.setProperty("--seg-color", style.color);
  link.append(el("span", "stop-leg-icon", style.icon), document.createTextNode(legChipText(leg)));
  const firstRail = (leg.segments ?? []).find((segment) => segment.entrance);
  if (firstRail) link.append(el("span", "stop-leg-gate", `${firstRail.entrance}进`));
  link.addEventListener("click", (event) => {
    event.stopPropagation();
    selectLeg(legKey);
    zoomToLeg(legKey);
  });
  return link;
}

/** 放在两个停靠点之间的一段交通说明，视觉上属于「上一站 → 下一站」 */
function renderLegRow(leg) {
  const style = SEGMENT_STYLES[MODE_TO_SEGMENT[leg.mode]] ?? SEGMENT_STYLES.walk;
  const row = el("li", "leg-row");
  row.style.setProperty("--seg-color", style.color);
  row.append(el("span", "leg-time"), el("span", "leg-dot"));
  const body = el("div", "leg-row-body");
  body.append(renderLegLink(leg));
  row.append(body);
  return row;
}

/** 把选中的路段完整放进视野 */
function zoomToLeg(legKey) {
  const entry = state.legOverlays?.get(legKey);
  if (!entry || !state.amapMap) return;
  // 右侧留出详情卡片的宽度，避免终点被卡片挡住（avoid 顺序：上、下、左、右）
  const cardSpace = Math.min(340, els.mapStage.clientWidth * 0.45);
  state.amapMap.setFitView(entry.lines, false, [70, 70, 70, cardSpace], 17);
}

function renderStopEditor(view, day, stop, index, dayIndex, conflict) {
  const item = el("li", "stop-row");
  item.dataset.stopId = stop.id;
  if (state.skipped.has(stop.id)) item.classList.add("is-skipped");
  if (state.selectedStopId === stop.id) item.classList.add("is-selected");
  if (conflict) item.classList.add("is-conflict");

  const main = el("div", "stop-row-main");
  main.append(el("span", "stop-seq", String(index + 1)));

  const time = document.createElement("input");
  time.type = "time";
  time.className = "edit-time";
  time.value = stop.time;
  time.setAttribute("aria-label", "到达时间");
  time.addEventListener("change", () => {
    if (time.value) {
      stop.time = time.value;
      // 改了到达时间后立即重算冲突提示（草稿态，不会写服务端）
      renderPlans();
    }
  });

  const name = document.createElement("input");
  name.type = "text";
  name.className = "edit-name";
  name.maxLength = 60;
  name.value = stop.name;
  name.setAttribute("aria-label", "地点名称");
  name.addEventListener("input", () => {
    stop.name = name.value;
  });

  const stay = document.createElement("input");
  stay.type = "number";
  stay.className = "edit-stay";
  stay.min = "1";
  stay.max = "600";
  stay.placeholder = "停留";
  stay.setAttribute("aria-label", "停留分钟数");
  if (stop.stayMinutes) stay.value = String(stop.stayMinutes);
  stay.addEventListener("input", () => {
    const value = Number(stay.value);
    stop.stayMinutes =
      stay.value === "" || !Number.isFinite(value)
        ? undefined
        : Math.min(600, Math.max(1, Math.round(value)));
  });
  stay.addEventListener("change", () => {
    // 停留时长影响离开时间，失焦后重算冲突提示（草稿态）
    renderPlans();
  });

  const stayWrap = el("span", "stay-field");
  stayWrap.append(stay, el("span", "stay-unit", "分"));

  const actions = el("div", "stop-actions");
  actions.append(
    miniBtn("↑", "上移", index === 0, () => moveStop(view, day, index, -1)),
    miniBtn("↓", "下移", index === day.stops.length - 1, () => moveStop(view, day, index, 1)),
    miniBtn("✕", "删除", false, () => removeStop(day, index)),
  );
  main.append(time, name, stayWrap, actions);

  const sub = el("div", "stop-row-sub");
  if (index > 0) {
    const mode = document.createElement("select");
    mode.className = "edit-mode";
    mode.setAttribute("aria-label", "从上一站的交通方式");
    for (const [value, text] of TRANSPORT_OPTIONS) {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = text;
      mode.append(option);
    }
    mode.value = stop.arriveBy ?? "";
    mode.addEventListener("change", () => {
      stop.arriveBy = mode.value || undefined;
    });
    sub.append(mode);
  }
  const note = document.createElement("input");
  note.type = "text";
  note.className = "edit-note";
  note.maxLength = 160;
  note.placeholder = "备注：门票、预约、排队…";
  note.value = stop.note ?? "";
  note.addEventListener("input", () => {
    stop.note = note.value.trim() || undefined;
  });
  sub.append(note, renderIncludeCheck(stop));

  item.append(main, sub);
  if (conflict) {
    item.append(renderConflictTip(conflict, () => shiftDraftConflict(view, dayIndex, conflict)));
  }
  return item;
}

function renderIncludeCheck(stop) {
  const check = el("label", "stop-check");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = !state.skipped.has(stop.id);
  box.dataset.stopId = stop.id;
  check.append(box, document.createTextNode("纳入"));
  return check;
}

function renderPlanFoot(plan, view, editing, day) {
  const dayStops = day?.stops ?? [];
  const totalStops = dayStops.length;
  const included = dayStops.filter((stop) => !state.skipped.has(stop.id)).length;
  const foot = el("div", "plan-foot");
  foot.append(
    el(
      "span",
      null,
      editing
        ? `正在编辑 · 共 ${totalStops} 个地点`
        : `已纳入 ${included} / ${totalStops} 个地点`,
    ),
  );

  if (editing) {
    return foot;
  }

  const actions = el("div", "plan-foot-actions");
  const refine = el("button", "refine-btn", "按我的选择调整");
  refine.type = "button";
  refine.dataset.refine = plan.id;
  refine.disabled = state.busy;
  actions.append(refine);
  foot.append(actions);
  return foot;
}

function miniBtn(text, label, disabled, onClick) {
  const button = el("button", "mini-btn", text);
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.disabled = Boolean(disabled);
  button.addEventListener("click", onClick);
  return button;
}

/** 冲突提示条：说明 + 顺延按钮；按钮动作由只读/编辑两种场景各自传入 */
function renderConflictTip(conflict, onShift) {
  const tip = el("div", "conflict-tip");
  tip.append(el("span", "conflict-text", describeConflict(conflict)));
  const shift = el("button", "mini-btn shift-btn", `顺延 ${conflict.minutesLate} 分钟`);
  shift.type = "button";
  shift.addEventListener("click", (event) => {
    event.stopPropagation();
    onShift();
  });
  tip.append(shift);
  return tip;
}

/** 只读态点「顺延」：进入编辑草稿并先把时间整体后移，用户确认后点「保存方案」 */
function startEditWithShift(plan, dayIndex, conflict) {
  state.activeDayIndex = dayIndex;
  startEdit(plan);
  const day = state.draftPlan?.days[dayIndex];
  if (!day) return;
  day.stops = shiftStopsFrom(day.stops, conflict.stopIndex + 1, conflict.minutesLate);
  renderPlans();
  showToast(`已顺延 ${conflict.minutesLate} 分钟，确认后点「保存方案」`, 3200);
}

/** 编辑态顺延：只改草稿、不写服务端，等用户点「保存方案」 */
function shiftDraftConflict(view, dayIndex, conflict) {
  const day = view.days[dayIndex];
  if (!day) return;
  day.stops = shiftStopsFrom(day.stops, conflict.stopIndex + 1, conflict.minutesLate);
  renderPlans();
  showToast(`已顺延 ${conflict.minutesLate} 分钟，确认后点「保存方案」`, 3000);
}

function startEdit(plan) {
  state.editingPlanId = plan.id;
  state.draftPlan =
    typeof structuredClone === "function"
      ? structuredClone(plan)
      : JSON.parse(JSON.stringify(plan));
  renderPlans();
}

function cancelEdit() {
  state.editingPlanId = null;
  state.draftPlan = null;
  renderPlans();
}

function moveStop(view, day, index, delta) {
  const target = index + delta;
  if (target < 0 || target >= day.stops.length) return;
  const [item] = day.stops.splice(index, 1);
  if (!item) return;
  day.stops.splice(target, 0, item);
  renderPlans();
}

function removeStop(day, index) {
  if (day.stops.length <= 1) {
    showToast("每天至少保留一个地点", 2500);
    return;
  }
  const [removed] = day.stops.splice(index, 1);
  if (removed) state.skipped.delete(removed.id);
  if (removed && state.selectedStopId === removed.id) state.selectedStopId = null;
  renderPlans();
}

function openPlaceSearch(day, anchor) {
  const host = anchor.parentElement;
  const existing = host.querySelector(".place-search");
  if (existing) {
    existing.remove();
    return;
  }

  const panel = el("div", "place-search");
  const row = el("div", "place-search-row");
  const query = document.createElement("input");
  query.type = "text";
  query.className = "edit-name";
  query.placeholder = "搜索地点，如「外滩」";
  const city = document.createElement("input");
  city.type = "text";
  city.className = "edit-city";
  city.placeholder = "城市";
  city.value = state.lastCity;
  const submit = el("button", "mini-btn", "搜索");
  submit.type = "button";
  row.append(query, city, submit);

  const results = el("div", "place-results");
  panel.append(row, results);
  host.append(panel);
  query.focus();

  const run = async () => {
    const text = query.value.trim();
    if (!text) return;
    const cityText = city.value.trim();
    if (cityText) {
      state.lastCity = cityText;
      localStorage.setItem("travel.lastCity", cityText);
    }
    results.textContent = "搜索中…";
    try {
      const params = new URLSearchParams({ q: text });
      if (cityText) params.set("city", cityText);
      const data = await fetchJson(`/api/sessions/${state.sessionId}/places?${params}`);
      results.innerHTML = "";
      if (!data.items.length) {
        results.append(el("p", "place-empty", "没有找到，换个关键词试试"));
        return;
      }
      for (const place of data.items) {
        const option = el("button", "place-option");
        option.type = "button";
        option.append(el("strong", null, place.name));
        if (place.address) option.append(el("span", null, place.address));
        option.addEventListener("click", () => {
          addStop(day, place);
          panel.remove();
        });
        results.append(option);
      }
    } catch (error) {
      results.textContent = error.message || "搜索失败";
    }
  };
  submit.addEventListener("click", run);
  query.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      run();
    }
  });
}

function addStop(day, place) {
  const last = day.stops[day.stops.length - 1];
  const time = last ? addMinutes(last.time, 60) : "09:00";
  day.stops.push({
    id: `local-${Math.random().toString(36).slice(2, 10)}`,
    time,
    name: place.name,
    location: place.location,
    kind: "sight",
  });
  renderPlans();
  showToast(`已添加「${place.name}」，记得核对时间`, 2500);
}

function addMinutes(hhmm, minutes) {
  const [hours, mins] = String(hhmm).split(":").map(Number);
  const total = ((hours || 0) * 60 + (mins || 0) + minutes) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

async function saveDraft(plan) {
  const draft = state.draftPlan;
  if (!draft || !state.sessionId) return;
  const problem = validatePlan(draft);
  if (problem) {
    setSaveBadge(plan.id, "error");
    showToast(problem, 4000);
    return;
  }

  setSaveBadge(plan.id, "saving");
  state.ignorePlanRenderUntil = Date.now() + 2500;
  try {
    const response = await fetch(`/api/sessions/${state.sessionId}/plans/${plan.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payloadOf(draft)),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "保存失败");
    state.editingPlanId = null;
    state.draftPlan = null;
    if (data.plan) upsertPlan(data.plan);
    renderPlans();
    renderMap();
    showToast("方案已保存，Agent 会看到你改过的版本");
  } catch (error) {
    setSaveBadge(plan.id, "error");
    showToast(error.message || "保存失败", 5000);
  }
}

function payloadOf(plan) {
  return {
    title: plan.title,
    summary: plan.summary ?? "",
    budgetYuan: plan.budgetYuan ?? null,
    days: plan.days.map((day) => ({
      label: day.label,
      date: day.date,
      stops: day.stops.map((stop) => ({
        id: stop.id,
        time: stop.time,
        name: stop.name,
        location: `${stop.location.lng},${stop.location.lat}`,
        kind: stop.kind,
        stayMinutes: stop.stayMinutes,
        arriveBy: stop.arriveBy || undefined,
        note: stop.note,
      })),
    })),
  };
}

function validatePlan(plan) {
  for (const day of plan.days) {
    if (!day.stops.length) return `${day.label} 至少保留一个地点`;
    for (const stop of day.stops) {
      if (!stop.name || !stop.name.trim()) return "地点名称不能为空";
      if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(stop.time)) {
        return `「${stop.name}」的时间格式应为 HH:mm`;
      }
    }
  }
  return null;
}

function setSaveBadge(planId, mode) {
  const badge = els.planBody.querySelector(`[data-save-badge="${cssEscape(planId)}"]`);
  if (!badge) return;
  const text = mode === "saving" ? "保存中…" : mode === "saved" ? "已同步" : "保存失败";
  badge.textContent = text;
  badge.className = `save-badge is-${mode}`;
}

function countIncluded(plan) {
  let count = 0;
  for (const day of plan.days) {
    for (const stop of day.stops) {
      if (!state.skipped.has(stop.id)) count += 1;
    }
  }
  return count;
}

function buildRefineMessage(plan) {
  const skipped = [];
  const kept = [];
  for (const day of plan.days) {
    for (const stop of day.stops) {
      (state.skipped.has(stop.id) ? skipped : kept).push(stop.name);
    }
  }
  const parts = [`我想调整方案《${plan.title}》（planId=${plan.id}）。`];
  if (skipped.length) parts.push(`去掉：${skipped.join("、")}。`);
  if (kept.length) parts.push(`保留：${kept.join("、")}。`);
  parts.push("请重新梳理时间与交通衔接，避免折返；需要时重新查路线和天气，最后用 trip_save_plan 覆盖更新这个方案。");
  return parts.join("");
}

/** 选中某个停留点：高亮表单行与地图标号，并把地图移到它 */
function selectStop(stopId) {
  state.selectedStopId = stopId;

  els.planBody.querySelectorAll(".stop-row").forEach((row) => {
    row.classList.toggle("is-selected", row.dataset.stopId === stopId);
  });
  els.mapStage.querySelectorAll(".fallback-dot").forEach((dot) => {
    dot.classList.toggle("is-selected", dot.dataset.stopId === stopId);
  });
  for (const [id, pin] of state.markerEls) {
    pin.classList.toggle("is-active", id === stopId);
  }

  const row = els.planBody.querySelector(`.stop-row[data-stop-id="${cssEscape(stopId)}"]`);
  if (row) row.scrollIntoView({ behavior: "smooth", block: "center" });

  const plan = getActivePlan();
  const stop = plan ? findStop(plan, stopId) : null;
  if (stop && state.mapHost === "amap" && state.amapMap) {
    state.amapMap.setZoomAndCenter(
      Math.max(state.amapMap.getZoom(), 15),
      [stop.location.lng, stop.location.lat],
      false,
      300,
    );
  }
  if (stop) void showPlacePhoto(stop);
}

function focusStop(stopId) {
  selectStop(stopId);
}

function findStop(plan, stopId) {
  for (const day of plan.days) {
    for (const stop of day.stops) {
      if (stop.id === stopId) return stop;
    }
  }
  return null;
}

/* ---------------- 地点图片 ---------------- */

function photoKey(stop) {
  return `${stop.name}|${stop.location.lng.toFixed(5)},${stop.location.lat.toFixed(5)}`;
}

/** 地图上点击某个地点：查高德 POI 图片并弹在图上；同一地点命中缓存 */
async function showPlacePhoto(stop) {
  if (!state.sessionId || !stop) return;
  state.photoStop = stop;
  const token = ++state.photoToken;
  openPhotoPanel(stop);

  const cached = state.photoCache.get(photoKey(stop));
  if (cached !== undefined) {
    renderPhotoPanel(cached);
    return;
  }

  try {
    const params = new URLSearchParams({
      name: stop.name,
      location: `${stop.location.lng},${stop.location.lat}`,
    });
    const data = await fetchJson(`/api/sessions/${state.sessionId}/places/photo?${params}`);
    if (token !== state.photoToken) return;
    const place = data.place ?? null;
    state.photoCache.set(photoKey(stop), place);
    renderPhotoPanel(place);
  } catch {
    if (token !== state.photoToken) return;
    renderPhotoPanel(null, "图片加载失败，请稍后再试");
  }
}

function openPhotoPanel(stop) {
  if (!els.placePhoto) return;
  els.placePhoto.hidden = false;
  els.placePhoto.classList.add("is-loading");
  els.placePhotoName.textContent = stop.name;
  els.placePhotoAddr.textContent = "";
  els.placePhotoImg.hidden = true;
  els.placePhotoImg.removeAttribute("src");
  els.placePhotoThumbs.innerHTML = "";
  els.placePhotoThumbs.hidden = true;
  els.placePhotoNote.textContent = "正在查找地点图片…";
}

function renderPhotoPanel(place, error) {
  if (!els.placePhoto) return;
  els.placePhoto.classList.remove("is-loading");
  els.placePhotoThumbs.innerHTML = "";
  els.placePhotoThumbs.hidden = true;
  if (!place || !Array.isArray(place.photos) || place.photos.length === 0) {
    state.place = null;
    state.placePhotoIndex = 0;
    els.placePhotoImg.hidden = true;
    els.placePhotoNote.textContent = error ?? "高德暂无该地点的图片";
    return;
  }
  state.place = place;
  state.placePhotoIndex = 0;
  els.placePhotoName.textContent = place.name;
  els.placePhotoAddr.textContent = place.address ?? "";
  els.placePhotoImg.hidden = false;
  els.placePhotoImg.title = "点击查看大图";
  els.placePhotoNote.textContent = `${
    place.distanceMeters > 0 ? `距所选地点约 ${place.distanceMeters} 米 · ` : ""
  }图片来自高德（${place.photos.length} 张）· 点击图片看大图`;
  renderPhotoThumbs(place);
  applyCardPhoto();
}

/** 多张图时在卡片里显示缩略图，点缩略图切换主图 */
function renderPhotoThumbs(place) {
  els.placePhotoThumbs.innerHTML = "";
  const photos = place.photos ?? [];
  els.placePhotoThumbs.hidden = photos.length < 2;
  if (photos.length < 2) return;
  photos.forEach((url, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `place-photo-thumb${index === state.placePhotoIndex ? " is-active" : ""}`;
    button.setAttribute("aria-label", `查看第 ${index + 1} 张图片`);
    const img = document.createElement("img");
    img.src = url;
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    button.append(img);
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      selectPlacePhoto(index);
    });
    els.placePhotoThumbs.append(button);
  });
}

function selectPlacePhoto(index) {
  const photos = state.place?.photos ?? [];
  if (!photos[index]) return;
  state.placePhotoIndex = index;
  els.placePhotoThumbs.querySelectorAll(".place-photo-thumb").forEach((thumb, thumbIndex) => {
    thumb.classList.toggle("is-active", thumbIndex === index);
  });
  applyCardPhoto();
  if (!els.photoLightbox.hidden) applyLightboxPhoto();
}

function applyCardPhoto() {
  const place = state.place;
  const url = place?.photos?.[state.placePhotoIndex];
  if (!place || !url) return;
  els.placePhotoImg.src = url;
  els.placePhotoImg.alt = `${place.name} 的图片`;
}

function closePlacePhoto() {
  if (!els.placePhoto) return;
  state.photoToken += 1;
  state.photoStop = null;
  state.place = null;
  state.placePhotoIndex = 0;
  closePhotoLightbox();
  els.placePhoto.hidden = true;
  els.placePhoto.classList.remove("is-loading");
  els.placePhotoImg.removeAttribute("src");
  els.placePhotoImg.hidden = true;
  els.placePhotoThumbs.innerHTML = "";
  els.placePhotoThumbs.hidden = true;
}

/** 点卡片图片打开全屏大图；支持按钮、Esc、点遮罩、左右方向键 */
function openPhotoLightbox() {
  if (!state.place?.photos?.length) return;
  els.photoLightbox.hidden = false;
  document.body.classList.add("lightbox-open");
  applyLightboxPhoto();
  els.photoLightboxClose.focus();
}

function applyLightboxPhoto() {
  const place = state.place;
  const photos = place?.photos ?? [];
  const url = photos[state.placePhotoIndex];
  if (!place || !url) return;
  els.photoLightboxImg.src = url;
  els.photoLightboxImg.alt = `${place.name} 大图`;
  els.photoLightboxName.textContent = place.name;
  els.photoLightboxNote.textContent = place.address ?? "";
  const multiple = photos.length > 1;
  els.photoLightboxPrev.hidden = !multiple;
  els.photoLightboxNext.hidden = !multiple;
  els.photoLightboxCount.textContent = multiple
    ? `${state.placePhotoIndex + 1} / ${photos.length}`
    : "";
}

/** 在大图里左右切换，循环浏览 */
function stepPlacePhoto(delta) {
  const photos = state.place?.photos ?? [];
  if (photos.length < 2) return;
  const next = (state.placePhotoIndex + delta + photos.length) % photos.length;
  selectPlacePhoto(next);
}

function closePhotoLightbox() {
  if (!els.photoLightbox || els.photoLightbox.hidden) return;
  els.photoLightbox.hidden = true;
  els.photoLightboxImg.removeAttribute("src");
  els.photoLightboxPrev.hidden = true;
  els.photoLightboxNext.hidden = true;
  els.photoLightboxCount.textContent = "";
  document.body.classList.remove("lightbox-open");
}

/* ---------------- 地图 ---------------- */

async function loadMapEngine() {
  if (!state.config?.hasMap) {
    state.mapMode = "svg";
    els.mapNote.textContent = "";
    return;
  }
  try {
    await loadAmapScript(state.config.amapJsKey, state.config.amapJsSecurityCode);
    state.mapMode = "amap";
    els.mapNote.textContent = "";
  } catch (error) {
    console.warn("高德 JS API 加载失败：", error);
    state.mapMode = "svg";
    els.mapNote.textContent = "";
    showToast("地图加载失败，已切换为示意图", 4000);
  }
}

function loadAmapScript(key, securityCode) {
  return new Promise((resolve, reject) => {
    if (window.AMap) {
      resolve(window.AMap);
      return;
    }
    if (securityCode) {
      window._AMapSecurityConfig = { securityJsCode: securityCode };
    }
    const script = document.createElement("script");
    script.src = `https://webapi.amap.com/maps?v=2.0&key=${encodeURIComponent(key)}&plugin=AMap.Scale,AMap.ToolBar`;
    const timer = setTimeout(() => reject(new Error("加载超时")), 9000);
    script.onload = () => {
      clearTimeout(timer);
      if (window.AMap) resolve(window.AMap);
      else reject(new Error("AMap 未挂载到 window"));
    };
    script.onerror = () => {
      clearTimeout(timer);
      reject(new Error("脚本加载失败"));
    };
    document.head.append(script);
  });
}

function renderMap() {
  const plan = getActivePlan();
  if (!plan || plan.days.every((day) => day.stops.length === 0)) {
    showMapPlaceholder();
    renderLegend(null);
    return;
  }
  if (state.mapMode === "amap") {
    renderAmap(plan);
  } else {
    renderSvgMap(plan);
  }
}

function showMapPlaceholder() {
  closePlacePhoto();
  els.mapStage.innerHTML = `
    <div class="map-placeholder">
      <svg viewBox="0 0 48 48" width="42" height="42" aria-hidden="true">
        <path d="M24 4a14 14 0 0 0-14 14c0 10 14 26 14 26s14-16 14-26A14 14 0 0 0 24 4z" fill="none" stroke="currentColor" stroke-width="2.4"/>
        <circle cx="24" cy="18" r="5" fill="none" stroke="currentColor" stroke-width="2.4"/>
      </svg>
      <p>方案生成后，这里会画出当天路线</p>
    </div>`;
  state.amapMap = null;
  state.mapHost = null;
  state.fittedKey = null;
}

/** 交通方式 → 地图样式。颜色只有 6 种，打车与自驾共用一种，避免图上元素过杂 */
const SEGMENT_STYLES = {
  walk: { label: "步行", icon: "🚶", color: "#0e9f8a", dashed: true, weight: 6 },
  bicycle: { label: "骑行", icon: "🚲", color: "#d9822b", dashed: true, weight: 5 },
  subway: { label: "地铁", icon: "🚇", color: "#2f62d8", weight: 7 },
  bus: { label: "公交", icon: "🚌", color: "#1f9d55", weight: 7 },
  taxi: { label: "打车", icon: "🚕", color: "#3d4a5c", weight: 6 },
  driving: { label: "自驾", icon: "🚗", color: "#3d4a5c", weight: 6 },
  railway: { label: "高铁/火车", icon: "🚄", color: "#8e44ad", dashed: true, weight: 6 },
};

/** 停靠点 arriveBy → 主分段样式 */
const MODE_TO_SEGMENT = {
  walking: "walk",
  bicycling: "bicycle",
  subway: "subway",
  bus: "bus",
  taxi: "taxi",
  driving: "driving",
  railway: "railway",
};

/** 上海地铁线路色，按「X号线」匹配；没有命中时退回地铁统一蓝 */
const METRO_COLORS = {
  1: "#E4393C",
  2: "#8CC63F",
  3: "#F9C80E",
  4: "#7A4E9D",
  5: "#A64D9B",
  6: "#D71E6F",
  7: "#F28E2B",
  8: "#2E6BD6",
  9: "#8DC63F",
  10: "#B39DDB",
  11: "#7B3F98",
  12: "#0F7B4F",
  13: "#E5007F",
  14: "#8B5E3C",
  15: "#C8A24A",
  16: "#6BC5C9",
  17: "#B58B5A",
  18: "#C9A66B",
};

function metroColor(lineName) {
  const match = /(\d+)\s*号线/.exec(String(lineName ?? ""));
  if (!match) return null;
  return METRO_COLORS[Number(match[1])] ?? null;
}

const TRANSPORT_OPTIONS = [
  ["", "自动"],
  ["walking", "步行"],
  ["bicycling", "骑行"],
  ["subway", "地铁"],
  ["bus", "公交"],
  ["taxi", "打车"],
  ["driving", "自驾"],
  ["railway", "高铁/火车"],
];

function renderLegend(plan) {
  els.mapLegend.innerHTML = "";
  if (!plan || plan.days.length === 0) return;

  // 只列出当前方案实际出现的交通方式；打车与自驾同色，合并成一项
  const legs = state.legsCache.get(`${plan.id}:${plan.revision}`);
  const seen = new Set();
  for (const day of legs?.days ?? []) {
    for (const leg of day.legs) {
      for (const segment of leg.segments ?? []) {
        seen.add(segment.mode === "driving" ? "taxi" : segment.mode);
      }
    }
  }
  for (const mode of ["walk", "bicycle", "subway", "bus", "taxi", "railway"]) {
    if (!seen.has(mode)) continue;
    const style = SEGMENT_STYLES[mode];
    const text = mode === "taxi" ? "打车/自驾" : style.label;
    els.mapLegend.append(legendLine(style, text));
  }
}

function legendItem(color, text) {
  const item = el("span");
  const dot = el("i");
  dot.style.background = color;
  item.append(dot, document.createTextNode(text));
  return item;
}

function legendLine(style, text) {
  const item = el("span", "legend-line");
  const swatch = el("b");
  swatch.style.borderTopColor = style.color;
  swatch.style.borderTopStyle = style.dashed ? "dashed" : "solid";
  item.append(swatch, document.createTextNode(text));
  return item;
}

function dayColor(dayIndex) {
  return DAY_COLORS[dayIndex % DAY_COLORS.length];
}

/** 地图上的名称只保留前 8 个字，完整名称放在 hover title 里 */
function shortLabel(name) {
  const text = String(name ?? "");
  return text.length > 8 ? `${text.slice(0, 8)}…` : text;
}

function renderAmap(plan) {
  const AMap = window.AMap;
  if (!AMap) return;

  if (!document.getElementById("map") || state.mapHost !== "amap") {
    els.mapStage.innerHTML = '<div id="map"></div>';
    state.mapHost = "amap";
    state.fittedKey = null;
    state.amapMap = new AMap.Map("map", {
      viewMode: "2D",
      zoom: 13,
      zooms: [4, 18],
      // 灰白底图信息最少，路线最突出；底色由 addMapTint 叠一层。
      // 只留背景和道路，去掉 POI 名称，避免和我们的标签抢位置
      mapStyle: "amap://styles/whitesmoke",
      features: ["bg", "road"],
      dragEnable: true,
      zoomEnable: true,
      scrollWheel: true,
      doubleClickZoom: true,
      showLabel: true,
    });
    state.amapMap.addControl(new AMap.Scale());
    state.amapMap.addControl(new AMap.ToolBar({ position: "RB" }));
    // 某些版本里创建参数不生效，再显式设一次
    state.amapMap.setFeatures?.(["bg", "road"]);
    addMapTint();
    // 缩放会改变标签之间的像素距离，结束后重新做避让；平移不改变相对位置，不用管
    state.amapMap.on("zoomend", scheduleLabelLayout);
    state.amapMap.on("complete", scheduleLabelLayout);
    state.amapMap.on("click", () => selectLeg(null));
    if (!state.mapResizeBound) {
      state.mapResizeBound = true;
      window.addEventListener("resize", () => {
        state.amapMap?.resize();
        scheduleLabelLayout();
      });
    }
  }

  const map = state.amapMap;
  map.clearMap();
  state.markerEls = new Map();
  state.mapLabels = [];
  state.legOverlays = new Map();
  state.pinPoints = [];

  const activeIndex = clampDayIndex(plan);
  const activeDay = plan.days[activeIndex];
  const markers = [];
  let seq = 0;

  for (const stop of activeDay?.stops ?? []) {
    seq += 1;
    const position = [stop.location.lng, stop.location.lat];
    const pin = document.createElement("div");
    pin.className = `pin${state.skipped.has(stop.id) ? " is-skipped" : ""}${
      state.selectedStopId === stop.id ? " is-active" : ""
    }`;
    pin.style.background = dayColor(activeIndex);
    pin.textContent = String(seq);
    pin.title = `${seq}. ${stop.name}`;
    state.markerEls.set(stop.id, pin);

    // 标记内容只放圆点，anchor=center 才能让圆心精确落在坐标上；名称作为独立标签参与避让
    const marker = new AMap.Marker({
      position,
      anchor: "center",
      content: pin,
      title: `${seq}. ${stop.name}`,
      zIndex: 120 + seq,
    });
    marker.on("click", () => selectStop(stop.id));
    markers.push(marker);
    state.pinPoints.push(position);

    addMapLabel(map, {
      priority: 3,
      className: "map-label pin-name",
      text: shortLabel(stop.name),
      title: stop.name,
      anchors: [{ point: position, offsets: AROUND_PIN }],
      onClick: () => selectStop(stop.id),
    });
  }

  map.add(markers);

  const key = `${plan.id}:${plan.revision}`;
  for (const cachedKey of [...state.legsCache.keys()]) {
    if (cachedKey.startsWith(`${plan.id}:`) && cachedKey !== key) state.legsCache.delete(cachedKey);
  }
  const cached = state.legsCache.get(key);
  if (cached) {
    drawLegs(map, plan, cached);
    els.mapNote.textContent = legsNote(cached);
  } else if (!state.legsLoading.has(key)) {
    state.legsLoading.add(key);
    els.mapNote.textContent = "正在规划每段路线（地铁会查询进出站口，可能需要十几秒）…";
    fetchJson(`/api/sessions/${state.sessionId}/plans/${plan.id}/legs`)
      .then((data) => {
        state.legsCache.set(key, data);
        const current = getActivePlan();
        if (current && current.id === plan.id && current.revision === plan.revision) {
          renderAmap(current);
          if (!state.editingPlanId) renderPlans();
        }
      })
      .catch(() => {
        els.mapNote.textContent = "路线生成失败";
      })
      .finally(() => state.legsLoading.delete(key));
  }

  if (markers.length && state.fittedKey !== `${key}:d${clampDayIndex(plan)}`) {
    map.setFitView(markers, false, [110, 100, 90, 90], 16);
    state.fittedKey = `${key}:d${clampDayIndex(plan)}`;
  }
  renderLegend(plan);
  scheduleLabelLayout();
  // 标记节点由高德异步挂进 DOM，稍后再排一次，用真实尺寸替换估算值
  setTimeout(scheduleLabelLayout, 400);
}

/**
 * 给灰白底图染一层底色。高德把底图和折线画在同一个 canvas 里，单独调底图透明度无效；
 * 所以在 canvas 与标记层之间插一层 multiply 混合的浅色：白/灰底图被染色，饱和的路线色几乎不变，
 * 标记和标签在它上面，完全不受影响。
 */
function addMapTint() {
  const layers = document.querySelector("#map .amap-layers");
  const canvas = layers?.querySelector("canvas");
  if (!canvas || layers.querySelector(".map-tint")) return;
  canvas.after(el("div", "map-tint"));
}

function legsNote(data) {
  const notes = [];
  for (const day of data.days) {
    for (const leg of day.legs) {
      if (leg.error) notes.push(leg.error);
      else if (leg.note) notes.push(leg.note);
    }
  }
  if (data.truncated) notes.push("路段较多，只规划了前 24 段");
  return [...new Set(notes)].slice(0, 2).join("；");
}

/** 把每段路按分段画成不同颜色的折线，并加上摘要标签与进出站口标签 */
function drawLegs(map, plan, data) {
  const AMap = window.AMap;
  const overlays = [];
  const stopIndex = indexStops(plan);
  const activeDay = data.days[clampDayIndex(plan)];

  if (activeDay) {
    for (const leg of activeDay.legs) {
      const legKey = `${leg.fromStopId}>${leg.toStopId}`;
      const lines = [];
      let longest = null;

      const rides = (leg.segments ?? []).filter((segment) => RIDE_MODES.includes(segment.mode));
      for (const segment of leg.segments ?? []) {
        const path = parsePolyline(segment.polyline);
        if (path.length < 2) continue;
        const style = SEGMENT_STYLES[segment.mode] ?? SEGMENT_STYLES.walk;
        const color = segment.mode === "subway" ? (metroColor(segment.lineName) ?? style.color) : style.color;
        const line = new AMap.Polyline({
          path,
          strokeColor: color,
          strokeWeight: style.weight,
          strokeOpacity: 0.95,
          strokeStyle: style.dashed ? "dashed" : "solid",
          strokeDasharray: style.dashed ? [10, 7] : undefined,
          isOutline: true,
          outlineColor: "#ffffff",
          borderWeight: 2,
          lineJoin: "round",
          lineCap: "round",
          showDir: !style.dashed,
          zIndex: segment.mode === "walk" ? 55 : 60,
          cursor: "pointer",
          extData: { legKey },
        });
        line.on("click", () => selectLeg(legKey));
        lines.push(line);
        overlays.push(line);

        // 步行/骑行默认是虚线，高德的 showDir 不生效，自己沿折线放方向箭头
        if (segment.mode === "walk" || segment.mode === "bicycle") {
          addWalkArrows(map, path, legKey, style.color);
        }

        // 摘要标签放在最长的非步行分段上；全程步行时就放在步行段上
        const length = segment.distanceMeters ?? path.length;
        const weight = segment.mode === "walk" ? length * 0.2 : length;
        if (!longest || weight > longest.weight) longest = { path, weight };

        const rideIndex = rides.indexOf(segment);
        if (rideIndex >= 0) {
          addGateLabels(map, segment, path, legKey, {
            first: rideIndex === 0,
            last: rideIndex === rides.length - 1,
          });
        }
      }

      // 高德没算出来的路段画一条浅色示意虚线，并在标签里说明
      if (lines.length === 0) {
        const from = stopIndex.get(leg.fromStopId);
        const to = stopIndex.get(leg.toStopId);
        if (!from || !to) continue;
        const path = [
          [from.location.lng, from.location.lat],
          [to.location.lng, to.location.lat],
        ];
        const style = SEGMENT_STYLES[MODE_TO_SEGMENT[leg.mode]] ?? SEGMENT_STYLES.walk;
        const line = new AMap.Polyline({
          path,
          strokeColor: style.color,
          strokeWeight: 3,
          strokeOpacity: 0.45,
          strokeStyle: "dashed",
          strokeDasharray: [4, 8],
          zIndex: 50,
          extData: { legKey },
        });
        lines.push(line);
        overlays.push(line);
        longest = { path, weight: 0 };
      }

      state.legOverlays.set(legKey, { leg, lines });

      if (longest) {
        const style = SEGMENT_STYLES[MODE_TO_SEGMENT[leg.mode]] ?? SEGMENT_STYLES.walk;
        const toStop = stopIndex.get(leg.toStopId);
        const target =
          (leg.mode === "walking" || leg.mode === "bicycling") && toStop
            ? ` → ${shortLabel(toStop.name)}`
            : "";
        addMapLabel(map, {
          priority: 1,
          className: `map-label leg-chip${leg.inferred ? " is-inferred" : ""}${leg.error ? " is-error" : ""}`,
          html: `<i style="background:${style.color}">${style.icon}</i>${escapeHtml(legChipText(leg) + target)}`,
          title: leg.inferred ? "方案未指定交通方式，按距离推荐；点击查看详情" : "点击查看这段怎么走",
          color: style.color,
          anchors: [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.12, 0.88].map((ratio) => ({
            point: pointAlong(longest.path, ratio),
            offsets: ON_LINE,
          })),
          legKey,
          onClick: () => selectLeg(legKey),
        });
      }
    }
  }

  if (overlays.length) map.add(overlays);
  if (state.selectedLegKey && !state.legOverlays.has(state.selectedLegKey)) state.selectedLegKey = null;
  applyLegSelection();
}

const RIDE_MODES = ["subway", "bus", "railway"];

/** 沿步行/骑行折线放 2-3 个方向箭头：虚线本身没有方向感 */
function addWalkArrows(map, path, legKey, color) {
  if (path.length < 2) return;
  const count = path.length >= 6 ? 3 : 2;
  const ratios = count === 3 ? [0.25, 0.55, 0.82] : [0.4, 0.75];
  const markers = [];

  for (const ratio of ratios) {
    const index = Math.min(path.length - 2, Math.max(0, Math.round((path.length - 1) * ratio)));
    const point = path[index];
    const next = path[index + 1];
    if (!point || !next) continue;

    const node = document.createElement("div");
    node.className = "walk-arrow";
    node.style.setProperty("--arrow-color", color);
    node.style.transform = `rotate(${bearing(point, next)}deg)`;
    node.innerHTML =
      '<svg viewBox="0 0 10 12" width="8" height="10" aria-hidden="true"><path d="M5 1 L9 10 L5 8 L1 10 Z" fill="#fff"/></svg>';

    const marker = new AMap.Marker({
      position: point,
      anchor: "center",
      content: node,
      zIndex: 66,
      title: "步行方向",
    });
    marker.on("click", () => selectLeg(legKey));
    markers.push(marker);
  }

  if (markers.length) map.add(markers);
}

/** 以正北为 0°，顺时针角度，用于旋转箭头 */
function bearing(a, b) {
  const midLat = ((a[1] + b[1]) / 2) * (Math.PI / 180);
  const dx = (b[0] - a[0]) * Math.cos(midLat);
  const dy = b[1] - a[1];
  return (Math.atan2(dx, dy) * 180) / Math.PI;
}

/**
 * 首段上车标「X号口进」、末段下车标「X号口出」；中间换乘只在换乘站标一次「换2号线」，
 * 避免同一个站上叠两个标签。公交站、火车站没有出入口编号，只标上车 / 下车。
 */
function addGateLabels(map, segment, path, legKey, { first, last }) {
  const style = SEGMENT_STYLES[segment.mode];
  const color =
    segment.mode === "subway" ? (metroColor(segment.lineName) ?? style.color) : style.color;
  const start = segment.entranceLocation
    ? [segment.entranceLocation.lng, segment.entranceLocation.lat]
    : path[0];
  const end = segment.exitLocation ? [segment.exitLocation.lng, segment.exitLocation.lat] : path[path.length - 1];

  const station = (name) => (name ? escapeHtml(shortLabel(name)) : "");
  const board = first
    ? `${station(segment.fromStop)} <b>${segment.entrance ? `${escapeHtml(segment.entrance)}进` : "上车"}</b>`
    : `${station(segment.fromStop)} <b>换${escapeHtml(shortLine(segment.lineName) || style.label)}</b>`;
  const alight = last
    ? `${station(segment.toStop)} <b>${segment.exit ? `${escapeHtml(segment.exit)}出` : "下车"}</b>`
    : "";

  for (const [html, point] of [
    [board, start],
    [alight, end],
  ]) {
    if (!html) continue;
    addMapLabel(map, {
      priority: 2,
      className: "map-label gate-tag",
      html,
      color,
      anchors: [{ point, offsets: AROUND_POINT }],
      legKey,
      onClick: () => selectLeg(legKey),
    });
  }
}

function legChipText(leg) {
  const rides = (leg.segments ?? []).filter((segment) => segment.mode !== "walk");
  const parts = [];
  const lineNames = [...new Set(rides.map((segment) => shortLine(segment.lineName)).filter(Boolean))];
  if (RIDE_MODES.includes(leg.mode) && lineNames.length) {
    parts.push(lineNames.slice(0, 2).join("→") + (lineNames.length > 2 ? "…" : ""));
  } else {
    parts.push(SEGMENT_STYLES[MODE_TO_SEGMENT[leg.mode]]?.label ?? "路线");
    if (leg.mode === "walking" || leg.mode === "bicycling") parts.push(shortDistance(leg.distanceMeters));
  }
  if (leg.durationSeconds > 0) parts.push(shortDuration(leg.durationSeconds));
  if (leg.costYuan && leg.mode === "taxi") parts.push(`约¥${Math.round(leg.costYuan)}`);
  if (leg.error) parts.push("未算出");
  return parts.join(" · ");
}

/** 「地铁2号线」→「2号线」，图上省掉重复的「地铁」 */
function shortLine(name) {
  if (!name) return "";
  return String(name).replace(/^(地铁|轨道交通)/, "");
}

function shortDistance(meters) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)}km` : `${Math.round(meters)}m`;
}

function shortDuration(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes}分`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)}时${rest}分` : `${minutes / 60}小时`;
}

function indexStops(plan) {
  const map = new Map();
  for (const day of plan.days) for (const stop of day.stops) map.set(stop.id, stop);
  return map;
}

/* ---------- 标签避让 ---------- */

/** 候选偏移：标签中心相对锚点的像素位移 */
const ON_LINE = [
  [0, -20],
  [0, 20],
  [0, 0],
  [0, -40],
  [0, 40],
];
const AROUND_POINT = [
  [1, 0],
  [-1, 0],
  [0, -1],
  [0, 1],
];
const AROUND_PIN = AROUND_POINT;
const PIN_RADIUS = 15;
const LABEL_GAP = 4;

/**
 * 登记一个参与避让的标签。标签以 AMap.Marker 承载，缩放时跟随地图；
 * 每次缩放结束后按优先级重新挑位置，放不下就隐藏。
 */
function addMapLabel(map, spec) {
  const AMap = window.AMap;
  const node = document.createElement("div");
  node.className = spec.className;
  if (spec.html) node.innerHTML = spec.html;
  else node.textContent = spec.text;
  if (spec.title) node.title = spec.title;
  if (spec.color) node.style.setProperty("--seg-color", spec.color);
  if (spec.legKey) node.dataset.legKey = spec.legKey;
  node.addEventListener("click", (event) => {
    event.stopPropagation();
    spec.onClick?.();
  });

  const firstPoint = spec.anchors.find((anchor) => anchor.point)?.point;
  if (!firstPoint) return;
  const marker = new AMap.Marker({
    position: firstPoint,
    anchor: "center",
    content: node,
    zIndex: 200 - spec.priority * 10,
    bubble: false,
  });
  map.add(marker);
  state.mapLabels.push({ ...spec, node, marker, size: null });
}

function scheduleLabelLayout() {
  if (state.labelFrame) cancelAnimationFrame(state.labelFrame);
  state.labelFrame = requestAnimationFrame(() => {
    state.labelFrame = null;
    layoutLabels();
  });
}

function layoutLabels() {
  const map = state.amapMap;
  if (!map || !state.mapLabels?.length) return;
  const AMap = window.AMap;
  const toPixel = (point) => {
    const pixel = map.lngLatToContainer(new AMap.LngLat(point[0], point[1]));
    return [pixel.x ?? pixel.getX(), pixel.y ?? pixel.getY()];
  };

  const placed = state.pinPoints.map((point) => {
    const [x, y] = toPixel(point);
    return { x1: x - PIN_RADIUS, y1: y - PIN_RADIUS, x2: x + PIN_RADIUS, y2: y + PIN_RADIUS };
  });

  const labels = [...state.mapLabels].sort((a, b) => a.priority - b.priority);
  for (const label of labels) {
    label.marker.show();
    // 首次布局时节点可能还没挂进 DOM，量不到就按字数估算，下次缩放再量真实尺寸
    if (!label.size && label.node.offsetWidth) {
      label.size = [label.node.offsetWidth, label.node.offsetHeight];
    }
    const [w, h] = label.size ?? [label.node.textContent.length * 11 + 28, 22];
    let chosen = null;

    for (const anchor of label.anchors) {
      if (!anchor.point) continue;
      const [ax, ay] = toPixel(anchor.point);
      for (const [dx, dy] of anchor.offsets) {
        // AROUND_* 给的是方向，按标签尺寸换算成「贴着锚点外侧」的位移
        // 位移要越过圆点半径和避让间隙，否则标签总会和自己的圆点「相撞」而被隐藏
        const reach = PIN_RADIUS + LABEL_GAP * 2 + 1;
        const cx = Math.abs(dx) === 1 ? ax + dx * (w / 2 + reach) : ax + dx;
        const cy = Math.abs(dy) === 1 ? ay + dy * (h / 2 + reach) : ay + dy;
        const box = {
          x1: cx - w / 2 - LABEL_GAP,
          y1: cy - h / 2 - LABEL_GAP,
          x2: cx + w / 2 + LABEL_GAP,
          y2: cy + h / 2 + LABEL_GAP,
        };
        if (!placed.some((other) => overlaps(box, other))) {
          chosen = { cx, cy, box };
          break;
        }
      }
      if (chosen) break;
    }

    // 选中路段的摘要和进出站标签无论如何都显示，其余放不下就隐藏，点线条仍能看详情
    const forced = !chosen && label.legKey && label.legKey === state.selectedLegKey;
    if (forced) {
      const anchor = label.anchors.find((item) => item.point);
      const [ax, ay] = toPixel(anchor.point);
      const cy = label.priority === 1 ? ay - 20 : ay + h / 2 + PIN_RADIUS;
      chosen = { cx: ax, cy, box: { x1: ax - w / 2, y1: cy - h / 2, x2: ax + w / 2, y2: cy + h / 2 } };
    }
    if (!chosen) {
      label.marker.hide();
      continue;
    }
    placed.push(chosen.box);
    label.marker.setPosition(map.containerToLngLat(new AMap.Pixel(chosen.cx, chosen.cy)));
  }
}

function overlaps(a, b) {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

/** 按折线长度比例取点（不是按点数，点密集的弯道不会把标签拽过去） */
function pointAlong(path, ratio) {
  if (path.length === 0) return null;
  if (path.length === 1) return path[0];
  const lengths = [];
  let total = 0;
  for (let index = 1; index < path.length; index += 1) {
    const [x1, y1] = path[index - 1];
    const [x2, y2] = path[index];
    const length = Math.hypot(x2 - x1, (y2 - y1) * 1.17);
    lengths.push(length);
    total += length;
  }
  let remaining = total * ratio;
  for (let index = 0; index < lengths.length; index += 1) {
    if (remaining <= lengths[index]) {
      const t = lengths[index] ? remaining / lengths[index] : 0;
      const [x1, y1] = path[index];
      const [x2, y2] = path[index + 1];
      return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t];
    }
    remaining -= lengths[index];
  }
  return path[path.length - 1];
}

/* ---------- 路段详情 ---------- */

/** 选中一段路：其余路段变淡，并在地图右上角展开分步说明 */
function selectLeg(legKey) {
  if (state.selectedLegKey === legKey) return;
  state.selectedLegKey = legKey;
  applyLegSelection();
  scheduleLabelLayout();
}

function applyLegSelection() {
  const selected = state.selectedLegKey;
  for (const [key, entry] of state.legOverlays ?? []) {
    const dim = selected && key !== selected;
    for (const line of entry.lines) {
      line.setOptions({ strokeOpacity: dim ? 0.22 : 0.95, zIndex: key === selected ? 70 : 60 });
    }
  }
  for (const label of state.mapLabels ?? []) {
    if (!label.legKey) continue;
    label.node.classList.toggle("is-dim", Boolean(selected) && label.legKey !== selected);
    label.node.classList.toggle("is-active", label.legKey === selected);
  }
  els.planBody.querySelectorAll("[data-leg-key]").forEach((node) => {
    node.classList.toggle("is-active", node.dataset.legKey === selected);
  });
  renderLegCard();
}

function renderLegCard() {
  els.mapStage.querySelector(".leg-card")?.remove();
  const entry = state.selectedLegKey ? state.legOverlays?.get(state.selectedLegKey) : null;
  if (!entry) return;
  const { leg } = entry;
  const plan = getActivePlan();
  const stops = plan ? indexStops(plan) : new Map();
  const from = stops.get(leg.fromStopId);
  const to = stops.get(leg.toStopId);
  const mainStyle = SEGMENT_STYLES[MODE_TO_SEGMENT[leg.mode]] ?? SEGMENT_STYLES.walk;

  const card = el("div", "leg-card");
  const head = el("div", "leg-card-head");
  const title = el("p", "leg-card-title", `${from?.name ?? "上一站"} → ${to?.name ?? "下一站"}`);
  const close = el("button", "leg-card-close", "×");
  close.type = "button";
  close.setAttribute("aria-label", "关闭");
  close.addEventListener("click", () => selectLeg(null));
  head.append(title, close);

  const summary = el("p", "leg-card-sum");
  const bits = [`${mainStyle.icon} ${mainStyle.label}`];
  if (leg.distanceMeters) bits.push(formatDistance(leg.distanceMeters));
  if (leg.durationSeconds > 0) bits.push(`约 ${formatDuration(leg.durationSeconds)}`);
  if (leg.costYuan) bits.push(leg.mode === "taxi" ? `打车约 ¥${Math.round(leg.costYuan)}` : `票价 ¥${leg.costYuan}`);
  summary.textContent = bits.join(" · ");
  card.append(head, summary);

  const steps = el("ol", "leg-steps");
  for (const segment of leg.segments ?? []) {
    const style = SEGMENT_STYLES[segment.mode] ?? SEGMENT_STYLES.walk;
    const item = el("li");
    item.style.setProperty("--seg-color", style.color);
    item.classList.toggle("is-dashed", Boolean(style.dashed));
    item.append(el("span", "leg-step-icon", style.icon));
    const body = el("div");
    body.append(el("p", "leg-step-main", segmentHeadline(segment)));
    const detail = segmentDetail(segment);
    if (detail) body.append(el("p", "leg-step-sub", detail));
    item.append(body);
    steps.append(item);
  }
  if (steps.childElementCount) card.append(steps);

  const notes = [leg.error, leg.note, leg.inferred ? "方案未指定交通方式，图上按距离推荐；可在「编辑」里改" : ""]
    .filter(Boolean);
  for (const note of notes) card.append(el("p", "leg-card-note", note));

  card.addEventListener("click", (event) => event.stopPropagation());
  els.mapStage.append(card);
}

function segmentHeadline(segment) {
  const style = SEGMENT_STYLES[segment.mode] ?? SEGMENT_STYLES.walk;
  if (segment.mode === "walk" || segment.mode === "bicycle" || !segment.lineName) {
    const parts = [style.label];
    if (segment.distanceMeters) parts.push(formatDistance(segment.distanceMeters));
    if (segment.durationSeconds) parts.push(formatDuration(segment.durationSeconds));
    return parts.join(" ");
  }
  const parts = [segment.lineName];
  if (segment.stopCount) parts.push(`${segment.stopCount} 站`);
  if (segment.durationSeconds) parts.push(formatDuration(segment.durationSeconds));
  return parts.join(" · ");
}

function segmentDetail(segment) {
  if (!segment.fromStop && !segment.toStop) return "";
  const board = `${segment.fromStop ?? "上车站"}${segment.entrance ? `（${segment.entrance}进站）` : ""}`;
  const alight = `${segment.toStop ?? "下车站"}${segment.exit ? `（${segment.exit}出站）` : ""}`;
  return `${board} → ${alight}`;
}

function parsePolyline(raw) {
  const points = [];
  for (const chunk of String(raw ?? "").split(";")) {
    const [lngText, latText] = chunk.split(",");
    const lng = Number(lngText);
    const lat = Number(latText);
    if (Number.isFinite(lng) && Number.isFinite(lat)) points.push([lng, lat]);
  }
  return points;
}

function formatDistance(meters) {
  return meters >= 1000 ? `${(meters / 1000).toFixed(1)} 公里` : `${Math.round(meters)} 米`;
}

function formatDuration(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`;
}

function renderSvgMap(plan) {
  const stops = [];
  const dayIndex = clampDayIndex(plan);
  const day = plan.days[dayIndex];
  for (const stop of day?.stops ?? []) stops.push({ ...stop, dayIndex });
  if (stops.length === 0) {
    showMapPlaceholder();
    return;
  }

  const width = 900;
  const height = 460;
  const pad = 64;
  const lngs = stops.map((stop) => stop.location.lng);
  const lats = stops.map((stop) => stop.location.lat);
  let minLng = Math.min(...lngs);
  let maxLng = Math.max(...lngs);
  let minLat = Math.min(...lats);
  let maxLat = Math.max(...lats);
  if (maxLng - minLng < 1e-4) {
    minLng -= 0.004;
    maxLng += 0.004;
  }
  if (maxLat - minLat < 1e-4) {
    minLat -= 0.004;
    maxLat += 0.004;
  }

  const project = (loc) => [
    pad + ((loc.lng - minLng) / (maxLng - minLng)) * (width - pad * 2),
    height - pad - ((loc.lat - minLat) / (maxLat - minLat)) * (height - pad * 2),
  ];

  const lines = [day]
    .filter(Boolean)
    .map((current) => {
      const points = current.stops.map((stop) => project(stop.location).map((n) => n.toFixed(1)).join(","));
      if (points.length < 2) return "";
      return `<polyline points="${points.join(" ")}" fill="none" stroke="${
        DAY_COLORS[dayIndex % DAY_COLORS.length]
      }" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.7"/>`;
    })
    .join("");

  let seq = 0;
  const dots = (day?.stops ?? [])
    .map((stop) => {
      seq += 1;
      const [x, y] = project(stop.location);
      const color = DAY_COLORS[dayIndex % DAY_COLORS.length];
      const skipped = state.skipped.has(stop.id) ? " is-skipped" : "";
      return `<g class="fallback-dot${skipped}" data-stop-id="${escapeAttr(stop.id)}">
        <circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="15" fill="${color}" stroke="#fffdf8" stroke-width="3"/>
        <text x="${x.toFixed(1)}" y="${(y + 4.5).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="600" fill="#fff">${seq}</text>
        <title>${escapeHtml(stop.name)}</title>
      </g>`;
    })
    .join("");

  els.mapStage.innerHTML = `
    <svg class="fallback-map" viewBox="0 0 ${width} ${height}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="行程坐标示意图">
      <defs>
        <linearGradient id="mapBg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stop-color="#f2ecdf"/>
          <stop offset="1" stop-color="#e4dccb"/>
        </linearGradient>
        <pattern id="mapGrid" width="44" height="44" patternUnits="userSpaceOnUse">
          <path d="M44 0H0V44" fill="none" stroke="rgba(122,114,103,0.14)" stroke-width="1"/>
        </pattern>
      </defs>
      <g class="svg-view">
        <rect width="${width}" height="${height}" fill="url(#mapBg)"/>
        <rect width="${width}" height="${height}" fill="url(#mapGrid)"/>
        <path d="M0 330 C 180 300, 300 370, 470 340 S 760 300, 900 330" fill="none" stroke="#bcd0cd" stroke-width="26" stroke-opacity="0.55"/>
        ${lines}
        ${dots}
      </g>
    </svg>
    <div class="map-hint">拖拽 · 滚轮缩放 · 双击复位</div>`;
  state.mapHost = "svg";
  state.amapMap = null;
  if (state.mapObserver) {
    state.mapObserver.disconnect();
    state.mapObserver = null;
  }

  els.mapStage.querySelectorAll(".fallback-dot").forEach((node) => {
    if (state.selectedStopId === node.dataset.stopId) node.classList.add("is-selected");
    node.addEventListener("click", () => selectStop(node.dataset.stopId));
  });
  setupSvgPanZoom(els.mapStage.querySelector(".fallback-map"));
  renderLegend(plan);
}

/** 给没有 JS API 时的 SVG 示意图加上拖拽与缩放 */
function setupSvgPanZoom(svg) {
  const view = svg?.querySelector(".svg-view");
  if (!svg || !view) return;

  let scale = 1;
  let tx = 0;
  let ty = 0;
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  const apply = () => view.setAttribute("transform", `translate(${tx} ${ty}) scale(${scale})`);

  svg.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const rect = svg.getBoundingClientRect();
      const px = ((event.clientX - rect.left) / rect.width) * svg.viewBox.baseVal.width;
      const py = ((event.clientY - rect.top) / rect.height) * svg.viewBox.baseVal.height;
      const next = Math.min(4, Math.max(0.6, scale * (event.deltaY < 0 ? 1.12 : 0.9)));
      const k = next / scale;
      tx = px - (px - tx) * k;
      ty = py - (py - ty) * k;
      scale = next;
      apply();
    },
    { passive: false },
  );

  svg.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".fallback-dot")) return;
    dragging = true;
    lastX = event.clientX;
    lastY = event.clientY;
    svg.setPointerCapture(event.pointerId);
    svg.classList.add("is-dragging");
  });

  svg.addEventListener("pointermove", (event) => {
    if (!dragging) return;
    const rect = svg.getBoundingClientRect();
    const perX = svg.viewBox.baseVal.width / rect.width / scale;
    const perY = svg.viewBox.baseVal.height / rect.height / scale;
    tx += (event.clientX - lastX) * perX;
    ty += (event.clientY - lastY) * perY;
    lastX = event.clientX;
    lastY = event.clientY;
    apply();
  });

  const stop = () => {
    dragging = false;
    svg.classList.remove("is-dragging");
  };
  svg.addEventListener("pointerup", stop);
  svg.addEventListener("pointercancel", stop);
  svg.addEventListener("dblclick", () => {
    scale = 1;
    tx = 0;
    ty = 0;
    apply();
  });
}

/* ---------------- 杂项 ---------------- */

function resetUi() {
  closePlacePhoto();
  state.photoCache.clear();
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  clearStoredSession();
  state.sessionId = null;
  state.plans = [];
  state.activePlanId = null;
  state.adoptedPlanId = null;
  state.skipped.clear();
  state.current = null;
  state.toolChips.clear();
  setBusy(false);
  els.log.innerHTML = welcomeHTML;
  els.input.value = "";
  autoGrow();
  renderPlans();
  showMapPlaceholder();
  renderLegend(null);
  setConn("reconnecting");
}

function autoGrow() {
  const maxHeight = 160;
  els.input.style.height = "auto";
  const contentHeight = els.input.scrollHeight + 2;
  els.input.style.height = `${Math.min(contentHeight, maxHeight)}px`;
  els.input.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`请求失败：${response.status}`);
  return response.json();
}

const SESSION_KEY = "travel.session";

function storeSession(id) {
  try {
    localStorage.setItem(SESSION_KEY, id);
  } catch {
    // 隐私模式下 localStorage 不可写，刷新会退回新建会话，不影响功能
  }
}

function readStoredSession() {
  try {
    return localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function clearStoredSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // 同上
  }
}

function showToast(message, duration = 2200) {
  els.toast.textContent = message;
  els.toast.classList.add("is-visible");
  if (state.toastTimer) clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => els.toast.classList.remove("is-visible"), duration);
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

/** 只允许白名单里的类别进入 class 名，避免模型字段污染 DOM */
function kindOf(value) {
  return STOP_KINDS.includes(value) ? value : "other";
}

function cssEscape(value) {
  if (window.CSS?.escape) return window.CSS.escape(value);
  return String(value).replace(/["\\]/g, "\\$&");
}

/* ---------------- Markdown ---------------- */

function renderMarkdown(source) {
  const parts = String(source).replace(/\r\n/g, "\n").split("```");
  let html = "";
  parts.forEach((part, index) => {
    if (index % 2 === 1) {
      const lines = part.replace(/^\n/, "").split("\n");
      if (lines.length && /^[a-zA-Z0-9+#._-]{0,16}$/.test(lines[0].trim())) lines.shift();
      html += `<pre><code>${escapeHtml(lines.join("\n").replace(/\n+$/, ""))}</code></pre>`;
    } else {
      html += renderTextBlocks(part);
    }
  });
  return html;
}

function renderTextBlocks(source) {
  const lines = source.split("\n");
  const out = [];
  let paragraph = [];
  let list = null;
  let quote = [];
  let i = 0;

  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${inline(paragraph.join(" "))}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      out.push(`<${list.tag}>${list.items.map((item) => `<li>${inline(item)}</li>`).join("")}</${list.tag}>`);
      list = null;
    }
  };
  const flushQuote = () => {
    if (quote.length) {
      out.push(`<blockquote>${inline(quote.join(" "))}</blockquote>`);
      quote = [];
    }
  };
  const flushAll = () => {
    flushParagraph();
    flushList();
    flushQuote();
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      flushAll();
      i += 1;
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushAll();
      const level = Math.min(heading[1].length, 3);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushAll();
      out.push("<hr />");
      i += 1;
      continue;
    }

    if (trimmed.startsWith("|") && i + 1 < lines.length && /^\|?[\s:|-]+\|?$/.test(lines[i + 1].trim())) {
      flushAll();
      const headers = splitRow(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(splitRow(lines[i].trim()));
        i += 1;
      }
      out.push(
        `<table><thead><tr>${headers.map((cell) => `<th>${inline(cell)}</th>`).join("")}</tr></thead><tbody>` +
          rows
            .map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`)
            .join("") +
          "</tbody></table>",
      );
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      flushParagraph();
      flushList();
      quote.push(trimmed.replace(/^>\s?/, ""));
      i += 1;
      continue;
    }

    const bullet = /^[-*+]\s+(.*)$/.exec(trimmed);
    const ordered = /^(\d+)[.)]\s+(.*)$/.exec(trimmed);
    if (bullet || ordered) {
      flushParagraph();
      flushQuote();
      const tag = bullet ? "ul" : "ol";
      if (!list || list.tag !== tag) {
        flushList();
        list = { tag, items: [] };
      }
      list.items.push(bullet ? bullet[1] : ordered[2]);
      i += 1;
      continue;
    }

    flushList();
    flushQuote();
    paragraph.push(trimmed);
    i += 1;
  }

  flushAll();
  return out.join("");
}

function splitRow(line) {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

function inline(text) {
  let result = escapeHtml(text);
  result = result.replace(/`([^`]+)`/g, "<code>$1</code>");
  result = result.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  result = result.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  result = result.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
  );
  return result;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeAttr(value) {
  return escapeHtml(value);
}