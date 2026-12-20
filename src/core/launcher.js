import { initI18n } from "./i18n.js";
import { getSettings } from "./storageHandler.js";
import {
  applyWallpaperFilters,
  applyWallpaperPosition,
  dataControl,
  scheduleMediaGC,
  wallpaperRenderer,
} from "../wallpaper/backend/index.js";
import "../wallpaper/frontend/wallpaper.css";
import { initWidget } from "../widgets/handler.js";
import { initSystemSearch, closeSystemSearch } from "../search/index.js";
import { initAppUtils } from "../settings/system/apputils.js";
import { renderIcons } from "./icon.js";
import { initButtons } from "./ui/button.js";

let settingsLoaded = false;
let switcherPromise = null;

/**
 * Dynamically loads and initializes the Wallpaper Switcher on first open.
 */
async function loadWallpaperSwitcher() {
  if (!switcherPromise) {
    switcherPromise = (async () => {
      const { wallpaperSwitcher } =
        await import("../wallpaper/frontend/index.js");
      window.wallpaperSwitcher = wallpaperSwitcher;
      await wallpaperSwitcher.init();
      return wallpaperSwitcher;
    })();
  }
  return switcherPromise;
}

window.openWallpaperSwitcher = async () => {
  const sw = await loadWallpaperSwitcher();
  sw.open();
};

/**
 * Dynamically loads and initializes the settings panel and its dependencies.
 */
async function loadSettingsPanel() {
  if (settingsLoaded) return;
  settingsLoaded = true;

  // Dynamic import of the settings sub-launcher
  const { initSettingsLauncher } =
    await import("../settings/settingHandler.js");
  await initSettingsLauncher();

  // Remove preload class and force reflow to guarantee the sliding transition animates on first click
  const wrapper = document.getElementById("setting_wrapper");
  if (wrapper) {
    void wrapper.offsetWidth; // Force layout calculation (reflow)
    wrapper.classList.remove("preload");
  }

  // Re-dispatch a click event on the toggle button so the newly registered
  // event listener inside ui.js opens the settings panel immediately on first click.
  const toggleBtn = document.getElementById("setting_toggle_btn");
  if (toggleBtn) {
    toggleBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
}

/**
 * Initializes the global startup lifecycle for Yumebako.
 */
export async function start() {
  // 1. Get initial configuration
  const settings = getSettings();
  const onloadData = settings.onload || {};
  const immediate = onloadData.widget_immediate !== false;

  // Apply saved visual settings immediately on startup
  initAppUtils();
  applyWallpaperFilters();
  applyWallpaperPosition();
  wallpaperRenderer.bindDataControl(dataControl);
  initButtons();
  renderIcons();

  // 2. Kh?i t?o DataControl tr??c (T?ng 2 -> T?ng 3 -> T?ng 4) ?? render Desktop Wallpaper ngay
  window.dataControl = dataControl;
  const dataControlPromise = dataControl.init();

  // 3. Load core components (i18n v? widgets) ch?y song song
  const i18nPromise = initI18n();
  const widgetPromise = immediate
    ? Promise.all([i18nPromise, initWidget()])
    : i18nPromise.then(() => {
        document.addEventListener(
          "onload-animation-complete",
          () => {
            initWidget();
          },
          { once: true },
        );
      });

  // Ch? c? DataControl v? i18n s?n s?ng tr??c khi d?ng Switcher (T?ng 1)
  await Promise.all([dataControlPromise, widgetPromise]);

  // 4. Initialize integrated System Search
  initSystemSearch();

  // 5. Register Lazy Loading Wallpaper Switcher listeners
  const wallpaperToggleBtn = document.getElementById("wallpaper_toggle_btn");
  if (wallpaperToggleBtn) {
    wallpaperToggleBtn.addEventListener("click", async () => {
      closeSystemSearch();
      const alreadyLoaded = Boolean(window.wallpaperSwitcher);
      const sw = await loadWallpaperSwitcher();
      if (!alreadyLoaded) sw.open();
    });
  }

  // 6. Register Lazy Loading settings listeners
  const toggleBtn = document.getElementById("setting_toggle_btn");
  if (toggleBtn) {
    toggleBtn.addEventListener("click", () => {
      closeSystemSearch();
      window.wallpaperSwitcher?.close();
      loadSettingsPanel();
    });
  }

  // 7. Register global shortcuts Alt+C (Settings) and Alt+X (Wallpaper Switcher)
  document.addEventListener("keydown", async (e) => {
    if (e.altKey && e.code === "KeyX") {
      e.preventDefault();
      closeSystemSearch();
      if (!window.wallpaperSwitcher) {
        const sw = await loadWallpaperSwitcher();
        sw.open();
        return;
      }
      // While the manage/customize submenu is open, Alt+X must not tear the
      // carousel down: Esc (or the submenu's close button) backs out first.
      if (window.wallpaperSwitcher.hasActiveSubmenu()) return;
      window.wallpaperSwitcher.toggle();
      return;
    }

    if (e.altKey && e.code === "KeyC") {
      e.preventDefault();
      closeSystemSearch();
      const wrapper = document.getElementById("setting_wrapper");
      const isOpen =
        wrapper && wrapper.classList.contains("setting_wrapper_opened");
      if (!isOpen) {
        if (!settingsLoaded) {
          loadSettingsPanel();
        } else {
          const btn = document.getElementById("setting_toggle_btn");
          if (btn)
            btn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        }
      } else {
        const closeBtn = document.getElementById("setting_close_btn");
        if (closeBtn)
          closeBtn.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      }
    }
  });

  // 7. Schedule background Media Garbage Collector (GC)
  scheduleMediaGC();
}
