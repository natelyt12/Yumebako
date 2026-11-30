import { getSettings, saveSettings } from "/src/core/storageHandler.js";

/**
 * Supported Collection rotation intervals and their durations in milliseconds.
 * `"never"` disables rotation; `"new_tab"` rotates once per startup.
 */
export const ROTATION_INTERVAL_MS = {
  "10m": 10 * 60 * 1000,
  "30m": 30 * 60 * 1000,
  "1h": 60 * 60 * 1000,
  "3h": 3 * 60 * 60 * 1000,
  "1d": 24 * 60 * 60 * 1000,
};

/**
 * Advance `dataControl.currentIndex` during startup before the initial
 * `card:hard` event is emitted, avoiding a double render on new tabs.
 *
 * Only runs when the active source is `"collection"` and it has at least 2 items.
 *
 * @param {import("./DataControl.js").DataControl} dc
 * @returns {boolean} True when the startup index was rotated.
 */
export function maybeRotateCollectionOnStartup(dc) {
  if (!dc || dc.activeSourceId !== "collection" || dc.items.length < 2) {
    return false;
  }

  const settings = getSettings();
  const cfg = settings.collectionConfig || {};
  const mode = cfg.rotationInterval || "never";

  if (mode === "never") return false;

  const now = Date.now();
  let isDue = false;

  if (mode === "new_tab") {
    isDue = true;
  } else {
    const intervalMs = ROTATION_INTERVAL_MS[mode];
    if (!intervalMs) return false;

    const lastAt = Number(cfg.rotationLastAt) || 0;
    if (lastAt <= 0) {
      // Seed baseline timestamp on first activation so rotation waits one full interval.
      saveSettings({
        collectionConfig: { ...cfg, rotationLastAt: now },
      });
      return false;
    }
    isDue = now - lastAt >= intervalMs;
  }

  if (!isDue) return false;

  let nextIndex;
  if (cfg.rotationRandom === true) {
    nextIndex = Math.floor(Math.random() * (dc.items.length - 1));
    if (nextIndex >= dc.currentIndex) nextIndex += 1;
  } else {
    nextIndex = (dc.currentIndex + 1) % dc.items.length;
  }
  dc.currentIndex = nextIndex;
  dc.softIndex = nextIndex;

  const currentSwitcher = settings.wallpaperSwitcher || {};
  const sourceIndices = { ...(currentSwitcher.sourceIndices || {}) };
  sourceIndices.collection = nextIndex;

  saveSettings({
    collectionConfig: { ...cfg, rotationLastAt: now },
    wallpaperSwitcher: {
      ...currentSwitcher,
      activeSource: "collection",
      sourceIndices,
    },
  });

  return true;
}

/**
 * Reset the interval baseline when the user manually picks a collection card.
 */
export function touchCollectionRotationTimestamp() {
  const cfg = getSettings().collectionConfig || {};
  if (!ROTATION_INTERVAL_MS[cfg.rotationInterval]) return;
  saveSettings({
    collectionConfig: { ...cfg, rotationLastAt: Date.now() },
  });
}
