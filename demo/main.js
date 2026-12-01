import { version as packageVersion } from "../package.json";
import {
  TILE_SIZE,
  bboxScreenRects,
  fitZoomForExtent,
  isExtentVisible,
  lonLatToScreen,
  lonLatToWorld,
  lonSpanDegrees,
  markerNumberVisibility,
  screenToLonLat,
  worldCopyXs,
  worldToLonLat,
} from "./map-geometry.ts";
import { wktText } from "./detail-text.ts";
import { AREA_BY_MODE, PRESETS, buildLookupOptions } from "./presets.js";

const DEFAULT_MAP_WIDTH = 720;
const DEFAULT_MAP_HEIGHT = 460;
// マーカーの実体が左端 x からはみ出す分: 円の半径 7 + ラベル位置 +10 + 番号テキストの見込み幅。
// これを bleed として渡すことで、コピー境界でマーカーが早すぎる消え方をしない。
const MARKER_BLEED_PX = 48;

// The area name of each mode lives in `AREA_BY_MODE` (`demo/presets.js`) and is not repeated here.
const COUNTRIES = {
  auto: { label: "Auto", bounds: null },
  japan: { label: "Japan", bounds: { west: 122, south: 20, east: 154, north: 46 }, center: [137.5, 36.5], zoom: 5 },
  united_states: { label: "United States", bounds: { west: -125, south: 24, east: -66, north: 49 }, center: [-96, 38], zoom: 4 },
  korea: { label: "Korea", bounds: { west: 124, south: 33, east: 132, north: 39.5 }, center: [128, 36.2], zoom: 6 },
  china: { label: "China", bounds: { west: 73, south: 18, east: 135, north: 54 }, center: [104, 35], zoom: 4 },
};

const DEFAULT_STATE = Object.freeze({
  center: [...COUNTRIES.japan.center],
  zoom: COUNTRIES.japan.zoom,
  markers: [],
  rows: [],
  selectedId: null,
  runtimeReady: false,
  queryState: "idle",
  status: "準備中...",
  error: null,
  areaFilterEnabled: true,
  areaMode: "japan",
  includeDeprecated: false,
  onshoreOnly: false,
  includeCustomProjections: true,
  excludedCount: 0,
  outsideJapanCount: 0,
  activePreset: null,
});

const state = {
  ...DEFAULT_STATE,
  center: [...DEFAULT_STATE.center],
  markers: [...DEFAULT_STATE.markers],
  rows: [...DEFAULT_STATE.rows],
};

let dom = globalThis.document;
let injectedRuntime = null;
let atlasModulePromise;
let dragState = null;
let settled = Promise.resolve();
let resizeHandler = null;

function resetState() {
  Object.assign(state, DEFAULT_STATE, {
    center: [...DEFAULT_STATE.center],
    markers: [],
    rows: [],
  });
}

/** Queue async work so tests can await everything a click started. */
function enqueue(task) {
  const next = settled.then(task);
  settled = next.then(() => undefined, () => undefined);
  return next;
}

function loadAtlasRuntime() {
  if (injectedRuntime) return Promise.resolve(injectedRuntime);
  if (!atlasModulePromise) {
    atlasModulePromise = import("@c4h/atlas");
  }
  return atlasModulePromise;
}

function projWasmAssetBaseUrl() {
  const modulePathSegments = new URL(import.meta.url).pathname.split("/");
  if (modulePathSegments.includes("assets")) {
    return new URL("./", import.meta.url);
  }

  const baseURI = dom?.baseURI && dom.baseURI !== "about:blank" ? dom.baseURI : "http://localhost/";
  const pageRoot = new URL("../", baseURI);
  return new URL("assets/", pageRoot);
}

function atlasVersion() {
  return typeof __ATLAS_VERSION__ === "string" && __ATLAS_VERSION__.length > 0
    ? __ATLAS_VERSION__
    : packageVersion;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

/** The map board's current size in CSS pixels. The canvas bitmap follows this size. */
function mapSize() {
  const canvas = dom.getElementById("map-canvas");
  const rect = canvas?.getBoundingClientRect?.();
  return {
    width: rect && rect.width > 0 ? Math.round(rect.width) : DEFAULT_MAP_WIDTH,
    height: rect && rect.height > 0 ? Math.round(rect.height) : DEFAULT_MAP_HEIGHT,
  };
}

function centerWorld() {
  return lonLatToWorld(state.center, state.zoom);
}

function view() {
  const size = mapSize();
  return { center: state.center, zoom: state.zoom, width: size.width, height: size.height };
}

/** The center of an extent; the longitude midpoint goes east from `west` so crossing extents work. */
function extentCenter(extent) {
  const span = lonSpanDegrees(extent.west, extent.east);
  let lon = extent.west + span / 2;
  if (lon > 180) lon -= 360;
  return [lon, (extent.south + extent.north) / 2];
}

function createExtent(points) {
  const lons = points.map(([lon]) => lon);
  const lats = points.map(([, lat]) => lat);
  return {
    west: Math.min(...lons),
    south: Math.min(...lats),
    east: Math.max(...lons),
    north: Math.max(...lats),
  };
}

function pointInBounds(point, bounds) {
  return point[0] >= bounds.west && point[0] <= bounds.east && point[1] >= bounds.south && point[1] <= bounds.north;
}

/** The area the `auto` mode derives from the first marker, if any. */
function deriveAutoArea() {
  if (state.areaMode !== "auto") return undefined;
  const firstMarker = state.markers[0];
  if (!firstMarker) return undefined;
  const match = Object.entries(COUNTRIES)
    .filter(([key]) => key !== "auto")
    .find(([, country]) => pointInBounds(firstMarker, country.bounds));
  return match ? AREA_BY_MODE[match[0]] : undefined;
}

function currentLookupInput() {
  return {
    extent: createExtent(state.markers),
    areaFilterEnabled: state.areaFilterEnabled,
    areaMode: state.areaMode,
    includeCustomProjections: state.includeCustomProjections,
    onshoreOnly: state.onshoreOnly,
    includeDeprecated: state.includeDeprecated,
  };
}

function renderTiles() {
  const layer = dom.getElementById("tile-layer");
  const size = mapSize();
  const center = centerWorld();
  const topLeft = { x: center.x - size.width / 2, y: center.y - size.height / 2 };
  const minTileX = Math.floor(topLeft.x / TILE_SIZE);
  const maxTileX = Math.floor((topLeft.x + size.width) / TILE_SIZE);
  const minTileY = Math.floor(topLeft.y / TILE_SIZE);
  const maxTileY = Math.floor((topLeft.y + size.height) / TILE_SIZE);
  const maxTile = 2 ** state.zoom;
  const tiles = [];

  for (let tileX = minTileX; tileX <= maxTileX; tileX += 1) {
    for (let tileY = minTileY; tileY <= maxTileY; tileY += 1) {
      if (tileY < 0 || tileY >= maxTile) continue;
      const wrappedX = ((tileX % maxTile) + maxTile) % maxTile;
      const left = tileX * TILE_SIZE - topLeft.x;
      const top = tileY * TILE_SIZE - topLeft.y;
      tiles.push(`<img src="https://tile.openstreetmap.org/${state.zoom}/${wrappedX}/${tileY}.png" alt="" style="left:${left}px;top:${top}px;">`);
    }
  }

  layer.innerHTML = tiles.join("");
}

function drawRect(ctx, bbox, style) {
  ctx.save();
  ctx.fillStyle = style.fill;
  ctx.strokeStyle = style.stroke;
  ctx.lineWidth = style.lineWidth ?? 2;
  if (style.dash) ctx.setLineDash(style.dash);
  for (const rect of bboxScreenRects(bbox, view())) {
    ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
    ctx.strokeRect(rect.x, rect.y, rect.width, rect.height);
  }
  ctx.restore();
}

function renderMap() {
  const canvas = dom.getElementById("map-canvas");
  const size = mapSize();
  dom.getElementById("map-label").textContent = `地図（ズーム ${state.zoom}）`;
  if (canvas) {
    if (canvas.width !== size.width) canvas.width = size.width;
    if (canvas.height !== size.height) canvas.height = size.height;
  }
  renderTiles();

  // jsdom has no 2D canvas; the rest of the page must still work without a context.
  const ctx = canvas?.getContext?.("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, size.width, size.height);

  if (state.markers.length) {
    drawRect(ctx, createExtent(state.markers), {
      fill: "rgba(192, 57, 43, 0.08)",
      stroke: "#c0392b",
      dash: [6, 6],
    });
  }

  const selected = state.rows.find((row) => row.id === state.selectedId);
  if (selected) {
    drawRect(ctx, selected.bbox, {
      fill: "rgba(58, 123, 213, 0.16)",
      stroke: "#3a7bd5",
    });
  }

  const markerScreens = state.markers.map((point) => lonLatToScreen(point, view()));
  const numberVisible = markerNumberVisibility(markerScreens);
  markerScreens.forEach(([x, y], index) => {
    for (const copyX of worldCopyXs(x, 0, view(), MARKER_BLEED_PX)) {
      ctx.fillStyle = "#e74c3c";
      ctx.strokeStyle = "#fff";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(copyX, y, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      if (numberVisible[index]) {
        ctx.fillStyle = "#1a2744";
        ctx.font = "bold 13px Helvetica Neue";
        ctx.fillText(String(index + 1), copyX + 10, y - 10);
      }
    }
  });
}

function resultCaption() {
  if (state.queryState === "idle") return "まだ検索していません。";
  if (state.queryState === "loading") return "検索中...";
  if (state.queryState === "error") return "検索に失敗しました。";
  if (!state.rows.length) return "";
  return `候補 ${state.rows.length} 件`;
}

/** Custom projection rows sit at the top of the table so their zone rows stay in the first lines. */
function customRowsFirst(rows) {
  const isCustom = (row) => row.definitionType === "custom" || row.definitionType === "user";
  return [...rows].sort((left, right) => Number(isCustom(right)) - Number(isCustom(left)));
}

function renderTable() {
  const body = dom.getElementById("candidate-body");
  if (state.queryState === "idle") {
    body.innerHTML = '<tr><td colspan="3" class="empty">地図をクリックすると検索します。</td></tr>';
  } else if (state.queryState === "loading") {
    body.innerHTML = '<tr><td colspan="3" class="empty">候補を読み込み中...</td></tr>';
  } else if (state.queryState === "error") {
    body.innerHTML = `<tr><td colspan="3" class="error">${escapeHtml(state.error)}</td></tr>`;
  } else if (!state.rows.length) {
    body.innerHTML = '<tr><td colspan="3" class="empty">条件に合う候補はありません。</td></tr>';
  } else {
    body.innerHTML = customRowsFirst(state.rows).map((row) => `
      <tr data-id="${escapeHtml(row.id)}" class="${row.id === state.selectedId ? "selected" : ""}">
        <td>${escapeHtml(row.id)}</td>
        <td class="atlas-name-cell" title="${escapeHtml(row.name)}">${escapeHtml(row.name)}</td>
        <td class="atlas-area-cell" title="${escapeHtml(row.areaName)}">${escapeHtml(row.areaName)}</td>
      </tr>
    `).join("");
  }

  for (const row of body.querySelectorAll("tr[data-id]")) {
    row.onclick = () => {
      state.selectedId = row.dataset.id;
      autoFitToSelection();
      render();
    };
  }
  // Keep the selected row in view when a preset selects a row further down the table.
  // Scroll only the table box (scrollIntoView would also move the page in the one-column layout).
  revealSelectedRow(body);

  dom.getElementById("result-count").textContent = resultCaption();

  const summary = dom.getElementById("result-summary");
  if (summary) {
    summary.textContent =
      state.queryState === "ready" && state.outsideJapanCount > 0
        ? `地域名に Japan を含まない候補: ${state.outsideJapanCount} 件`
        : "";
  }

  const excluded = dom.getElementById("excluded-summary");
  if (excluded) {
    excluded.textContent =
      state.queryState === "ready" && state.excludedCount > 0
        ? `除外: ${state.excludedCount} 件`
        : "";
    excluded.title = "地球外の CRS・PROJ 文字列にできない行";
  }
}

/** The bbox line of the candidate detail: degrees with two decimals, no exponent. */
/** Scroll the table box so the selected row (below the sticky heading) is visible. */
function revealSelectedRow(body) {
  const row = body.querySelector("tr.selected");
  const box = row?.closest?.(".atlas-table-scroll");
  if (!row || !box) return;
  const head = box.querySelector("thead")?.offsetHeight ?? 0;
  const top = row.offsetTop - head;
  const bottom = row.offsetTop + row.offsetHeight;
  if (top < box.scrollTop) box.scrollTop = top;
  else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
}

function formatBbox(bbox) {
  const part = (label, value) => `${label} ${value.toFixed(2)}°`;
  return [
    part("西", bbox.west),
    part("南", bbox.south),
    part("東", bbox.east),
    part("北", bbox.north),
  ].join(" / ");
}

function renderDetail() {
  const target = dom.getElementById("detail-body");
  const row = state.rows.find((item) => item.id === state.selectedId);

  if (state.queryState === "error") {
    target.innerHTML = `<p class="error">${escapeHtml(state.error)}</p>`;
    return;
  }

  if (!row) {
    target.innerHTML = '<p class="empty">候補の行を選んでください。</p>';
    return;
  }

  target.innerHTML = `
    <dl>
      <dt>ID</dt><dd><code>${escapeHtml(row.id)}</code></dd>
      <dt>名称</dt><dd><span class="atlas-clamp" title="${escapeHtml(row.name)}">${escapeHtml(row.name)}</span></dd>
      <dt>地域</dt><dd><span class="atlas-clamp" title="${escapeHtml(row.areaName)}">${escapeHtml(row.areaName)}</span></dd>
      <dt>範囲（BBox）</dt><dd>${escapeHtml(formatBbox(row.bbox))}</dd>
    </dl>
    <p class="atlas-detail-meta">
      <span>非推奨 <b>${row.deprecated ? "あり" : "なし"}</b></span>
      <span>種類 <code>${escapeHtml(row.definitionType)}</code></span>
      <span>概算 <b>${row.isApproximate ? "あり" : "なし"}</b></span>
      <span class="atlas-detail-source" title="${escapeHtml((row.source ?? []).join(" / ") || "proj.db")}">出典 <code>${escapeHtml((row.source ?? []).join(" / ") || "proj.db")}</code></span>
    </p>
    <strong>PROJ</strong>
    <pre class="atlas-pre-proj">${escapeHtml(row.pipeline ?? row.proj4)}</pre>
    <strong>WKT</strong>
    <pre class="atlas-pre-wkt">${escapeHtml(wktText(row))}</pre>
  `;
}

function renderStatus() {
  dom.getElementById("status").textContent = state.error ?? state.status;
}

function renderInteractivity() {
  const disabled = !state.runtimeReady;
  dom.getElementById("map-board").classList.toggle("is-disabled", disabled);
  for (const element of dom.querySelectorAll("#area-enabled, #deprecated-enabled, #onshore-only, #custom-enabled, #area-mode, #clear-button, #fit-japan-button")) {
    element.disabled = disabled;
  }
  const fitCrs = dom.getElementById("fit-crs-button");
  if (fitCrs) fitCrs.disabled = disabled || !state.selectedId;
  for (const button of dom.querySelectorAll("#preset-bar button")) {
    button.disabled = disabled;
  }
}

function render() {
  renderInteractivity();
  renderMap();
  renderTable();
  renderDetail();
  renderStatus();
}

async function runLookup() {
  state.selectedId = null;
  state.error = null;

  state.excludedCount = 0;
  state.outsideJapanCount = 0;

  if (!state.markers.length) {
    state.rows = [];
    state.queryState = "idle";
    state.status = "点を追加してください。";
    render();
    return;
  }

  const autoArea = deriveAutoArea();
  const options = buildLookupOptions(currentLookupInput(), { autoArea });
  state.queryState = "loading";
  state.status = "検索中...";
  render();

  try {
    const { listProjectedCrsFromProjWasm } = await loadAtlasRuntime();
    const excluded = [];
    state.rows = await listProjectedCrsFromProjWasm({
      ...options,
      projWasmAssetBaseUrl: projWasmAssetBaseUrl(),
      onExcluded: (entries) => excluded.push(...entries),
    });
    state.excludedCount = excluded.length;
    state.outsideJapanCount = state.rows.filter((row) => !String(row.areaName).includes("Japan")).length;
    state.queryState = "ready";
    state.status =
      state.areaMode === "auto" && autoArea ? `検索しました（地域: ${autoArea}）` : "検索しました。";
  } catch (error) {
    state.rows = [];
    state.queryState = "error";
    state.error = error instanceof Error ? error.message : String(error);
  }

  render();
}

function eventToCanvasPoint(event) {
  const canvas = dom.getElementById("map-canvas");
  const rect = canvas.getBoundingClientRect();
  const size = mapSize();
  return {
    x: ((event.clientX - rect.left) / rect.width) * size.width,
    y: ((event.clientY - rect.top) / rect.height) * size.height,
  };
}

function bindMap() {
  const canvas = dom.getElementById("map-canvas");
  canvas.onpointerdown = (event) => {
    if (!state.runtimeReady) return;
    canvas.setPointerCapture?.(event.pointerId);
    canvas.classList.add("dragging");
    dragState = {
      pointerId: event.pointerId,
      startClient: [event.clientX, event.clientY],
      lastClient: [event.clientX, event.clientY],
      moved: false,
    };
  };

  canvas.onpointermove = (event) => {
    if (!state.runtimeReady) return;
    if (!dragState || dragState.pointerId !== event.pointerId) return;
    const [lastX, lastY] = dragState.lastClient;
    const dx = event.clientX - lastX;
    const dy = event.clientY - lastY;
    const [startX, startY] = dragState.startClient;
    if (Math.hypot(event.clientX - startX, event.clientY - startY) > 5) {
      dragState.moved = true;
    }
    const center = centerWorld();
    state.center = worldToLonLat({ x: center.x - dx, y: center.y - dy }, state.zoom);
    dragState.lastClient = [event.clientX, event.clientY];
    renderMap();
  };

  canvas.onpointerup = (event) => {
    if (!state.runtimeReady) return;
    if (!dragState || dragState.pointerId !== event.pointerId) return;
    canvas.releasePointerCapture?.(event.pointerId);
    canvas.classList.remove("dragging");
    const wasClick = !dragState.moved;
    dragState = null;
    if (wasClick) {
      state.markers.push(screenToLonLat(eventToCanvasPoint(event), view()));
      leavePreset();
      enqueue(runLookup);
    }
  };

  canvas.onwheel = (event) => {
    if (!state.runtimeReady) return;
    event.preventDefault();
    const beforePoint = eventToCanvasPoint(event);
    const beforeLonLat = screenToLonLat(beforePoint, view());
    const nextZoom = Math.max(2, Math.min(12, state.zoom + (event.deltaY < 0 ? 1 : -1)));
    if (nextZoom === state.zoom) return;
    state.zoom = nextZoom;
    const targetWorld = lonLatToWorld(beforeLonLat, state.zoom);
    const size = mapSize();
    const centerWorldAfter = {
      x: targetWorld.x - beforePoint.x + size.width / 2,
      y: targetWorld.y - beforePoint.y + size.height / 2,
    };
    state.center = worldToLonLat(centerWorldAfter, state.zoom);
    renderMap();
  };
}

function bindControls() {
  dom.getElementById("area-enabled").onchange = (event) => {
    state.areaFilterEnabled = event.currentTarget.checked;
    leavePreset();
    enqueue(runLookup);
  };
  dom.getElementById("deprecated-enabled").onchange = (event) => {
    state.includeDeprecated = event.currentTarget.checked;
    leavePreset();
    enqueue(runLookup);
  };
  dom.getElementById("onshore-only").onchange = (event) => {
    state.onshoreOnly = event.currentTarget.checked;
    leavePreset();
    enqueue(runLookup);
  };
  dom.getElementById("custom-enabled").onchange = (event) => {
    state.includeCustomProjections = event.currentTarget.checked;
    leavePreset();
    enqueue(runLookup);
  };
  dom.getElementById("area-mode").onchange = (event) => {
    state.areaMode = event.currentTarget.value;
    const country = COUNTRIES[state.areaMode];
    if (country.center) {
      state.center = [...country.center];
      state.zoom = country.zoom;
    }
    leavePreset();
    enqueue(runLookup);
  };
  dom.getElementById("clear-button").onclick = () => {
    // リセットはフィルタと地図の位置も初期（日本・既定のつまみ）へ戻す。
    const { runtimeReady } = state;
    resetState();
    state.runtimeReady = runtimeReady;
    state.status = "リセットしました。";
    syncControls();
    leavePreset();
    render();
  };
  dom.getElementById("fit-crs-button").onclick = () => {
    const selected = state.rows.find((item) => item.id === state.selectedId);
    if (!selected) return;
    state.center = extentCenter(selected.bbox);
    state.zoom = fitZoom(selected.bbox);
    render();
  };
  dom.getElementById("fit-japan-button").onclick = () => {
    const bounds = COUNTRIES.japan.bounds;
    state.center = extentCenter(bounds);
    state.zoom = fitZoom(bounds);
    render();
  };
}

async function initializeRuntime() {
  try {
    const { initializeProjWasmRuntime } = await loadAtlasRuntime();
    await initializeProjWasmRuntime({
      projWasmAssetBaseUrl: projWasmAssetBaseUrl(),
    });
    state.runtimeReady = true;
    state.status = "準備完了";
  } catch (error) {
    state.runtimeReady = false;
    state.queryState = "error";
    state.error = error instanceof Error ? error.message : String(error);
  }

  render();
}

function cornersOf(extent) {
  return [
    [extent.west, extent.south],
    [extent.east, extent.south],
    [extent.east, extent.north],
    [extent.west, extent.north],
  ];
}

/** A zoom at which the extent fits inside the map board with a little room around it. */
function fitZoom(extent) {
  return fitZoomForExtent(extent, mapSize());
}

/**
 * Show the selected candidate's range on the map: when the bbox is not fully inside the view,
 * the view moves and zooms so the bbox fits.
 */
function autoFitToSelection() {
  const selected = state.rows.find((item) => item.id === state.selectedId);
  if (!selected) return;
  if (isExtentVisible(selected.bbox, view())) return;
  state.center = extentCenter(selected.bbox);
  state.zoom = fitZoom(selected.bbox);
}

function syncControls() {
  const setChecked = (id, checked) => {
    const element = dom.getElementById(id);
    if (element) element.checked = checked;
  };
  setChecked("area-enabled", state.areaFilterEnabled);
  setChecked("deprecated-enabled", state.includeDeprecated);
  setChecked("onshore-only", state.onshoreOnly);
  setChecked("custom-enabled", state.includeCustomProjections);
  const areaMode = dom.getElementById("area-mode");
  if (areaMode) areaMode.value = state.areaMode;
}

function markPressed(activeId) {
  for (const button of dom.querySelectorAll("#preset-bar button")) {
    const pressed = button.dataset.preset === activeId;
    button.setAttribute("aria-pressed", String(pressed));
    button.classList.toggle("active", pressed);
  }
}

function renderPresetBar() {
  const bar = dom.getElementById("preset-bar");
  if (!bar) return;
  while (bar.firstChild) bar.removeChild(bar.firstChild);
  for (const preset of PRESETS) {
    const button = dom.createElement("button");
    button.type = "button";
    button.className = "atlas-preset-btn";
    button.dataset.preset = preset.id;
    button.textContent = preset.label;
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => enqueue(() => applyPreset(preset)));
    bar.appendChild(button);
  }
}

async function applyPreset(preset) {
  const input = preset.input;
  state.activePreset = preset.id;
  state.areaFilterEnabled = input.areaFilterEnabled;
  state.areaMode = input.areaMode;
  state.includeCustomProjections = input.includeCustomProjections;
  state.onshoreOnly = input.onshoreOnly;
  state.includeDeprecated = input.includeDeprecated;
  state.markers = cornersOf(input.extent);
  state.center = extentCenter(input.extent);
  state.zoom = fitZoom(input.extent);
  state.selectedId = null;
  syncControls();
  markPressed(state.activePreset);
  await runLookup();
  // ラベルが約束する行を選ぶ。選んだ行は青い枠と詳細が出るうえ、表の見える位置へ送られる。
  const showId = preset.showRows.find((id) => state.rows.some((row) => row.id === id));
  if (showId) {
    state.selectedId = showId;
    autoFitToSelection();
    render();
  }
}

/**
 * Once a control or the map changes the input by hand, the pressed preset no longer describes
 * what is on screen.
 */
function leavePreset() {
  if (!state.activePreset) return;
  state.activePreset = null;
  markPressed(null);
}

function renderVersion() {
  const target = dom.getElementById("version");
  if (!target) return;
  target.textContent = `使っている版: @c4h/atlas ${atlasVersion()}`;
}

/**
 * Wire the demo page and return a small handle for tests.
 *
 * `runtime` is the same object shape as `@c4h/atlas` (`initializeProjWasmRuntime` and
 * `listProjectedCrsFromProjWasm`); by default it is the dynamic import of the package.
 * The page calls this once; importing this module does nothing by itself.
 */
export function initDemo({ runtime, doc } = {}) {
  dom = doc ?? globalThis.document;
  injectedRuntime = runtime ?? null;
  atlasModulePromise = undefined;
  dragState = null;
  settled = Promise.resolve();
  resetState();

  renderPresetBar();
  renderVersion();
  bindMap();
  bindControls();
  if (resizeHandler && dom.defaultView) dom.defaultView.removeEventListener("resize", resizeHandler);
  resizeHandler = () => renderMap();
  dom.defaultView?.addEventListener("resize", resizeHandler);
  render();
  enqueue(initializeRuntime);

  return {
    whenSettled: () => settled,
    getState: () => ({
      activePreset: state.activePreset,
      center: [...state.center],
      zoom: state.zoom,
      markers: state.markers.map((point) => [...point]),
      rows: [...state.rows],
      runtimeReady: state.runtimeReady,
      areaFilterEnabled: state.areaFilterEnabled,
      areaMode: state.areaMode,
      includeCustomProjections: state.includeCustomProjections,
      includeDeprecated: state.includeDeprecated,
      onshoreOnly: state.onshoreOnly,
    }),
  };
}
