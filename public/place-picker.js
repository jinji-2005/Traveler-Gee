/**
 * 地点搜索面板与当前位置。
 *
 * 单独放在一个模块里：搜索框、方案编辑里的地址替换、输入框旁的「+」都复用
 * 同一个面板，避免把第三套地点搜索逻辑再写进 app.js。
 * 所有坐标都是 GCJ-02；浏览器定位的 WGS-84 由服务端转换。
 */

const PANEL_WIDTH = 340;
const PANEL_HEIGHT = 360;
const DEBOUNCE_MS = 250;

/** 当前打开的面板；同一时间只允许一个，避免两套输入互相打架 */
let active = null;

function formatDistance(meters) {
  if (typeof meters !== "number" || !Number.isFinite(meters)) return "";
  if (meters < 1000) return `${Math.round(meters)} 米`;
  return `${(meters / 1000).toFixed(1)} 公里`;
}

function positionPanel(panel, anchor) {
  const rect = anchor?.getBoundingClientRect?.();
  if (!rect) {
    panel.style.left = "50%";
    panel.style.top = "50%";
    panel.style.transform = "translate(-50%, -70%)";
    return;
  }
  const width = Math.min(PANEL_WIDTH, window.innerWidth - 24);
  let left = Math.min(Math.max(12, rect.left), window.innerWidth - width - 12);
  let top = rect.bottom + 8;
  if (top + PANEL_HEIGHT > window.innerHeight) {
    top = Math.max(12, rect.top - PANEL_HEIGHT - 8);
  }
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;
}

function renderResult(place) {
  const option = document.createElement("button");
  option.type = "button";
  option.className = "place-picker-option";
  option.setAttribute("role", "option");

  const body = document.createElement("span");
  body.className = "place-picker-option-body";
  const name = document.createElement("strong");
  name.textContent = place.name;
  body.append(name);
  if (place.address) {
    const address = document.createElement("span");
    address.textContent = place.address;
    body.append(address);
  }

  option.append(body);
  const distance = formatDistance(place.distanceMeters);
  if (distance) {
    const tag = document.createElement("em");
    tag.textContent = distance;
    option.append(tag);
  }
  return option;
}

/**
 * 打开地点搜索面板。
 * @param {object} options
 * @param {HTMLElement} [options.anchor] 面板贴着哪个元素弹出
 * @param {string} [options.city] 城市限定，通常是上次用过的城市
 * @param {{lng:number,lat:number}} [options.location] 参考点，用于距离排序
 * @param {string} [options.title]
 * @param {(place:object)=>void} options.onPick 选中回调
 * @param {()=>void} [options.onLocate] 面板里「使用我的位置」的回调
 */
export function openPlacePicker({ anchor, city = "", location = null, title = "搜索地点", onPick, onLocate } = {}) {
  closePlacePicker();

  const panel = document.createElement("div");
  panel.className = "place-picker";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", title);

  const head = document.createElement("div");
  head.className = "place-picker-head";
  const heading = document.createElement("strong");
  heading.textContent = title;
  const close = document.createElement("button");
  close.type = "button";
  close.className = "place-picker-close";
  close.setAttribute("aria-label", "关闭地点搜索");
  close.textContent = "×";
  head.append(heading, close);

  const row = document.createElement("div");
  row.className = "place-picker-row";
  const input = document.createElement("input");
  input.type = "text";
  input.className = "place-picker-input";
  input.placeholder = "输入地点名，如「外滩」";
  input.maxLength = 50;
  input.setAttribute("aria-label", "地点关键词");
  const submit = document.createElement("button");
  submit.type = "button";
  submit.className = "mini-btn";
  submit.textContent = "搜索";
  row.append(input, submit);

  const hint = document.createElement("p");
  hint.className = "place-picker-hint";
  hint.textContent = "从候选里选一个，名称、地址和 GCJ-02 坐标会一起带上。";

  const results = document.createElement("div");
  results.className = "place-picker-results";
  results.setAttribute("role", "listbox");

  const foot = document.createElement("div");
  foot.className = "place-picker-foot";
  if (onLocate) {
    const locate = document.createElement("button");
    locate.type = "button";
    locate.className = "mini-btn";
    locate.textContent = "使用我的位置";
    locate.addEventListener("click", () => {
      closePlacePicker();
      onLocate();
    });
    foot.append(locate);
  }

  panel.append(head, row, hint, results);
  if (foot.childElementCount > 0) panel.append(foot);
  document.body.append(panel);
  positionPanel(panel, anchor);

  let timer = null;
  let controller = null;
  let candidates = [];
  let activeIndex = -1;

  const setActive = (index) => {
    const nodes = [...results.querySelectorAll(".place-picker-option")];
    if (nodes.length === 0) return;
    activeIndex = (index + nodes.length) % nodes.length;
    nodes.forEach((node, i) => node.classList.toggle("is-active", i === activeIndex));
    nodes[activeIndex]?.scrollIntoView({ block: "nearest" });
  };

  const choose = (place) => {
    closePlacePicker();
    onPick?.(place);
  };

  const show = (items) => {
    results.innerHTML = "";
    candidates = items;
    activeIndex = -1;
    if (items.length === 0) {
      const empty = document.createElement("p");
      empty.className = "place-picker-empty";
      empty.textContent = "没有找到，换个关键词或补上城市试试。";
      results.append(empty);
      return;
    }
    items.forEach((place, index) => {
      const node = renderResult(place);
      node.addEventListener("click", () => choose(place));
      node.addEventListener("mousemove", () => setActive(index));
      results.append(node);
    });
  };

  const search = async () => {
    const query = input.value.trim();
    if (!query) {
      show([]);
      return;
    }
    const params = new URLSearchParams({ q: query, limit: "8" });
    if (city) params.set("city", city);
    if (location) params.set("location", `${location.lng},${location.lat}`);
    controller?.abort?.();
    controller = new AbortController();
    hint.textContent = "搜索中…";
    try {
      const response = await fetch(`/api/places/suggest?${params}`, { signal: controller.signal });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `搜索失败（${response.status}）`);
      hint.textContent = `找到 ${data.items.length} 个候选，点击选中。`;
      show(data.items);
    } catch (error) {
      if (error?.name === "AbortError") return;
      hint.textContent = "搜索失败，请稍后重试。";
      results.innerHTML = "";
      const message = document.createElement("p");
      message.className = "place-picker-empty";
      message.textContent = error?.message || "搜索失败";
      results.append(message);
    }
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(search, DEBOUNCE_MS);
  };

  input.addEventListener("input", schedule);
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive(activeIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive(activeIndex - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const picked = candidates[activeIndex] ?? candidates[0];
      if (picked) choose(picked);
      else void search();
    } else if (event.key === "Escape") {
      event.preventDefault();
      closePlacePicker();
    }
  });
  submit.addEventListener("click", () => void search());
  close.addEventListener("click", () => closePlacePicker());

  const onPointerDown = (event) => {
    if (!panel.contains(event.target)) closePlacePicker();
  };
  document.addEventListener("pointerdown", onPointerDown, true);

  active = { panel, dispose: () => document.removeEventListener("pointerdown", onPointerDown, true) };
  input.focus();
}

/** 关闭当前面板（没有打开时什么也不做） */
export function closePlacePicker() {
  if (!active) return;
  active.dispose();
  active.panel.remove();
  active = null;
}

function geolocationMessage(error) {
  switch (error?.code) {
    case 1:
      return "定位权限被拒绝，可在浏览器设置里允许定位，或手动搜索地点";
    case 2:
      return "暂时无法获取当前位置，请手动搜索地点";
    case 3:
      return "定位超时，请重试或手动搜索地点";
    default:
      return "定位失败，请手动搜索地点";
  }
}

/**
 * 浏览器定位 + 服务端逆地理。
 * 传 coord=wgs84 让服务端转换成 GCJ-02；返回的 location 已经是 GCJ-02。
 */
export function requestCurrentPlace({ timeoutMs = 8000 } = {}) {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("当前浏览器不支持定位，请手动搜索地点"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          const { longitude, latitude } = position.coords;
          const params = new URLSearchParams({
            lng: String(longitude),
            lat: String(latitude),
            coord: "wgs84",
          });
          const response = await fetch(`/api/places/current?${params}`);
          const data = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(data.error || `定位解析失败（${response.status}）`);
          resolve({
            name: "我的位置",
            address: data.address?.formattedAddress ?? "",
            location: data.location,
            adcode: data.address?.adcode,
            poiId: undefined,
          });
        } catch (error) {
          reject(error instanceof Error ? error : new Error("定位解析失败"));
        }
      },
      (error) => reject(new Error(geolocationMessage(error))),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60_000 },
    );
  });
}