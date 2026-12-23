import {
  initButtons,
  initSubToggle,
  showConfirm,
  MenuNavigator,
  createDirtyGuard,
} from "/src/core/ui.js";
import { renderIcons } from "/src/core/icon.js";
import { t, translateDOM } from "/src/core/i18n.js";
import { initAppUtils, initDebugSettings } from "/src/settings/system/index.js";

import { initWeatherSettings } from "/src/widgets/weather/weather.js";
import { initSearchSettings } from "/src/search/index.js";
import { getSettings, saveSettings } from "/src/core/storageHandler.js";
import { initSettings as initWidgetSettings } from "/src/widgets/handler.js";

import settingsHtml from "./settings.html?raw";
import clockSettingHtml from "/src/widgets/clock/setting.html?raw";
import weatherSettingHtml from "/src/widgets/weather/setting.html?raw";
import searchSettingHtml from "/src/search/setting.html?raw";
import "./settings.css";

/** @type {MenuNavigator|null} */
let settingsNavigator = null;

/** @type {ReturnType<typeof createDirtyGuard>|null} */
let settingsDirtyGuard = null;

/**
 * Get the root `MenuNavigator` instance managing the Settings panel.
 * @returns {MenuNavigator|null}
 */
export function getSettingsNavigator() {
  return settingsNavigator;
}

/**
 * Get the shared `dirtyGuard` attached to the Settings panel navigator.
 * @returns {ReturnType<typeof createDirtyGuard>|null}
 */
export function getSettingsDirtyGuard() {
  return settingsDirtyGuard;
}

/**
 * Measure the settings navigation main group height for smooth nav morphing.
 */
function updateNavShift() {
  const navMain = document.getElementById("setting_nav_main");
  const settingsNav = document.querySelector(".settings_nav");
  if (navMain && settingsNav) {
    const gap = parseInt(getComputedStyle(settingsNav).gap, 10) || 8;
    const shiftY = navMain.offsetHeight + gap;
    settingsNav.style.setProperty("--nav-shift-y", `${shiftY}px`);
  }
}

function initSettingsNavigator() {
  const wrapper = document.getElementById("setting_wrapper");
  const viewport = document.getElementById("settings_content");
  const defaultView = viewport?.querySelector(".settings_main_view");
  const secondaryView = viewport?.querySelector(".settings_submenu_view");
  const backBtn = document.getElementById("submenu_back_btn");
  const dirtyDot = document.getElementById("submenu_dirty_dot");

  if (!wrapper || !viewport || !defaultView || !secondaryView) return;

  settingsDirtyGuard?.destroy();
  settingsDirtyGuard = createDirtyGuard({
    indicatorEl: dirtyDot,
  });

  settingsNavigator?.destroy();
  settingsNavigator = new MenuNavigator({
    viewport,
    defaultView,
    secondaryView,
    sizeTarget: wrapper,
    direction: "right",
    clearOnClose: true,
    hydrate: (root) => {
      translateDOM(root);
      renderIcons(root);
      initButtons(root);
    },
    onBeforeClose: () => settingsDirtyGuard.canClose(),
    onOpen: () => {
      updateNavShift();
      wrapper.classList.add("submenu_active");
    },
    onClose: () => {
      settingsDirtyGuard.reset();
      wrapper.classList.remove("submenu_active", "preview_eye_active");
    },
  });

  if (backBtn) {
    backBtn.onclick = () => settingsNavigator?.backDeepest();
  }
}

let isToggleSettingBtnInitialized = false;

/**
 * Initialize the Settings panel open/close toggle button and click-outside dismissal.
 */
function initToggleSettingBtn() {
  if (isToggleSettingBtnInitialized) return;
  isToggleSettingBtnInitialized = true;

  const settingToggleBtn = document.getElementById("setting_toggle_btn");
  const settingCloseBtn = document.getElementById("setting_close_btn");
  const settingWrapper = document.getElementById("setting_wrapper");
  const actionButtons = document.getElementById("action_buttons");

  if (!settingToggleBtn || !settingWrapper) return;

  // Thời gian chờ (ms) khớp với chuyển động đóng panel Settings trước khi hiện lại nút trigger
  const ACTION_BUTTONS_RESTORE_MS = 450;
  let actionButtonsRestoreTimer = null;

  const setOpenState = (isOpen) => {
    if (actionButtonsRestoreTimer) {
      clearTimeout(actionButtonsRestoreTimer);
      actionButtonsRestoreTimer = null;
    }

    if (isOpen) {
      settingWrapper.classList.add("setting_wrapper_opened");
      settingToggleBtn.classList.add("setting_toggle_btn_opened");
      actionButtons?.classList.add("setting_toggle_btn_opened");
      actionButtons?.classList.remove("toggle_hidden");
      updateNavShift();
      return;
    }

    settingWrapper.classList.remove("setting_wrapper_opened");
    settingToggleBtn.classList.remove("setting_toggle_btn_opened");

    actionButtonsRestoreTimer = setTimeout(() => {
      actionButtonsRestoreTimer = null;
      actionButtons?.classList.remove("setting_toggle_btn_opened");
      const isDim = getSettings().hideToggleButton === true;
      if (isDim) {
        actionButtons?.classList.add("toggle_hidden");
      } else {
        actionButtons?.classList.remove("toggle_hidden");
      }
    }, ACTION_BUTTONS_RESTORE_MS);
  };

  const closeSettings = () => {
    if (settingsNavigator?.isOpen) {
      const closed = settingsNavigator.back();
      if (!closed) return;
    }
    setOpenState(false);
  };

  settingToggleBtn.addEventListener("click", () => {
    const isOpen = settingWrapper.classList.contains("setting_wrapper_opened");
    if (!isOpen) {
      setOpenState(true);
    }
  });

  if (settingCloseBtn) {
    settingCloseBtn.addEventListener("click", () => {
      closeSettings();
    });
  }

  // Click outside to close settings panel
  document.addEventListener("pointerdown", (e) => {
    const isOpen = settingWrapper.classList.contains("setting_wrapper_opened");
    if (!isOpen) return;

    const target = e.target;
    if (
      target.closest("#setting_wrapper") ||
      target.closest("#action_buttons") ||
      target.closest("#setting_toggle_btn") ||
      target.closest(".dialog_root") ||
      target.closest(".dropdown") ||
      target.closest(".notification_container")
    ) {
      return;
    }

    closeSettings();
  });
}

export async function initSettingsLauncher() {
  const wrapper = document.getElementById("setting_wrapper");
  if (wrapper) {
    wrapper.innerHTML = settingsHtml;

    const success = true;

    const tabTime = document.getElementById("tab-time");
    if (tabTime) tabTime.innerHTML = clockSettingHtml;

    const tabWeather = document.getElementById("tab-weather");
    if (tabWeather) tabWeather.innerHTML = weatherSettingHtml;

    const tabSearch = document.getElementById("tab-search");
    if (tabSearch) tabSearch.innerHTML = searchSettingHtml;

    // RENDER SETTINGS UI
    translateDOM(document.getElementById("setting_wrapper"));

    // --- 1. LOAD SETTINGS FROM STORAGE ---
    const settings = getSettings();
    console.debug("Loaded settings", settings);

    // --- 2. INIT UI & EVENTS ---
    initSubToggle();
    initButtons();
    renderIcons();
    initSettingsNavigator();
    initToggleSettingBtn();
    initSettingsNav();
    initNavFloatingTooltip();

    // Bottom nav: open the Wallpaper Switcher (it closes Settings on its own).
    document
      .getElementById("settings_wallpaper_btn")
      ?.addEventListener("click", () => {
        if (window.openWallpaperSwitcher) {
          window.openWallpaperSwitcher();
        } else {
          window.wallpaperSwitcher?.open?.();
        }
      });

    // --- 3. INIT FEATURES ---

    initAppUtils();
    initSearchSettings();
    initWeatherSettings();

    initWidgetSettings();
    initDebugSettings();

    // --- 4. RESTORE UI STATES FROM STORAGE ---
    const restoreStates = [
      { id: "language", value: settings.language || "vi" },
    ];

    restoreStates.forEach((state) => {
      document.dispatchEvent(
        new CustomEvent("dropdownChange", {
          detail: { id: state.id, value: state.value, firstRun: true },
        }),
      );
    });

    // --- 4. EVENT LISTENERS FOR AUTO SAVE ---
    document.addEventListener("dropdownChange", async (e) => {
      const { id, value, firstRun } = e.detail;
      if (id === "language") {
        const current = getSettings().language || "vi";
        if (current !== value && !firstRun) {
          const langBtn = document.getElementById("language");
          const msg =
            t("sp.language.reload_msg") ||
            "Thay đổi ngôn ngữ yêu cầu tải lại trang";
          const confirmed = await showConfirm(msg, {
            title: t("sp.language.reload_title") || "Thay đổi ngôn ngữ",
            okText: t("common.reload") || "Tải lại trang",
            width: "340px",
            anchor: langBtn,
            placement: "bottom-right",
          });

          if (confirmed) {
            saveSettings({ language: value });
            location.reload();
          } else {
            // Revert dropdown UI back to current language
            document.dispatchEvent(
              new CustomEvent("dropdownChange", {
                detail: { id: "language", value: current, firstRun: true },
              }),
            );
          }
        }
      }
    });

    // Remove preload class immediately to enable smooth transition
    document.getElementById("setting_wrapper")?.classList.remove("preload");
  }
}

function initSettingsNav() {
  const navItems = document.querySelectorAll(".nav_item[data-tab]");
  const tabContents = document.querySelectorAll(".tab_content");

  navItems.forEach((item) => {
    item.addEventListener("click", () => {
      const tabId = item.getAttribute("data-tab");
      if (!tabId) return;

      settingsNavigator?.back();

      // Remove active class from all nav items and tab contents
      navItems.forEach((nav) => nav.classList.remove("active"));
      tabContents.forEach((tab) => tab.classList.remove("active"));

      // Add active class to clicked nav item and corresponding tab content
      item.classList.add("active");
      const targetTab = document.getElementById(`tab-${tabId}`);
      if (targetTab) {
        targetTab.classList.add("active");
        // Reset scroll position when switching tabs
        document.getElementById("settings_content").scrollTo({
          top: 0,
          behavior: "smooth",
        });
      }
    });
  });
}

function initNavFloatingTooltip() {
  const nav = document.querySelector(".settings_nav");
  const tooltip = document.getElementById("nav_floating_tooltip");
  const textEl = document.getElementById("nav_tooltip_text");
  const measureEl = document.getElementById("nav_tooltip_measure");
  if (!nav || !tooltip || !textEl || !measureEl) return;

  let hideTimer = null;
  let fadeTimer = null;
  let rafId = null;

  let currentY = null;
  let targetY = null;
  let currentWidth = null;
  let targetWidth = null;
  let currentText = "";

  const LERP_FACTOR = 0.22;
  const HORIZONTAL_CHROME = 28 + 2; // 14px * 2 padding + 1px * 2 border

  function animate() {
    const dy = targetY - currentY;
    const dw = targetWidth - currentWidth;

    if (Math.abs(dy) < 0.25 && Math.abs(dw) < 0.25) {
      currentY = targetY;
      currentWidth = targetWidth;
      tooltip.style.top = `${currentY.toFixed(1)}px`;
      tooltip.style.width = `${currentWidth.toFixed(1)}px`;
      rafId = null;
      return;
    }

    currentY += dy * LERP_FACTOR;
    currentWidth += dw * LERP_FACTOR;

    tooltip.style.top = `${currentY.toFixed(1)}px`;
    tooltip.style.width = `${currentWidth.toFixed(1)}px`;

    rafId = requestAnimationFrame(animate);
  }

  function startLerp() {
    if (!rafId) {
      rafId = requestAnimationFrame(animate);
    }
  }

  nav.addEventListener("pointerover", (e) => {
    const item = e.target.closest(
      ".nav_item[data-tooltip-i18n], .nav_item[data-tooltip]",
    );
    if (!item || !nav.contains(item)) return;

    clearTimeout(hideTimer);
    const i18nKey = item.getAttribute("data-tooltip-i18n");
    const directText = item.getAttribute("data-tooltip");
    const text = i18nKey ? t(i18nKey) : directText;
    if (!text) return;

    const navRect = nav.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    targetY = itemRect.top - navRect.top + itemRect.height / 2;

    measureEl.textContent = text;
    targetWidth = Math.ceil(measureEl.offsetWidth + HORIZONTAL_CHROME);

    const isAlreadyVisible = tooltip.classList.contains("visible");

    if (!isAlreadyVisible) {
      currentY = targetY;
      currentWidth = targetWidth;
      currentText = text;
      textEl.textContent = text;
      textEl.className = "nav_tooltip_text";
      tooltip.style.top = `${currentY}px`;
      tooltip.style.width = `${currentWidth}px`;
      tooltip.classList.add("visible");
    } else {
      startLerp();

      if (text !== currentText) {
        currentText = text;
        clearTimeout(fadeTimer);
        textEl.classList.remove("fade_in_prep");
        textEl.classList.add("fade_out");

        fadeTimer = setTimeout(() => {
          textEl.textContent = text;
          textEl.classList.add("fade_in_prep");
          textEl.classList.remove("fade_out");
          void textEl.offsetWidth; // Force reflow
          textEl.classList.remove("fade_in_prep");
        }, 70);
      }
    }
  });

  nav.addEventListener("pointerout", (e) => {
    const item = e.target.closest(".nav_item");
    if (!item) return;

    const related = e.relatedTarget?.closest?.(".nav_item");
    if (related && nav.contains(related)) return;

    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      tooltip.classList.remove("visible");
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    }, 80);
  });
}
