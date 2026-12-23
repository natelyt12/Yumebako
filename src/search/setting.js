import "./setting.css";
import { getSettings, saveSettings, subscribe } from "/src/core/storageHandler.js";
import { EventBus } from "/src/core/eventBus.js";
import { EVENTS } from "/src/core/events.js";
import { createSlider } from "/src/core/ui.js";
import {
  PERMISSION_STATUS,
  hasPermission,
  requestPermission,
} from "/src/core/permissions.js";
import { SEARCH_ENGINES } from "./core/providers.js";
import { openSystemSearch, closeSystemSearch } from "./integrated/search.js";
import {
  DEFAULT_AUTOCOMPLETE_LIMIT,
  MAX_AUTOCOMPLETE_LIMIT,
  MIN_AUTOCOMPLETE_LIMIT,
} from "./core/autocomplete.js";

/**
 * Update a single key inside `search` and keep `widgets.search.enabled` synchronized
 * when search mode or enabled state changes.
 * @param {string} key
 * @param {any} value
 */
function saveSearchSetting(key, value) {
  const settings = getSettings();
  const nextSearch = {
    ...settings.search,
    [key]: value,
  };
  const nextWidgets = {
    ...settings.widgets,
    search: {
      ...settings.widgets?.search,
      enabled: nextSearch.enabled !== false && nextSearch.mode === "widget",
    },
  };
  if (key === "mode" && value === "widget" && nextWidgets.enabled === false) {
    nextWidgets.enabled = true;
  }
  saveSettings({
    search: nextSearch,
    widgets: nextWidgets,
  });
}

let sidebarFlipTimer = null;

/**
 * Moves the single Search sidebar tab between the top App nav group ("integrated")
 * and the bottom Widgets nav group ("widget"), preserving its active state.
 * @param {{ animate?: boolean }} [options]
 */
export function syncSearchSidebarPlacement({ animate = false } = {}) {
  const searchTab = document.querySelector('.nav_item[data-tab="search"]');
  const appNav = document.getElementById("setting_nav_app");
  const widgetsNav = document.getElementById("setting_nav_widgets");
  if (!searchTab || !appNav || !widgetsNav) return;

  const settings = getSettings();
  const mode = settings.search?.mode || "integrated";
  const isWidgetMode = mode === "widget";
  const targetParent = isWidgetMode ? widgetsNav : appNav;
  const isChangingGroup = searchTab.parentElement !== targetParent;

  const firstRect =
    animate && isChangingGroup ? searchTab.getBoundingClientRect() : null;
  const group1 = appNav.closest(".nav_group");
  const group2 = widgetsNav.closest(".nav_group");
  const g1FirstH =
    firstRect && group1 ? group1.getBoundingClientRect().height : 0;
  const g2FirstH =
    firstRect && group2 ? group2.getBoundingClientRect().height : 0;

  if (firstRect) {
    clearTimeout(sidebarFlipTimer);
    searchTab.style.transition = "";
    searchTab.style.transform = "";
    searchTab.style.zIndex = "";
    if (group1) {
      group1.style.transition = "";
      group1.style.height = "";
    }
    if (group2) {
      group2.style.transition = "";
      group2.style.height = "";
    }
  }

  if (isWidgetMode) {
    searchTab.classList.add("widget_sidebar_element");
    if (isChangingGroup) {
      widgetsNav.appendChild(searchTab);
    }
    const widgetsGlobalEnabled = settings.widgets?.enabled !== false;
    const searchEnabled = settings.search?.enabled !== false;
    searchTab.classList.toggle(
      "is_collapsed",
      !(widgetsGlobalEnabled && searchEnabled),
    );
  } else {
    searchTab.classList.remove("widget_sidebar_element", "is_collapsed");
    if (isChangingGroup) {
      const appearanceTab = appNav.querySelector('[data-tab="appearance"]');
      if (appearanceTab) {
        appearanceTab.insertAdjacentElement("afterend", searchTab);
      } else {
        appNav.prepend(searchTab);
      }
    }
  }

  if (firstRect && firstRect.height > 0) {
    const lastRect = searchTab.getBoundingClientRect();
    const g1LastH = group1 ? group1.getBoundingClientRect().height : 0;
    const g2LastH = group2 ? group2.getBoundingClientRect().height : 0;
    const dy = firstRect.top - lastRect.top;

    const animateGroup1 = group1 && g1FirstH > 0 && g1LastH > 0 && Math.abs(g1FirstH - g1LastH) > 1;
    const animateGroup2 = group2 && g2FirstH > 0 && g2LastH > 0 && Math.abs(g2FirstH - g2LastH) > 1;
    const animateTab = lastRect.height > 0 && Math.abs(dy) > 1;

    if (animateGroup1) {
      group1.style.transition = "none";
      group1.style.height = `${g1FirstH}px`;
    }
    if (animateGroup2) {
      group2.style.transition = "none";
      group2.style.height = `${g2FirstH}px`;
    }
    if (animateTab) {
      searchTab.style.transition = "none";
      searchTab.style.transform = `translateY(${dy}px)`;
      searchTab.style.zIndex = "5";
    }

    if (animateGroup1 || animateGroup2 || animateTab) {
      void searchTab.offsetHeight;
      if (animateGroup1) {
        group1.style.transition = "height 360ms var(--expo_out)";
        group1.style.height = `${g1LastH}px`;
      }
      if (animateGroup2) {
        group2.style.transition = "height 360ms var(--expo_out)";
        group2.style.height = `${g2LastH}px`;
      }
      if (animateTab) {
        searchTab.style.transition = "transform 360ms var(--expo_out)";
        searchTab.style.transform = "";
      }
      sidebarFlipTimer = setTimeout(() => {
        searchTab.style.transition = "";
        searchTab.style.transform = "";
        searchTab.style.zIndex = "";
        if (group1) {
          group1.style.transition = "";
          group1.style.height = "";
        }
        if (group2) {
          group2.style.transition = "";
          group2.style.height = "";
        }
      }, 380);
    }
  }
}

/**
 * Initializes controls inside the unified Search settings tab and keeps them
 * synchronized with persisted `search` state.
 */
export function initSearchSettings() {
  const enableToggle = document.getElementById("search_enable_toggle");
  const modeButtons = document.querySelectorAll(
    "#search_mode_segmented .search_mode_btn",
  );
  const integratedSection = document.getElementById(
    "search_integrated_backdrop_section",
  );
  const blurContainer = document.getElementById("search_backdrop_blur_container");
  const dimContainer = document.getElementById("search_backdrop_dim_container");
  const providerSelect = document.getElementById("search_provider");
  const placeholderInput = document.getElementById("search_custom_placeholder");

  let hasSyncedInitial = false;
  let blurSlider = null;
  let dimSlider = null;

  const normalizeRange = (raw, fallback, min, max) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.max(min, Math.min(max, Math.round(parsed)));
  };

  const syncModeAndEnableUi = () => {
    const settings = getSettings();
    const cfg = settings.search || {};
    const widgetsEnabled = settings.widgets?.enabled !== false;
    const enabled = cfg.enabled !== false;
    const mode = cfg.mode === "widget" ? "widget" : "integrated";
    if (enableToggle) enableToggle.checked = enabled;
    modeButtons.forEach((btn) => {
      const isWidgetBtn = btn.dataset.mode === "widget";
      const isDisabled = isWidgetBtn && !widgetsEnabled;
      btn.disabled = isDisabled;
      btn.classList.toggle("is_disabled", isDisabled);
      btn.classList.toggle("active", btn.dataset.mode === mode);
    });
    if (integratedSection) {
      integratedSection.classList.toggle("hidden", mode !== "integrated");
    }
    if (blurSlider) {
      const nextBlur = normalizeRange(cfg.backdrop_blur, 10, 0, 40);
      if (blurSlider.value !== nextBlur) blurSlider.setValueNoAnim(nextBlur);
    }
    if (dimSlider) {
      const nextDim = normalizeRange(cfg.backdrop_dim, 70, 0, 90);
      if (dimSlider.value !== nextDim) dimSlider.setValueNoAnim(nextDim);
    }
    syncSearchSidebarPlacement({ animate: hasSyncedInitial });
    hasSyncedInitial = true;
  };

  syncModeAndEnableUi();

  enableToggle?.addEventListener("change", () => {
    saveSearchSetting("enabled", enableToggle.checked);
  });

  modeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.disabled) return;
      const nextMode = btn.dataset.mode;
      if (!nextMode) return;
      const currentMode =
        getSettings().search?.mode === "widget" ? "widget" : "integrated";
      if (nextMode !== currentMode) {
        saveSearchSetting("mode", nextMode);
      }
    });
  });

  subscribe("widgets", syncModeAndEnableUi);

  if (providerSelect) {
    const resolveEngine = (id) =>
      SEARCH_ENGINES.some((p) => p.id === id) ? id : SEARCH_ENGINES[0].id;

    const syncDropdown = (value) => {
      const normalized = resolveEngine(value);
      if (providerSelect.value !== normalized) {
        providerSelect.value = normalized;
      }
      document.dispatchEvent(
        new CustomEvent("dropdownChange", {
          detail: { id: "search_provider", value: normalized, firstRun: true },
        }),
      );
    };

    syncDropdown(getSettings().search?.provider);

    subscribe("search", (searchCfg) => {
      syncDropdown(searchCfg?.provider);
      syncModeAndEnableUi();
    });

    document.addEventListener("dropdownChange", (e) => {
      const { id, value, firstRun } = e.detail || {};
      if (id !== "search_provider" || firstRun || !value) return;
      if (getSettings().search?.provider !== value) {
        saveSearchSetting("provider", value);
      }
    });
  } else {
    subscribe("search", syncModeAndEnableUi);
  }

  const toggleBindings = [
    ["search_open_new_tab", "open_in_new_tab"],
    ["search_reduce_animation", "reduce_animation"],
    ["search_disable_placeholder_roll", "disable_placeholder_roll"],
  ];
  const config = getSettings().search || {};

  let previewCloseTimer = null;
  let isPreviewDragging = false;

  const startPreview = () => {
    clearTimeout(previewCloseTimer);
    openSystemSearch({ preview: true });
  };

  const schedulePreviewClose = (delay = 220) => {
    clearTimeout(previewCloseTimer);
    previewCloseTimer = setTimeout(() => {
      closeSystemSearch();
    }, delay);
  };

  const attachPreviewDrag = (sliderEl) => {
    const track = sliderEl?.querySelector(".custom_slider_track_container");
    if (!track) return;
    track.addEventListener("pointerdown", () => {
      isPreviewDragging = true;
      startPreview();
    });
  };

  window.addEventListener("pointerup", () => {
    if (!isPreviewDragging) return;
    isPreviewDragging = false;
    schedulePreviewClose(220);
  });
  window.addEventListener("pointercancel", () => {
    if (!isPreviewDragging) return;
    isPreviewDragging = false;
    schedulePreviewClose(220);
  });

  if (blurContainer) {
    blurSlider = createSlider({
      label: "Độ mờ",
      dataI18n: "sp.search.backdrop_blur",
      min: 0,
      max: 40,
      step: 1,
      unit: "px",
      value: normalizeRange(config.backdrop_blur, 10, 0, 40),
      defaultValue: 10,
      onChange: (val) => {
        saveSearchSetting("backdrop_blur", val);
      },
      onCommit: () => {
        if (!isPreviewDragging) {
          startPreview();
          schedulePreviewClose(900);
        }
      },
    });
    blurContainer.appendChild(blurSlider);
    attachPreviewDrag(blurSlider);
  }

  if (dimContainer) {
    dimSlider = createSlider({
      label: "Độ tối",
      dataI18n: "sp.search.backdrop_dim",
      min: 0,
      max: 90,
      step: 1,
      unit: "%",
      value: normalizeRange(config.backdrop_dim, 70, 0, 90),
      defaultValue: 70,
      onChange: (val) => {
        saveSearchSetting("backdrop_dim", val);
      },
      onCommit: () => {
        if (!isPreviewDragging) {
          startPreview();
          schedulePreviewClose(900);
        }
      },
    });
    dimContainer.appendChild(dimSlider);
    attachPreviewDrag(dimSlider);
  }

  toggleBindings.forEach(([elementId, configKey]) => {
    const checkbox = document.getElementById(elementId);
    if (!checkbox) return;
    checkbox.checked = Boolean(config[configKey]);
    checkbox.addEventListener("change", (e) => {
      saveSearchSetting(configKey, e.target.checked);
    });
  });

  const permissionToggleBindings = [
    ["search_autocomplete_bookmarks", "autocomplete_bookmarks", "bookmarks"],
    ["search_autocomplete_history", "autocomplete_history", "history"],
  ];

  const limitContainer = document.getElementById(
    "search_autocomplete_limit_container",
  );
  let limitSlider = null;

  const normalizeLimit = (raw) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return DEFAULT_AUTOCOMPLETE_LIMIT;
    return Math.max(
      MIN_AUTOCOMPLETE_LIMIT,
      Math.min(MAX_AUTOCOMPLETE_LIMIT, Math.floor(parsed)),
    );
  };

  const syncLimitSliderState = () => {
    if (!limitSlider) return;
    const latestConfig = getSettings().search || {};
    const anySourceEnabled =
      Boolean(latestConfig.autocomplete_bookmarks) ||
      Boolean(latestConfig.autocomplete_history);
    limitSlider.setDisabled(!anySourceEnabled);
    const nextLimit = normalizeLimit(latestConfig.autocomplete_limit);
    if (limitSlider.value !== nextLimit) {
      limitSlider.setValueNoAnim(nextLimit);
    }
  };

  if (limitContainer) {
    limitSlider = createSlider({
      label: "Số lượng gợi ý tối đa",
      dataI18n: "sp.search.autocomplete_limit",
      min: MIN_AUTOCOMPLETE_LIMIT,
      max: MAX_AUTOCOMPLETE_LIMIT,
      step: 1,
      value: normalizeLimit(config.autocomplete_limit),
      defaultValue: DEFAULT_AUTOCOMPLETE_LIMIT,
      disabled: !config.autocomplete_bookmarks && !config.autocomplete_history,
      onChange: (val) => {
        saveSearchSetting("autocomplete_limit", val);
      },
    });
    limitContainer.appendChild(limitSlider);
  }

  const syncPermissionToggles = async () => {
    const latestConfig = getSettings().search || {};
    await Promise.all(
      permissionToggleBindings.map(async ([elementId, configKey, permission]) => {
        const checkbox = document.getElementById(elementId);
        if (!checkbox) return;
        const enabled = Boolean(latestConfig[configKey]);
        if (!enabled) {
          checkbox.checked = false;
          return;
        }
        const check = await hasPermission({
          permissions: [permission],
          source: "search_widget",
        });
        if (check.status === PERMISSION_STATUS.MISSING) {
          checkbox.checked = false;
          saveSearchSetting(configKey, false);
        } else {
          checkbox.checked = enabled;
        }
      }),
    );
    syncLimitSliderState();
  };

  permissionToggleBindings.forEach(([elementId, configKey, permission]) => {
    const checkbox = document.getElementById(elementId);
    if (!checkbox) return;
    checkbox.checked = Boolean(config[configKey]);
    checkbox.addEventListener("change", async (e) => {
      if (!e.target.checked) {
        saveSearchSetting(configKey, false);
        syncLimitSliderState();
        return;
      }
      const result = await requestPermission({
        permissions: [permission],
        source: "search_widget",
      });
      if (result.granted) {
        saveSearchSetting(configKey, true);
      } else {
        checkbox.checked = false;
        saveSearchSetting(configKey, false);
      }
      syncLimitSliderState();
    });
  });

  syncPermissionToggles();
  EventBus.on(EVENTS.PERMISSION_CHANGED, syncPermissionToggles);
  subscribe("search", syncLimitSliderState);

  if (placeholderInput) {
    placeholderInput.value = config.custom_placeholder || "";
    placeholderInput.addEventListener("input", (e) => {
      saveSearchSetting("custom_placeholder", e.target.value);
    });
  }
}
