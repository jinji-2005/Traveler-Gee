const DAY_COLORS = ["#b8482f", "#2f6f68", "#a9762a", "#6b5b95", "#5b6b7a", "#8a5a44", "#4a6fa5"];
const STOP_KINDS = ["start", "sight", "food", "hotel", "transport", "other"];

const els = {
  log: document.getElementById("chat-log"),
  welcome: document.getElementById("welcome"),
  composer: document.getElementById("composer"),
  input: document.getElementById("input"),
  send: document.getElementById("send"),
  stop: document.getElementById("stop-turn"),
  suggestions: document.getElementById("suggestions"),
  conn: document.getElementById("conn"),
  connText: document.getElementById("conn-text"),
  newSession: document.getElementById("new-session"),
  mapStage: document.getElementById("map-stage"),
  mapNote: document.getElementById("map-note"),
  mapLegend: document.getElementById("map-legend"),
  tabs: document.getElementById("tabs"),
  planBody: document.getElementById("plan-body"),
  proposal: document.getElementById("plan-proposal"),
  planCount: document.getElementById("plan-count"),
  toast: document.getElementById("toast"),
};

const state = {
  sessionId: null,
  config: null,
  plans: [],
  activePlanId: null,
  adoptedPlanId: null,
  skipped: new Set(),
  busy: false,
  turnId: null,
  stopping: false,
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
  planProposal: null,
  editingProposalId: null,
  decidingProposal: false,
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
      state.planProposal = event.planProposal ?? null;
      setBusy(event.busy, event.turnId);
      renderPlans();
      renderMap();
      setConn("online");
      if (state.markReady) {
        state.markReady();
        state.markReady = null;
      }
      break;
    case "status":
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
    case "plan_proposal":
      state.planProposal = event.proposal;
      if (state.editingProposalId && state.editingProposalId !== event.proposal?.id && !state.decidingProposal) {
        cancelEdit();
      } else {
        renderProposal();
      }
      break;
    case "plan_selected":
      state.activePlanId = event.planId;
      renderPlans();
      renderMap();
      break;
    case "interrupted":
      finishAssistant();
      appendNotice("已停止生成。");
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

function setBusy(busy, turnId = state.turnId) {
  if (!busy || turnId !== state.turnId) state.stopping = false;
  state.busy = busy;
  state.turnId = busy ? turnId : null;
  els.send.hidden = busy;
  els.send.disabled = busy || !state.sessionId;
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

function scrollToBottom() {
  requestAnimationFrame(() => {
    els.log.scrollTop = els.log.scrollHeight;
  });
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
}

async function send(rawText) {
  const text = String(rawText ?? "").trim();
  if (!text || !state.sessionId || state.busy) return;

  const sessionId = state.sessionId;
  // 等 SSE 建连（最多 1.5s），否则极快的第一条消息可能错过流式事件
  await Promise.race([state.ready, new Promise((resolve) => setTimeout(resolve, 1500))]);
  if (state.sessionId !== sessionId || state.busy) return;

  appendUser(text);
  els.input.value = "";
  autoGrow();
  setBusy(true);

  try {
    const response = await fetch(`/api/sessions/${sessionId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.error || `发送失败（${response.status}）`);
    }
    const { turnId } = await response.json();
    if (state.sessionId === sessionId && state.busy && !state.turnId) setBusy(true, turnId);
  } catch (error) {
    if (state.sessionId !== sessionId) return;
    setBusy(false);
    appendNotice(error.message);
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

/* ---------------- 方案渲染 ---------------- */

function upsertPlan(plan) {
  const index = state.plans.findIndex((item) => item.id === plan.id);
  if (index >= 0) state.plans[index] = plan;
  else state.plans.push(plan);
  state.plans.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  state.activePlanId = plan.id;
}

function getActivePlan() {
  return state.plans.find((plan) => plan.id === state.activePlanId) ?? state.plans[0] ?? null;
}

function selectPlan(planId, notifyServer) {
  state.activePlanId = planId;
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
    tab.setAttribute("role", "tab");
    const active = item.id === state.activePlanId;
    tab.setAttribute("aria-selected", String(active));
    tab.classList.toggle("is-active", active);
    if (item.id === state.adoptedPlanId) tab.append(el("span", "tab-badge", "已采纳"));
    els.tabs.append(tab);
  }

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
  const root = el("div", `plan${state.adoptedPlanId === plan.id ? " is-adopted" : ""}`);

  root.append(renderPlanHead(plan, view, editing));
  view.days.forEach((day, dayIndex) => {
    root.append(renderDay(plan, view, day, dayIndex, editing));
  });
  root.append(renderPlanFoot(plan, view, editing));
  els.planBody.append(root);
}

function renderPlanHead(plan, view, editing) {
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

function renderDay(plan, view, day, dayIndex, editing) {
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
    list.append(
      editing
        ? renderStopEditor(view, day, stop, stopIndex)
        : renderStopReadonly(stop, stopIndex),
    );
  });
  section.append(list);
  return section;
}

function renderStopReadonly(stop, index) {
  const item = el("li", "stop");
  item.dataset.stopId = stop.id;
  if (state.skipped.has(stop.id)) item.classList.add("is-skipped");
  if (state.selectedStopId === stop.id) item.classList.add("is-selected");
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
  item.append(body);

  item.append(renderIncludeCheck(stop));
  return item;
}

function renderStopEditor(view, day, stop, index) {
  const item = el("li", "stop-row");
  item.dataset.stopId = stop.id;
  if (state.skipped.has(stop.id)) item.classList.add("is-skipped");
  if (state.selectedStopId === stop.id) item.classList.add("is-selected");

  const main = el("div", "stop-row-main");
  main.append(el("span", "stop-seq", String(index + 1)));

  const time = document.createElement("input");
  time.type = "time";
  time.className = "edit-time";
  time.value = stop.time;
  time.setAttribute("aria-label", "到达时间");
  time.addEventListener("change", () => {
    if (time.value) stop.time = time.value;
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
  const note = document.createElement("input");
  note.type = "text";
  note.className = "edit-note";
  note.maxLength = 160;
  note.placeholder = "备注：门票、预约、到达方式…";
  note.value = stop.note ?? "";
  note.addEventListener("input", () => {
    stop.note = note.value.trim() || undefined;
  });
  sub.append(note, renderIncludeCheck(stop));

  item.append(main, sub);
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

function renderPlanFoot(plan, view, editing) {
  const totalStops = view.days.reduce((sum, day) => sum + day.stops.length, 0);
  const foot = el("div", "plan-foot");
  foot.append(
    el(
      "span",
      null,
      editing
        ? `正在编辑 · 共 ${totalStops} 个地点`
        : `已纳入 ${countIncluded(view)} / ${totalStops} 个地点`,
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
        locked: stop.locked,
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
  parts.push("请重新梳理时间与交通衔接，避免折返；需要时重新查路线和天气，请用原 planId 提交调整建议，等我在行程栏确认。");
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
    return;
  }
  if (state.mapMode === "amap") {
    renderAmap(plan);
  } else {
    renderSvgMap(plan);
  }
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

function renderLegend(plan) {
  els.mapLegend.innerHTML = "";
  if (!plan || plan.days.length === 0) return;

  if (plan.days.length > 1) {
    plan.days.forEach((day, index) => {
      els.mapLegend.append(legendItem(DAY_COLORS[index % DAY_COLORS.length], day.label));
    });
    return;
  }

  els.mapLegend.append(
    legendItem("#2f6f68", "步行"),
    legendItem("#2f5f8a", "驾车 / 打车"),
  );
}

function legendItem(color, text) {
  const item = el("span");
  const dot = el("i");
  dot.style.background = color;
  item.append(dot, document.createTextNode(text));
  return item;
}

function dayColor(dayIndex) {
  return DAY_COLORS[dayIndex % DAY_COLORS.length];
}

/** 地图上的名称只保留前 6 个字，完整名称放在 hover title 里 */
function shortLabel(name) {
  const text = String(name ?? "");
  return text.length > 6 ? `${text.slice(0, 6)}…` : text;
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
      zooms: [10, 18],
      mapStyle: "amap://styles/normal",
      // 关键：只留背景和道路，去掉 point（POI）与 building（楼宇名），避免无关商家干扰
      features: ["bg", "road"],
      dragEnable: true,
      zoomEnable: true,
      scrollWheel: true,
      doubleClickZoom: true,
      showLabel: true,
    });
    state.amapMap.addControl(new AMap.Scale());
    // 某些版本里创建参数不生效，再显式设一次：去掉 point / building 就只剩道路
    state.amapMap.setFeatures?.(["bg", "road"]);
    if (!state.mapResizeBound) {
      state.mapResizeBound = true;
      window.addEventListener("resize", () => state.amapMap?.resize());
    }
  }

  const map = state.amapMap;
  map.clearMap();
  state.markerEls = new Map();

  const markers = [];
  let seq = 0;

  plan.days.forEach((day, dayIndex) => {
    for (const stop of day.stops) {
      seq += 1;
      const wrap = document.createElement("div");
      wrap.className = "map-pin-wrap";
      const pin = document.createElement("div");
      pin.className = `pin${state.skipped.has(stop.id) ? " is-skipped" : ""}${
        state.selectedStopId === stop.id ? " is-active" : ""
      }`;
      pin.style.background = dayColor(dayIndex);
      pin.textContent = String(seq);
      wrap.append(pin, el("span", "pin-name", shortLabel(stop.name)));
      wrap.title = stop.name;
      state.markerEls.set(stop.id, pin);

      const marker = new AMap.Marker({
        position: [stop.location.lng, stop.location.lat],
        anchor: "center",
        content: wrap,
        title: `${seq}. ${stop.name}`,
        zIndex: 100 + seq,
      });
      marker.on("click", () => selectStop(stop.id));
      markers.push(marker);
    }
  });

  map.add(markers);

  const key = `${plan.id}:${plan.revision}`;
  for (const cachedKey of [...state.legsCache.keys()]) {
    if (cachedKey.startsWith(`${plan.id}:`) && cachedKey !== key) state.legsCache.delete(cachedKey);
  }
  const cached = state.legsCache.get(key);
  if (cached) {
    drawLegs(map, cached);
    els.mapNote.textContent = "";
  } else if (!state.legsLoading.has(key)) {
    state.legsLoading.add(key);
    els.mapNote.textContent = "正在生成路线…";
    fetchJson(`/api/sessions/${state.sessionId}/plans/${plan.id}/legs`)
      .then((data) => {
        state.legsCache.set(key, data);
        const current = getActivePlan();
        if (current && current.id === plan.id && current.revision === plan.revision) {
          renderAmap(current);
        }
      })
      .catch(() => {
        els.mapNote.textContent = "路线生成失败";
      })
      .finally(() => state.legsLoading.delete(key));
  }

  if (markers.length && state.fittedKey !== key) {
    map.setFitView(markers, false, [70, 70, 70, 70], 16);
    state.fittedKey = key;
  }
  renderLegend(plan);
}

/** 把腿数据画成折线，并在每段中点标「步行 1.3 公里 · 18 分钟」 */
function drawLegs(map, data) {
  const AMap = window.AMap;
  const overlays = [];

  for (const day of data.days) {
    day.legs.forEach((leg) => {
      const path = parsePolyline(leg.polyline);
      if (path.length < 2) return;

      const walking = leg.mode === "walking";
      overlays.push(
        new AMap.Polyline({
          path,
          strokeColor: walking ? "#2f6f68" : "#2f5f8a",
          strokeWeight: 6,
          strokeOpacity: 0.9,
          strokeStyle: walking ? "dashed" : "solid",
          lineJoin: "round",
          lineCap: "round",
          showDir: true,
          zIndex: 60,
        }),
      );

      const mid = path[Math.floor(path.length * 0.4)];
      const parts = [walking ? "步行" : "驾车"];
      if (leg.distanceMeters >= 600) parts.push(formatDistance(leg.distanceMeters));
      if (leg.durationSeconds > 0) parts.push(formatDuration(leg.durationSeconds));
      overlays.push(
        new AMap.Text({
          text: parts.join(" "),
          position: mid,
          anchor: "center",
          offset: new AMap.Pixel(0, -14),
          zIndex: 80,
          style: {
            "background-color": "rgba(255, 253, 248, 0.96)",
            border: "1px solid #ddd2bf",
            "border-radius": "999px",
            padding: "3px 9px",
            "font-size": "11px",
            color: "#4a443c",
            "box-shadow": "0 2px 8px rgba(60, 44, 28, 0.16)",
            "white-space": "nowrap",
          },
        }),
      );
    });
  }

  if (overlays.length) map.add(overlays);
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
  plan.days.forEach((day, dayIndex) => {
    for (const stop of day.stops) stops.push({ ...stop, dayIndex });
  });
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

  const lines = plan.days
    .map((day, dayIndex) => {
      const points = day.stops.map((stop) => project(stop.location).map((n) => n.toFixed(1)).join(","));
      if (points.length < 2) return "";
      return `<polyline points="${points.join(" ")}" fill="none" stroke="${
        DAY_COLORS[dayIndex % DAY_COLORS.length]
      }" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.7"/>`;
    })
    .join("");

  let seq = 0;
  const dots = plan.days
    .map((day, dayIndex) =>
      day.stops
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
        .join(""),
    )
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
  els.input.style.height = "auto";
  const next = Math.min(els.input.scrollHeight, 160);
  els.input.style.height = `${next}px`;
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