import { describeConflict, detectDayConflicts, leaveMinutes, parseClock, shiftStopsFrom } from "./schedule.js";
import { closePlacePicker, openPlacePicker, requestCurrentPlace } from "./place-picker.js";

const DAY_COLORS = ["#b8482f", "#2f6f68", "#a9762a", "#6b5b95", "#5b6b7a", "#8a5a44", "#4a6fa5"];
const STOP_KINDS = ["start", "sight", "food", "hotel", "transport", "other"];
/** 与服务端 message-images 的限制保持一致，先在浏览器拦一道，省得传完才报错 */
const IMAGE_LIMITS = { count: 4, bytes: 5 * 1024 * 1024, types: ["image/png", "image/jpeg", "image/webp"] };

const els = {
  log: document.getElementById("chat-log"),
  welcome: document.getElementById("welcome"),
  composer: document.getElementById("composer"),
  input: document.getElementById("input"),
  send: document.getElementById("send"),
  stop: document.getElementById("stop-turn"),
imageInput: document.getElementById("image-input"),
  imagePick: document.getElementById("image-pick"),
  imageStrip: document.getElementById("composer-images"),
  placeAdd: document.getElementById("place-add"),
  locateMe: document.getElementById("locate-me"),
  composerPlaces: document.getElementById("composer-places"),
  suggestions: document.getElementById("suggestions"),
  conn: document.getElementById("conn"),
  connText: document.getElementById("conn-text"),
  newSession: document.getElementById("new-session"),
  newSessionInline: document.getElementById("new-session-inline"),
  sessionList: document.getElementById("session-list"),
  sessionMenu: document.getElementById("session-menu"),
  usage: document.getElementById("usage"),
  mapStage: document.getElementById("map-stage"),
  mapNote: document.getElementById("map-note"),
  mapLegend: document.getElementById("map-legend"),
  daySwitch: document.getElementById("day-switch"),
  headWeather: document.getElementById("head-weather"),
  tabs: document.getElementById("tabs"),
  planBody: document.getElementById("plan-body"),
  proposal: document.getElementById("plan-proposal"),
  planCount: document.getElementById("plan-count"),
  toast: document.getElementById("toast"),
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
  turnId: null,
  stopping: false,
  eventSource: null,
  current: null,
  /** 一轮回复共用一条进度栏。 */
  turn: null,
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
  planProposal: null,
  editingProposalId: null,
  decidingProposal: false,
  saveTimer: null,
  ignorePlanRenderUntil: 0,
  lastCity: localStorage.getItem("travel.lastCity") || "",
  /** 消息里待附带的地点（「+」或「我的位置」选中） */
  pendingPlaces: [],
  /** 最近一次定位坐标，只用于给搜索候选算距离 */
  lastFix: null,
  locating: false,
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
  photoCache: new Map(),
  photoStopId: null,
  /** 当前卡片的图片集合与选中下标，供缩略图/大图复用 */
  photoItem: null,
  photoIndex: 0,
  weatherCache: new Map(),
  weatherLoading: new Set(),
  /** 当前标题栏天气的完整数据，点开下拉时用 */
  headWeather: null,
  /** 待发送图片的 data URL；发送成功才清空，失败时放回输入框 */
  images: [],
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

  // 地图脚本和会话请求相互独立，可以同时加载。
  void loadMapEngine().then(() => {
    if (state.sessionId && state.mapMode === "amap") renderMap();
  });
  const querySession = new URLSearchParams(location.search).get("session");
  const storedSession = querySession || readStoredSession();
  const resumed = storedSession ? await tryResume(storedSession) : false;
  if (!resumed) {
    if (querySession) history.replaceState(null, "", location.pathname);
    await createSession();
  }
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
    renderUsage(data.usage);
    if (data.pendingAsk) renderAsk(data.pendingAsk);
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
  renderUsage(data.usage);
  connectEvents();
  renderPlans();
  renderMap();
}

/* ---------------- 会话列表 ---------------- */

function closeSessionMenu() {
  if (els.sessionMenu.hidden) return;
  els.sessionMenu.hidden = true;
  els.sessionList.setAttribute("aria-expanded", "false");
}

/** 顶栏「会话」按钮：展开时现拉服务端还在内存里的会话 */
async function toggleSessionMenu() {
  if (!els.sessionMenu.hidden) {
    closeSessionMenu();
    return;
  }
  els.sessionMenu.hidden = false;
  els.sessionList.setAttribute("aria-expanded", "true");
  els.sessionMenu.innerHTML = "";
  els.sessionMenu.append(el("p", "session-empty", "正在读取…"));
  try {
    const response = await fetch("/api/sessions");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    renderSessionMenu(Array.isArray(data.sessions) ? data.sessions : []);
  } catch {
    els.sessionMenu.innerHTML = "";
    els.sessionMenu.append(el("p", "session-empty", "读不到会话列表，稍后再试"));
  }
}

function renderSessionMenu(items) {
  els.sessionMenu.innerHTML = "";
  els.sessionMenu.append(el("p", "session-menu-head", "最近会话"));
  if (items.length === 0) {
    els.sessionMenu.append(el("p", "session-empty", "还没有可以回看的会话"));
    return;
  }
  for (const item of items) {
    const current = item.id === state.sessionId;
    const button = el("button", `session-item${current ? " is-current" : ""}`);
    button.type = "button";
    const line = el("span", "session-item-line");
    line.append(el("span", "session-item-title", item.title || "新会话"));
    if (current) line.append(el("span", "session-item-tag", "当前"));
    const bits = [
      item.turns ? `${item.turns} 轮对话` : "还没聊过",
      item.plans ? `${item.plans} 套方案` : "",
      formatSessionTime(item.lastActive),
    ].filter(Boolean);
    button.append(line, el("span", "session-item-meta", bits.join(" · ")));
    button.addEventListener("click", () => {
      void switchSession(item.id);
    });
    els.sessionMenu.append(button);
  }
}

function formatSessionTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value) => String(value).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return `今天 ${time}`;
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${time}`;
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

/** 切回旧会话：先清干净当前界面，再接回目标会话；目标已过期就退回新建 */
async function switchSession(sessionId) {
  if (!sessionId) return;
  if (sessionId === state.sessionId) {
    closeSessionMenu();
    return;
  }
  if (state.busy && !window.confirm("当前回复还在生成，切换后这一轮会中断，确定切换吗？")) return;
  closeSessionMenu();
  resetUi();
  const ok = await tryResume(sessionId);
  if (ok) {
    showToast("已切回这个会话");
    return;
  }
  showToast("这个会话已经过期，已新建一个");
  try {
    await createSession();
  } catch (error) {
    appendNotice(error.message);
  }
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
      state.planProposal = event.planProposal ?? null;
      if (event.busy) resumeTurn(event.turnId);
      else settleTurn();
      setBusy(event.busy, event.turnId);
      renderUsage(event.usage);
      renderPlans();
      renderMap();
      if (event.pendingAsk) renderAsk(event.pendingAsk);
      setConn("online");
      if (state.markReady) {
        state.markReady();
        state.markReady = null;
      }
      break;
    case "status":
      if (event.busy) beginTurn();
      else settleTurn();
      setBusy(event.busy, event.turnId);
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
      addToolStep(event);
      break;
    case "tool_end":
      finishToolStep(event);
      break;
    case "ask":
      renderAsk(event.ask);
      break;
    case "ask_clear":
      settleAskCards();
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
    case "plan_proposal":
      state.planProposal = event.proposal;
      if (state.editingProposalId && state.editingProposalId !== event.proposal?.id && !state.decidingProposal) {
        cancelEdit();
      } else {
        renderProposal();
      }
      break;
    case "plan_selected":
      if (state.activePlanId === event.planId) break;
      state.activePlanId = event.planId;
      renderPlans();
      renderMap();
      break;
    case "interrupted":
      settleTurn("已停止");
      appendNotice("已停止生成。");
      break;
    case "usage":
      renderUsage(event.usage);
      break;
    case "done":
      settleTurn();
      break;
    case "error":
      settleTurn("生成失败");
      appendNotice(event.message || "服务端返回错误");
      break;
    default:
      break;
  }
}

/* ---------------- 对话渲染 ---------------- */

function beginTurn() {
  if (state.turn) return state.turn;

  const element = el("details", "trace is-running");
  const summary = el("summary", "trace-toggle");
  const title = el("span", "trace-title", "思考中");
  const preview = el("span", "trace-preview");
  preview.setAttribute("aria-hidden", "true");
  const previewFlow = el("span", "trace-preview-flow");
  previewFlow.append(el("span", "trace-preview-line is-placeholder", "正在准备回复…"));
  preview.append(previewFlow);
  const previewObserver = new ResizeObserver(() => {
    const height = preview.clientHeight;
    if (height === 0) return;
    const offset = Math.max(0, previewFlow.offsetHeight - height);
    previewFlow.style.translate = `0 ${-offset}px`;
    preview.classList.toggle("is-overflowing", offset > 0);
  });
  previewObserver.observe(previewFlow);
  previewObserver.observe(preview);
  const meta = el("span", "trace-meta");
  meta.hidden = true;
  summary.append(el("span", "trace-dot"), title, meta, el("span", "trace-chevron"), preview);

  const body = el("ol", "trace-body");
  body.tabIndex = 0;
  body.setAttribute("aria-label", "思考和工具调用记录");
  element.append(summary, body);
  element.addEventListener("toggle", () => {
    if (element.open && state.turn?.element === element) body.scrollTop = body.scrollHeight;
  });

  state.turn = {
    element, title, preview, previewFlow, previewObserver, meta, body,
    startedAt: performance.now(),
    steps: 0,
    tools: new Map(),
    thinking: null,
    lastNarration: null,
    frame: null,
  };
  els.log.append(element);
  scrollToBottom();
  return state.turn;
}

function resumeTurn(turnId) {
  // 服务端会重放当前回合的事件，先清掉断线前的草稿以免重复。
  const previous = state.turn;
  previous?.previewObserver.disconnect();
  state.current?.wrap?.remove();
  state.current = null;
  state.turn = null;
  const turn = beginTurn();
  if (previous && turnId === state.turnId) {
    turn.startedAt = previous.startedAt;
    turn.element.open = previous.element.open;
    previous.element.replaceWith(turn.element);
  } else {
    previous?.element.remove();
  }
}

function beginAssistant() {
  finishAssistant(true);
  if (state.turn) state.turn.thinking = null;
  state.current = { wrap: null, body: null, text: "", frame: null };
}

function appendDelta(text) {
  if (!state.current) beginAssistant();
  const current = state.current;
  if (state.turn) state.turn.thinking = null;
  current.text += text;
  if (current.frame !== null || (!current.body && !current.text.trim())) return;
  const follow = isChatAtBottom();
  if (!current.body) {
    current.body = el("div", "md");
    current.body.dataset.streaming = "1";
    current.wrap = assistantMessage(current.body);
    els.log.append(current.wrap);
  }
  current.frame = requestAnimationFrame(() => {
    current.frame = null;
    if (state.current !== current) return;
    current.body.textContent = current.text;
    if (follow) els.log.scrollTop = els.log.scrollHeight;
  });
}

function appendThinking(text) {
  if (!state.turn?.thinking && !text.trim()) return;
  const turn = beginTurn();
  queueTraceScroll(turn);
  if (!turn.thinking) {
    const entry = el("li", "trace-entry trace-thinking");
    const full = document.createTextNode("");
    const preview = appendTracePreview(turn, "");
    turn.thinking = { full, preview };
    entry.append(full);
    turn.body.append(entry);
  }
  turn.thinking.full.appendData(text);
  turn.thinking.preview.appendData(text);
}

function appendTracePreview(turn, text, kind = "") {
  turn.previewFlow.querySelector(".is-placeholder")?.remove();
  const line = el("span", "trace-preview-line");
  if (kind) line.classList.add(kind);
  const content = document.createTextNode(text);
  line.append(content);
  turn.previewFlow.append(line);
  return content;
}

function finishAssistant(intermediate = false) {
  const current = state.current;
  state.current = null;
  if (!current?.body) return;

  const follow = !intermediate && isChatAtBottom();
  delete current.body.dataset.streaming;
  current.body.innerHTML = renderMarkdown(current.text);
  if (follow) scrollToBottom();
  if (intermediate) {
    const turn = beginTurn();
    queueTraceScroll(turn);
    const entry = el("li", "trace-entry trace-narration");
    entry.append(current.body);
    turn.body.append(entry);
    turn.lastNarration = entry;
    appendTracePreview(turn, entry.textContent);
    current.wrap.remove();
  }
}

function assistantMessage(body) {
  const wrap = el("div", "msg msg-assistant");
  const card = el("div", "assistant-card");
  card.append(body);
  wrap.append(card);
  return wrap;
}

function queueTraceScroll(turn) {
  if (turn.frame !== null) return;
  const { element, body } = turn;
  const follow = element.open && body.scrollHeight - body.scrollTop - body.clientHeight < 24;
  turn.frame = requestAnimationFrame(() => {
    turn.frame = null;
    if (follow && element.open) body.scrollTop = body.scrollHeight;
  });
}

function settleTurn(label = "思考过程") {
  const turn = state.turn;
  const hasAnswer = Boolean(state.current?.body);
  finishAssistant();
  if (!turn) return;

  state.turn = null;
  turn.previewObserver.disconnect();
  if (!hasAnswer && turn.lastNarration) {
    // 工具调用后没有新正文时，仍保留最后一句可见回复。
    turn.element.after(assistantMessage(turn.lastNarration.firstElementChild));
    turn.lastNarration.remove();
  }
  if (!turn.body.childElementCount) {
    turn.element.remove();
    return;
  }
  for (const step of turn.tools.values()) {
    step.row.dataset.status = "stopped";
    step.meta.textContent = "未完成";
    step.icon.textContent = "–";
  }
  turn.element.classList.remove("is-running");
  turn.title.textContent = label;
  turn.preview.remove();
  const parts = [];
  if (turn.steps > 0) parts.push(`${turn.steps} 次工具调用`);
  const seconds = (performance.now() - turn.startedAt) / 1000;
  if (seconds >= 1) parts.push(`${seconds.toFixed(seconds >= 10 ? 0 : 1)} 秒`);
  turn.meta.textContent = parts.join(" · ");
  turn.meta.hidden = parts.length === 0;
}

function appendUser(text, images = [], places = []) {
  const wrap = el("div", "msg msg-user");
  const bubble = el("div", "bubble-user", text);
  if (images.length) {
    const strip = el("div", "bubble-user-images");
    images.forEach((src, index) => {
      const img = document.createElement("img");
      img.src = src;
      img.alt = `用户上传的图片 ${index + 1}`;
      strip.append(img);
    });
    bubble.append(strip);
  }
  if (places.length > 0) {
    const list = el("div", "bubble-places");
    for (const place of places) list.append(el("span", "bubble-place", place.name));
    bubble.append(list);
  }
  wrap.append(bubble);
  els.log.append(wrap);
  scrollToBottom();
}

function appendNotice(message) {
  els.log.append(assistantMessage(el("div", "notice", message)));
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
    const body = el("div", "md");
    body.innerHTML = renderMarkdown(item.text);
    els.log.append(assistantMessage(body));
  }
  scrollToBottom();
}

/**
 * 出发前确认卡片：agent 调 ask_user 时把问题做成「推荐选项 + 自己填」，
 * 提交后拼成一条普通用户消息发回去。
 */
function renderAsk(ask) {
  const questions = Array.isArray(ask?.questions) ? ask.questions : [];
  if (!ask?.id || questions.length === 0) return;
  if (els.log.querySelector(`[data-ask-id="${cssEscape(ask.id)}"]`)) return;

  const card = el("div", "ask-card");
  card.dataset.askId = ask.id;
  card.append(el("p", "ask-head", "出发前确认一下"));

  const answers = questions.map(() => "");

  questions.forEach((question, qIndex) => {
    const row = el("div", "ask-q");
    row.append(el("p", "ask-question", question.question));
    const options = el("div", "ask-options");
    const buttons = [];

    for (const option of Array.isArray(question.options) ? question.options : []) {
      const button = el("button", "ask-option", option);
      button.type = "button";
      button.addEventListener("click", () => {
        answers[qIndex] = option;
        buttons.forEach((item) => item.classList.toggle("is-picked", item === button));
        custom.value = "";
        refresh();
      });
      buttons.push(button);
      options.append(button);
    }

    const custom = document.createElement("input");
    custom.type = "text";
    custom.className = "ask-input";
    custom.maxLength = 40;
    custom.placeholder = "其他…（自己填）";
    custom.setAttribute("aria-label", `${question.question} 的自定义回答`);
    custom.addEventListener("input", () => {
      const text = custom.value.trim();
      if (text) {
        answers[qIndex] = text;
        buttons.forEach((item) => item.classList.remove("is-picked"));
      } else if (!buttons.some((item) => item.classList.contains("is-picked"))) {
        answers[qIndex] = "";
      }
      refresh();
    });
    options.append(custom);

    row.append(options);
    card.append(row);
  });

  const foot = el("div", "ask-foot");
  const submit = el("button", "ask-submit", "确认并继续");
  submit.type = "button";
  submit.disabled = true;
  const hint = el("span", "ask-hint", "");
  submit.addEventListener("click", () => {
    // ask 卡片通常在本轮还没结束时出现，等 done 之后再提交，免得消息被 busy 挡掉
    if (state.busy) {
      showToast("这一轮还没结束，等回答完再确认", 2600);
      return;
    }
    settleAskCard(card, answers);
    send(buildAskReply(questions, answers));
  });
  foot.append(submit, hint);
  card.append(foot);

  function refresh() {
    const missing = answers.filter((answer) => !answer).length;
    submit.disabled = missing > 0;
    hint.textContent = missing ? `还有 ${missing} 个问题没选` : "";
  }
  refresh();

  els.log.append(card);
  scrollToBottom();
}

/** 用户提交后把卡片锁住，并把选择留在卡片里，刷新前一眼能看出来答了什么 */
function settleAskCard(card, answers) {
  card.classList.add("is-done");
  card.querySelectorAll("button, input").forEach((node) => {
    node.disabled = true;
  });
  const picked = answers.filter(Boolean).join(" / ");
  if (picked) card.append(el("p", "ask-answered", `已提交：${picked}`));
}

/** 用户用别的方式回了一条消息时，服务端会把等待中的卡片清掉 */
function settleAskCards() {
  els.log.querySelectorAll(".ask-card:not(.is-done)").forEach((card) => {
    card.classList.add("is-done");
    card.querySelectorAll("button, input").forEach((node) => {
      node.disabled = true;
    });
    card.append(el("p", "ask-answered", "已收到你的消息，这张确认卡已关闭"));
  });
}

function buildAskReply(questions, answers) {
  const lines = questions.map((item, index) => `${index + 1}. ${item.question} ${answers[index]}`);
  return ["出发前信息确认：", ...lines].join("\n");
}

function addToolStep(event) {
  finishAssistant(true);
  const turn = beginTurn();
  queueTraceScroll(turn);
  turn.thinking = null;

  const row = el("li", "trace-entry trace-tool");
  row.dataset.status = "running";
  const label = event.label || event.toolName;
  const icon = el("span", "trace-tool-state");
  icon.setAttribute("aria-hidden", "true");
  const detail = el("span", "trace-tool-detail", event.detail);
  if (event.detail) detail.title = event.detail;
  const meta = el("span", "trace-tool-meta", "进行中");
  row.append(icon, el("span", "trace-tool-label", label), detail, meta);
  turn.body.append(row);
  turn.tools.set(event.toolCallId, { row, icon, meta });
  turn.steps += 1;
  appendTracePreview(turn, label, "is-tool");
}

function finishToolStep(event) {
  const turn = state.turn;
  const step = turn?.tools.get(event.toolCallId);
  if (!step) return;
  step.row.dataset.status = event.ok ? "done" : "error";
  step.icon.textContent = event.ok ? "✓" : "!";
  step.meta.textContent = event.ok
    ? `${(event.durationMs / 1000).toFixed(event.durationMs >= 1000 ? 1 : 2)}s`
    : "失败";
  turn.tools.delete(event.toolCallId);
}

/* ---------------- 状态 ---------------- */

function setBusy(busy, turnId = state.turnId) {
  if (!busy || turnId !== state.turnId) state.stopping = false;
  state.busy = busy;
  state.turnId = busy ? turnId : null;
  els.send.hidden = busy;
  els.send.disabled = busy || !state.sessionId;
  els.imagePick.disabled = busy;
  els.stop.hidden = !busy;
  els.stop.disabled = !state.turnId || state.stopping;
  renderProposal();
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

/** 顶部栏的本次会话 token 用量；服务端只在整轮结束后给一次最新值 */
function renderUsage(usage) {
  const total = Math.max(0, Math.round(usage?.total ?? 0));
  const input = usage?.input ?? 0;
  const output = usage?.output ?? 0;
  const cached = Math.max(0, total - input - output);
  els.usage.textContent = `${formatTokens(total)} tokens`;
  els.usage.title = total
    ? `本次会话累计 ${total.toLocaleString()} tokens：输入 ${input.toLocaleString()} · 输出 ${output.toLocaleString()}${
        cached ? ` · 缓存读写 ${cached.toLocaleString()}` : ""
      }`
    : "本次会话还没有消耗 token";
}

/** 1.2k / 15k / 1.4M，避免顶部栏数字太长 */
function formatTokens(value) {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (value >= 10_000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(value);
}

function scrollToBottom() {
  requestAnimationFrame(() => {
    els.log.scrollTop = els.log.scrollHeight;
  });
}

function isChatAtBottom() {
  return els.log.scrollHeight - els.log.scrollTop - els.log.clientHeight < 48;
}

/* ---------------- 发送 ---------------- */

function bindEvents() {
  els.stop.addEventListener("click", stopTurn);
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

els.imagePick.addEventListener("click", () => els.imageInput.click());
  els.imageInput.addEventListener("change", () => {
    const files = Array.from(els.imageInput.files ?? []);
    // 清空 value，连续选择同一张图也能再次触发 change
    els.imageInput.value = "";
    void addImageFiles(files);
  });
  els.input.addEventListener("paste", onPasteImages);
  els.composer.addEventListener("dragover", onComposerDragOver);
  els.composer.addEventListener("dragleave", onComposerDragLeave);
  els.composer.addEventListener("drop", onComposerDrop);
  els.imageStrip.addEventListener("click", (event) => {
    const button = event.target.closest("[data-image-index]");
    if (!button) return;
    removeImage(Number(button.dataset.imageIndex));
  });
  els.placeAdd?.addEventListener("click", openComposerPlacePicker);
  els.locateMe?.addEventListener("click", () => void locateMe());

  els.suggestions.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-prompt]");
    if (!button) return;
    send(button.dataset.prompt);
  });

  const startNewSession = async () => {
    if (state.busy && !window.confirm("当前回复还在生成，确定要新建会话吗？")) return;
    // 旧会话留在服务端，可以从「会话」列表切回去；最多保留 8 个，超出才回收最旧的
    resetUi();
    try {
      await createSession();
    } catch (error) {
      appendNotice(error.message);
    }
  };

  els.newSession.addEventListener("click", startNewSession);
  els.newSessionInline?.addEventListener("click", startNewSession);

  els.sessionList.addEventListener("click", (event) => {
    event.stopPropagation();
    void toggleSessionMenu();
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".session-nav")) closeSessionMenu();
    if (!event.target.closest(".head-weather")) toggleWeatherPanel(false);
  });
  document.addEventListener("keydown", (event) => {
    if (!els.photoLightbox?.hidden) {
      if (event.key === "Escape") {
        closePhotoLightbox();
        return;
      }
      if (event.key === "ArrowLeft") {
        stepPlacePhoto(-1);
        return;
      }
      if (event.key === "ArrowRight") {
        stepPlacePhoto(1);
        return;
      }
    }
    if (event.key === "Escape") {
      closeSessionMenu();
      toggleWeatherPanel(false);
    }
  });

  els.headWeather.addEventListener("click", (event) => {
    // 点面板内部不收起；没拿到数据（加载中 / 不可用）时也不响应
    if (event.target.closest(".weather-panel") || !state.headWeather) return;
    toggleWeatherPanel();
  });
  els.headWeather.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    toggleWeatherPanel();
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

  els.photoLightboxClose?.addEventListener("click", closePhotoLightbox);
  els.photoLightbox?.addEventListener("click", (event) => {
    if (event.target === els.photoLightbox) closePhotoLightbox();
  });
  els.photoLightboxPrev?.addEventListener("click", () => stepPlacePhoto(-1));
  els.photoLightboxNext?.addEventListener("click", () => stepPlacePhoto(1));
  els.photoLightboxImg?.addEventListener("error", () => {
    if (els.photoLightboxNote) els.photoLightboxNote.textContent = "图片加载失败，可能已被高德下架";
  });
}

async function send(rawText) {
  const text = String(rawText ?? "").trim();
  const places = state.pendingPlaces.map((place) => ({
    name: place.name,
    address: place.address || undefined,
    location: { lng: place.location.lng, lat: place.location.lat },
    adcode: place.adcode,
    poiId: place.poiId,
  }));
  const images = state.images.slice();
  // 允许只发一个选中的地点：用户点「+」挑完地方，不写字也能直接问
  if ((!text && places.length === 0) || !state.sessionId || state.busy) return;

  const sessionId = state.sessionId;
  // 等 SSE 建连（最多 1.5s），否则极快的第一条消息可能错过流式事件
  await Promise.race([state.ready, new Promise((resolve) => setTimeout(resolve, 1500))]);
  if (state.sessionId !== sessionId || state.busy) return;

appendUser(text || `已选地点：${places.map((place) => place.name).join("、")}`, images, places);
  beginTurn();
  els.input.value = "";
  state.images = [];
  renderComposerImages();
  autoGrow();
  setBusy(true);

  try {
    const response = await fetch(`/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
body: JSON.stringify({
        text,
        ...(images.length ? { images } : {}),
        ...(places.length ? { places } : {}),
      }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.error || `发送失败（${response.status}）`);
    }
    const { turnId } = await response.json();
    // 服务端已收下才清空，发送失败时保留选中的地点
    state.pendingPlaces = [];
    renderPendingPlaces();
    if (state.sessionId === sessionId && state.busy && !state.turnId) setBusy(true, turnId);
  } catch (error) {
    if (state.sessionId !== sessionId) return;
    setBusy(false);
    settleTurn("发送失败");
    appendNotice(error.message);
    // 发送没成功，把图片放回输入框，用户改完可以直接重发
    if (images.length) {
      state.images = images;
      renderComposerImages();
    }
  }
}

/* ---------------- 地点选择 ---------------- */

function composerPlaceAnchor() {
  if (state.lastFix) return state.lastFix;
  // 还没定位时用当前方案的第一站当参考点，候选列表才有距离可看
  const plan = getActivePlan();
  const stop = plan?.days.flatMap((day) => day.stops)[0];
  return stop?.location ?? null;
}

function openComposerPlacePicker() {
  openPlacePicker({
    anchor: els.placeAdd,
    city: state.lastCity,
    location: composerPlaceAnchor(),
    title: "添加地点到消息",
    onPick: (place) => addPendingPlace(place),
    onLocate: () => void locateMe(),
  });
}

function addPendingPlace(place) {
  if (!place?.location || !place.name) return;
  if (place.poiId && state.pendingPlaces.some((item) => item.poiId === place.poiId)) {
    showToast("这个地点已经在消息里了", 2200);
    return;
  }
  if (state.pendingPlaces.length >= 5) {
    showToast("一条消息最多附带 5 个地点", 2600);
    return;
  }
  state.pendingPlaces.push({
    name: place.name,
    address: place.address || "",
    location: { lng: place.location.lng, lat: place.location.lat },
    adcode: place.adcode,
    poiId: place.poiId,
  });
  renderPendingPlaces();
}

function renderPendingPlaces() {
  const host = els.composerPlaces;
  if (!host) return;
  host.innerHTML = "";
  host.hidden = state.pendingPlaces.length === 0;
  if (state.pendingPlaces.length === 0) {
    return;
  }
  host.append(el("span", "composer-places-label", "将附带地点："));
  state.pendingPlaces.forEach((place) => {
    const chip = el("span", "composer-place");
    chip.append(el("strong", null, place.name));
    if (place.address) chip.title = place.address;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "composer-place-remove";
    remove.setAttribute("aria-label", `移除 ${place.name}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      state.pendingPlaces = state.pendingPlaces.filter((item) => item !== place);
      renderPendingPlaces();
    });
    chip.append(remove);
    host.append(chip);
  });
}

async function locateMe() {
  if (state.locating) return;
  state.locating = true;
  els.locateMe?.classList.add("is-locating");
  try {
    const place = await requestCurrentPlace();
    state.lastFix = place.location;
    addPendingPlace(place);
    showToast(place.address ? `已定位：${place.address}` : "已获取当前位置", 3600);
  } catch (error) {
    // 失败一定给手动入口：打开同一个搜索面板，不要只弹一句「定位失败」
    showToast(`${error?.message || "定位失败"}。已打开搜索，可手动选择地点`, 5200);
    openComposerPlacePicker();
  } finally {
    state.locating = false;
    els.locateMe?.classList.remove("is-locating");
  }
}

async function stopTurn() {
  const { sessionId, turnId, stopping } = state;
  if (!sessionId || !turnId || stopping) return;
  state.stopping = true;
  setBusy(true);
  try {
    const response = await fetch(`/api/sessions/${sessionId}/messages/abort`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turnId }),
    });
    if (!response.ok) throw new Error("停止请求失败，请重试。");
    if ((await response.json()).accepted) return;
    if (state.sessionId !== sessionId || state.turnId !== turnId) return;
    // 回合可能恰在请求到达前结束，通过 SSE 同步空闲状态。
  } catch (error) {
    if (state.sessionId !== sessionId || state.turnId !== turnId) return;
    appendNotice(error.message);
  }
  state.stopping = false;
  setBusy(state.busy);
}

/* ---------------- 图片附件 ---------------- */

/** 选图、粘贴、拖拽三条入口最后都汇到这里 */
async function addImageFiles(files) {
  if (!files.length) return;
  // 模型能力由服务端下发，前端不猜模型名；首次选图就提示怎么改 .env
  if (state.config && state.config.imageInput === false) {
    showToast(state.config.imageInputHint || "当前模型不支持图片输入");
    return;
  }

  const supported = files.filter((file) => IMAGE_LIMITS.types.includes(file.type));
  if (supported.length < files.length) showToast("只支持 PNG、JPEG、WebP 图片");

  const room = IMAGE_LIMITS.count - state.images.length;
  if (room <= 0) {
    showToast(`每轮最多 ${IMAGE_LIMITS.count} 张图片`);
    return;
  }
  if (supported.length > room) showToast(`每轮最多 ${IMAGE_LIMITS.count} 张图片`);
  const withinCount = supported.slice(0, room);
  const usable = withinCount.filter((file) => file.size <= IMAGE_LIMITS.bytes);
  if (usable.length < withinCount.length) {
    showToast(`单张图片不能超过 ${IMAGE_LIMITS.bytes / 1024 / 1024}MB`);
  }
  if (!usable.length) return;

  try {
    const dataUrls = await Promise.all(usable.map(readFileAsDataUrl));
    state.images.push(...dataUrls);
    renderComposerImages();
  } catch (error) {
    showToast(error.message || "读取图片失败");
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error(`读取图片失败：${file.name}`));
    reader.readAsDataURL(file);
  });
}

function renderComposerImages() {
  els.imageStrip.innerHTML = "";
  els.imageStrip.hidden = state.images.length === 0;
  state.images.forEach((src, index) => {
    const item = el("div", "composer-image");
    const img = document.createElement("img");
    img.src = src;
    img.alt = `待发送图片 ${index + 1}`;
    const remove = el("button", "composer-image-remove", "×");
    remove.type = "button";
    remove.dataset.imageIndex = String(index);
    remove.setAttribute("aria-label", `删除第 ${index + 1} 张图片`);
    item.append(img, remove);
    els.imageStrip.append(item);
  });
}

function removeImage(index) {
  if (!Number.isInteger(index) || index < 0) return;
  state.images.splice(index, 1);
  renderComposerImages();
}

function onPasteImages(event) {
  const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
    file.type.startsWith("image/"),
  );
  if (!files.length) return;
  event.preventDefault();
  void addImageFiles(files);
}

function onComposerDragOver(event) {
  const hasFiles = Array.from(event.dataTransfer?.items ?? []).some((item) => item.kind === "file");
  if (!hasFiles) return;
  event.preventDefault();
  els.composer.classList.add("is-dragover");
}

function onComposerDragLeave(event) {
  if (event.relatedTarget && els.composer.contains(event.relatedTarget)) return;
  els.composer.classList.remove("is-dragover");
}

function onComposerDrop(event) {
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (!files.length) return;
  event.preventDefault();
  els.composer.classList.remove("is-dragover");
  void addImageFiles(files);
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
  state.activePlanId = planId;
  state.activeDayIndex = 0;
  state.selectedStopId = null;
  state.editingPlanId = null;
  state.editingProposalId = null;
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

/** 一键下载：单文件、可离线打开的交互式行程页 */
async function downloadPlan(planId) {
  if (!state.sessionId) return;
  const plan = state.plans.find((item) => item.id === planId);
  const button = els.planBody.querySelector(`[data-export="${cssEscape(planId)}"]`);
  const label = button?.textContent;
  if (button) {
    button.disabled = true;
    button.textContent = "生成中…";
  }
  showToast("正在生成可交互行程页…", 4000);

  try {
    const response = await fetch(`/api/sessions/${state.sessionId}/plans/${planId}/export`);
    if (!response.ok) {
      const data = await response.json().catch(() => null);
      throw new Error(data?.error || `下载失败（${response.status}）`);
    }
    const blob = await response.blob();
    const filename =
      parseFilename(response.headers.get("Content-Disposition")) ||
      `奇迹行者-${plan?.title ?? "行程"}.html`;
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

function renderProposal() {
  const proposal = state.planProposal;
  const base = getActivePlan();
  els.proposal.replaceChildren();
  els.proposal.hidden = !proposal || base?.id !== proposal.plan.id;
  if (els.proposal.hidden) return;
  const stale = base.revision !== proposal.baseRevision;
  els.proposal.append(el("strong", null, stale ? "行程建议已过期" : "行程调整待你确认"));
  if (proposal.reason) els.proposal.append(el("p", null, proposal.reason));
  if (!stale) {
    const minutes = (seconds) => seconds == null ? "待核验" : `${Math.round(seconds / 60)} 分钟`;
    els.proposal.append(el("p", null,
      `相邻地点交通（不含住宿接驳） ${minutes(proposal.beforeSeconds)} → ${minutes(proposal.afterSeconds)}`));
    if (proposal.scheduleStatus === "conflict") els.proposal.append(el("p", null, "建议仍有交通时间冲突。"));
    const details = el("details");
    details.append(el("summary", null, "查看地点与到达时间"));
    const stops = (day) => day?.stops.map((stop) => `${stop.time} ${stop.name}`).join(" → ") || "无";
    for (let index = 0; index < Math.max(base.days.length, proposal.plan.days.length); index += 1) {
      const before = base.days[index];
      const after = proposal.plan.days[index];
      details.append(el("p", null, `${after?.label ?? before?.label} · 原：${stops(before)}`),
        el("p", null, `建议：${stops(after)}`));
    }
    els.proposal.append(details);
  }
  const actions = el("div", "plan-head-right");
  const action = (text, handler, primary = false) => {
    const button = el("button", primary ? "plan-btn is-primary" : "plan-btn", text);
    button.type = "button";
    button.disabled = state.busy || state.decidingProposal || Boolean(state.editingPlanId);
    button.addEventListener("click", handler);
    actions.append(button);
  };
  if (!stale) {
    action("应用建议", () => void decideProposal(proposal, "apply"), true);
    action("编辑后应用", () => startEdit(proposal.plan, proposal.id));
  }
  action("保留原方案", () => void decideProposal(proposal, "reject"));
  els.proposal.append(actions);
}

async function decideProposal(proposal, action, patch) {
  if (state.busy || state.decidingProposal) return;
  const sessionId = state.sessionId;
  state.decidingProposal = true;
  renderProposal();
  try {
    const response = await fetch(`/api/sessions/${sessionId}/plan-proposals/${proposal.id}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, patch }),
    });
    const data = await response.json();
    if (state.sessionId !== sessionId) return;
    if (!response.ok) throw new Error(data.error || "处理建议失败");
    if (state.planProposal?.id === proposal.id) state.planProposal = null;
    const local = state.plans.find((plan) => plan.id === data.plan?.id);
    if (data.plan && (!local || local.revision < data.plan.revision)) {
      upsertPlan(data.plan);
      renderMap();
    }
    cancelEdit();
    showToast(data.schedule?.status === "conflict" ? "建议已应用，仍有交通时间冲突"
      : action === "apply" ? "已应用行程建议" : "已保留原方案");
  } catch (error) {
    if (state.sessionId === sessionId) showToast(error.message, 5000);
  } finally {
    if (state.sessionId === sessionId) {
      state.decidingProposal = false;
      renderProposal();
    }
  }
}

function renderPlans() {
  renderProposal();
  const plan = getActivePlan();
  state.activePlanId = plan?.id ?? null;
  els.planCount.textContent = state.plans.length ? `${state.plans.length} 套方案` : "";

  els.tabs.innerHTML = "";
  for (const item of state.plans) {
    const tab = el("button", "tab", item.title);
    tab.type = "button";
    tab.dataset.planId = item.id;
    tab.title = item.title;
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
    if (day.date) tab.append(el("span", "day-tab-date", shortDayDate(day.date)));
    tab.addEventListener("click", () => {
      if (state.activeDayIndex === dayIndex) return;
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
  const data = getPlanLegs(view);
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
  } else if (view.summary) {
    // 标题已由上方吸顶的方案标签承担，这里不再重复一遍
    left.append(el("p", "plan-summary", view.summary));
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
    const save = el("button", "plan-btn is-primary", state.editingProposalId ? "保存并应用" : "保存方案");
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
    if (stopIndex > 0 && editing) {
      list.append(renderLegEditor(stop));
    } else if (stopIndex > 0) {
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
  const data = getPlanLegs(plan);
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

/** 编辑态下两站之间的交通方式：独立成一段，视觉上属于「上一站 → 下一站」 */
function renderLegEditor(stop) {
  const row = el("li", "leg-edit");

  const select = document.createElement("select");
  select.className = "edit-mode";
  select.setAttribute("aria-label", "从上一站到这一站的交通方式");
  for (const [value, text] of TRANSPORT_OPTIONS) {
    const option = document.createElement("option");
    option.value = value;
    const style = SEGMENT_STYLES[MODE_TO_SEGMENT[value]];
    option.textContent = `${style?.icon ?? "✨"} ${text}`;
    select.append(option);
  }
  select.value = stop.arriveBy ?? "";

  // 选中的交通方式同时决定路段颜色，和只读态、地图上的配色保持一致
  const syncColor = () => {
    const style = SEGMENT_STYLES[MODE_TO_SEGMENT[select.value]];
    row.classList.toggle("is-auto", !style);
    if (style) row.style.setProperty("--seg-color", style.color);
    else row.style.removeProperty("--seg-color");
  };
  syncColor();

  select.addEventListener("change", () => {
    stop.arriveBy = select.value || undefined;
    syncColor();
  });

  const pick = el("span", "mode-pick");
  pick.append(select, el("span", "mode-caret", "▾"));
  row.append(pick);
  return row;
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
  time.title = "大致到达时间";
  time.setAttribute("aria-label", "大致到达时间");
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
  name.placeholder = "地点名称";
  name.setAttribute("aria-label", "地点名称");
  name.addEventListener("input", () => {
    stop.name = name.value;
  });

  main.append(time, name);

  const address = document.createElement("input");
  address.type = "text";
  address.className = "edit-address";
  address.maxLength = 120;
  address.placeholder = "地址（可用搜索替换）";
  address.value = stop.address ?? "";
  address.setAttribute("aria-label", "地点地址");
  address.addEventListener("input", () => {
    stop.address = address.value.trim() || undefined;
  });
  const addressRow = el("div", "stop-row-address");
  const pickAddress = miniBtn("⌕", "搜索并替换地址", false, () =>
    openStopPlacePicker(stop, pickAddress),
  );
  addressRow.append(address, pickAddress);

  const sub = el("div", "stop-row-sub");
  const note = document.createElement("input");
  note.type = "text";
  note.className = "edit-note";
  note.maxLength = 160;
  note.placeholder = "备注：门票、预约、排队…";
  note.value = stop.note ?? "";
  note.addEventListener("input", () => {
    stop.note = note.value.trim() || undefined;
  });

  const actions = el("div", "stop-actions");
  actions.append(
    miniBtn("↑", "上移", index === 0, () => moveStop(view, day, index, -1)),
    miniBtn("↓", "下移", index === day.stops.length - 1, () => moveStop(view, day, index, 1)),
    miniBtn("✕", "删除", false, () => removeStop(day, index)),
  );
  sub.append(note, renderIncludeCheck(stop), actions);

  item.append(main, addressRow, sub);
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
  shiftDraftConflict(state.draftPlan, dayIndex, conflict);
}

/** 编辑态顺延：只改草稿、不写服务端，等用户点「保存方案」 */
function shiftDraftConflict(view, dayIndex, conflict) {
  const day = view.days[dayIndex];
  if (!day) return;
  const startIndex = conflict.stopIndex + 1;
  const affected = day.stops.slice(startIndex);
  if (affected.some((stop) => stop.locked)) {
    showToast("顺延会改变固定活动，请手动调整其他停留点。", 4000);
    return;
  }
  if (affected.some((stop) => (leaveMinutes(stop) ?? parseClock(stop.time) ?? 0) + conflict.minutesLate >= 1440)) {
    showToast("顺延会跨过午夜，请调整当天行程。", 4000);
    return;
  }
  day.stops = shiftStopsFrom(day.stops, startIndex, conflict.minutesLate);
  renderPlans();
  showToast(`已顺延 ${conflict.minutesLate} 分钟，确认后点「保存方案」`, 3000);
}

function startEdit(plan, proposalId = null) {
  state.editingProposalId = proposalId;
  state.editingPlanId = plan.id;
  state.draftPlan =
    typeof structuredClone === "function"
      ? structuredClone(plan)
      : JSON.parse(JSON.stringify(plan));
  renderPlans();
}

function cancelEdit() {
  state.editingPlanId = null;
  state.editingProposalId = null;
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

/** 编辑态替换地址：与消息框复用同一个搜索面板，选中后同步名称与坐标 */
function openStopPlacePicker(stop, anchor) {
  openPlacePicker({
    anchor,
    city: state.lastCity,
    location: stop.location,
    title: `替换「${stop.name}」`,
    onPick: (place) => {
      stop.name = place.name;
      stop.address = place.address || undefined;
      stop.location = { lng: place.location.lng, lat: place.location.lat };
      renderPlans();
      showToast("已替换地点与坐标，点「保存方案」后生效", 3200);
    },
  });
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

  if (state.editingProposalId) {
    if (state.planProposal?.id === state.editingProposalId) {
      await decideProposal(state.planProposal, "apply", payloadOf(draft));
    }
    return;
  }

  setSaveBadge(plan.id, "saving");
  state.ignorePlanRenderUntil = Date.now() + 2500;
  try {
    const response = await fetch(`/api/sessions/${state.sessionId}/plans/${plan.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...payloadOf(draft), revision: draft.revision }),
    });
    const data = await response.json().catch(() => ({}));
    // 版本冲突单独提示：别让用户以为只是保存失败，要重新打开方案再改
    if (response.status === 409) {
      setSaveBadge(plan.id, "error");
      showToast(data.error || "方案已在别处更新（版本冲突），请取消编辑后重新打开再改", 6000);
      return;
    }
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
        address: stop.address || undefined,
        kind: stop.kind,
        stayMinutes: stop.stayMinutes,
        locked: stop.locked,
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
  const parts = [`我想调整方案《${plan.title}》。`];
  if (skipped.length) parts.push(`去掉：${skipped.join("、")}。`);
  if (kept.length) parts.push(`保留：${kept.join("、")}。`);
  parts.push("请重新梳理时间与交通衔接，避免折返；需要时重新查路线和天气，请用完整方案标题提交调整建议，等我在行程栏确认。");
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
  if (stop) {
    void showStopPhoto(stop);
  } else {
    closeStopPhoto();
  }
}

/** 点选地点后在地图角落展示高德返回的地点图片（支持多图、缩略图与大图预览） */
async function showStopPhoto(stop) {
  state.photoStopId = stop.id;
  const cached = state.photoCache.get(stop.id);
  renderPhotoCard(stop, cached === undefined ? undefined : cached);
  if (cached !== undefined) return;

  try {
    const params = new URLSearchParams({ name: stop.name });
    params.set("location", `${stop.location.lng},${stop.location.lat}`);
    if (state.lastCity) params.set("city", state.lastCity);
    const data = await fetchJson(
      `/api/sessions/${state.sessionId}/stops/photo?${params.toString()}`,
    );
    state.photoCache.set(stop.id, data.item ?? null);
    if (state.photoStopId === stop.id) renderPhotoCard(stop, data.item ?? null);
  } catch {
    state.photoCache.set(stop.id, null);
    if (state.photoStopId === stop.id) renderPhotoCard(stop, null);
  }
}

function closeStopPhoto() {
  state.photoStopId = null;
  state.photoItem = null;
  state.photoIndex = 0;
  closePhotoLightbox();
  document.getElementById("stop-photo")?.remove();
}

function renderPhotoCard(stop, item) {
  const host = document.querySelector(".map-card");
  if (!host) return;
  document.getElementById("stop-photo")?.remove();
  closePhotoLightbox();

  const card = el("div", "stop-photo");
  card.id = "stop-photo";

  const head = el("div", "stop-photo-head");
  head.append(el("strong", null, stop.name));
  const close = el("button", "stop-photo-close", "✕");
  close.type = "button";
  close.setAttribute("aria-label", "关闭地点图片");
  close.addEventListener("click", closeStopPhoto);
  head.append(close);
  card.append(head);

  const photos = Array.isArray(item?.photos) ? item.photos : [];
  if (item === undefined) {
    card.append(el("div", "stop-photo-loading", "正在查找地点图片…"));
  } else if (photos.length > 0) {
    state.photoItem = item;
    state.photoIndex = 0;

    const img = document.createElement("img");
    img.className = "stop-photo-main";
    img.src = photos[0];
    img.alt = item.name;
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.title = "点击查看大图";
    img.addEventListener("click", openPhotoLightbox);
    img.addEventListener("error", () => {
      img.remove();
      card.append(el("div", "stop-photo-empty", "图片加载失败"));
    });
    card.append(img);

    if (photos.length > 1) card.append(renderPhotoThumbs(item));

    const body = el("div", "stop-photo-body");
    if (item.address) body.append(el("p", null, item.address));
    body.append(
      el(
        "p",
        "stop-photo-credit",
        `图片来自高德地图（${photos.length} 张）· 点击图片看大图`,
      ),
    );
    card.append(body);
  } else {
    state.photoItem = null;
    state.photoIndex = 0;
    card.append(el("div", "stop-photo-empty", "高德暂无该地点图片"));
    if (item?.address) card.append(el("div", "stop-photo-body", item.address));
  }

  host.append(card);
  // 卡片进入 DOM 后才能按选择器更新主图/缩略图激活态
  if (photos.length > 0) applyStopPhoto();
}

/** 多图时在卡片底部生成缩略图，点击切换主图 */
function renderPhotoThumbs(item) {
  const wrap = el("div", "stop-photo-thumbs");
  item.photos.forEach((url, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `stop-photo-thumb${index === 0 ? " is-active" : ""}`;
    button.setAttribute("aria-label", `查看第 ${index + 1} 张图片`);
    const thumb = document.createElement("img");
    thumb.src = url;
    thumb.alt = "";
    thumb.loading = "lazy";
    thumb.referrerPolicy = "no-referrer";
    button.append(thumb);
    button.addEventListener("click", () => selectStopPhoto(index));
    wrap.append(button);
  });
  return wrap;
}

function applyStopPhoto() {
  const item = state.photoItem;
  const url = item?.photos?.[state.photoIndex];
  if (!item || !url) return;
  const img = document.querySelector("#stop-photo .stop-photo-main");
  if (img) {
    img.src = url;
    img.alt = `${item.name} 的图片`;
  }
  document.querySelectorAll("#stop-photo .stop-photo-thumb").forEach((thumb, index) => {
    thumb.classList.toggle("is-active", index === state.photoIndex);
  });
}

function selectStopPhoto(index) {
  if (!state.photoItem?.photos?.[index]) return;
  state.photoIndex = index;
  applyStopPhoto();
  if (!els.photoLightbox.hidden) applyLightboxPhoto();
}

/** 点卡片主图打开全屏大图；支持 × / Esc / 点遮罩 / 左右按钮与方向键 */
function openPhotoLightbox() {
  if (!state.photoItem?.photos?.length) return;
  els.photoLightbox.hidden = false;
  document.body.classList.add("lightbox-open");
  applyLightboxPhoto();
  els.photoLightboxClose.focus();
}

function applyLightboxPhoto() {
  const item = state.photoItem;
  const photos = item?.photos ?? [];
  const url = photos[state.photoIndex];
  if (!item || !url) return;
  els.photoLightboxImg.src = url;
  els.photoLightboxImg.alt = `${item.name} 大图`;
  els.photoLightboxName.textContent = item.name;
  els.photoLightboxNote.textContent = item.address ?? "";
  const multiple = photos.length > 1;
  els.photoLightboxPrev.hidden = !multiple;
  els.photoLightboxNext.hidden = !multiple;
  els.photoLightboxCount.textContent = multiple
    ? `${state.photoIndex + 1} / ${photos.length}`
    : "";
}

function stepPlacePhoto(delta) {
  const photos = state.photoItem?.photos ?? [];
  if (photos.length < 2) return;
  state.photoIndex = (state.photoIndex + delta + photos.length) % photos.length;
  applyStopPhoto();
  applyLightboxPhoto();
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
    renderWeather(null);
    return;
  }
  if (state.mapMode === "amap") {
    renderAmap(plan);
  } else {
    renderSvgMap(plan);
  }
  renderWeather(plan);
}

function showMapPlaceholder() {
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

/* ---------------- 天气 ---------------- */

const WEATHER_ICON_RULES = [
  [/雷/, "⛈️"],
  [/雪|冰|冻|霰/, "❄️"],
  [/雨/, "🌧️"],
  [/雾|霾|沙|尘/, "🌫️"],
  [/阴/, "☁️"],
  [/云/, "⛅"],
  [/晴/, "☀️"],
];

function weatherIcon(text) {
  const value = String(text ?? "");
  for (const [pattern, icon] of WEATHER_ICON_RULES) {
    if (pattern.test(value)) return icon;
  }
  return "🌤️";
}

/** 天数页签和天气只用「月-日」，带年份太占地方 */
function shortDayDate(value) {
  const text = String(value ?? "");
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text.slice(5) : text;
}

/** 标题栏里、天数页签右侧的一行天气；切换天数或方案改了就重新查 */
function renderWeather(plan) {
  const host = els.headWeather;
  if (!host) return;
  const dayIndex = plan ? clampDayIndex(plan) : 0;
  const date = plan?.days[dayIndex]?.date ?? "";
  if (!state.sessionId || !plan || plan.days.length === 0) {
    host.hidden = true;
    host.textContent = "";
    return;
  }

  // 一天的行程常常不带日期，这时按「今天」查，模块照样显示
  const key = `${plan.id}:${plan.revision}:${date || "today"}`;
  const cached = state.weatherCache.get(key);
  if (cached) {
    paintWeather(host, cached, !date);
    return;
  }

  host.hidden = false;
  host.className = "head-weather is-loading";
  host.textContent = "天气加载中…";
  if (state.weatherLoading.has(key)) return;
  state.weatherLoading.add(key);

  const query = date ? `?date=${encodeURIComponent(date)}` : "";
  requestWeather(`/api/sessions/${state.sessionId}/plans/${plan.id}/weather${query}`)
    .then((data) => {
      state.weatherCache.set(key, data);
      if (isWeatherTarget(plan, date)) paintWeather(host, data, !date);
    })
    .catch((error) => {
      if (!isWeatherTarget(plan, date)) return;
      paintWeather(host, null, !date);
      // 接口失败时把服务端原因留在 tooltip 里，排查不用翻终端
      const message = error instanceof Error ? error.message : "天气暂不可用";
      host.title = message;
      host.setAttribute("aria-label", `天气：${message}`);
    })
    .finally(() => state.weatherLoading.delete(key));
}

/** 天气接口失败时要拿到服务端给的错误文本，fetchJson 会把原因丢掉 */
async function requestWeather(url) {
  const response = await fetch(url);
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || `天气请求失败（${response.status}）`);
  return data;
}

/** 慢请求回来时用户可能已经切到别的天或别的方案，别把旧天气盖上去 */
function isWeatherTarget(plan, date) {
  const current = getActivePlan();
  if (!current || current.id !== plan.id || current.revision !== plan.revision) return false;
  const index = clampDayIndex(current);
  return (current.days[index]?.date ?? "") === date;
}

function paintWeather(host, data, todayFallback = false) {
  host.hidden = false;
  host.innerHTML = "";
  // 重新绘制时先把上一份下拉状态清掉，避免箭头和数据对不上
  state.headWeather = null;
  host.classList.remove("is-open", "is-toggle");
  host.setAttribute("aria-expanded", "false");

  if (!data || (!data.day && !data.live)) {
    host.className = "head-weather is-empty";
    host.textContent = data ? `${shortDayDate(data.date)} 暂无预报` : "天气暂不可用";
    return;
  }

  const day = data.day;
  const live = data.live;
  const text = day?.dayWeather || day?.nightWeather || live?.weather || "天气未知";
  const temp =
    day && day.dayTempC !== undefined && day.nightTempC !== undefined
      ? `${day.nightTempC}°~${day.dayTempC}°`
      : live?.temperatureC !== undefined
        ? `${live.temperatureC}°`
        : "";
  const wind = day
    ? joinWind(day.dayWind, day.dayPower)
    : joinWind(live?.windDirection, live?.windPower);

  const icon = el("span", "weather-icon", weatherIcon(text));
  icon.setAttribute("aria-hidden", "true");
  host.className = "head-weather is-toggle";
  // 点开看白天 / 夜间 / 实况明细
  state.headWeather = { data, todayFallback };
  host.setAttribute("role", "button");
  host.tabIndex = 0;
  host.setAttribute("aria-haspopup", "true");
  host.setAttribute("aria-expanded", "false");
  host.append(icon);
  // 方案里的天没写日期时，明确标出这是「今天」的天气，免得误读
  if (todayFallback) host.append(el("span", "weather-day", "今天"));
  host.append(el("strong", null, text));
  if (temp) host.append(el("span", "weather-temp", temp));
  host.append(el("span", "weather-caret", "▾"));
  // 城市和风向放不进一行，收进 tooltip
  host.title = [data.city, shortDayDate(data.date), text, temp, wind].filter(Boolean).join(" ");
  host.setAttribute("aria-label", `天气：${host.title}`);
}

function joinWind(direction, power) {
  const parts = [direction, power ? `${power}级` : ""].filter(Boolean);
  return parts.join(" ");
}

/** 点开 / 收起天气明细；force=false 用于点外部或 Esc */
function toggleWeatherPanel(force) {
  const host = els.headWeather;
  if (!host || !host.classList.contains("is-toggle")) return;
  const next = typeof force === "boolean" ? force : !host.classList.contains("is-open");
  host.classList.toggle("is-open", next);
  host.setAttribute("aria-expanded", String(next));
  if (!next) {
    host.querySelector(".weather-panel")?.remove();
    return;
  }
  if (host.querySelector(".weather-panel") || !state.headWeather) return;
  host.append(buildWeatherPanel(state.headWeather));
}

/**
 * 天气明细：高德预报只有「白天 / 夜间」两段，没有逐小时的上午 / 下午，
 * 所以按白天（上午–下午）、夜间（晚上）展示；查询当天再补一条实况。
 */
function buildWeatherPanel(weather) {
  const wrap = el("div", "weather-panel");
  const day = weather?.data?.day;
  const live = weather?.data?.live;
  const head = [weather?.data?.city, shortDayDate(weather?.data?.date), day?.week]
    .filter(Boolean)
    .join(" · ");
  wrap.append(el("p", "weather-panel-head", head || "天气"));

  const list = el("ul", "weather-slots");
  if (day) {
    list.append(
      weatherSlot("白天", "上午–下午", day.dayWeather, day.dayTempC, joinWind(day.dayWind, day.dayPower)),
      weatherSlot("夜间", "晚上", day.nightWeather, day.nightTempC, joinWind(day.nightWind, day.nightPower)),
    );
  }
  if (live) {
    const extra = [
      joinWind(live.windDirection, live.windPower),
      live.humidity !== undefined ? `湿度 ${live.humidity}%` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    list.append(
      weatherSlot(
        "实况",
        live.reportTime ? `更新于 ${live.reportTime}` : "当前",
        live.weather,
        live.temperatureC,
        extra,
      ),
    );
  }
  if (!list.childElementCount) {
    wrap.append(el("p", "weather-panel-empty", "这天还没有预报（高德只提供未来 4 天）"));
    return wrap;
  }
  wrap.append(list);
  return wrap;
}

/** 一条天气：名称 + 图标 + 天气 + 温度，第二行是时段说明与风向风力 */
function weatherSlot(name, hint, text, tempC, sub) {
  const item = el("li", "weather-slot");
  const main = el("div", "weather-slot-main");
  main.append(
    el("span", "weather-slot-name", name),
    el("span", "weather-slot-icon", weatherIcon(text || "")),
    el("strong", "weather-slot-text", text || "—"),
    el("span", "weather-slot-temp", tempC === undefined ? "" : `${tempC}°`),
  );
  item.append(main);
  const detail = [hint, sub].filter(Boolean).join(" · ");
  if (detail) item.append(el("p", "weather-slot-sub", detail));
  return item;
}

/** 交通方式 → 地图样式。颜色只有 6 种，打车与自驾共用一种，避免图上元素过杂 */
const SEGMENT_STYLES = {
  walk: { label: "步行", icon: "🚶", color: "#0e9f8a", dashed: true, weight: 6 },
  bicycle: { label: "骑行", icon: "🚲", color: "#d9822b", dashed: true, weight: 6 },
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

/**
 * 底图 canvas 在 CSS 里降了饱和度（缓解高架等道路颜色过艳），
 * 但路线和底图画在同一个 canvas 里，会被一起降灰；
 * 画线前按 saturate(1 / MAP_SATURATE) 的矩阵把颜色反向提饱和，抵消这次滤镜。
 * MAP_SATURATE 必须与 style.css 里 `.map-stage .amap-layers canvas` 的 saturate 值一致。
 */
const MAP_SATURATE = 0.55;

function keepLineSaturation(hex) {
  const match = /^#([0-9a-f]{6})$/i.exec(String(hex));
  if (!match) return hex;
  const value = parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  const s = 1 / MAP_SATURATE;
  const toByte = (v) => Math.max(0, Math.min(255, Math.round(v)));
  const red = toByte((0.213 + 0.787 * s) * r + (0.715 - 0.715 * s) * g + (0.072 - 0.072 * s) * b);
  const green = toByte((0.213 - 0.213 * s) * r + (0.715 + 0.285 * s) * g + (0.072 - 0.072 * s) * b);
  const blue = toByte((0.213 - 0.213 * s) * r + (0.715 - 0.715 * s) * g + (0.072 + 0.928 * s) * b);
  return `#${[red, green, blue].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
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

function getPlanLegs(plan) {
  return plan.routes ?? state.legsCache.get(`${plan.id}:${plan.revision}`);
}

function renderLegend(plan) {
  els.mapLegend.innerHTML = "";
  if (!plan || plan.days.length === 0) return;

  // 只列出当前方案实际出现的交通方式；打车与自驾同色，合并成一项
  const legs = getPlanLegs(plan);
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
  // 地图上的线一律实线（虚线会把方向箭头截断），图例跟着用实线
  swatch.style.borderTopStyle = "solid";
  item.append(swatch, document.createTextNode(text));
  return item;
}

function dayColor(dayIndex) {
  return DAY_COLORS[dayIndex % DAY_COLORS.length];
}

/** 紧凑场景（面板摘要、路段说明）只保留前 8 个字，完整名称放在 hover title 里 */
function shortLabel(name) {
  const text = String(name ?? "");
  return text.length > 8 ? `${text.slice(0, 8)}…` : text;
}

/**
 * 地图地点名不做「8 个字一刀切」：分店名（括号部分）往往才是区分点，
 * 保留全文由 CSS 折成最多两行，只在超长时截断；
 * 括号部分包成不可断行的整体，宁可整体换行，也不从括号中间劈开。
 */
function pinLabelHtml(name) {
  const text = String(name ?? "").trim();
  const clipped = text.length > 24 ? `${text.slice(0, 23)}…` : text;
  return escapeHtml(clipped).replace(
    /([（(][^（）()]*[)）])/g,
    '<span class="pin-name-branch">$1</span>',
  );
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
      // 标准底图保留绿地、公园和水域的配色，能看出大致地貌；
      // 只留背景和道路，去掉 POI 与建筑，避免和行程标签抢位置
      mapStyle: "amap://styles/normal",
      features: ["bg", "road"],
      dragEnable: true,
      zoomEnable: true,
      scrollWheel: true,
      doubleClickZoom: true,
    });
    state.amapMap.addControl(new AMap.Scale());
    state.amapMap.addControl(new AMap.ToolBar({ position: "RB" }));
    // 某些版本里创建参数不生效，再显式设一次
    state.amapMap.setFeatures?.(["bg", "road"]);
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
  // 同一地点可能被经过多次（往返），完全相同的坐标会让编号叠成一个；按圆环错开几像素
  const pinSlots = new Map();

  for (const stop of activeDay?.stops ?? []) {
    seq += 1;
    const position = [stop.location.lng, stop.location.lat];
    const slotKey = `${stop.location.lng.toFixed(6)},${stop.location.lat.toFixed(6)}`;
    const slot = pinSlots.get(slotKey) ?? 0;
    pinSlots.set(slotKey, slot + 1);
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
      offset: slot === 0 ? undefined : new AMap.Pixel(...pinSlotOffsetPixels(slot)),
      content: pin,
      title: `${seq}. ${stop.name}`,
      zIndex: 120 + seq,
    });
    marker.on("click", () => selectStop(stop.id));
    markers.push(marker);
    state.pinPoints.push({ point: position, offset: slot === 0 ? null : pinSlotOffsetPixels(slot) });

    addMapLabel(map, {
      priority: 3,
      className: "map-label pin-name",
      html: pinLabelHtml(stop.name),
      title: stop.name,
      stopId: stop.id,
      anchors: [{ point: position, offsets: AROUND_PIN }],
      onClick: () => selectStop(stop.id),
    });
  }

  map.add(markers);

  const key = `${plan.id}:${plan.revision}`;
  for (const cachedKey of [...state.legsCache.keys()]) {
    if (cachedKey.startsWith(`${plan.id}:`) && cachedKey !== key) state.legsCache.delete(cachedKey);
  }
  const legs = getPlanLegs(plan);
  if (legs) {
    drawLegs(map, plan, legs);
    els.mapNote.textContent = legsNote(legs);
  } else if (!state.legsLoading.has(key)) {
    const sessionId = state.sessionId;
    state.legsLoading.add(key);
    els.mapNote.textContent = "正在规划每段路线（地铁会查询进出站口，可能需要十几秒）…";
    fetchJson(`/api/sessions/${sessionId}/plans/${plan.id}/legs`)
      .then((data) => {
        if (state.sessionId !== sessionId || data.revision !== plan.revision) return;
        state.legsCache.set(key, data);
        const current = getActivePlan();
        if (current?.id === plan.id && current.revision === plan.revision && !current.routes) {
          renderAmap(current);
          if (!state.editingPlanId) renderPlans();
        }
      })
      .catch(() => {
        const current = getActivePlan();
        if (state.sessionId === sessionId && current?.id === plan.id && current.revision === plan.revision && !current.routes) {
          els.mapNote.textContent = "路线生成失败";
        }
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

/** 同一坐标的第 2、3… 次停留：按圆环错开几像素，保证每个编号都能看到 */
function pinSlotOffsetPixels(index) {
  const angle = (Math.PI * 2 * (index - 1)) / 6;
  const radius = 26;
  return [Math.round(Math.cos(angle) * radius), Math.round(Math.sin(angle) * radius)];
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
  const overlaps = computeLegOverlaps(activeDay?.legs ?? []);

  if (activeDay) {
    for (const leg of activeDay.legs) {
      const legKey = `${leg.fromStopId}>${leg.toStopId}`;
      const overlap = overlaps.get(legKey) ?? { meters: 0, ratioShift: 0, shared: false, primary: true };
      const lines = [];
      let longest = null;

      const rides = (leg.segments ?? []).filter((segment) => RIDE_MODES.includes(segment.mode));
      for (const segment of leg.segments ?? []) {
        const rawPath = parsePolyline(segment.polyline);
        if (rawPath.length < 2) continue;
        // 往返的第二遍整体侧移 24m，两条线各自画方向，不会叠在一起互相打脸
        const path = offsetPath(rawPath, overlap.meters);
        const style = SEGMENT_STYLES[segment.mode] ?? SEGMENT_STYLES.walk;
        const color = segment.mode === "subway" ? (metroColor(segment.lineName) ?? style.color) : style.color;
        const line = new AMap.Polyline({
          path,
          strokeColor: keepLineSaturation(color),
          strokeWeight: style.weight,
          strokeOpacity: 0.95,
          // 一律实线：虚线 + showDir 时箭头会被虚线的断口截断，缩放时忽长忽短、看着像断线
          strokeStyle: "solid",
          isOutline: true,
          outlineColor: "#ffffff",
          borderWeight: 2,
          lineJoin: "round",
          lineCap: "round",
          // 方向由高德沿实线画箭头，长在线条上；往返两段各偏移一条，不会叠在一起
          showDir: true,
          zIndex: segment.mode === "walk" ? 55 : 60,
          cursor: "pointer",
          extData: { legKey },
        });
        line.on("click", () => selectLeg(legKey));
        lines.push(line);
        overlays.push(line);

        // 摘要标签放在最长的非步行分段上；全程步行时就放在步行段上
        const length = segment.distanceMeters ?? path.length;
        const weight = segment.mode === "walk" ? length * 0.2 : length;
        if (!longest || weight > longest.weight) longest = { path, weight };

        const rideIndex = rides.indexOf(segment);
        // 往返共用的路只保留去程的「X号口进 / 下车」，否则同一站上会同时出现一对反向标注
        if (rideIndex >= 0 && (!overlap.shared || overlap.primary)) {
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
        const rawPath = [
          [from.location.lng, from.location.lat],
          [to.location.lng, to.location.lat],
        ];
        // 同上：往返的第二遍侧移，两条线各画各的方向
        const path = offsetPath(rawPath, overlap.meters);
        const style = SEGMENT_STYLES[MODE_TO_SEGMENT[leg.mode]] ?? SEGMENT_STYLES.walk;
        const line = new AMap.Polyline({
          path,
          strokeColor: keepLineSaturation(style.color),
          strokeWeight: 5,
          strokeOpacity: 0.45,
          strokeStyle: "solid",
          showDir: true,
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
        // 图上只标交通方式：起终点有编号和地名、线路耗时有方案面板，标签写多了反而放不下
        const text = style.label + (leg.error ? " · 未算出" : "");
        addMapLabel(map, {
          priority: 1,
          className: `map-label leg-chip${leg.inferred ? " is-inferred" : ""}${leg.error ? " is-error" : ""}`,
          html: `<i style="background:${style.color}">${style.icon}</i>${escapeHtml(text)}`,
          title: leg.inferred ? "方案未指定交通方式，按距离推荐；点击查看详情" : "点击查看这段怎么走",
          color: style.color,
          anchors: [0.42, 0.3, 0.54, 0.18, 0.66, 0.78, 0.06, 0.9].map((ratio) => ({
            // 反向路段的 ratioShift 是负数，取模后再转正，避免得到负的比例
            point: pointAlong(longest.path, (((ratio + overlap.ratioShift) % 1) + 1) % 1),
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

/**
 * 找出同一天里几乎重合的路段（典型是原路往返），
 * 给后出现的那段一个侧向偏移和不同的标签位置，避免线和标签叠在一起。
 */
function computeLegOverlaps(legs) {
  const result = new Map();
  const items = [];
  for (const leg of legs) {
    const points = parsePolyline(leg.polyline);
    if (points.length >= 2) items.push({ leg, key: `${leg.fromStopId}>${leg.toStopId}`, points });
  }

  const groups = [];
  for (const item of items) {
    let group = groups.find((candidate) => candidate.some((other) => sameRoute(other, item)));
    if (!group) {
      group = [];
      groups.push(group);
    }
    group.push(item);
  }

  for (const group of groups) {
    if (group.length < 2) continue;
    group.forEach((item, index) => {
      // shared：这段路当天被走了不止一遍（往返），同一条路上两个方向的箭头会互相打架，不画方向
      const shared = group.length > 1;
      const primary = index === 0;
      if (index === 0) {
        result.set(item.key, { meters: 0, ratioShift: 0, shared, primary });
        return;
      }
      const step = Math.ceil(index / 2);
      const meters = (index % 2 === 1 ? 1 : -1) * 24 * step;
      // 往返的两段方向相反，标签要往相反的方向挪，否则两个标签会落在同一段上叠住
      const shift = 0.32 + 0.14 * (index - 1);
      const ratioShift = isReverseRoute(group[0], item) ? -shift : shift;
      result.set(item.key, { meters, ratioShift, shared, primary });
    });
  }
  return result;
}

function sameRoute(a, b) {
  return routeDistance(a, b, false) < 45 || routeDistance(a, b, true) < 45;
}

/** A→B 与 B→A 的折线是否互为反向；用于把两个标签挪到相反的两段上 */
function isReverseRoute(a, b) {
  return routeDistance(a, b, true) < routeDistance(a, b, false);
}

/** 两条折线按比例取点的平均距离（米）；reverse 表示按相反方向比对 */
function routeDistance(a, b, reverse) {
  const family = (item) =>
    item.leg.mode === "walking" || item.leg.mode === "bicycling" ? "walk" : item.leg.mode;
  if (family(a) !== family(b)) return Number.POSITIVE_INFINITY;

  const lengthA = pathLengthMeters(a.points);
  const lengthB = pathLengthMeters(b.points);
  if (!lengthA || !lengthB) return Number.POSITIVE_INFINITY;
  if (Math.min(lengthA, lengthB) / Math.max(lengthA, lengthB) < 0.55) return Number.POSITIVE_INFINITY;

  const ratios = [0.1, 0.3, 0.5, 0.7, 0.9];
  let sum = 0;
  for (const ratio of ratios) {
    const p = pointAlong(a.points, ratio);
    const q = pointAlong(b.points, reverse ? 1 - ratio : ratio);
    if (!p || !q) return Number.POSITIVE_INFINITY;
    sum += pointDistanceMeters(p, q);
  }
  return sum / ratios.length;
}

function pointDistanceMeters(a, b) {
  const lat = ((a[1] + b[1]) / 2) * (Math.PI / 180);
  const dx = (a[0] - b[0]) * 111320 * Math.cos(lat);
  const dy = (a[1] - b[1]) * 111320;
  return Math.hypot(dx, dy);
}

function pathLengthMeters(points) {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    total += pointDistanceMeters(points[index - 1], points[index]);
  }
  return total;
}

/** 沿折线法线方向平移，端点处收敛为 0，避免偏移后和站点脱开 */
function offsetPath(points, meters) {
  if (!meters || points.length < 2) return points;
  const lat0 = ((points[0][1] + points[points.length - 1][1]) / 2) * (Math.PI / 180);
  const mx = 111320 * Math.cos(lat0);
  const my = 111320;

  return points.map((point, index) => {
    const prev = points[Math.max(0, index - 1)];
    const next = points[Math.min(points.length - 1, index + 1)];
    const dx = (next[0] - prev[0]) * mx;
    const dy = (next[1] - prev[1]) * my;
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    const t = index / (points.length - 1);
    const taper = Math.min(1, Math.sin(Math.PI * t) * 1.7);
    return [
      point[0] + (nx * meters * taper) / mx,
      point[1] + (ny * meters * taper) / my,
    ];
  });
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
    // 换乘几段就写几段，别截成「15号线→1号线…」；全是地铁时合成「15→1→9→11号线」，
    // 既写全换乘又不把标签撑长（标签太宽会被避让算法判定放不下而整个隐藏）
    const nums = lineNames.map((name) => /^(\d+)号线$/.exec(name)?.[1]);
    parts.push(nums.every(Boolean) ? `${nums.join("→")}号线` : lineNames.join("→"));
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

  const placed = state.pinPoints.map(({ point, offset }) => {
    const [x, y] = toPixel(point);
    const [dx, dy] = offset ?? [0, 0];
    return {
      x1: x + dx - PIN_RADIUS,
      y1: y + dy - PIN_RADIUS,
      x2: x + dx + PIN_RADIUS,
      y2: y + dy + PIN_RADIUS,
    };
  });

  const labels = [...state.mapLabels].sort((a, b) => a.priority - b.priority);
  for (const label of labels) {
    // 选中某段路时被淡出的站点名直接隐藏，也不参与避让，不挡着别的标签
    if (label.node.classList.contains("is-muted")) {
      label.marker.hide();
      continue;
    }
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
          chosen = { cx, cy, box, anchor: [ax, ay] };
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
      chosen = { cx: ax, cy, box: { x1: ax - w / 2, y1: cy - h / 2, x2: ax + w / 2, y2: cy + h / 2 }, anchor: [ax, ay] };
    }
    if (!chosen) {
      label.marker.hide();
      continue;
    }
    placed.push(chosen.box);
    bindLeader(label, chosen);
    label.marker.setPosition(map.containerToLngLat(new AMap.Pixel(chosen.cx, chosen.cy)));
  }
}

function overlaps(a, b) {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

/**
 * 标签被避让推离线路时，用一个小三角指回自己的锚点。
 * 往返路线两条线挨得很近，没有这个指示就分不清标签属于哪一条。
 */
function bindLeader(label, chosen) {
  const node = label.node;
  if (!node?.classList.contains("leg-chip")) return;
  const dx = chosen.anchor[0] - chosen.cx;
  const dy = chosen.anchor[1] - chosen.cy;
  if (Math.hypot(dx, dy) < 6) {
    node.removeAttribute("data-side");
    return;
  }
  node.dataset.side =
    Math.abs(dy) >= Math.abs(dx) ? (dy < 0 ? "up" : "down") : dx < 0 ? "left" : "right";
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
  // 选中一段路时只看这段：其余站点的圆点编号和名称淡出，保留这段的两个端点
  const selectedEntry = selected ? state.legOverlays?.get(selected) : null;
  const keepStops = selectedEntry
    ? new Set([selectedEntry.leg.fromStopId, selectedEntry.leg.toStopId])
    : null;
  for (const [stopId, pin] of state.markerEls ?? []) {
    pin.classList.toggle("is-muted", Boolean(keepStops) && !keepStops.has(stopId));
  }
  for (const label of state.mapLabels ?? []) {
    if (label.stopId) {
      label.node.classList.toggle("is-muted", Boolean(keepStops) && !keepStops.has(label.stopId));
    }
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
    // 与方案面板、地图上的线路颜色保持一致：地铁按线路取色，其余按交通方式取色
    const segColor =
      segment.mode === "subway" ? (metroColor(segment.lineName) ?? style.color) : style.color;
    const item = el("li");
    item.style.setProperty("--seg-color", segColor);
    item.classList.toggle("is-dashed", Boolean(style.dashed));
    item.append(el("span", "leg-step-icon", style.icon));
    const body = el("div");
    body.append(renderStepHeadline(segment, segColor));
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

/** 步骤标题：有线路名时用带线路色的胶囊标签（与方案面板一致），否则退回纯文本 */
function renderStepHeadline(segment, color) {
  const main = el("p", "leg-step-main");
  const hasLine = segment.lineName && segment.mode !== "walk" && segment.mode !== "bicycle";
  if (!hasLine) {
    main.textContent = segmentHeadline(segment);
    return main;
  }
  const badge = el("span", "route-badge leg-step-badge", shortLine(segment.lineName));
  badge.style.background = color;
  main.append(badge);
  const meta = [];
  if (segment.stopCount) meta.push(`${segment.stopCount} 站`);
  if (segment.durationSeconds) meta.push(formatDuration(segment.durationSeconds));
  if (meta.length) main.append(el("span", "leg-step-meta", meta.join(" · ")));
  return main;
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
  renderLegend(null);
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
  closePlacePicker();
  state.pendingPlaces = [];
  state.lastFix = null;
  renderPendingPlaces();
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  clearStoredSession();
  state.sessionId = null;
  state.plans = [];
  state.activePlanId = null;
  state.adoptedPlanId = null;
  state.planProposal = null;
  state.decidingProposal = false;
  state.editingProposalId = null;
  state.editingPlanId = null;
  state.draftPlan = null;
  state.skipped.clear();
  state.current = null;
  state.turn?.previewObserver.disconnect();
  state.turn = null;
  setBusy(false);
  els.log.innerHTML = welcomeHTML;
  els.input.value = "";
  state.images = [];
  renderComposerImages();
  autoGrow();
  renderPlans();
  showMapPlaceholder();
  renderLegend(null);
  renderUsage(null);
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
