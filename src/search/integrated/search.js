import { getSettings, subscribe } from "../../core/storageHandler.js";
import { translateDOM, t } from "../../core/i18n.js";
import { Icons, renderIcons } from "../../core/icon.js";
import { showNotification } from "../../core/ui.js";
import {
  SEARCH_ENGINES,
  EXTRA_PROVIDERS,
  getPrefixSuggestions,
  parseDirectUrl,
  resolvePrefixCommand,
} from "../core/providers.js";
import {
  fetchAutocompleteSuggestions,
  getFaviconUrl,
  warmAutocompleteCache,
} from "../core/autocomplete.js";
import { evaluateMathExpression } from "../core/calculator.js";
import overlayHtml from "./search.html?raw";
import "./search.css";

const OVERFLOW_X = 0;
const OVERFLOW_Y = 32;
const PAD_X = 12;
const INNER_PAD_RIGHT = 16;
const FONT =
  '500 28px "Google Sans", "Quicksand", "Mulish", sans-serif, "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji"';
const FONT_PREFIX =
  '500 28px "Google Sans", "Quicksand", "Mulish", sans-serif, "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji"';
const FONT_MATH =
  '400 29px "Cambria Math", "STIX Two Math", "Latin Modern Math", "Times New Roman", "Google Sans", serif';

const FADE_IN_DURATION = 220;
const FALL_OUT_DURATION = 240;
const FALL_OFFSET = 28;
const NAVIGATE_ZOOM_MS = 350;
const IME_GUARD_MS = 35;
const CARET_WIDTH = 2;
const CARET_RADIUS = 1;
const CARET_GAP = 3;
const PREFIX_TAIL_GAP = 10;
const PLACEHOLDER_INTERVAL = 5000;
const PLACEHOLDER_MORPH_MS = 520;
// Độ cứng và độ giảm chấn lò xo cho thanh highlight autocomplete (nảy nhẹ khi chuyển mục)
const HIGHLIGHT_SPRING_STIFFNESS = 420;
const HIGHLIGHT_SPRING_DAMPING = 29.5;
const HIGHLIGHT_HEIGHT_DAMPING = 38;
// Điểm cơ bản của dòng tìm kiếm mặc định ("Search ... on Google"); gợi ý có điểm cao hơn sẽ tự động lên đầu
const FALLBACK_SEARCH_BASE_SCORE = 95;

function scoreFallbackSearch(query) {
  const words = String(query || "").trim().split(/\s+/).filter(Boolean);
  return words.length >= 3
    ? FALLBACK_SEARCH_BASE_SCORE + 20
    : FALLBACK_SEARCH_BASE_SCORE;
}

const PLACEHOLDER_KEYS = [
  "sp.search.placeholder_0",
  "sp.search.placeholder_1",
  "sp.search.placeholder_2",
  "sp.search.placeholder_3",
  "sp.search.placeholder_4",
  "sp.search.placeholder_5",
  "sp.search.placeholder_6",
  "sp.search.placeholder_7",
];

const SEARCH_ENGINE_IDS = new Set(SEARCH_ENGINES.map((p) => p.id));
const HORIZONTAL_ENGINE_ORDER = ["google", "bing", "brave", "duckduckgo"];
const CALC_PROVIDER = {
  id: "calc",
  label: "Calculator",
  icon: "calculator",
  url: "",
  isCommand: true,
};

function buildHorizontalProviders() {
  const enginesById = new Map(SEARCH_ENGINES.map((p) => [p.id, p]));
  const orderedEngines = HORIZONTAL_ENGINE_ORDER.map((id) =>
    enginesById.get(id),
  ).filter(Boolean);
  return [
    { ...CALC_PROVIDER, dividerAfter: true },
    ...orderedEngines.map((p, idx) =>
      idx === orderedEngines.length - 1 ? { ...p, dividerAfter: true } : p,
    ),
    ...EXTRA_PROVIDERS,
  ];
}

const segmenter =
  typeof Intl !== "undefined" && Intl.Segmenter
    ? new Intl.Segmenter("vi", { granularity: "grapheme" })
    : null;

let initialized = false;
let isOpen = false;
let isNavigating = false;
let navigateTimer = null;
let overlayEl = null;
let engine = null;

function resetNavigatingState() {
  isNavigating = false;
  if (navigateTimer) {
    clearTimeout(navigateTimer);
    navigateTimer = null;
  }
  overlayEl?.classList.remove("is-navigating");
  document.body.classList.remove("search_overlay_navigating");
}

function getSearchConfig() {
  return getSettings().search || {};
}

function isSearchEnabled() {
  const cfg = getSearchConfig();
  return cfg.enabled !== false && (cfg.mode || "integrated") === "integrated";
}

function getPlaceholders() {
  return PLACEHOLDER_KEYS.map((key) => t(key));
}

function syncBackdropStyles() {
  if (!overlayEl) return;
  const cfg = getSearchConfig();
  const rawBlur = Number(cfg.backdrop_blur);
  const blurPx = Number.isFinite(rawBlur)
    ? Math.max(0, Math.min(40, rawBlur))
    : 10;
  const rawDim = Number(cfg.backdrop_dim);
  const dimRatio = Number.isFinite(rawDim)
    ? Math.max(0, Math.min(90, rawDim)) / 100
    : 0.7;
  overlayEl.style.setProperty("--search-backdrop-blur", `${blurPx}px`);
  overlayEl.style.setProperty("--search-backdrop-dim", String(dimRatio));

  const stageEl = overlayEl.querySelector(".search_overlay_stage");
  if (stageEl) {
    const rawLimit = Number(cfg.autocomplete_limit);
    const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 6;
    stageEl.style.setProperty("--search-limit", String(limit));
  }
}

function syncActionButtonVisibility() {
  const enabled = isSearchEnabled();
  const btn = document.getElementById("search_toggle_btn");
  const divider = document.getElementById("search_action_divider");
  if (btn) btn.classList.toggle("hidden", !enabled);
  if (divider) divider.classList.toggle("hidden", !enabled);
  if (!enabled && isOpen) {
    closeSystemSearch();
  }
  if (!enabled && isOpen) {
    closeSystemSearch();
  }
}

function createSearchEngine(rootEl) {
  const stage = rootEl.querySelector("#search_overlay_stage");
  const targetEl = rootEl.querySelector("#search_target");
  const targetIconEl = rootEl.querySelector("#search_target_icon");
  const targetLabelEl = rootEl.querySelector("#search_target_label");
  const arrowLeftEl = rootEl.querySelector("#search_arrow_left");
  const arrowRightEl = rootEl.querySelector("#search_arrow_right");
  const trackEl = rootEl.querySelector("#search_provider_track");
  const box = rootEl.querySelector("#search_input_box");
  const canvas = rootEl.querySelector("#search_input_canvas");
  const proxy = rootEl.querySelector("#search_input_proxy");
  const autocompleteEl = rootEl.querySelector("#search_autocomplete");
  const ctx = canvas?.getContext("2d");

  if (!box || !canvas || !proxy || !ctx) return null;

  let isFocused = false;
  let isComposing = false;
  let scrollTargetX = 0;
  let scrollVisualX = 0;
  let caretVisualX = 0;
  let caretRawTargetX = 0;
  let selVisualStartX = 0;
  let selVisualEndX = 0;
  let selVisualAlpha = 0;
  let isDragging = false;
  let dragAnchorIdx = 0;
  let lastBlinkReset = performance.now();
  let rafId = null;
  let prevText = "";
  let prevGraphemes = [];
  let charAnims = [];
  let charOffsetX = [];
  let pendingDeletes = [];
  let fallingChars = [];
  let placeholderAlpha = 1;
  let placeholderIdx = 0;
  let lastPlaceholderSwitch = performance.now();
  let placeholderMorph = null;

  let lastDefaultProviderId =
    getSettings().search?.provider || SEARCH_ENGINES[0].id;
  const orderedProviders = buildHorizontalProviders();
  const findProviderIdx = (id) => {
    const idx = orderedProviders.findIndex((p) => p.id === id);
    return idx >= 0 ? idx : 1;
  };
  let activeProviderIdx = findProviderIdx(lastDefaultProviderId);
  let targetScrollPos = activeProviderIdx;
  let isPickerOpen = false;
  let isTempPrefixProvider = false;
  let activePrefixLength = 0;
  let directUrl = null;
  let isMathExpression = false;
  let isCalcCommand = false;
  let manualProviderOverride = false;
  let arrowAutoCloseTimer = null;
  let wheelSnapTimer = null;
  let reelItems = [];
  let reelDividers = [];
  let itemOffsets = [];
  let itemWidths = [];

  let autocompleteItems = [];
  let selectedSuggestionIdx = -1;
  let selectionSource = null;
  let autocompleteReqSeq = 0;
  let autocompleteInFlight = false;
  let autocompletePendingTask = null;
  let autocompleteFlipRaf = null;
  const autocompleteRows = new Map();
  let autocompleteHighlightEl = null;
  let highlightY = 0;
  let highlightVy = 0;
  let highlightTargetY = 0;
  let highlightH = 0;
  let highlightVh = 0;
  let highlightTargetH = 0;
  let highlightLastTs = 0;
  let highlightRafId = null;

  function syncTrackTransform() {
    if (!trackEl) return;
    const activeIdx =
      isCalcCommand || isMathExpression
        ? findProviderIdx("calc")
        : activeProviderIdx;
    const offset = itemOffsets[activeIdx] || 0;
    trackEl.style.transform = `translateX(${-offset}px)`;
    if (targetEl && itemWidths[activeIdx]) {
      targetEl.style.setProperty("--active-w", `${itemWidths[activeIdx]}px`);
    }
  }

  function measureItemOffsets() {
    if (!trackEl || reelItems.length === 0) return;
    const baseLeft = reelItems[0].offsetLeft;
    itemWidths = reelItems.map((el) => el.offsetWidth);
    itemOffsets = reelItems.map((el) => el.offsetLeft - baseLeft);
    syncTrackTransform();
  }

  function syncTargetHeader() {
    const activeIdx =
      isCalcCommand || isMathExpression
        ? findProviderIdx("calc")
        : activeProviderIdx;
    if (directUrl && targetIconEl && targetLabelEl) {
      targetIconEl.innerHTML = Icons.directUrl || Icons.search || "";
      try {
        targetLabelEl.textContent = new URL(directUrl).hostname;
      } catch {
        targetLabelEl.textContent = directUrl;
      }
    }
    reelItems.forEach((el) => {
      const idx = Number(el.dataset.providerIdx);
      const isActive = idx === activeIdx;
      el.classList.toggle("is-active", isActive);
      el.style.setProperty(
        "--collapse-dx",
        idx < activeIdx ? "14px" : idx > activeIdx ? "-14px" : "0px",
      );
    });
    reelDividers.forEach((divEl) => {
      const afterIdx = Number(divEl.dataset.afterIdx);
      divEl.style.setProperty(
        "--collapse-dx",
        afterIdx < activeIdx ? "14px" : "-14px",
      );
    });
    syncTrackTransform();
  }

  function buildProviderReel() {
    if (!trackEl) return;
    trackEl.innerHTML = orderedProviders
      .map(
        (p, idx) => `
      <button type="button" class="search_provider_item${idx === activeProviderIdx ? " is-active" : ""}" data-provider-idx="${idx}">
        ${Icons[p.icon] || ""}
        <span>${p.label}</span>
      </button>${p.dividerAfter ? `<span class="search_provider_divider" data-after-idx="${idx}" aria-hidden="true"></span>` : ""}`,
      )
      .join("");

    reelItems = Array.from(trackEl.querySelectorAll(".search_provider_item"));
    reelDividers = Array.from(
      trackEl.querySelectorAll(".search_provider_divider"),
    );
    reelItems.forEach((btn) => {
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
      });
      btn.addEventListener("mouseenter", () => {
        if (btn.classList.contains("is-active") && !directUrl) {
          openPicker();
        }
      });
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const idx = Number(btn.dataset.providerIdx);
        if (Number.isNaN(idx)) return;
        activeProviderIdx = idx;
        targetScrollPos = idx;
        isTempPrefixProvider = false;
        if (orderedProviders[idx]?.id !== "calc") {
          isCalcCommand = false;
          isMathExpression = false;
          manualProviderOverride = true;
        } else {
          manualProviderOverride = false;
        }
        syncTargetHeader();
        closePicker();
        proxy.focus();
      });
    });

    measureItemOffsets();
    syncTargetHeader();
  }

  function applyReelPosition() {
    const nearestIdx = Math.max(
      0,
      Math.min(orderedProviders.length - 1, Math.round(targetScrollPos)),
    );
    if (nearestIdx !== activeProviderIdx || isCalcCommand || isMathExpression) {
      activeProviderIdx = nearestIdx;
      if (orderedProviders[nearestIdx]?.id !== "calc") {
        isCalcCommand = false;
        isMathExpression = false;
        manualProviderOverride = true;
      } else {
        manualProviderOverride = false;
      }
      syncTargetHeader();
    }
  }

  function openPicker() {
    if (directUrl) return;
    if (!isPickerOpen) {
      isPickerOpen = true;
      closeAutocomplete();
      targetEl?.classList.add("is-picker-open");
      targetScrollPos =
        isCalcCommand || isMathExpression
          ? findProviderIdx("calc")
          : activeProviderIdx;
      syncTrackTransform();
    }
    clearTimeout(arrowAutoCloseTimer);
  }

  function closePicker() {
    if (!isPickerOpen) return;
    isPickerOpen = false;
    targetEl?.classList.remove("is-picker-open");
    clearTimeout(arrowAutoCloseTimer);
    clearTimeout(wheelSnapTimer);
    targetScrollPos = activeProviderIdx;
    syncTrackTransform();
    if (isFocused && proxy.value.trim()) scheduleAutocomplete();
  }

  function stepProvider(delta) {
    targetScrollPos = Math.max(
      0,
      Math.min(orderedProviders.length - 1, Math.round(targetScrollPos) + delta),
    );
    applyReelPosition();
  }

  function flashArrow(dir) {
    const el = dir < 0 ? arrowLeftEl : arrowRightEl;
    if (!el) return;
    el.classList.remove("is-lit");
    void el.offsetWidth;
    el.classList.add("is-lit");
    requestAnimationFrame(() => {
      el.classList.remove("is-lit");
    });
  }

  function openTargetUrl(targetUrl) {
    if (!targetUrl) return;
    if (getSettings().search?.open_in_new_tab) {
      window.open(targetUrl, "_blank", "noopener,noreferrer");
      return;
    }
    if (isNavigating) return;
    isNavigating = true;
    overlayEl?.classList.add("is-navigating");
    document.body.classList.add("search_overlay_navigating");
    clearTimeout(navigateTimer);
    navigateTimer = setTimeout(() => {
      navigateTimer = null;
      window.location.href = targetUrl;
    }, NAVIGATE_ZOOM_MS);
  }

  function stopHighlightSpring() {
    if (highlightRafId) {
      cancelAnimationFrame(highlightRafId);
      highlightRafId = null;
    }
    highlightLastTs = 0;
  }

  function applyHighlightTransform() {
    if (!autocompleteHighlightEl) return;
    autocompleteHighlightEl.style.height = `${highlightH.toFixed(2)}px`;
    autocompleteHighlightEl.style.transform = `translateY(${highlightY.toFixed(2)}px)`;
  }

  function stepHighlightSpring(now) {
    if (!autocompleteHighlightEl || !autocompleteHighlightEl.isConnected) {
      stopHighlightSpring();
      return;
    }

    const dt = highlightLastTs
      ? Math.min(0.032, (now - highlightLastTs) / 1000)
      : 1 / 60;
    highlightLastTs = now;

    const ay =
      HIGHLIGHT_SPRING_STIFFNESS * (highlightTargetY - highlightY) -
      HIGHLIGHT_SPRING_DAMPING * highlightVy;
    highlightVy += ay * dt;
    highlightY += highlightVy * dt;

    const ah =
      HIGHLIGHT_SPRING_STIFFNESS * (highlightTargetH - highlightH) -
      HIGHLIGHT_HEIGHT_DAMPING * highlightVh;
    highlightVh += ah * dt;
    highlightH += highlightVh * dt;

    applyHighlightTransform();

    const settled =
      Math.abs(highlightTargetY - highlightY) < 0.15 &&
      Math.abs(highlightVy) < 1 &&
      Math.abs(highlightTargetH - highlightH) < 0.15 &&
      Math.abs(highlightVh) < 1;

    if (settled) {
      highlightY = highlightTargetY;
      highlightVy = 0;
      highlightH = highlightTargetH;
      highlightVh = 0;
      applyHighlightTransform();
      highlightRafId = null;
      highlightLastTs = 0;
      return;
    }

    highlightRafId = requestAnimationFrame(stepHighlightSpring);
  }

  function startHighlightSpring() {
    if (highlightRafId) return;
    highlightLastTs = 0;
    highlightRafId = requestAnimationFrame(stepHighlightSpring);
  }

  function resetAutocompleteDom() {
    if (autocompleteFlipRaf) {
      cancelAnimationFrame(autocompleteFlipRaf);
      autocompleteFlipRaf = null;
    }
    stopHighlightSpring();
    for (const entry of autocompleteRows.values()) {
      clearTimeout(entry.exitTimer);
    }
    autocompleteRows.clear();
    if (autocompleteEl) autocompleteEl.innerHTML = "";
    autocompleteHighlightEl = null;
  }

  function closeAutocomplete() {
    if (!autocompleteEl) return;
    autocompleteItems = [];
    selectedSuggestionIdx = -1;
    selectionSource = null;
    if (autocompleteFlipRaf) {
      cancelAnimationFrame(autocompleteFlipRaf);
      autocompleteFlipRaf = null;
    }
    stopHighlightSpring();
    if (autocompleteHighlightEl) {
      autocompleteHighlightEl.style.opacity = "0";
    }
    const toExit = [];
    for (const [key, entry] of autocompleteRows.entries()) {
      if (entry.el.classList.contains("is-exiting")) continue;
      const el = entry.el;
      toExit.push({
        key,
        entry,
        el,
        top: el.offsetTop,
        left: el.offsetLeft,
        width: el.offsetWidth,
      });
    }
    for (const { key, entry, el, top, left, width } of toExit) {
      el.style.position = "absolute";
      el.style.top = `${top}px`;
      el.style.left = `${left}px`;
      el.style.width = `${width}px`;
      el.style.transition = "";
      el.style.transform = "";
      el.style.opacity = "";
      void el.offsetWidth;
      el.classList.remove("is-selected");
      el.classList.add("is-exiting");
      entry.exitTimer = setTimeout(() => {
        el.remove();
        autocompleteRows.delete(key);
        if (autocompleteRows.size === 0 && autocompleteHighlightEl) {
          autocompleteHighlightEl.remove();
          autocompleteHighlightEl = null;
        }
      }, 350);
    }
  }

  function getAutocompleteKey(item) {
    return item.type === "prefix" ||
      item.type === "search" ||
      item.type === "calculator"
      ? item.id
      : item.url;
  }

  function createCalculatorItem(calc) {
    const prettyExpr = calc.expression.replace(/\*/g, "×").replace(/\//g, "÷");
    return {
      type: "calculator",
      id: "calc:result",
      title: `= ${calc.formatted}`,
      displayUrl: prettyExpr,
      copyValue: calc.formatted,
      icon: "calculator",
    };
  }

  async function copyCalculatorResult(value) {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      showNotification(t("sp.search.calc_copied", { value }), "success");
    } catch {
      showNotification(t("sp.search.calc_copied", { value }), "info");
    }
    closeAutocomplete();
  }

  function createFallbackSearchItem() {
    const matchedPrefix = resolvePrefixCommand(proxy.value);
    const active = matchedPrefix
      ? matchedPrefix.provider
      : orderedProviders[activeProviderIdx] || orderedProviders[0];
    const effectiveQuery = (
      matchedPrefix ? matchedPrefix.restQuery : proxy.value
    ).trim();
    return {
      type: "search",
      id: "fallback:search",
      query: effectiveQuery,
      icon: active.icon,
      title: t("sp.search.autocomplete_search_on", {
        query: effectiveQuery,
        provider: active.label,
      }),
      displayUrl: active.label,
    };
  }

  function applyPrefixProvider(providerId, nextValue = null) {
    if (typeof nextValue === "string") {
      proxy.value = nextValue;
      proxy.setSelectionRange(nextValue.length, nextValue.length);
      closeAutocomplete();
      sync();
      scheduleAutocomplete();
      return;
    }
    if (providerId === "calc") {
      if (!isCalcCommand) {
        isCalcCommand = true;
        syncTargetHeader();
      }
      return;
    }
    isCalcCommand = false;
    const nextIdx = orderedProviders.findIndex((p) => p.id === providerId);
    if (nextIdx === -1) return;
    if (activeProviderIdx !== nextIdx || !isTempPrefixProvider) {
      activeProviderIdx = nextIdx;
      targetScrollPos = nextIdx;
      isTempPrefixProvider = true;
      syncTargetHeader();
    }
  }

  function resetTempPrefixProvider() {
    activePrefixLength = 0;
    const wasCalc = isCalcCommand;
    isCalcCommand = false;
    if (!isTempPrefixProvider) {
      if (wasCalc) syncTargetHeader();
      return;
    }
    const defaultIdx = orderedProviders.findIndex(
      (p) => p.id === lastDefaultProviderId,
    );
    isTempPrefixProvider = false;
    activeProviderIdx = defaultIdx >= 0 ? defaultIdx : 0;
    targetScrollPos = activeProviderIdx;
    syncTargetHeader();
  }

  function syncPrefixState() {
    const matched = resolvePrefixCommand(proxy.value);
    if (matched) {
      activePrefixLength = matched.prefixLength;
      applyPrefixProvider(matched.provider.id);
    } else {
      resetTempPrefixProvider();
    }
  }

  function updateAutocompleteSelection() {
    if (!autocompleteEl) return;
    let activeRow = null;
    autocompleteItems.forEach((item, idx) => {
      const entry = autocompleteRows.get(getAutocompleteKey(item));
      if (!entry) return;
      const isSelected = idx === selectedSuggestionIdx;
      entry.el.classList.toggle("is-selected", isSelected);
      entry.el.setAttribute("aria-selected", isSelected ? "true" : "false");
      if (isSelected) activeRow = entry.el;
    });

    if (!autocompleteHighlightEl) return;
    if (!activeRow) {
      autocompleteHighlightEl.style.opacity = "0";
      stopHighlightSpring();
      return;
    }

    const nextY = activeRow.offsetTop;
    const nextH = activeRow.offsetHeight;
    const isHidden =
      autocompleteHighlightEl.style.opacity === "" ||
      autocompleteHighlightEl.style.opacity === "0";
    const reduceAnim = Boolean(
      getSettings().search?.reduce_animation,
    );

    highlightTargetY = nextY;
    highlightTargetH = nextH;

    if (isHidden || reduceAnim) {
      stopHighlightSpring();
      highlightY = nextY;
      highlightH = nextH;
      highlightVy = 0;
      highlightVh = 0;
      applyHighlightTransform();
      autocompleteHighlightEl.style.opacity = "1";
    } else {
      autocompleteHighlightEl.style.opacity = "1";
      startHighlightSpring();
    }
  }

  function renderBadgeContent(badgeWrap, item) {
    if (!badgeWrap) return;
    if (item.type === "prefix" || item.type === "search") {
      badgeWrap.innerHTML = "";
      return;
    }
    if (item.type === "calculator") {
      badgeWrap.innerHTML = `<span class="search_autocomplete_calc_hint">${t("sp.search.calc_copy_hint")}</span>${Icons.copy || ""}`;
      return;
    }
    const iconHtml =
      item.source === "bookmark"
        ? Icons.autocompleteBookmark || ""
        : Icons.autocompleteHistory || "";
    const countHtml =
      item.count > 1
        ? `<span class="search_autocomplete_count">${item.count}</span>`
        : "";
    badgeWrap.innerHTML = `${countHtml}${iconHtml}`;
  }

  function renderHighlightedTitle(titleEl, text, query) {
    if (!titleEl) return;
    const str = String(text || "");
    const rawQuery = String(query || "").trim();
    if (!rawQuery || !str) {
      titleEl.textContent = str;
      return;
    }

    const lowerStr = str.toLowerCase();
    const lowerQuery = rawQuery.toLowerCase();
    const ranges = [];

    // Prefer contiguous full-query matches first; fall back to individual tokens
    let pos = 0;
    while (pos < lowerStr.length) {
      const idx = lowerStr.indexOf(lowerQuery, pos);
      if (idx === -1) break;
      ranges.push([idx, idx + lowerQuery.length]);
      pos = idx + lowerQuery.length;
    }

    if (ranges.length === 0) {
      const tokens = Array.from(
        new Set(lowerQuery.split(/\s+/).filter(Boolean)),
      ).sort((a, b) => b.length - a.length);
      for (const token of tokens) {
        let tPos = 0;
        while (tPos < lowerStr.length) {
          const idx = lowerStr.indexOf(token, tPos);
          if (idx === -1) break;
          ranges.push([idx, idx + token.length]);
          tPos = idx + token.length;
        }
      }
    }

    if (ranges.length === 0) {
      titleEl.textContent = str;
      return;
    }

    // Sort and merge overlapping intervals
    ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const merged = [ranges[0]];
    for (let i = 1; i < ranges.length; i++) {
      const prev = merged[merged.length - 1];
      const curr = ranges[i];
      if (curr[0] <= prev[1]) {
        prev[1] = Math.max(prev[1], curr[1]);
      } else {
        merged.push(curr);
      }
    }

    const frag = document.createDocumentFragment();
    let cursor = 0;
    for (const [start, end] of merged) {
      if (start > cursor) {
        frag.appendChild(document.createTextNode(str.slice(cursor, start)));
      }
      const mark = document.createElement("span");
      mark.className = "search_autocomplete_match";
      mark.textContent = str.slice(start, end);
      frag.appendChild(mark);
      cursor = end;
    }
    if (cursor < str.length) {
      frag.appendChild(document.createTextNode(str.slice(cursor)));
    }
    titleEl.replaceChildren(frag);
  }

  function createAutocompleteRow(item, idx) {
    const isPrefix = item.type === "prefix";
    const isFallbackSearch = item.type === "search";
    const isCalculator = item.type === "calculator";
    const key = getAutocompleteKey(item);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `search_autocomplete_item${isCalculator ? " is-calculator" : ""}`;
    btn.dataset.index = String(idx);
    btn.dataset.key = key;
    btn.setAttribute("role", "option");

    const faviconWrap = document.createElement("span");
    faviconWrap.className = "search_autocomplete_favicon";

    const fallbackIcon = document.createElement("span");
    fallbackIcon.className = "search_autocomplete_favicon_fallback";
    fallbackIcon.innerHTML =
      isPrefix || isFallbackSearch || isCalculator
        ? Icons[item.icon] || Icons.search || ""
        : Icons.directUrl || "";
    faviconWrap.appendChild(fallbackIcon);

    if (!isPrefix && !isFallbackSearch && !isCalculator) {
      const faviconUrl = getFaviconUrl(item.url);
      if (faviconUrl) {
        const img = document.createElement("img");
        img.className = "search_autocomplete_favicon_img";
        img.alt = "";
        img.loading = "lazy";
        img.addEventListener("load", () => {
          fallbackIcon.hidden = true;
        });
        img.addEventListener("error", () => {
          img.remove();
          fallbackIcon.hidden = false;
        });
        img.src = faviconUrl;
        faviconWrap.appendChild(img);
      }
    }

    const textWrap = document.createElement("span");
    textWrap.className = "search_autocomplete_text";

    const titleEl = document.createElement("span");
    titleEl.className = "search_autocomplete_title";
    const titleText = isPrefix ? item.prefix : item.title;
    if (isFallbackSearch || isCalculator) {
      titleEl.textContent = titleText;
    } else {
      renderHighlightedTitle(titleEl, titleText, proxy.value);
    }

    const urlEl = document.createElement("span");
    urlEl.className = "search_autocomplete_url";
    urlEl.textContent = isPrefix ? item.title : item.displayUrl;

    textWrap.append(titleEl, urlEl);

    const badgeWrap = document.createElement("span");
    badgeWrap.className = "search_autocomplete_badge";
    renderBadgeContent(badgeWrap, item);

    btn.append(faviconWrap, textWrap, badgeWrap);
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
    });
    btn.addEventListener("mouseenter", () => {
      selectedSuggestionIdx = Number(btn.dataset.index);
      selectionSource = "mouse";
      updateAutocompleteSelection();
    });
    btn.addEventListener("click", () => {
      if (isPrefix) {
        applyPrefixProvider(item.providerId, `${item.prefix} `);
      } else if (isFallbackSearch) {
        submitSearch();
      } else if (isCalculator) {
        copyCalculatorResult(item.copyValue);
      } else {
        openTargetUrl(item.url);
      }
    });
    return btn;
  }

  function renderAutocomplete(items) {
    if (!autocompleteEl) return;
    if (!isFocused || isPickerOpen) {
      closeAutocomplete();
      return;
    }

    const displayItems =
      items.length > 0 ? items : [createFallbackSearchItem()];

    const firstRects = new Map();
    for (const [key, entry] of autocompleteRows.entries()) {
      if (!entry.el.classList.contains("is-exiting")) {
        firstRects.set(key, entry.el.getBoundingClientRect());
      }
    }

    if (!autocompleteHighlightEl || !autocompleteHighlightEl.isConnected) {
      autocompleteHighlightEl = document.createElement("div");
      autocompleteHighlightEl.className = "search_autocomplete_highlight";
      autocompleteHighlightEl.setAttribute("aria-hidden", "true");
      autocompleteEl.prepend(autocompleteHighlightEl);
    }

    const nextKeys = new Set(displayItems.map(getAutocompleteKey));

    const toExit = [];
    for (const [key, entry] of autocompleteRows.entries()) {
      if (nextKeys.has(key)) continue;
      if (entry.el.classList.contains("is-exiting")) continue;
      const el = entry.el;
      toExit.push({
        key,
        entry,
        el,
        top: el.offsetTop,
        left: el.offsetLeft,
        width: el.offsetWidth,
      });
    }

    for (const { key, entry, el, top, left, width } of toExit) {
      el.style.position = "absolute";
      el.style.top = `${top}px`;
      el.style.left = `${left}px`;
      el.style.width = `${width}px`;
      el.style.transition = "";
      el.style.transform = "";
      el.style.opacity = "";
      void el.offsetWidth;
      el.classList.remove("is-selected");
      el.classList.add("is-exiting");
      entry.exitTimer = setTimeout(() => {
        el.remove();
        autocompleteRows.delete(key);
      }, 350);
    }

    const newEntries = [];
    const survivingEntries = [];

    autocompleteItems = displayItems;
    selectedSuggestionIdx = 0;
    selectionSource = "auto";

    displayItems.forEach((item, idx) => {
      const key = getAutocompleteKey(item);
      let entry = autocompleteRows.get(key);
      if (entry) {
        clearTimeout(entry.exitTimer);
        entry.exitTimer = null;
        entry.el.classList.remove("is-exiting");
        entry.el.style.position = "";
        entry.el.style.top = "";
        entry.el.style.left = "";
        entry.el.style.width = "";
        entry.el.style.transition = "none";
        entry.el.style.transform = "";
        entry.el.style.opacity = "";
        entry.el.dataset.index = String(idx);
        const titleEl = entry.el.querySelector(".search_autocomplete_title");
        if (item.type === "search" || item.type === "calculator") {
          const urlEl = entry.el.querySelector(".search_autocomplete_url");
          const iconEl = entry.el.querySelector(
            ".search_autocomplete_favicon_fallback",
          );
          if (titleEl) titleEl.textContent = item.title;
          if (urlEl) urlEl.textContent = item.displayUrl;
          if (iconEl) iconEl.innerHTML = Icons[item.icon] || Icons.search || "";
        } else if (titleEl) {
          const titleText = item.type === "prefix" ? item.prefix : item.title;
          renderHighlightedTitle(titleEl, titleText, proxy.value);
        }
        const badgeWrap = entry.el.querySelector(".search_autocomplete_badge");
        renderBadgeContent(badgeWrap, item);
        survivingEntries.push({ key, el: entry.el });
      } else {
        const el = createAutocompleteRow(item, idx);
        entry = { el, exitTimer: null };
        autocompleteRows.set(key, entry);
        newEntries.push({ key, el });
      }
      autocompleteEl.appendChild(entry.el);
    });

    const lastRects = new Map();
    for (const { key, el } of survivingEntries) {
      lastRects.set(key, el.getBoundingClientRect());
    }

    for (const { key, el } of survivingEntries) {
      const first = firstRects.get(key);
      const last = lastRects.get(key);
      if (!first || !last) continue;
      const dy = first.top - last.top;
      if (Math.abs(dy) > 0.5) {
        el.style.transition = "none";
        el.style.transform = `translateY(${dy}px)`;
      }
    }
    for (const { el } of newEntries) {
      el.style.transition = "none";
      el.style.opacity = "0";
      el.style.transform = "scale(0.95)";
    }

    void autocompleteEl.offsetHeight;

    if (autocompleteFlipRaf) cancelAnimationFrame(autocompleteFlipRaf);
    autocompleteFlipRaf = requestAnimationFrame(() => {
      autocompleteFlipRaf = null;
      for (const { el } of survivingEntries) {
        el.style.transition =
          "transform 0.42s var(--expo_out), opacity 0.3s var(--ease_out)";
        el.style.transform = "";
      }
      for (const { el } of newEntries) {
        el.style.transition =
          "transform 0.4s var(--expo_out), opacity 0.3s var(--ease_out)";
        el.style.opacity = "";
        el.style.transform = "";
      }
    });

    updateAutocompleteSelection();
  }

  function scheduleAutocomplete() {
    if (!autocompleteEl) return;
    const config = getSettings().search || {};
    const useBookmarks = Boolean(config.autocomplete_bookmarks);
    const useHistory = Boolean(config.autocomplete_history);
    const limit = config.autocomplete_limit;
    const query = proxy.value.trim();

    if (!isFocused || isPickerOpen || !query) {
      closeAutocomplete();
      return;
    }

    const calcMatch = evaluateMathExpression(query);
    const calcItem = calcMatch ? createCalculatorItem(calcMatch) : null;

    const runAutocompleteQuery = async (targetQuery) => {
      const reqId = ++autocompleteReqSeq;
      const task = {
        reqId,
        targetQuery,
        useBookmarks,
        useHistory,
        limit,
        calcItem,
      };
      if (autocompleteInFlight) {
        autocompletePendingTask = task;
        return;
      }

      autocompleteInFlight = true;
      let currentTask = task;
      try {
        while (currentTask) {
          autocompletePendingTask = null;
          const results = await fetchAutocompleteSuggestions(
            currentTask.targetQuery,
            {
              bookmarks: currentTask.useBookmarks,
              history: currentTask.useHistory,
              limit: currentTask.limit,
            },
          );
          if (currentTask.reqId === autocompleteReqSeq) {
            const searchItem = createFallbackSearchItem();
            const searchScore = scoreFallbackSearch(currentTask.targetQuery);
            const ranked = [...results];
            const insertIdx = ranked.findIndex(
              (item) => (item.score ?? 0) <= searchScore,
            );
            if (insertIdx === -1) {
              ranked.push(searchItem);
            } else {
              ranked.splice(insertIdx, 0, searchItem);
            }
            renderAutocomplete(
              currentTask.calcItem
                ? [currentTask.calcItem, ...ranked]
                : ranked,
            );
          }
          currentTask = autocompletePendingTask;
        }
      } finally {
        autocompleteInFlight = false;
      }
    };

    const matchedPrefix = resolvePrefixCommand(proxy.value);
    if (matchedPrefix?.hasSpace) {
      if (matchedPrefix.provider.id === "calc") {
        const expr = matchedPrefix.restQuery.trim();
        const calc = expr ? evaluateMathExpression(expr) : null;
        if (calc) {
          autocompleteReqSeq += 1;
          renderAutocomplete([createCalculatorItem(calc)]);
        } else {
          closeAutocomplete();
        }
        return;
      }
      closeAutocomplete();
      return;
    }

    if (query.startsWith("/") && !/\s/.test(query)) {
      autocompleteReqSeq += 1;
      renderAutocomplete(getPrefixSuggestions(query));
      return;
    }

    const activeProvider =
      orderedProviders[activeProviderIdx] || orderedProviders[0];
    if (activeProvider?.id === "calc") {
      if (calcItem) {
        autocompleteReqSeq += 1;
        renderAutocomplete([calcItem]);
      } else {
        closeAutocomplete();
      }
      return;
    }
    if (!SEARCH_ENGINE_IDS.has(activeProvider?.id)) {
      closeAutocomplete();
      return;
    }

    if (!useBookmarks && !useHistory) {
      if (calcItem) {
        autocompleteReqSeq += 1;
        renderAutocomplete([calcItem]);
      } else {
        closeAutocomplete();
      }
      return;
    }

    runAutocompleteQuery(query);
  }

  function layoutCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const cssW = box.clientWidth + OVERFLOW_X * 2;
    const cssH = box.clientHeight + OVERFLOW_Y * 2;

    canvas.style.left = `-${OVERFLOW_X}px`;
    canvas.style.top = `-${OVERFLOW_Y}px`;
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;

    canvas.width = Math.round(cssW * dpr);
    canvas.height = Math.round(cssH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function getDisplayChar(ch, index = Infinity) {
    if (!isMathExpression || index < activePrefixLength) return ch;
    if (ch === "*") return "×";
    if (ch === "/") return "÷";
    return ch;
  }

  function measureTextWidth(str, font = FONT) {
    ctx.font = font;
    return ctx.measureText(str).width;
  }

  function getGraphemes(str) {
    if (!str) return [];
    if (segmenter) {
      return Array.from(segmenter.segment(str), (seg) => ({
        ch: seg.segment,
        index: seg.index,
        end: seg.index + seg.segment.length,
      }));
    }
    const res = [];
    let idx = 0;
    for (const ch of str) {
      res.push({ ch, index: idx, end: idx + ch.length });
      idx += ch.length;
    }
    return res;
  }

  function getGraphemeLayout(graphemes, boldUntil = activePrefixLength) {
    const positions = [0];
    let acc = 0;
    for (let i = 0; i < graphemes.length; i++) {
      const g = graphemes[i];
      const baseFont = isMathExpression ? FONT_MATH : FONT;
      const font = g.index < boldUntil ? FONT_PREFIX : baseFont;
      acc += measureTextWidth(getDisplayChar(g.ch, g.index), font);
      if (boldUntil > 0 && g.index === boldUntil) {
        acc += PREFIX_TAIL_GAP;
      }
      positions.push(acc);
    }
    return positions;
  }

  function getXForUtf16Index(graphemes, positions, utf16Index) {
    for (let i = 0; i < graphemes.length; i++) {
      if (utf16Index <= graphemes[i].index) return positions[i];
    }
    return positions[graphemes.length];
  }

  function getCaretIndexFromClick(clientX) {
    const rect = box.getBoundingClientRect();
    const localX = clientX - rect.left - PAD_X + scrollVisualX;
    const text = proxy.value;
    const graphemes = getGraphemes(text);
    const positions = getGraphemeLayout(graphemes);

    if (localX <= 0) return 0;
    for (let i = 0; i < graphemes.length; i++) {
      const mid = (positions[i] + positions[i + 1]) / 2;
      if (localX < mid) return graphemes[i].index;
    }
    return text.length;
  }

  function updateScrollAndCaretTarget() {
    const text = proxy.value;
    const graphemes = getGraphemes(text);
    const positions = getGraphemeLayout(graphemes);
    const selStart = proxy.selectionStart ?? text.length;
    const selEnd = proxy.selectionEnd ?? text.length;
    const caretPos =
      proxy.selectionDirection === "backward" ? selStart : selEnd;
    const caretGap =
      text.length > 0 && caretPos === text.length && selStart === selEnd
        ? CARET_GAP
        : 0;
    const caretRawX =
      getXForUtf16Index(graphemes, positions, caretPos) + caretGap;
    const totalW =
      positions[graphemes.length] + (text.length > 0 ? CARET_GAP : 0);
    const boxInnerW = Math.max(0, box.clientWidth - PAD_X - INNER_PAD_RIGHT);
    const maxScroll = Math.max(0, totalW - boxInnerW);

    if (caretRawX - scrollTargetX > boxInnerW) {
      scrollTargetX = caretRawX - boxInnerW;
    } else if (caretRawX - scrollTargetX < 0) {
      scrollTargetX = caretRawX;
    }
    scrollTargetX = Math.max(0, Math.min(scrollTargetX, maxScroll));

    caretRawTargetX = caretRawX;
  }

  function resetBlink() {
    lastBlinkReset = performance.now();
  }

  function getKernedGraphemePositions(str, graphemes) {
    ctx.font = FONT;
    const positions = [0];
    for (let i = 0; i < graphemes.length; i++) {
      positions.push(ctx.measureText(str.slice(0, graphemes[i].end)).width);
    }
    return positions;
  }

  function buildPlaceholderMorph(fromStr, toStr, now) {
    const fromG = getGraphemes(fromStr);
    const toG = getGraphemes(toStr);
    const fromPos = getKernedGraphemePositions(fromStr, fromG);
    const toPos = getKernedGraphemePositions(toStr, toG);

    const pool = new Map();
    fromG.forEach((g, i) => {
      if (!pool.has(g.ch)) pool.set(g.ch, []);
      pool.get(g.ch).push({ ch: g.ch, x: fromPos[i] });
    });

    const moving = [];
    const incoming = [];
    toG.forEach((g, j) => {
      const bucket = pool.get(g.ch);
      if (bucket && bucket.length > 0) {
        let bestIdx = 0;
        let bestDist = Infinity;
        for (let k = 0; k < bucket.length; k++) {
          const d = Math.abs(bucket[k].x - toPos[j]);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = k;
          }
        }
        const [matched] = bucket.splice(bestIdx, 1);
        moving.push({ ch: g.ch, fromX: matched.x, toX: toPos[j] });
      } else {
        incoming.push({ ch: g.ch, x: toPos[j] });
      }
    });

    const outgoing = [];
    for (const bucket of pool.values()) {
      for (const item of bucket) outgoing.push(item);
    }

    return { start: now, moving, outgoing, incoming };
  }

  function updateCharAnimations(now) {
    const nextText = proxy.value;
    if (nextText === prevText) return;

    const nextGraphemes = getGraphemes(nextText);

    if (getSettings().search?.reduce_animation) {
      charAnims = new Array(nextGraphemes.length).fill(null);
      charOffsetX = new Array(nextGraphemes.length).fill(0);
      pendingDeletes = [];
      fallingChars = [];
      prevText = nextText;
      prevGraphemes = nextGraphemes;
      return;
    }

    let prefix = 0;
    while (
      prefix < prevGraphemes.length &&
      prefix < nextGraphemes.length &&
      prevGraphemes[prefix].ch === nextGraphemes[prefix].ch
    ) {
      prefix++;
    }

    let prevSuffix = prevGraphemes.length;
    let nextSuffix = nextGraphemes.length;
    while (
      prevSuffix > prefix &&
      nextSuffix > prefix &&
      prevGraphemes[prevSuffix - 1].ch === nextGraphemes[nextSuffix - 1].ch
    ) {
      prevSuffix--;
      nextSuffix--;
    }

    let imeReplacedCount = 0;
    if (nextSuffix > prefix && pendingDeletes.length > 0) {
      const stillPending = [];
      for (const item of pendingDeletes) {
        if (now - item.deleteAt <= IME_GUARD_MS) {
          imeReplacedCount++;
        } else {
          stillPending.push(item);
        }
      }
      pendingDeletes = stillPending;
    }

    const prevPositions = getGraphemeLayout(prevGraphemes);
    const nextPositions = getGraphemeLayout(nextGraphemes);

    if (prevSuffix > prefix && nextSuffix === prefix && !isComposing) {
      const currentOriginX = OVERFLOW_X + PAD_X - scrollVisualX;
      for (let i = prefix; i < prevSuffix; i++) {
        const g = prevGraphemes[i];
        pendingDeletes.push({
          ch: g.ch,
          x: currentOriginX + prevPositions[i],
          w: measureTextWidth(g.ch),
          rot: ((Math.random() * 90 - 45) * Math.PI) / 180,
          deleteAt: now,
        });
      }
    }

    const nextAnims = new Array(nextGraphemes.length).fill(null);
    const nextOffsets = new Array(nextGraphemes.length).fill(0);
    for (let i = 0; i < prefix; i++) {
      nextAnims[i] = charAnims[i] || null;
      nextOffsets[i] = charOffsetX[i] || 0;
    }
    const skipFadeCount = isComposing ? nextSuffix - prefix : imeReplacedCount;
    for (let i = prefix; i < nextSuffix; i++) {
      if (i - prefix < skipFadeCount) {
        nextAnims[i] = null;
      } else {
        nextAnims[i] = { start: now };
      }
    }
    for (let i = nextSuffix; i < nextGraphemes.length; i++) {
      const oldIdx = prevSuffix + (i - nextSuffix);
      nextAnims[i] = charAnims[oldIdx] || null;
      const oldX = prevPositions[oldIdx];
      const newX = nextPositions[i];
      nextOffsets[i] = (charOffsetX[oldIdx] || 0) + (oldX - newX);
    }

    charAnims = nextAnims;
    charOffsetX = nextOffsets;
    prevText = nextText;
    prevGraphemes = nextGraphemes;
  }

  function draw(now) {
    if (!isOpen) {
      rafId = null;
      return;
    }

    const cssW = box.clientWidth + OVERFLOW_X * 2;
    const cssH = box.clientHeight + OVERFLOW_Y * 2;
    const searchConfig = getSettings().search || {};
    const reduceAnim = Boolean(searchConfig.reduce_animation);

    if (reduceAnim) {
      scrollVisualX = scrollTargetX;
      caretVisualX = caretRawTargetX;
      pendingDeletes = [];
      fallingChars = [];
    } else {
      scrollVisualX += (scrollTargetX - scrollVisualX) * 0.24;
      if (Math.abs(scrollTargetX - scrollVisualX) < 0.25) {
        scrollVisualX = scrollTargetX;
      }

      caretVisualX += (caretRawTargetX - caretVisualX) * 0.36;
      if (Math.abs(caretRawTargetX - caretVisualX) < 0.2) {
        caretVisualX = caretRawTargetX;
      }
    }

    const dpr = window.devicePixelRatio || 1;
    const textOriginX = OVERFLOW_X + PAD_X - scrollVisualX;
    const centerY = cssH / 2;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = isMathExpression ? FONT_MATH : FONT;
    ctx.textBaseline = "alphabetic";

    const capAscent = ctx.measureText("H").actualBoundingBoxAscent || 20;
    const textY = centerY + capAscent / 2;

    const text = proxy.value;
    const graphemes = getGraphemes(text);
    const positions = getGraphemeLayout(graphemes);
    const selStart = proxy.selectionStart ?? 0;
    const selEnd = proxy.selectionEnd ?? 0;

    // Selection highlight
    const hasSelection = isFocused && selStart !== selEnd;
    let selTargetStartX = caretRawTargetX;
    let selTargetEndX = caretRawTargetX;
    let selTargetAlpha = 0;

    if (hasSelection) {
      const start = Math.min(selStart, selEnd);
      const end = Math.max(selStart, selEnd);
      selTargetStartX = getXForUtf16Index(graphemes, positions, start);
      selTargetEndX = getXForUtf16Index(graphemes, positions, end);
      selTargetAlpha = 1;

      if (selVisualAlpha < 0.04) {
        const anchorX =
          proxy.selectionDirection === "backward"
            ? selTargetEndX
            : selTargetStartX;
        selVisualStartX = anchorX;
        selVisualEndX = anchorX;
      }
    }

    if (reduceAnim) {
      selVisualAlpha = selTargetAlpha;
      selVisualStartX = selTargetStartX;
      selVisualEndX = selTargetEndX;
    } else {
      selVisualAlpha += (selTargetAlpha - selVisualAlpha) * 0.28;
      selVisualStartX += (selTargetStartX - selVisualStartX) * 0.34;
      selVisualEndX += (selTargetEndX - selVisualEndX) * 0.34;
      if (Math.abs(selTargetAlpha - selVisualAlpha) < 0.01) {
        selVisualAlpha = selTargetAlpha;
      }
      if (Math.abs(selTargetStartX - selVisualStartX) < 0.2) {
        selVisualStartX = selTargetStartX;
      }
      if (Math.abs(selTargetEndX - selVisualEndX) < 0.2) {
        selVisualEndX = selTargetEndX;
      }
    }

    if (selVisualAlpha > 0 && selVisualEndX - selVisualStartX > 0.5) {
      ctx.save();
      ctx.fillStyle = `rgba(255, 255, 255, ${0.22 * selVisualAlpha})`;
      ctx.beginPath();
      ctx.roundRect(
        textOriginX + selVisualStartX,
        centerY - 17,
        selVisualEndX - selVisualStartX,
        34,
        8,
      );
      ctx.fill();
      ctx.restore();
    }

    // Placeholder character-level morph
    const placeholderTarget = text.length === 0 ? 1 : 0;
    if (reduceAnim) {
      placeholderAlpha = placeholderTarget;
    } else {
      placeholderAlpha += (placeholderTarget - placeholderAlpha) * 0.16;
      if (Math.abs(placeholderTarget - placeholderAlpha) < 0.01) {
        placeholderAlpha = placeholderTarget;
      }
    }

    const placeholders = getPlaceholders();
    const customPlaceholder = (searchConfig.custom_placeholder || "").trim();
    const disableRoll = Boolean(searchConfig.disable_placeholder_roll);

    if (
      !customPlaceholder &&
      !disableRoll &&
      text.length === 0 &&
      now - lastPlaceholderSwitch >= PLACEHOLDER_INTERVAL
    ) {
      const fromStr = placeholders[placeholderIdx % placeholders.length];
      placeholderIdx = (placeholderIdx + 1) % placeholders.length;
      const toStr = placeholders[placeholderIdx];
      placeholderMorph = reduceAnim
        ? { mode: "fade", start: now, fromStr, toStr }
        : buildPlaceholderMorph(fromStr, toStr, now);
      lastPlaceholderSwitch = now;
    }

    if (placeholderAlpha > 0) {
      ctx.save();
      ctx.fillStyle = "rgba(255, 255, 255, 0.42)";
      const baseX = OVERFLOW_X + PAD_X;

      if (customPlaceholder) {
        placeholderMorph = null;
        ctx.globalAlpha = placeholderAlpha;
        ctx.fillText(customPlaceholder, baseX, textY);
      } else if (disableRoll) {
        placeholderIdx = 0;
        placeholderMorph = null;
        ctx.globalAlpha = placeholderAlpha;
        ctx.fillText(placeholders[0], baseX, textY);
      } else if (placeholderMorph?.mode === "fade") {
        const tVal = Math.min(
          1,
          (now - placeholderMorph.start) / PLACEHOLDER_MORPH_MS,
        );
        if (tVal < 0.5) {
          ctx.globalAlpha = placeholderAlpha * (1 - tVal * 2);
          ctx.fillText(placeholderMorph.fromStr, baseX, textY);
        } else {
          ctx.globalAlpha = placeholderAlpha * ((tVal - 0.5) * 2);
          ctx.fillText(placeholderMorph.toStr, baseX, textY);
        }
        if (tVal >= 1) placeholderMorph = null;
      } else if (placeholderMorph) {
        const tVal = Math.min(
          1,
          (now - placeholderMorph.start) / PLACEHOLDER_MORPH_MS,
        );
        const ease = tVal >= 1 ? 1 : 1 - Math.pow(2, -10 * tVal);

        for (const item of placeholderMorph.outgoing) {
          ctx.globalAlpha = placeholderAlpha * (1 - ease);
          ctx.fillText(item.ch, baseX + item.x, textY - 8 * ease);
        }
        for (const item of placeholderMorph.moving) {
          ctx.globalAlpha = placeholderAlpha;
          const mx = item.fromX + (item.toX - item.fromX) * ease;
          ctx.fillText(item.ch, baseX + mx, textY);
        }
        for (const item of placeholderMorph.incoming) {
          ctx.globalAlpha = placeholderAlpha * ease;
          ctx.fillText(item.ch, baseX + item.x, textY + 8 * (1 - ease));
        }

        if (tVal >= 1) placeholderMorph = null;
      } else {
        ctx.globalAlpha = placeholderAlpha;
        ctx.fillText(
          placeholders[placeholderIdx % placeholders.length],
          baseX,
          textY,
        );
      }

      ctx.restore();
    }

    if (text.length > 0) {
      if (activePrefixLength > 0) {
        const prefixEndX = getXForUtf16Index(
          graphemes,
          positions,
          activePrefixLength,
        );
        if (prefixEndX > 0) {
          const padX = 7;
          const pillH = 36;
          ctx.save();
          ctx.fillStyle = "rgba(255, 255, 255, 0.14)";
          ctx.beginPath();
          ctx.roundRect(
            textOriginX - padX,
            centerY - pillH / 2,
            prefixEndX + padX * 2,
            pillH,
            9,
          );
          ctx.fill();
          ctx.restore();
        }
      }

      for (let i = 0; i < graphemes.length; i++) {
        const g = graphemes[i];
        let ox = reduceAnim ? 0 : charOffsetX[i] || 0;
        if (ox !== 0) {
          ox += (0 - ox) * 0.26;
          if (Math.abs(ox) < 0.2) ox = 0;
          charOffsetX[i] = ox;
        } else if (reduceAnim) {
          charOffsetX[i] = 0;
        }

        const charX = textOriginX + positions[i] + ox;
        const anim = reduceAnim ? null : charAnims[i];
        let alpha = 1;

        if (anim) {
          const tVal = Math.min(1, (now - anim.start) / FADE_IN_DURATION);
          alpha = 1 - Math.pow(1 - tVal, 3);
          if (tVal >= 1) charAnims[i] = null;
        } else if (reduceAnim) {
          charAnims[i] = null;
        }

        ctx.save();
        const baseFont = isMathExpression ? FONT_MATH : FONT;
        ctx.font = g.index < activePrefixLength ? FONT_PREFIX : baseFont;
        ctx.globalAlpha = alpha;
        ctx.fillStyle = "#ffffff";
        ctx.fillText(getDisplayChar(g.ch, g.index), charX, textY);
        ctx.restore();
      }
    }

    if (pendingDeletes.length > 0) {
      const stillPending = [];
      for (const item of pendingDeletes) {
        if (now - item.deleteAt >= IME_GUARD_MS) {
          fallingChars.push({
            ch: item.ch,
            x: item.x,
            w: item.w,
            rot: item.rot,
            start: now,
          });
        } else {
          stillPending.push(item);
          ctx.fillStyle = "#ffffff";
          ctx.fillText(item.ch, item.x, textY);
        }
      }
      pendingDeletes = stillPending;
    }

    if (fallingChars.length > 0) {
      fallingChars = fallingChars.filter((item) => {
        const tVal = Math.min(1, (now - item.start) / FALL_OUT_DURATION);
        const ease = tVal * tVal;
        const alpha = 1 - ease;
        const offsetY = FALL_OFFSET * ease;
        const scale = 1 - 0.1 * ease;
        const angle = item.rot * ease;
        const pivotX = item.x + item.w / 2;
        const pivotY = centerY + offsetY;

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(pivotX, pivotY);
        ctx.rotate(angle);
        ctx.scale(scale, scale);
        ctx.fillStyle = "#ffffff";
        ctx.fillText(item.ch, -item.w / 2, textY - centerY);
        ctx.restore();

        return tVal < 1;
      });
    }

    if (isFocused) {
      const phase = ((now - lastBlinkReset) % 1100) / 1100;
      const caretAlpha = 0.5 + 0.5 * Math.cos(phase * Math.PI * 2);
      const cx = textOriginX + caretVisualX;

      ctx.save();
      ctx.globalAlpha = caretAlpha;
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.roundRect(
        cx - CARET_WIDTH / 2,
        centerY - 15,
        CARET_WIDTH,
        30,
        CARET_RADIUS,
      );
      ctx.fill();
      ctx.restore();
    }

    // Soft alpha fade on left/right inner edges using destination-out
    const fadeTop = OVERFLOW_Y;
    const fadeH = box.clientHeight;
    const leftFadeStart = 0;
    const leftFadeEnd = PAD_X;
    const rightFadeW = 24;

    ctx.save();
    ctx.globalCompositeOperation = "destination-out";

    const leftGrad = ctx.createLinearGradient(leftFadeStart, 0, leftFadeEnd, 0);
    leftGrad.addColorStop(0, "rgba(0, 0, 0, 1)");
    leftGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
    ctx.fillStyle = leftGrad;
    ctx.fillRect(0, fadeTop, leftFadeEnd, fadeH);

    const rightGrad = ctx.createLinearGradient(cssW - rightFadeW, 0, cssW, 0);
    rightGrad.addColorStop(0, "rgba(0, 0, 0, 0)");
    rightGrad.addColorStop(0.55, "rgba(0, 0, 0, 0.85)");
    rightGrad.addColorStop(1, "rgba(0, 0, 0, 1)");
    ctx.fillStyle = rightGrad;
    ctx.fillRect(cssW - rightFadeW, fadeTop, rightFadeW, fadeH);
    ctx.restore();

    rafId = requestAnimationFrame(draw);
  }

  function sync() {
    syncPrefixState();
    const nextDirectUrl = parseDirectUrl(proxy.value);
    if (nextDirectUrl !== directUrl) {
      directUrl = nextDirectUrl;
      targetEl?.classList.toggle("is-direct-url", Boolean(directUrl));
      if (directUrl && isPickerOpen) {
        closePicker();
      }
      syncTargetHeader();
    }
    const activeProvider =
      orderedProviders[activeProviderIdx] || orderedProviders[0];
    const nextIsMath = Boolean(
      !directUrl &&
      (isCalcCommand ||
        activeProvider?.id === "calc" ||
        (!activePrefixLength &&
          !manualProviderOverride &&
          SEARCH_ENGINE_IDS.has(activeProvider?.id) &&
          evaluateMathExpression(proxy.value.trim()))),
    );
    if (nextIsMath !== isMathExpression) {
      isMathExpression = nextIsMath;
      syncTargetHeader();
    }
    updateCharAnimations(performance.now());
    updateScrollAndCaretTarget();
    resetBlink();
  }

  function submitSearch() {
    const raw = proxy.value.trim();
    if (!raw) return;
    const matchedPrefix = resolvePrefixCommand(proxy.value);
    if (matchedPrefix) {
      const subQuery = matchedPrefix.restQuery.trim();
      if (!subQuery) return;
      if (matchedPrefix.provider.id === "calc") {
        const calc = evaluateMathExpression(subQuery);
        if (calc) copyCalculatorResult(calc.formatted);
        return;
      }
      const targetUrl =
        parseDirectUrl(subQuery) ||
        `${matchedPrefix.provider.url}${encodeURIComponent(subQuery)}`;
      openTargetUrl(targetUrl);
      return;
    }
    const provider = orderedProviders[activeProviderIdx] || orderedProviders[0];
    if (provider?.id === "calc") {
      const calc = evaluateMathExpression(raw);
      if (calc) copyCalculatorResult(calc.formatted);
      return;
    }
    const targetUrl =
      parseDirectUrl(raw) || `${provider.url}${encodeURIComponent(raw)}`;
    openTargetUrl(targetUrl);
  }

  const onWheelStep = (e, requireClosedAutocomplete = false) => {
    if (directUrl) return;
    if (
      requireClosedAutocomplete &&
      autocompleteItems.length > 0
    ) {
      return;
    }
    const delta =
      Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    e.preventDefault();
    openPicker();
    if (delta === 0) return;
    flashArrow(delta < 0 ? -1 : 1);

    if (Math.abs(delta) >= 50) {
      clearTimeout(wheelSnapTimer);
      targetScrollPos = Math.max(
        0,
        Math.min(
          orderedProviders.length - 1,
          Math.round(targetScrollPos) + Math.sign(delta),
        ),
      );
      applyReelPosition();
      clearTimeout(arrowAutoCloseTimer);
      arrowAutoCloseTimer = setTimeout(() => closePicker(), 1200);
    } else {
      targetScrollPos = Math.max(
        0,
        Math.min(orderedProviders.length - 1, targetScrollPos + delta / 72),
      );
      applyReelPosition();
      clearTimeout(wheelSnapTimer);
      clearTimeout(arrowAutoCloseTimer);
      wheelSnapTimer = setTimeout(() => {
        targetScrollPos = Math.round(targetScrollPos);
        applyReelPosition();
        arrowAutoCloseTimer = setTimeout(() => closePicker(), 1200);
      }, 110);
    }
  };

  targetEl?.addEventListener("mouseleave", () => {
    closePicker();
  });
  targetEl?.addEventListener("wheel", (e) => onWheelStep(e, false), {
    passive: false,
  });
  box.addEventListener("wheel", (e) => onWheelStep(e, true), {
    passive: false,
  });

  box.addEventListener("mousedown", (e) => {
    e.preventDefault();
    if (isPickerOpen) closePicker();
    isDragging = true;
    const idx = getCaretIndexFromClick(e.clientX);
    dragAnchorIdx = idx;
    proxy.focus();
    proxy.setSelectionRange(idx, idx);
    sync();
  });

  window.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    const idx = getCaretIndexFromClick(e.clientX);
    const start = Math.min(dragAnchorIdx, idx);
    const end = Math.max(dragAnchorIdx, idx);
    const dir = idx < dragAnchorIdx ? "backward" : "forward";
    proxy.setSelectionRange(start, end, dir);
    sync();
  });

  window.addEventListener("mouseup", () => {
    isDragging = false;
  });

  proxy.addEventListener("focus", () => {
    isFocused = true;
    const cfg = getSettings().search || {};
    warmAutocompleteCache({
      bookmarks: Boolean(cfg.autocomplete_bookmarks),
      history: Boolean(cfg.autocomplete_history),
    });
    sync();
    scheduleAutocomplete();
  });

  proxy.addEventListener("blur", () => {
    isFocused = false;
    closePicker();
    closeAutocomplete();
  });

  proxy.addEventListener("input", () => {
    manualProviderOverride = false;
    sync();
    scheduleAutocomplete();
  });

  proxy.addEventListener("keydown", (e) => {
    resetBlink();
    const isAutocompleteOpen = autocompleteItems.length > 0;

    if (e.key === "Tab" && isAutocompleteOpen && !isComposing) {
      e.preventDefault();
      const target =
        selectedSuggestionIdx >= 0
          ? autocompleteItems[selectedSuggestionIdx]
          : autocompleteItems[0];
      if (!target) return;
      if (target.type === "prefix") {
        applyPrefixProvider(target.providerId, `${target.prefix} `);
      } else if (target.type === "calculator") {
        const rawVal = target.copyValue || "";
        const filled = isCalcCommand ? `/calc ${rawVal}` : rawVal;
        proxy.value = filled;
        proxy.setSelectionRange(filled.length, filled.length);
        sync();
        scheduleAutocomplete();
      } else if (target.type !== "search") {
        const filled = target.displayUrl || target.url || "";
        proxy.value = filled;
        proxy.setSelectionRange(filled.length, filled.length);
        sync();
        scheduleAutocomplete();
      }
      return;
    }

    if ((e.key === "ArrowUp" || e.key === "ArrowDown") && isAutocompleteOpen) {
      e.preventDefault();
      const delta = e.key === "ArrowDown" ? 1 : -1;
      const count = autocompleteItems.length;
      selectedSuggestionIdx =
        selectedSuggestionIdx < 0
          ? delta > 0
            ? 0
            : count - 1
          : (selectedSuggestionIdx + delta + count) % count;
      selectionSource = "keyboard";
      updateAutocompleteSelection();
      return;
    }

    if (
      (e.key === "ArrowLeft" || e.key === "ArrowRight") &&
      (isPickerOpen || (e.ctrlKey && !e.altKey && !e.shiftKey)) &&
      !directUrl
    ) {
      e.preventDefault();
      openPicker();
      const dir = e.key === "ArrowRight" ? 1 : -1;
      stepProvider(dir);
      flashArrow(dir);
      clearTimeout(arrowAutoCloseTimer);
      arrowAutoCloseTimer = setTimeout(() => closePicker(), 1800);
      return;
    }

    if (e.key === "Enter" && !isComposing) {
      e.preventDefault();
      if (isPickerOpen) {
        activeProviderIdx = Math.max(
          0,
          Math.min(orderedProviders.length - 1, Math.round(targetScrollPos)),
        );
        targetScrollPos = activeProviderIdx;
        syncTargetHeader();
        closePicker();
        return;
      }
      if (isAutocompleteOpen && selectedSuggestionIdx >= 0) {
        const chosen = autocompleteItems[selectedSuggestionIdx];
        if (chosen?.type === "prefix") {
          applyPrefixProvider(chosen.providerId, `${chosen.prefix} `);
          return;
        }
        if (chosen?.type === "search") {
          submitSearch();
          return;
        }
        if (chosen?.type === "calculator") {
          copyCalculatorResult(chosen.copyValue);
          return;
        }
        if (chosen?.url) {
          openTargetUrl(chosen.url);
          return;
        }
      }
      submitSearch();
      return;
    }

    if (isPickerOpen && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      closePicker();
    }
  });

  proxy.addEventListener("compositionstart", () => {
    isComposing = true;
  });
  proxy.addEventListener("compositionend", () => {
    isComposing = false;
    sync();
  });
  document.addEventListener("selectionchange", () => {
    if (document.activeElement === proxy) sync();
  });

  autocompleteEl?.addEventListener("mouseleave", () => {
    if (selectionSource !== "mouse") return;
    selectedSuggestionIdx = -1;
    selectionSource = null;
    updateAutocompleteSelection();
  });

  stage?.addEventListener("click", (e) => {
    const target = e.target;
    if (
      !box.contains(target) &&
      !autocompleteEl?.contains(target) &&
      !rootEl.querySelector("#search_target")?.contains(target)
    ) {
      closeSystemSearch();
    }
  });

  const ro = new ResizeObserver(() => {
    if (!isOpen) return;
    layoutCanvas();
    updateScrollAndCaretTarget();
  });
  ro.observe(box);

  subscribe("search", (searchCfg) => {
    const nextDefault = searchCfg?.provider || SEARCH_ENGINES[0].id;
    if (nextDefault !== lastDefaultProviderId) {
      lastDefaultProviderId = nextDefault;
      if (!isTempPrefixProvider) {
        activeProviderIdx = findProviderIdx(nextDefault);
        targetScrollPos = activeProviderIdx;
        syncTargetHeader();
      }
    }
  });

  buildProviderReel();

  return {
    handleEscape() {
      if (isPickerOpen) {
        closePicker();
        return true;
      }
      return false;
    },
    onOpen({ preview = false } = {}) {
      layoutCanvas();
      measureItemOffsets();
      syncTargetHeader();
      lastPlaceholderSwitch = performance.now();
      placeholderMorph = null;
      if (!rafId) {
        rafId = requestAnimationFrame(draw);
      }
      if (!preview) {
        proxy.focus({ preventScroll: true });
        requestAnimationFrame(() => {
          if (isOpen) proxy.focus({ preventScroll: true });
        });
      }
    },
    onClose() {
      isFocused = false;
      isDragging = false;
      isComposing = false;
      proxy.value = "";
      proxy.blur();
      prevText = "";
      prevGraphemes = [];
      charAnims = [];
      charOffsetX = [];
      pendingDeletes = [];
      fallingChars = [];
      scrollTargetX = 0;
      scrollVisualX = 0;
      caretVisualX = 0;
      caretRawTargetX = 0;
      selVisualAlpha = 0;
      directUrl = null;
      isMathExpression = false;
      isCalcCommand = false;
      manualProviderOverride = false;
      activePrefixLength = 0;
      isTempPrefixProvider = false;
      const defaultIdx = orderedProviders.findIndex(
        (p) => p.id === lastDefaultProviderId,
      );
      activeProviderIdx = defaultIdx >= 0 ? defaultIdx : 0;
      targetScrollPos = activeProviderIdx;
      closePicker();
      syncTargetHeader();
      closeAutocomplete();
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    },
  };
}

function ensureOverlayMounted() {
  if (!overlayEl) {
    overlayEl = document.getElementById("search_overlay");
  }
  if (!overlayEl || overlayEl.dataset.mounted === "true") return overlayEl;

  overlayEl.innerHTML = overlayHtml;
  overlayEl.dataset.mounted = "true";
  translateDOM(overlayEl);
  renderIcons(overlayEl);

  const backdrop = overlayEl.querySelector("#search_overlay_backdrop");
  backdrop?.addEventListener("click", () => {
    closeSystemSearch();
  });

  engine = createSearchEngine(overlayEl);

  // Force reflow before removing preload so the first open animates smoothly
  void overlayEl.offsetWidth;
  overlayEl.classList.remove("preload");
  return overlayEl;
}

/**
 * Returns whether the integrated system search overlay is currently open.
 * @returns {boolean}
 */
export function isSystemSearchOpen() {
  return isOpen;
}

/**
 * Opens the integrated full-screen system search overlay.
 */
export function openSystemSearch({ preview = false } = {}) {
  if (!preview && !isSearchEnabled()) return;
  if (isOpen) {
    overlayEl?.classList.toggle("is-preview", Boolean(preview));
    return;
  }

  // Close competing full-screen panels before opening search (skip during Settings WYSIWYG preview)
  if (!preview) {
    window.wallpaperSwitcher?.close?.();
    const settingWrapper = document.getElementById("setting_wrapper");
    if (settingWrapper?.classList.contains("setting_wrapper_opened")) {
      document
        .getElementById("setting_close_btn")
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  }

  const el = ensureOverlayMounted();
  if (!el) return;

  resetNavigatingState();
  syncBackdropStyles();
  isOpen = true;
  el.classList.toggle("is-preview", Boolean(preview));
  el.classList.add("is-open");
  document.body.classList.add("search_overlay_ready", "search_overlay_opened");
  document
    .getElementById("action_buttons")
    ?.classList.add("search_overlay_opened");
  engine?.onOpen({ preview });
}

/**
 * Closes the integrated full-screen system search overlay.
 */
export function closeSystemSearch() {
  if (!isOpen) return;

  resetNavigatingState();
  isOpen = false;
  overlayEl?.classList.remove("is-open", "is-preview");
  document.body.classList.remove("search_overlay_opened");
  document
    .getElementById("action_buttons")
    ?.classList.remove("search_overlay_opened");
  engine?.onClose();
}

/**
 * Toggles the integrated full-screen system search overlay.
 */
export function toggleSystemSearch() {
  if (isOpen) {
    closeSystemSearch();
  } else {
    openSystemSearch();
  }
}

/**
 * Initializes the integrated system search trigger button, keyboard dismissal,
 * and reactive settings synchronization.
 */
export function initSystemSearch() {
  if (initialized) return;
  initialized = true;

  syncActionButtonVisibility();
  window.addEventListener("pageshow", resetNavigatingState);
  subscribe("search", () => {
    syncActionButtonVisibility();
    syncBackdropStyles();
  });

  const toggleBtn = document.getElementById("search_toggle_btn");
  toggleBtn?.addEventListener("click", () => {
    toggleSystemSearch();
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && isOpen) {
      e.preventDefault();
      if (engine?.handleEscape?.()) return;
      closeSystemSearch();
      return;
    }

    if (isOpen || !isSearchEnabled()) return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    if (e.key.length !== 1 || e.key === " ") return;

    const target = e.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest("input, textarea, select, [contenteditable]"))
    ) {
      return;
    }

    if (
      document
        .getElementById("setting_wrapper")
        ?.classList.contains("setting_wrapper_opened") ||
      document.querySelector(".wallpaper_switcher.active, .dialog_root") ||
      document
        .getElementById("widgets_container")
        ?.classList.contains("edit-mode")
    ) {
      return;
    }

    openSystemSearch();
  });
}
