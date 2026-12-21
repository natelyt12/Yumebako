import "./manage.css";
import { t, translateDOM } from "/src/core/i18n.js";
import { renderIcons } from "/src/core/icon.js";
import {
  showConfirm,
  showNotification,
  initButtons,
  setDropdownValue,
  closeAllDropdowns,
} from "/src/core/ui.js";
import { getSettings, subscribe } from "/src/core/storageHandler.js";
import {
  escapeHtml,
  formatMetaDetailRows,
} from "../metaFormatter.js";
import {
  getCardCustomizations,
} from "../../customize/state.js";
import { EFFECT_SETTING_KEYS } from "../../customize/catalog.js";
import { handleCardActionResult } from "../actionResultHandler.js";
import {
  normalizeCollectionOrdering,
  getCollectionItemGroup,
} from "/src/wallpaper/backend/sources/CollectionSource.js";

/**
 * manageGrid.js
 * ---------------------------------------------------------------------------
 * Layer 1 (UI) manage view of the Wallpaper Switcher, built from the card
 * logic of the pre-carousel `collectionUi.js`.
 *
 * Layout:
 *   - toolbar pinned above (collection only), detached from the scrolling grid;
 *   - body: 70/30 split — card grid on the left, selected card detail on the
 *     right. In select-many mode the detail pane hides and the grid fills it.
 *
 * Cards show three distinct states:
 *   - applied to the desktop: bright ring + a check in the caption;
 *   - selected for preview: the same bright ring, but no check;
 *   - selected in select-many mode: a numbered badge in the middle.
 *
 * Every mutation goes through `DataControl` (`setHardIndex`, `deleteCard`) as
 * the architecture requires; no direct database access here.
 */

/**
 * Render the "applied customizations" icon strip shared by the card caption and
 * the detail pane, so both stay visually consistent and share one markup path.
 *
 * @param {Array<{ id: string, icon: string, label: string }>} customs
 * @param {Object} options
 * @param {string}  options.containerClass - Class for the wrapper span.
 * @param {string}  options.itemClass      - Class for each icon item span.
 * @returns {string} HTML, or "" when there is nothing to show.
 */
function buildCustomizationIconsHtml(
  customs,
  { containerClass, itemClass },
) {
  if (!customs || customs.length === 0) return "";

  const items = customs
    .map(
      (custom) =>
        `<span class="${itemClass}"><i data-icon="${custom.icon}"></i></span>`,
    )
    .join("");

  return `<span class="${containerClass}">${items}</span>`;
}

export function createManageGrid({
  dataControl,
  sidebar = null,
  sources = [],
  onSelectSource,
  onUpload,
  onFetch,
  onApplied,
  onSettings,
}) {
  const el = document.createElement("div");
  el.className = "manage_view";
  const sourceOptionsHtml = sources
    .map(
      (source) =>
        `<option value="${escapeHtml(source.id)}" data-i18n="wallpaper_switcher.source.${escapeHtml(source.id)}">${escapeHtml(t(`wallpaper_switcher.source.${source.id}`, source.name))}</option>`,
    )
    .join("");
  el.innerHTML = `
        <aside class="manage_pane_sidebar" hidden>
            <div class="manage_sidebar_body"></div>
            <div class="manage_sidebar_footer" hidden></div>
        </aside>
        <div class="manage_toolbar" hidden>
            <div class="manage_toolbar_group">
                <div class="manage_source_picker"${sources.length <= 1 ? " hidden" : ""}>
                    <select class="native_select manage_source_select" id="manage_source_select">${sourceOptionsHtml}</select>
                </div>
                <button type="button" class="btn manage_toolbar_btn" data-manage-action="upload">
                    <i data-icon="upload"></i><span data-i18n="sp.api.collection.upload_btn">Tải lên ảnh / video</span>
                </button>
                <button type="button" class="btn manage_toolbar_btn" data-manage-action="fetch" hidden>
                    <i data-icon="arrowClockwise"></i><span data-i18n="wallpaper_switcher.get_new_image">Lấy ảnh mới</span>
                </button>
                <div class="wallpaper_switcher_loader manage_toolbar_loader is-hidden" aria-hidden="true">
                    <svg viewBox="25 25 50 50">
                        <circle r="20" cy="50" cx="50"></circle>
                    </svg>
                </div>
            </div>
            <div class="manage_toolbar_group">
                <button type="button" class="btn manage_toolbar_btn" data-manage-action="add-selected" hidden>
                    <i data-icon="star"></i><span data-i18n="sp.api.collection.add_selected">Thêm mục đã chọn vào bộ sưu tập</span>
                </button>
                <button type="button" class="btn manage_toolbar_btn" data-manage-action="delete-selected" data-variant="danger" hidden>
                    <i data-icon="bulkDelete"></i><span data-i18n="sp.api.collection.delete_selected">Xóa mục đã chọn</span>
                </button>
                <button type="button" class="btn manage_toolbar_btn" data-manage-action="select">
                    <i data-icon="selectMode"></i><span data-i18n="sp.api.collection.select_mode">Chọn nhiều</span>
                </button>
                <button type="button" class="btn manage_toolbar_btn" data-manage-action="cancel-select" hidden>
                    <i data-icon="close"></i><span data-i18n="sp.api.collection.cancel_select_mode">Hủy chọn</span>
                </button>
            </div>
        </div>
        <div class="manage_preview_toolbar">
            <button type="button" class="btn manage_toolbar_btn" data-manage-action="settings">
                <i data-icon="settings"></i><span></span>
            </button>
        </div>
        <div class="manage_body">
            <section class="manage_pane manage_pane_grid">
                <div class="manage_grid_empty" hidden>
                    <i data-icon="emptyCollection"></i>
                    <p></p>
                    <span></span>
                </div>
                <div class="manage_grid" role="list"></div>
                <div class="manage_scroll_sentinel" aria-hidden="true" hidden></div>
            </section>
            <aside class="manage_pane manage_pane_detail" aria-hidden="true"></aside>
        </div>
    `;

  const sidebarPaneEl = el.querySelector(".manage_pane_sidebar");
  const sidebarBodyEl = el.querySelector(".manage_sidebar_body");
  const sidebarFooterEl = el.querySelector(".manage_sidebar_footer");
  const bodyEl = el.querySelector(".manage_body");
  const gridEl = el.querySelector(".manage_grid");
  const paneGridEl = el.querySelector(".manage_pane_grid");
  const sentinelEl = el.querySelector(".manage_scroll_sentinel");
  const emptyEl = el.querySelector(".manage_grid_empty");
  const toolbarEl = el.querySelector(".manage_toolbar");
  const previewToolbarEl = el.querySelector(".manage_preview_toolbar");
  const detailEl = el.querySelector(".manage_pane_detail");
  const btnSelect = toolbarEl.querySelector('[data-manage-action="select"]');
  const btnCancelSelect = toolbarEl.querySelector(
    '[data-manage-action="cancel-select"]',
  );
  const btnSettings = previewToolbarEl.querySelector(
    '[data-manage-action="settings"]',
  );
  const sourcePickerEl = toolbarEl.querySelector(".manage_source_picker");
  const sourceSelectEl = toolbarEl.querySelector(".manage_source_select");
  const btnUpload = toolbarEl.querySelector('[data-manage-action="upload"]');
  const btnFetch = toolbarEl.querySelector('[data-manage-action="fetch"]');
  const loaderEl = toolbarEl.querySelector(".manage_toolbar_loader");
  const btnAddSelected = toolbarEl.querySelector(
    '[data-manage-action="add-selected"]',
  );
  const btnDeleteSelected = toolbarEl.querySelector(
    '[data-manage-action="delete-selected"]',
  );
  if (sourceSelectEl && dataControl.activeSourceId) {
    sourceSelectEl.value = dataControl.activeSourceId;
  }
  initButtons(toolbarEl);
  let sourceSwapToken = 0;
  let sourceSwapRaf = null;
  let isSourceSwapping = false;
  if (sourceSelectEl && sources.length > 1) {
    sourceSelectEl.addEventListener("change", async () => {
      const nextSourceId = sourceSelectEl.value;
      if (!nextSourceId || nextSourceId === dataControl.activeSourceId) return;

      const token = ++sourceSwapToken;
      if (sourceSwapRaf) {
        cancelAnimationFrame(sourceSwapRaf);
        sourceSwapRaf = null;
      }
      isSourceSwapping = true;
      bodyEl.classList.add("is-source-swapping");
      sidebarPaneEl?.classList.add("is-source-swapping");
      syncFetchState();

      try {
        await onSelectSource?.(nextSourceId);
      } finally {
        if (token === sourceSwapToken) {
          sourceSwapRaf = requestAnimationFrame(() => {
            sourceSwapRaf = null;
            if (token === sourceSwapToken) {
              isSourceSwapping = false;
              bodyEl.classList.remove("is-source-swapping");
              sidebarPaneEl?.classList.remove("is-source-swapping");
              syncFetchState();
            }
          });
        }
      }
    });
  }

  /** id → `CardItem` for the cards currently drawn. */
  const cardsById = new Map();
  /** id → card DOM element for in-place reuse across renders. */
  const cardElsById = new Map();
  /** Card picked for the detail pane (not necessarily the applied one). */
  let selectedId = null;
  /** Select-many mode: card clicks toggle membership instead of previewing. */
  let isSelectMode = false;
  /** Insertion-ordered membership; the badge number is the current position. */
  const selectedIds = new Set();
  /** Guards async detail renders so a stale one cannot overwrite a newer one. */
  let detailToken = 0;
  /** Coalesces the burst of events fired by one wallpaper switch into one pass. */
  let activeSyncScheduled = false;
  /** Rendered card ids that already exist in the personal collection. */
  let inCollectionIds = new Set();
  /** Guards async collection-membership refreshes. */
  let collectionToken = 0;

  // Thời gian chờ ổn định kích thước khung trước khi kiểm tra lại số thẻ hiển thị (ms).
  const RESIZE_DEBOUNCE_MS = 120;
  // Số hàng đệm thêm phía dưới viewport khi mở bảng hoặc khi cuộn tải thêm.
  const BUFFER_ROWS = 2;

  function getColumnCount() {
    const w = window.innerWidth;
    if (w <= 760) return 1;
    if (w <= 1000) return 2;
    return 3;
  }

  function computeInitialBatchSize() {
    const cols = getColumnCount();
    const gap = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rawWidth = paneGridEl.clientWidth;

    const hPad = Math.max(24, vw * 0.035) * 2;
    const contentWidth = Math.min(vw, 1800) - hPad;
    const estimatedGridWidth =
      cols === 1 ? contentWidth : (contentWidth - 24) * 0.7;

    const availWidth =
      rawWidth > 40 ? rawWidth - 24 : Math.max(320, estimatedGridWidth);
    const rawHeight = paneGridEl.clientHeight;
    const availHeight =
      rawHeight > 200
        ? Math.max(rawHeight - 14, vh - 190)
        : Math.max(320, vh - 190);

    const colWidth = (availWidth - gap * (cols - 1)) / cols;
    const cardHeight = colWidth * (10 / 16);
    const rows = Math.max(
      1,
      Math.floor((availHeight + gap) / (cardHeight + gap)) + BUFFER_ROWS,
    );
    return cols * rows;
  }

  let currentDisplayItems = [];
  let renderedCardCount = 0;
  let lastRenderedGroupId = null;
  let currentGroupCounts = new Map();
  let renderedLimit = computeInitialBatchSize();
  let lastRenderedSourceId = dataControl.activeSourceId;
  let resizeTimer = null;

  function getActiveGroupBy() {
    if (dataControl.activeSourceId !== "collection") return "none";
    return normalizeCollectionOrdering(getSettings().collectionConfig || {})
      .groupBy;
  }

  function buildGroupHeader(group, count) {
    const header = document.createElement("div");
    header.className = "manage_group_header";
    header.dataset.groupId = group.id;
    header.innerHTML = `<span class="manage_group_label">${escapeHtml(group.label)}</span><span class="manage_group_count">${count}</span>`;
    return header;
  }

  btnSelect.addEventListener("click", () => enterSelectMode());
  btnCancelSelect.addEventListener("click", () => exitSelectMode());
  btnSettings.addEventListener("click", () => onSettings?.());
  btnUpload.addEventListener("click", () => onUpload?.());
  btnFetch.addEventListener("click", () => onFetch?.());
  btnAddSelected.addEventListener("click", () => addSelectedToCollection());
  btnDeleteSelected.addEventListener("click", () => deleteSelected());

  function syncSentinel() {
    sentinelEl.hidden =
      gridEl.hidden || renderedCardCount >= currentDisplayItems.length;
  }

  function appendNextBatch() {
    const currentCount = renderedCardCount;
    if (currentCount >= currentDisplayItems.length) {
      syncSentinel();
      return;
    }
    const batchStep = getColumnCount() * 3;
    const nextLimit = Math.min(
      currentDisplayItems.length,
      currentCount + batchStep,
    );
    renderedLimit = Math.max(renderedLimit, nextLimit);

    const activeId = dataControl.activeCard?.id ?? null;
    const groupBy = getActiveGroupBy();
    const slice = currentDisplayItems.slice(currentCount, nextLimit);
    const frag = document.createDocumentFragment();
    slice.forEach((card) => {
      if (groupBy !== "none") {
        const group = getCollectionItemGroup(card, groupBy);
        if (group && group.id !== lastRenderedGroupId) {
          lastRenderedGroupId = group.id;
          frag.appendChild(
            buildGroupHeader(group, currentGroupCounts.get(group.id) || 0),
          );
        }
      }
      frag.appendChild(upsertCard(card, activeId));
    });
    gridEl.appendChild(frag);
    renderedCardCount += slice.length;
    if (isSelectMode) refreshMultiSelectionUI();
    syncSentinel();
  }

  const scrollObserver =
    typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(
          (entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
              appendNextBatch();
            }
          },
          { root: paneGridEl, rootMargin: "300px 0px" },
        )
      : null;
  scrollObserver?.observe(sentinelEl);

  const resizeObserver =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(() => {
            resizeTimer = null;
            const minBatch = computeInitialBatchSize();
            if (
              renderedLimit < minBatch &&
              renderedCardCount < currentDisplayItems.length
            ) {
              renderedLimit = minBatch;
              appendNextBatch();
            }
          }, RESIZE_DEBOUNCE_MS);
        })
      : null;
  resizeObserver?.observe(paneGridEl);

  /** Disable the "get new image" verb and show the toolbar spinner while fetching. */
  const syncFetchState = () => {
    const status = dataControl.status;
    const busy = Boolean(dataControl.isBusy || (status && status !== "idle"));
    if (btnFetch.disabled !== busy) btnFetch.disabled = busy;
    if (loaderEl) {
      const showLoader = !isSelectMode && (busy || isSourceSwapping);
      loaderEl.classList.toggle("is-hidden", !showLoader);
      loaderEl.setAttribute("aria-hidden", String(!showLoader));
    }
  };
  dataControl.on("state:change", syncFetchState);
  syncFetchState();

  translateDOM(el);
  renderIcons(el);

  /* ── Rendering ─────────────────────────────────────────────────────────── */

  /**
   * Compute the Manage Grid display order from `DataControl` items.
   * Non-collection sources (and Collection date mode) are ordered oldest-left to
   * newest-right in the carousel, so we reverse them here to put newest at the top.
   * @param {Array<Object>} items
   * @returns {Array<Object>}
   */
  function getGridItems(items) {
    if (!Array.isArray(items) || items.length === 0) return [];
    if (dataControl.activeSourceId !== "collection") {
      return [...items].reverse();
    }
    return [...items];
  }

  /** True when the cards already drawn match the current visible slice for `items`. */
  function gridMatchesItems() {
    const display = getGridItems(
      Array.isArray(dataControl.items) ? dataControl.items : [],
    );
    const visibleCount = Math.min(display.length, renderedLimit);
    const cardNodes = gridEl.querySelectorAll(".bg_coll_card");
    if (cardNodes.length !== visibleCount) return false;
    for (let i = 0; i < visibleCount; i++) {
      if (cardNodes[i]?.dataset?.id !== String(display[i].id)) return false;
    }
    return true;
  }

  const prefersReducedMotion = () =>
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true;

  const GRID_MOTION_EASE = "cubic-bezier(0.2, 0, 0, 1)";
  /** True once the grid has been painted, so its first paint stays static. */
  let gridHasPainted = false;

  /**
   * Enter + FLIP animation for the grid.
   * - A card that was not on screen rises/fades in (staggered for the first few).
   * - A card that moved (a neighbour was added, removed or re-sorted) slides to
   *   its new slot instead of teleporting.
   * Uses the Web Animations API so no inline styles/classes are left behind.
   *
   * @param {HTMLElement[]} cardElements
   * @param {Map<string, DOMRect>} previousRects
   */
  function animateCards(cardElements, previousRects) {
    let enterIndex = 0;
    cardElements.forEach((cardEl) => {
      const prevRect = previousRects.get(cardEl.dataset.id);

      if (!prevRect) {
        const delay = Math.min(enterIndex++, 10) * 20;
        cardEl.animate(
          [
            { opacity: 0, transform: "translateY(10px) scale(0.96)" },
            { opacity: 1, transform: "translateY(0) scale(1)" },
          ],
          {
            duration: 260,
            delay,
            easing: GRID_MOTION_EASE,
            fill: "backwards",
          },
        );
        return;
      }

      const nextRect = cardEl.getBoundingClientRect();
      const dx = prevRect.left - nextRect.left;
      const dy = prevRect.top - nextRect.top;
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;

      cardEl.animate(
        [
          { transform: `translate(${dx}px, ${dy}px)` },
          { transform: "translate(0, 0)" },
        ],
        { duration: 300, easing: GRID_MOTION_EASE },
      );
    });
  }

  /** Fade the given cards out and resolve once the leave transition ends. */
  function animateCardsOut(ids) {
    const wanted = new Set(ids.map(String));
    let found = 0;
    gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
      if (!wanted.has(cardEl.dataset.id)) return;
      cardEl.classList.add("is-removing");
      cardEl.style.pointerEvents = "none";
      found++;
    });
    if (found === 0 || prefersReducedMotion()) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, 250));
  }

  /** Undo a leave animation when the deletion did not go through. */
  function restoreCards(ids) {
    const wanted = new Set(ids.map(String));
    gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
      if (!wanted.has(cardEl.dataset.id)) return;
      cardEl.classList.remove("is-removing");
      cardEl.style.pointerEvents = "";
    });
  }

  function render() {
    const currentSourceId = dataControl.activeSourceId;
    if (currentSourceId !== lastRenderedSourceId) {
      lastRenderedSourceId = currentSourceId;
      renderedLimit = computeInitialBatchSize();
      paintedMarkIds = null;
      gridHasPainted = false;
      paneGridEl.scrollTop = 0;
    }

    const items = Array.isArray(dataControl.items)
      ? [...dataControl.items]
      : [];
    const displayItems = getGridItems(items);
    currentDisplayItems = displayItems;
    renderedLimit = Math.max(renderedLimit, computeInitialBatchSize());
    const visibleItems = displayItems.slice(0, renderedLimit);
    const activeId = dataControl.activeCard?.id ?? null;

    // FLIP: remember where the still-visible cards sat before the rebuild, so
    // they slide to their new slots instead of teleporting. Skipped on the very
    // first paint, where there is nothing to move away from.
    const useMotion = !prefersReducedMotion() && gridHasPainted;
    const previousRects = new Map();
    if (useMotion && !gridEl.hidden) {
      gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
        previousRects.set(cardEl.dataset.id, cardEl.getBoundingClientRect());
      });
    }

    cardsById.clear();
    // Membership is re-computed from the collection below; start clean so a
    // previously rendered source cannot leave stale stars behind.
    inCollectionIds = new Set();
    items.forEach((card) => cardsById.set(String(card.id), card));

    // Members removed by another surface (or by our own bulk delete) drop out.
    selectedIds.forEach((id) => {
      if (!cardsById.has(id)) selectedIds.delete(id);
    });

    if (items.length === 0 && isSelectMode) {
      isSelectMode = false;
      selectedIds.clear();
    }

    // Fresh open (or the previewed card disappeared): fall back to the applied
    // wallpaper, never to a selection remembered from an earlier session.
    if (!isSelectMode) {
      if (!selectedId || !cardsById.has(selectedId)) {
        selectedId =
          activeId != null
            ? String(activeId)
            : displayItems[0]
              ? String(displayItems[0].id)
              : null;
      }
      if (!cardsById.has(selectedId)) selectedId = null;
    }

    syncToolbar();
    refreshCollectionMarkers();

    if (items.length === 0) {
      syncEmptyCopy();
      emptyEl.hidden = false;
      gridEl.hidden = true;
      renderedCardCount = 0;
      lastRenderedGroupId = null;
      currentGroupCounts = new Map();
      syncSentinel();
      cardElsById.clear();
      gridEl.replaceChildren();
      gridHasPainted = true;
      renderDetail();
      return;
    }

    emptyEl.hidden = true;
    gridEl.hidden = false;

    const groupBy = getActiveGroupBy();
    currentGroupCounts = new Map();
    if (groupBy !== "none") {
      for (const card of displayItems) {
        const group = getCollectionItemGroup(card, groupBy);
        if (group) {
          currentGroupCounts.set(
            group.id,
            (currentGroupCounts.get(group.id) || 0) + 1,
          );
        }
      }
    }

    const visibleIds = new Set(visibleItems.map((card) => String(card.id)));
    // Drop DOM references for cards that are not currently mounted.
    for (const id of cardElsById.keys()) {
      if (!visibleIds.has(id)) cardElsById.delete(id);
    }

    const cardElements = visibleItems.map((card) =>
      upsertCard(card, activeId),
    );
    const desiredNodes = [];
    let currentGroupId = null;
    visibleItems.forEach((card, i) => {
      if (groupBy !== "none") {
        const group = getCollectionItemGroup(card, groupBy);
        if (group && group.id !== currentGroupId) {
          currentGroupId = group.id;
          desiredNodes.push(
            buildGroupHeader(group, currentGroupCounts.get(group.id) || 0),
          );
        }
      }
      desiredNodes.push(cardElements[i]);
    });
    renderedCardCount = cardElements.length;
    lastRenderedGroupId = currentGroupId;

    const currentChildren = gridEl.children;
    const sameOrder =
      currentChildren.length === desiredNodes.length &&
      desiredNodes.every((node, i) => currentChildren[i] === node);
    if (!sameOrder) {
      gridEl.replaceChildren(...desiredNodes);
    }

    if (useMotion) animateCards(cardElements, previousRects);
    syncSentinel();
    gridHasPainted = true;
    if (isSelectMode) refreshMultiSelectionUI();
    renderDetail();
  }

  /** Empty state wording follows the active source, like the carousel does. */
  function syncEmptyCopy() {
    const isCollection = dataControl.activeSourceId === "collection";
    const canGrow = Boolean(dataControl.activeSource?.canGrow);
    emptyEl.querySelector("p").textContent = t(
      "wallpaper_switcher.empty_title",
      "Chưa có hình nền nào",
    );
    emptyEl.querySelector("span").textContent = isCollection
      ? t(
          "wallpaper_switcher.empty_hint_collection",
          'Bấm nút "Tải lên ảnh / video" bên trên để thêm hình nền từ thiết bị của bạn',
        )
      : canGrow
        ? t(
            "wallpaper_switcher.empty_hint_remote",
            'Bấm nút "Lấy ảnh mới" bên dưới để bắt đầu quay hình nền',
          )
        : "";
  }

  /* ── Card ──────────────────────────────────────────────────────────────── */

  /**
   * Reuse an existing card DOM node when `card.id` is already mounted, patching
   * only changed classes, thumbnail, caption, or apply button state.
   *
   * @param {import("/src/wallpaper/backend/data/DataControl.js").CardItem} card
   * @param {string|null} activeId
   * @returns {HTMLElement}
   */
  function upsertCard(card, activeId) {
    const key = String(card.id);
    const existing = cardElsById.get(key);
    if (!existing) {
      const created = buildCard(card, activeId);
      renderIcons(created);
      cardElsById.set(key, created);
      return created;
    }

    const isActive = activeId != null && key === String(activeId);
    existing._card = card;
    existing.classList.toggle("bg_coll_card_active", isActive);
    existing.classList.toggle(
      "is-selected",
      !isSelectMode && key === selectedId,
    );

    const nextThumbUrl = card.thumbnailUrl || "";
    if (existing._thumbUrl !== nextThumbUrl) {
      existing._thumbUrl = nextThumbUrl;
      const currentThumb = existing.querySelector(".bg_coll_thumb");
      const nextThumb = buildThumb(card);
      if (currentThumb) {
        currentThumb.replaceWith(nextThumb);
        renderIcons(nextThumb);
      }
    }

    const info = existing.querySelector(".bg_coll_info");
    if (info) {
      const nextInfoHtml = buildInfoHtml(card, isActive);
      if (existing._infoHtml !== nextInfoHtml) {
        existing._infoHtml = nextInfoHtml;
        info.innerHTML = nextInfoHtml;
        renderIcons(info);
      }
    }

    existing._wasActive = isActive;

    return existing;
  }

  /**
   * @param {import("/src/wallpaper/backend/data/DataControl.js").CardItem} card
   * @param {string|null} activeId
   * @returns {HTMLElement}
   */
  function buildCard(card, activeId) {
    const isActive = activeId != null && String(card.id) === String(activeId);

    const cardEl = document.createElement("article");
    cardEl.className = "bg_coll_card";
    cardEl.dataset.id = String(card.id);
    cardEl.setAttribute("role", "listitem");
    cardEl.tabIndex = 0;
    cardEl._card = card;
    cardEl._thumbUrl = card.thumbnailUrl || "";
    cardEl._wasActive = isActive;
    if (isActive) cardEl.classList.add("bg_coll_card_active");
    if (!isSelectMode && String(card.id) === selectedId) {
      cardEl.classList.add("is-selected");
    }

    /* Thumbnail */
    const thumbWrapper = document.createElement("div");
    thumbWrapper.className = "bg_coll_thumb_wrapper";
    thumbWrapper.appendChild(buildThumb(card));

    /* Caption: check (when applied) + badge + resolution, size on the right. */
    const info = document.createElement("div");
    info.className = "bg_coll_info";
    const infoHtml = buildInfoHtml(card, isActive);
    cardEl._infoHtml = infoHtml;
    info.innerHTML = infoHtml;

    cardEl.append(thumbWrapper, info);

    cardEl.addEventListener("click", () => {
      const current = cardEl._card || card;
      if (isSelectMode) toggleMultiSelect(current.id);
      else selectCard(current.id);
    });
    cardEl.addEventListener("dblclick", () => {
      if (isSelectMode) return;
      const current = cardEl._card || card;
      applyCard(current);
    });
    cardEl.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      const current = cardEl._card || card;
      if (isSelectMode) toggleMultiSelect(current.id);
      else selectCard(current.id);
    });

    return cardEl;
  }

  const isVideoCard = (card) =>
    card?.mediaType === "video" || Boolean(card?.type?.includes("video"));

  function buildInfoHtml(card, isActive) {
    const isVideo = isVideoCard(card);
    const meta = dataControl.activeSource?.getMetaData?.(card) || {};
    const size = meta.size || "";
    const badge = isVideo ? "" : meta.badge || "";
    const inCollection = inCollectionIds.has(String(card.id));

    const tierPill = isVideo
      ? `<span class="bg_coll_pill bg_coll_pill_video"><i data-icon="videoBadge"></i><span>${escapeHtml(t("sp.api.collection.typeVideo", "Video"))}</span></span>`
      : badge
        ? `<span class="bg_coll_pill meta_badge" data-tier="${escapeHtml(badge)}">${escapeHtml(badge)}</span>`
        : "";

    const topHtml = tierPill
      ? `<div class="bg_coll_overlay_top">${tierPill}</div>`
      : "";

    const starHtml = inCollection
      ? `<span class="bg_coll_info_star"><i data-icon="starFill"></i></span>`
      : "";

    // Keep the check slot mounted so toggling `.bg_coll_card_active` animates
    // the check popping in while sliding the star smoothly to the right.
    const leftHtml = `<span class="bg_coll_info_left"><span class="bg_coll_active_slot" aria-hidden="true"><span class="bg_coll_active_check"><i data-icon="particleCheck"></i></span></span>${starHtml}</span>`;

    const customs = getCardCustomizations(card, isActive);
    const customsHtml = buildCustomizationIconsHtml(customs, {
      containerClass: "bg_coll_info_customs",
      itemClass: "bg_coll_info_custom_icon",
    });

    const rightHtml = `<span class="bg_coll_info_right">${customsHtml}${size ? `<span class="bg_coll_info_size">${escapeHtml(size)}</span>` : ""}</span>`;

    return `${topHtml}<div class="bg_coll_overlay_bottom">${leftHtml}${rightHtml}</div>`;
  }

  function buildThumb(card) {
    if (card.thumbnailUrl) {
      const img = document.createElement("img");
      img.className = "bg_coll_thumb";
      img.alt = card.title || "";
      img.loading = "lazy";
      img.decoding = "async";
      img.src = card.thumbnailUrl;
      img.addEventListener(
        "error",
        () => img.replaceWith(buildFallbackThumb(card)),
        {
          once: true,
        },
      );
      return img;
    }
    return buildFallbackThumb(card);
  }

  function buildFallbackThumb(card) {
    const box = document.createElement("div");
    box.className = "bg_coll_thumb bg_coll_no_thumb";
    box.innerHTML = `<i data-icon="${isVideoCard(card) ? "videoBadge" : "imageBadge"}"></i>`;
    return box;
  }

  /* ── Apply ("Set as wallpaper" on double-click) ───────────────────────── */

  function applyCard(card) {
    if (!card || String(dataControl.activeCard?.id) === String(card.id)) {
      return;
    }

    try {
      // Layer 2 owns the switch; the renderer listens for `card:hard`.
      const targetIndex = dataControl.items.findIndex(
        (item) => String(item.id) === String(card.id),
      );
      dataControl.setHardIndex(targetIndex);
      // The carousel strip does not know about grid-driven switches; ask the
      // owner to re-centre it on the card we just applied.
      onApplied?.(targetIndex);
      syncActiveCards(dataControl.activeCard?.id ?? null);
      selectCard(card.id);
    } catch (err) {
      console.error("[ManageGrid] Failed to apply card:", err);
      showNotification(
        t("sp.api.collection.apply_error", "Lỗi khi áp dụng hình nền"),
        "error",
      );
      syncActiveCards(dataControl.activeCard?.id ?? null);
    }
  }

  /**
   * Move the applied state from the old card to the new one without rebuilding
   * the grid.
   * @param {string|null} activeId
   */
  function syncActiveCards(activeId) {
    gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
      const card = cardsById.get(cardEl.dataset.id);
      if (!card) return;
      const isActive = activeId != null && String(card.id) === String(activeId);
      const wasActive = cardEl.classList.contains("bg_coll_card_active");
      const infoHtml = buildInfoHtml(card, isActive);
      const infoChanged = cardEl._infoHtml !== infoHtml;
      if (wasActive === isActive && !infoChanged) return;

      cardEl.classList.toggle("bg_coll_card_active", isActive);
      cardEl._wasActive = isActive;
      if (infoChanged) {
        const info = cardEl.querySelector(".bg_coll_info");
        if (info) {
          cardEl._infoHtml = infoHtml;
          info.innerHTML = infoHtml;
          renderIcons(info);
        }
      }
    });
  }

  /* ── Select-many mode ─────────────────────────────────────────────────── */

  const dockedMedia =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(min-width: 1361px)")
      : null;

  let dockedSourceId = null;
  function syncDockedSidebar({ force = false } = {}) {
    if (!sidebar || !sidebarPaneEl) return;
    const sourceId = dataControl.activeSourceId;
    const isWide = dockedMedia ? dockedMedia.matches : true;

    if (!isWide) {
      el.classList.toggle("has-docked-sidebar", Boolean(sidebar.viewFactories?.has(sourceId)));
      return;
    }

    if (sidebar.isOpen) {
      sidebar.close();
    }

    const alreadyMounted =
      !force &&
      dockedSourceId === sourceId &&
      !sidebarPaneEl.hidden &&
      sidebarBodyEl.childElementCount > 0;
    if (alreadyMounted) return;

    const mounted = sidebar.mountDocked(sourceId, {
      bodyEl: sidebarBodyEl,
      footerEl: sidebarFooterEl,
    });
    sidebarPaneEl.hidden = !mounted;
    el.classList.toggle("has-docked-sidebar", mounted);
    dockedSourceId = mounted ? sourceId : null;
  }

  const onDockedMediaChange = () => {
    if (dockedMedia?.matches) {
      syncDockedSidebar({ force: true });
    }
  };
  dockedMedia?.addEventListener("change", onDockedMediaChange);

  /** Keep the toolbar in step with the source, the mode and the selection. */
  function syncToolbar() {
    syncDockedSidebar();
    const source = dataControl.activeSource;
    const isCollection = dataControl.activeSourceId === "collection";
    const canGrow = Boolean(source?.canGrow);
    const hasSettings = isCollection || Boolean(source?.hasProviderSettings);
    const canDelete =
      isCollection ||
      (Array.isArray(source?.actions) &&
        source.actions.some(
          (action) =>
            action.id === "removeFromCarousel" || action.id === "delete",
        ));
    const canSelect = canDelete;

    if (isSelectMode && !canSelect) {
      isSelectMode = false;
      selectedIds.clear();
    }

    // Every managed source gets the toolbar; only the verbs differ.
    toolbarEl.hidden = false;
    el.classList.toggle("is-select-mode", isSelectMode);

    btnSelect.hidden = isSelectMode || !canSelect;
    btnCancelSelect.hidden = !isSelectMode;
    if (sourcePickerEl) {
      sourcePickerEl.hidden = isSelectMode || sources.length <= 1;
    }
    if (sourceSelectEl && dataControl.activeSourceId) {
      setDropdownValue(sourceSelectEl, dataControl.activeSourceId);
    }
    btnSettings.hidden = isSelectMode || !hasSettings;
    previewToolbarEl.hidden = isSelectMode || !hasSettings;
    btnUpload.hidden = isSelectMode || !isCollection;
    btnFetch.hidden = isSelectMode || isCollection || !canGrow;
    btnDeleteSelected.hidden = !isSelectMode;
    syncFetchState();

    // Bulk "add to collection" only makes sense for sources that can store
    // items (history / infinite sources), never for the collection itself.
    const canAddToCollection =
      Array.isArray(source?.actions) &&
      source.actions.some((action) => action.id === "add");
    btnAddSelected.hidden = !isSelectMode || !canAddToCollection;

    const settingsLabel = t("wallpaper_switcher.extra_settings", {
      source: source?.name || "",
    });
    const settingsSpan = btnSettings.querySelector("span");
    if (settingsSpan && settingsSpan.textContent !== settingsLabel) {
      settingsSpan.textContent = settingsLabel;
    }

    const fetchLabel =
      source?.moreLabel || t("wallpaper_switcher.get_new_image");
    const fetchSpan = btnFetch.querySelector("span");
    if (fetchSpan && fetchSpan.textContent !== fetchLabel) {
      fetchSpan.textContent = fetchLabel;
    }

    const count = selectedIds.size;
    btnDeleteSelected.disabled = count === 0;
    const label =
      count > 0
        ? t("sp.api.collection.delete_selected_count", { count })
        : t("sp.api.collection.delete_selected");
    const span = btnDeleteSelected.querySelector("span");
    if (span && span.textContent !== label) span.textContent = label;

    if (!btnAddSelected.hidden) {
      btnAddSelected.disabled = count === 0;
      const addLabel =
        count > 0
          ? t("sp.api.collection.add_selected_count", { count })
          : t("sp.api.collection.add_selected");
      const addSpan = btnAddSelected.querySelector("span");
      if (addSpan && addSpan.textContent !== addLabel) {
        addSpan.textContent = addLabel;
      }
    }
  }

  function enterSelectMode() {
    if (isSelectMode) return;
    isSelectMode = true;
    selectedId = null;
    selectedIds.clear();
    detailEl.setAttribute("aria-hidden", "true");
    detailEl.replaceChildren();
    gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
      cardEl.classList.remove("is-selected");
    });
    syncToolbar();
  }

  function exitSelectMode() {
    if (!isSelectMode) return;
    isSelectMode = false;
    selectedIds.clear();
    gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
      cardEl.classList.remove("is-multi-selected");
      cardEl.querySelector(".bg_coll_select_index")?.remove();
    });

    // Come back to the applied wallpaper's details.
    selectedId =
      dataControl.activeCard?.id != null
        ? String(dataControl.activeCard.id)
        : null;
    gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
      cardEl.classList.toggle("is-selected", cardEl.dataset.id === selectedId);
    });

    syncToolbar();
    renderDetail();
  }

  function toggleMultiSelect(id) {
    const key = String(id);
    if (selectedIds.has(key)) selectedIds.delete(key);
    else selectedIds.add(key);
    refreshMultiSelectionUI();
    syncToolbar();
  }

  /** Number the selected cards 1..n (insertion order) and draw the badge. */
  function refreshMultiSelectionUI() {
    const orderById = new Map();
    let order = 1;
    for (const id of selectedIds) {
      orderById.set(id, order++);
    }
    gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
      const badgeNum = orderById.get(cardEl.dataset.id);
      const isSelected = badgeNum !== undefined;
      cardEl.classList.toggle("is-multi-selected", isSelected);

      const thumb = cardEl.querySelector(".bg_coll_thumb_wrapper");
      let badge = cardEl.querySelector(".bg_coll_select_index");
      if (!isSelected) {
        badge?.remove();
        return;
      }

      if (!badge && thumb) {
        badge = document.createElement("span");
        badge.className = "bg_coll_select_index";
        thumb.appendChild(badge);
      }
      const nextText = String(badgeNum);
      if (badge && badge.textContent !== nextText) {
        badge.textContent = nextText;
      }
    });
  }

  /* ── Collection membership (star marker + bulk add) ───────────────────── */

  /** Cards that already had a star at the last marker pass (animation baseline). */
  let paintedMarkIds = null;

  /**
   * Fetch the collection once, mark which rendered cards already live in it,
   * then diff-update only captions whose collection star changed.
   */
  async function refreshCollectionMarkers() {
    const token = ++collectionToken;
    const source = dataControl.activeSource;
    const supportsAdd =
      Array.isArray(source?.actions) &&
      source.actions.some((action) => action.id === "add");

    if (!supportsAdd) {
      inCollectionIds = new Set();
      paintedMarkIds = null;
      return;
    }

    let idSet = null;
    try {
      idSet = await dataControl.getCollectionIdSet();
    } catch (err) {
      console.error("[ManageGrid] Failed to read collection:", err);
      return;
    }

    if (token !== collectionToken) return;

    const prev = inCollectionIds;
    const next = new Set();
    const changedIds = new Set();
    cardsById.forEach((card, id) => {
      const inColl = idSet.has(id) || idSet.has(String(card.id));
      if (inColl) next.add(id);
      if (inColl !== prev.has(id)) {
        changedIds.add(id);
      }
    });

    // Only stars that just appeared get the pop; the first pass has no
    // baseline, so opening the grid stays calm.
    const justMarked = paintedMarkIds
      ? [...next].filter((id) => !paintedMarkIds.has(id))
      : [];
    inCollectionIds = next;
    paintedMarkIds = next;

    if (changedIds.size > 0) {
      patchCardInfo(changedIds);
    }
    animateCollectionMarks(justMarked);
  }

  /** One-shot pop on the stars that just appeared (card saved to collection). */
  function animateCollectionMarks(ids) {
    if (ids.length === 0 || prefersReducedMotion()) return;

    const wanted = new Set(ids.map(String));
    gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
      if (!wanted.has(cardEl.dataset.id)) return;
      const star = cardEl.querySelector(".bg_coll_info_star");
      if (!star) return;
      star.classList.add("is-just-added");
      star.addEventListener(
        "animationend",
        () => star.classList.remove("is-just-added"),
        { once: true },
      );
    });
  }

  /** Repaint captions from the current active + stored state (optionally scoped to `onlyIds`). */
  function patchCardInfo(onlyIds = null) {
    const activeId = dataControl.activeCard?.id ?? null;
    const targets = onlyIds
      ? [...onlyIds].map((id) => cardElsById.get(id)).filter(Boolean)
      : gridEl.querySelectorAll(".bg_coll_card");

    targets.forEach((cardEl) => {
      const card = cardsById.get(cardEl.dataset.id);
      if (!card) return;
      const isActive = activeId != null && String(card.id) === String(activeId);
      const info = cardEl.querySelector(".bg_coll_info");
      if (!info) return;
      const infoHtml = buildInfoHtml(card, isActive);
      if (cardEl._infoHtml !== infoHtml) {
        cardEl._infoHtml = infoHtml;
        info.innerHTML = infoHtml;
        renderIcons(info);
      }
    });
  }

  /** Bulk "add to collection" for the current multi-selection. */
  async function addSelectedToCollection() {
    if (!isSelectMode || selectedIds.size === 0) return;

    const source = dataControl.activeSource;
    const cards = [...selectedIds]
      .map((id) => cardsById.get(id))
      .filter(Boolean);
    if (cards.length === 0) return;

    btnAddSelected.disabled = true;
    try {
      const { addedCount, failedCount } = await dataControl.addCardsToCollection(
        cards,
        source,
      );
      if (addedCount > 0) {
        showNotification(
          t("sp.api.collection.add_selected_success", { count: addedCount }),
          "success",
        );
      } else if (failedCount > 0) {
        showNotification(t("sp.api.collection.add_error"), "error");
      }
      await refreshCollectionMarkers();
    } catch (err) {
      console.error("[ManageGrid] Bulk add to collection failed:", err);
      showNotification(t("sp.api.collection.add_error"), "error");
    } finally {
      btnAddSelected.disabled = false;
    }
  }

  async function deleteSelected() {
    if (!isSelectMode || selectedIds.size === 0) return;

    const ids = [...selectedIds];
    const count = ids.length;
    const activeId =
      dataControl.activeCard?.id != null
        ? String(dataControl.activeCard.id)
        : null;

    const selectedCards = ids.map((id) => cardsById.get(id)).filter(Boolean);

    const customizedCards = selectedCards.filter((c) => {
      const isActive = activeId != null && String(c.id) === activeId;
      return getCardCustomizations(c, isActive).length > 0;
    });

    const hasCustomizedCards = customizedCards.length > 0;

    const msg = hasCustomizedCards
      ? t(
          "sp.api.collection.bulk_delete_customized_confirm_msg",
          "Một hoặc nhiều hình nền hiện đang sử dụng các tùy chỉnh hình nền, bạn có chắc chắn muốn xóa không?",
        )
      : t("sp.api.collection.bulk_delete_confirm_msg", { count });

    const thumbGrid = hasCustomizedCards
      ? buildBulkDeleteThumbGrid(customizedCards)
      : null;

    const confirmed = await showConfirm(msg, {
      title: t("sp.api.collection.bulk_delete_confirm_title"),
      okText: t("sp.api.collection.delete_btn"),
      isDanger: true,
      anchor: btnDeleteSelected,
      content: thumbGrid,
      width: hasCustomizedCards ? "420px" : "380px",
    });
    if (!confirmed) return;

    // One batched delete: a single DB write + one persisted list, mirroring
    // the batched upload path instead of deleting card by card.
    const indices = ids
      .map((id) =>
        dataControl.items.findIndex((card) => String(card.id) === id),
      )
      .filter((index) => index >= 0);
    if (indices.length === 0) return;

    // Leave select mode first so the re-render triggered by `card:deleted` does
    // not re-add number badges to the remaining cards.
    exitSelectMode();

    // Play the leave animation, then delete. The `card:deleted` event rebuilds
    // the grid and the FLIP pass slides the remaining cards into the gap.
    await animateCardsOut(ids);
    const ok = await dataControl.deleteCards(indices);
    if (!ok) {
      restoreCards(ids);
      return;
    }

    if (
      activeId != null &&
      ids.includes(activeId) &&
      dataControl.items.length
    ) {
      dataControl.setHardIndex(dataControl.currentIndex);
    }
  }

  /**
   * Builds a 3x3 thumbnail grid element previewing the selected customized wallpapers for deletion.
   *
   * @param {Array<Object>} cards
   * @returns {HTMLElement}
   */
  function buildBulkDeleteThumbGrid(cards) {
    const grid = document.createElement("div");
    grid.className = "dialog_thumb_grid";

    const maxSlots = 9;
    const total = cards.length;
    const showMore = total > maxSlots;
    const displayCards = showMore
      ? cards.slice(0, maxSlots - 1)
      : cards.slice(0, maxSlots);

    displayCards.forEach((card) => {
      const item = document.createElement("div");
      item.className = "dialog_thumb_item";

      if (card.thumbnailUrl) {
        const img = document.createElement("img");
        img.src = card.thumbnailUrl;
        img.alt = card.title || "";
        img.loading = "lazy";
        img.decoding = "async";
        item.appendChild(img);
      } else {
        item.innerHTML = `<i data-icon="${isVideoCard(card) ? "videoBadge" : "imageBadge"}"></i>`;
      }

      grid.appendChild(item);
    });

    if (showMore) {
      const moreItem = document.createElement("div");
      moreItem.className = "dialog_thumb_item dialog_thumb_more";
      const remaining = total - (maxSlots - 1);
      moreItem.textContent = `+${remaining}`;
      grid.appendChild(moreItem);
    }

    return grid;
  }

  /* ── Selection & detail pane ──────────────────────────────────────────── */

  function selectCard(id) {
    const nextId = String(id);
    if (selectedId === nextId) return;
    selectedId = nextId;

    gridEl.querySelectorAll(".bg_coll_card").forEach((cardEl) => {
      cardEl.classList.toggle("is-selected", cardEl.dataset.id === nextId);
    });
    renderDetail();
  }

  /**
   * Collapse the burst of events fired by a single wallpaper switch (`card:hard`
   * followed by the renderer persisting five effect keys) into one in-place
   * pass on the next microtask: repaint the applied markers/apply buttons and
   * refresh the detail pane once, instead of rebuilding the grid several times.
   */
  function scheduleActiveSync() {
    if (activeSyncScheduled) return;
    activeSyncScheduled = true;
    queueMicrotask(() => {
      activeSyncScheduled = false;
      syncActiveCards(dataControl.activeCard?.id ?? null);
      renderDetail();
    });
  }

  async function renderDetail() {
    const token = ++detailToken;
    // Select-many mode has no preview: the pane keeps its space but is cleared.
    if (isSelectMode) {
      detailEl.setAttribute("aria-hidden", "true");
      detailEl.replaceChildren();
      return;
    }

    const card = selectedId ? cardsById.get(selectedId) : null;

    if (!card) {
      detailEl.setAttribute("aria-hidden", "true");
      detailEl.innerHTML = `<p class="manage_detail_hint">${escapeHtml(
        t("wallpaper_switcher.manage_pick_hint"),
      )}</p>`;
      return;
    }

    const actions = await buildDetailActions(card);
    if (token !== detailToken) return;

    detailEl.removeAttribute("aria-hidden");
    detailEl.replaceChildren(
      buildDetailPreview(card),
      buildDetailList(card),
      actions,
    );
    renderIcons(detailEl);
  }

  function buildDetailPreview(card) {
    const figure = document.createElement("div");
    figure.className = "manage_detail_figure";

    if (card.thumbnailUrl) {
      const img = document.createElement("img");
      img.src = card.thumbnailUrl;
      img.alt = card.title || "";
      img.decoding = "async";
      figure.appendChild(img);
    } else {
      const box = document.createElement("div");
      box.className = "bg_coll_no_thumb";
      box.innerHTML = `<i data-icon="${isVideoCard(card) ? "videoBadge" : "imageBadge"}"></i>`;
      figure.appendChild(box);
    }

    return figure;
  }

  function buildDetailList(card) {
    const source = dataControl.activeSource;
    const details =
      typeof source?.getMetaDetails === "function"
        ? formatMetaDetailRows(source.getMetaDetails(card))
        : [];
    const meta = source?.getMetaData?.(card) || {};

    const list = document.createElement("div");
    list.className = "manage_detail_list";

    // Compatibility fallback for sources that do not describe their cards.
    const rows =
      details.length > 0
        ? details
        : [
            ...(isVideoCard(card) || !meta.resolution
              ? []
              : [
                  {
                    label: t("sp.meta.resolution", "Độ phân giải"),
                    value: meta.resolution,
                  },
                ]),
            ...(meta.size
              ? [
                  {
                    label: t("sp.meta.filesize", "Dung lượng"),
                    value: meta.size,
                  },
                ]
              : []),
            {
              label: t("sp.meta.source", "Nguồn ảnh"),
              value: source?.name || "",
            },
          ];

    // Thêm dòng "Tùy chỉnh đang áp dụng" với các icon tương ứng
    const activeId = dataControl.activeCard?.id ?? null;
    const isActive = activeId != null && String(card.id) === String(activeId);
    const customs = getCardCustomizations(card, isActive);

    const customsValHtml =
      customs.length > 0
        ? buildCustomizationIconsHtml(customs, {
            containerClass: "manage_detail_custom_icons",
            itemClass: "manage_detail_custom_icon",
          })
        : `<span class="manage_detail_no_customs">${escapeHtml(
            t("sp.meta.no_customizations", "Không có"),
          )}</span>`;

    rows.push({
      label: t("sp.meta.applied_customizations", "Tùy chỉnh đang áp dụng"),
      value: customsValHtml,
      html: true,
    });

    rows.forEach((item) => {
      if (!item || (!item.value && !item.html)) return;

      const row = document.createElement("div");
      row.className = `meta_detail_row${item.stacked ? " is-stacked" : ""}`;

      const label = document.createElement("span");
      label.className = "meta_label";
      label.textContent = item.label;

      const value = document.createElement("span");
      value.className = "meta_value";
      if (item.html) value.innerHTML = item.value;
      else value.textContent = item.value;

      row.append(label, value);
      list.appendChild(row);
    });

    return list;
  }

  async function buildDetailActions(card) {
    const source = dataControl.activeSource;
    const available = source?.actions || [];
    const context = { source, dataControl };
    const findAction = (id) => available.find((action) => action.id === id);

    const entries = [];
    const consider = async (action) => {
      if (!action) return;
      if (action.isAvailable && action.isAvailable(card, context) === false) {
        return;
      }
      let resolved = null;
      if (typeof action.resolveState === "function") {
        try {
          resolved = await action.resolveState(card, context);
        } catch (err) {
          console.error("[ManageGrid] resolveState failed:", err);
          resolved = null;
        }
      }
      entries.push({ action, resolved });
    };

    // Fixed order, laid out as a 2x2 grid: download / source on top,
    // add-to-collection / delete underneath.
    await consider(findAction("download"));
    await consider(findAction("source"));
    await consider(findAction("add"));
    await consider(findAction("remove") || findAction("removeFromCarousel"));

    const row = document.createElement("div");
    row.className = "manage_detail_actions";

    const isActive =
      dataControl.activeCard?.id != null &&
      String(dataControl.activeCard.id) === String(card.id);
    const applyBtn = document.createElement("button");
    applyBtn.type = "button";
    applyBtn.className = "btn manage_detail_action is-wide";
    applyBtn.innerHTML = `<i data-icon="${isActive ? "particleCheck" : "imageBadge"}"></i><span></span>`;
    applyBtn.querySelector("span").textContent = isActive
      ? t("sp.api.collection.currentWallpaper", "Đã đặt")
      : t("sp.api.collection.setWallpaper", "Đặt làm nền");
    applyBtn.disabled = isActive;
    applyBtn.addEventListener("click", () => applyCard(card));
    row.appendChild(applyBtn);

    const isOdd = entries.length % 2 === 1;

    entries.forEach(({ action, resolved }, index) => {
      const label = t(
        resolved?.labelKey ?? action.labelKey,
        resolved?.fallback ?? action.fallback ?? action.id,
      );
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn manage_detail_action";
      if (isOdd && index === entries.length - 1) btn.classList.add("is-wide");
      if (action.danger) btn.dataset.variant = "danger";
      if (resolved?.hold ?? action.hold) btn.dataset.hold = "";
      btn.innerHTML = `<i data-icon="${resolved?.icon ?? action.icon}"></i><span></span>`;
      btn.querySelector("span").textContent = label;

      btn.addEventListener("click", async () => {
        const result = await runDetailAction(action, card, btn);
        if (action.id === "add" && result?.ok !== false) {
          // Real-time: repaint the caption star, then flip the button
          // between add <-> remove from collection.
          await refreshCollectionMarkers();
          renderDetail();
        }
      });
      row.appendChild(btn);
    });

    initButtons(row);
    return row;
  }

  async function runDetailAction(action, card, triggerBtn) {
    const isDelete =
      action.id === "remove" || action.id === "removeFromCarousel";

    if (!isDelete) {
      try {
        const result = await action.run(card, {
          source: dataControl.activeSource,
          dataControl,
        });
        handleCardActionResult(action.id, result, card);
        return result;
      } catch (err) {
        console.error(`[ManageGrid] Action [${action.id}] failed:`, err);
        if (action.id === "add") {
          showNotification(
            t("sp.api.collection.add_error", "Lỗi khi thêm vào bộ sưu tập"),
            "error",
          );
        } else if (action.id === "download") {
          showNotification(
            t(
              "sp.api.collection.download_error",
              "Không tìm thấy dữ liệu ảnh để tải",
            ),
            "error",
          );
        }
        return { ok: false, error: err };
      }
    }

    const index = dataControl.items.findIndex(
      (item) => String(item.id) === String(card.id),
    );
    if (index < 0) return;

    const wasActive = String(dataControl.activeCard?.id) === String(card.id);
    if (wasActive) selectedId = null;

    // Play the leave animation, then delete. `card:deleted` re-renders the grid
    // (with a FLIP slide for the cards closing the gap).
    const cardKey = String(card.id);
    await animateCardsOut([cardKey]);

    // `preserveCursor` keeps the desktop card in place when a different card is
    // removed (DataControl otherwise jumps to the deletion neighbourhood).
    const ok = await dataControl.deleteCard(index, { preserveCursor: true });
    if (!ok) {
      restoreCards([cardKey]);
      return;
    }

    if (wasActive && dataControl.items.length > 0) {
      dataControl.setHardIndex(dataControl.currentIndex);
    }
  }

  /* ── Lifecycle ────────────────────────────────────────────────────────── */

  const onItemsChanged = () => render();
  // The applied wallpaper or its effects can also change from outside the grid
  // (carousel settling, the renderer persisting the new card's effects). Patch
  // the already-drawn cards in place instead of rebuilding the grid: a rebuild
  // replaces the hovered "Set as wallpaper" overlay (restarting its slide-in)
  // and re-creates the detail pane several times for a single switch. Only fall
  // back to a full render when the visual order actually changed.
  const onActiveChanged = () => scheduleActiveSync();
  const onEffectsChanged = () => {
    if (!gridMatchesItems()) {
      render();
      return;
    }
    scheduleActiveSync();
  };

  const effectUnsubs = EFFECT_SETTING_KEYS.map((key) =>
    subscribe(key, onEffectsChanged),
  );

  dataControl.on("card:added", onItemsChanged);
  dataControl.on("card:deleted", onItemsChanged);
  // Ordering settings (Collection sort mode) re-emit the loaded window.
  dataControl.on("cards:loaded", onItemsChanged);
  dataControl.on("card:hard", onActiveChanged);
  dataControl.on("card:effects_changed", onEffectsChanged);

  render();

  return {
    el,
    refresh: render,
    destroy() {
      // Unsubscribe only: the DOM must survive the panel's slide-out animation.
      // `performCloseSubmenu` clears `.submenu_body` once the motion is over.
      closeAllDropdowns();
      dockedMedia?.removeEventListener("change", onDockedMediaChange);
      sidebar?.unmountDocked?.();
      dockedSourceId = null;
      sourceSwapToken++;
      if (sourceSwapRaf) {
        cancelAnimationFrame(sourceSwapRaf);
        sourceSwapRaf = null;
      }
      clearTimeout(resizeTimer);
      resizeTimer = null;
      scrollObserver?.disconnect();
      resizeObserver?.disconnect();
      effectUnsubs.forEach((unsub) => unsub());
      dataControl.off("card:added", onItemsChanged);
      dataControl.off("card:deleted", onItemsChanged);
      dataControl.off("cards:loaded", onItemsChanged);
      dataControl.off("card:hard", onActiveChanged);
      dataControl.off("card:effects_changed", onEffectsChanged);
      dataControl.off("state:change", syncFetchState);
      cardsById.clear();
      cardElsById.clear();
    },
  };
}
