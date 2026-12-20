import { applyOnloadAnimation } from "/src/wallpaper/backend/effects/onload/index.js";
import {
  getSettings,
  subscribe,
  getDefaultWallpaperEffects,
} from "/src/core/storageHandler.js";
import { t } from "/src/core/i18n.js";
import { extractM3ThemeFromImage } from "/src/core/materialColor.js";
import { applyWallpaperFilters } from "./filter.js";
import { getWebGLWallpaper } from "./webglWallpaper.js";
import {
  applyWallpaperPosition,
  getActiveMediaMetrics,
  measureActiveMediaMetrics,
  setActiveMediaNaturalSize,
} from "./position.js";

/**
 * renderer.js
 * ---------------------------------------------------------------------------
 * Stateless Layer 4 desktop renderer for the `#wallpaper_canvas` (WebGL2) and
 * `.video` DOM layers. Completely independent from DataControl state persistence
 * and Layer 3 source fetching logic.
 */

// Giới hạn cạnh dài tối đa của texture WebGL2 (tránh vượt quá ngưỡng phần cứng).
const MAX_WEBGL_TEXTURE_DIM = 3840;

// Hệ số dự phòng cho Wavy scale và zoom nhẹ (1.25x kích thước màn hình thực tế).
const VIEWPORT_TEXTURE_HEADROOM = 1.25;

/**
 * Compute target texture dimensions scaled to the user's screen size (plus small headroom)
 * when the source image is larger than needed, preserving aspect ratio and never upscaling.
 *
 * @param {number} naturalWidth
 * @param {number} naturalHeight
 * @returns {{ width: number, height: number }|null} `null` if no downscale is needed.
 */
function getTargetTextureSize(naturalWidth, naturalHeight) {
  if (naturalWidth <= 0 || naturalHeight <= 0) return null;

  const dpr = Math.min(
    typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
    2,
  );
  const viewW =
    (typeof window !== "undefined" ? window.innerWidth : 1920) *
    dpr *
    VIEWPORT_TEXTURE_HEADROOM;
  const viewH =
    (typeof window !== "undefined" ? window.innerHeight : 1080) *
    dpr *
    VIEWPORT_TEXTURE_HEADROOM;

  // Match `cover` scaling so the shorter fitted side still meets viewport headroom.
  const coverScale = Math.max(viewW / naturalWidth, viewH / naturalHeight);
  const maxDimScale = MAX_WEBGL_TEXTURE_DIM / Math.max(naturalWidth, naturalHeight);
  const scale = Math.min(coverScale, maxDimScale);

  // Never upscale, and skip tiny reductions (<5%) to avoid unnecessary resampling.
  if (scale >= 0.95) return null;

  return {
    width: Math.max(1, Math.round(naturalWidth * scale)),
    height: Math.max(1, Math.round(naturalHeight * scale)),
  };
}

/**
 * Decode an image Blob off the main thread via `createImageBitmap` and
 * downscale images larger than the user's viewport off-thread before WebGL2 upload.
 * Falls back to `Image.decode()` when `createImageBitmap` is unavailable.
 *
 * @param {Blob} blob
 * @returns {Promise<{ drawable: ImageBitmap|HTMLImageElement|null, naturalWidth: number, naturalHeight: number, ownedBitmap: ImageBitmap|null }>}
 */
async function decodeImageForRender(blob) {
  if (typeof createImageBitmap === "function") {
    try {
      const fullBmp = await createImageBitmap(blob);
      const naturalWidth = fullBmp.width || 0;
      const naturalHeight = fullBmp.height || 0;
      const target = getTargetTextureSize(naturalWidth, naturalHeight);

      if (target) {
        try {
          const resizedBmp = await createImageBitmap(fullBmp, {
            resizeWidth: target.width,
            resizeHeight: target.height,
            resizeQuality: "medium",
          });
          fullBmp.close();
          return {
            drawable: resizedBmp,
            naturalWidth,
            naturalHeight,
            ownedBitmap: resizedBmp,
          };
        } catch {
          // Fall through with fullBmp if resize options are unsupported.
        }
      }

      return {
        drawable: fullBmp,
        naturalWidth,
        naturalHeight,
        ownedBitmap: fullBmp,
      };
    } catch {
      // Fall back to HTMLImageElement decode below.
    }
  }

  const decodeUrl = URL.createObjectURL(blob);
  try {
    const decoder = new Image();
    decoder.src = decodeUrl;
    if (typeof decoder.decode === "function") {
      await decoder.decode();
    }
    return {
      drawable: decoder.naturalWidth > 0 ? decoder : null,
      naturalWidth: decoder.naturalWidth || 0,
      naturalHeight: decoder.naturalHeight || 0,
      ownedBitmap: null,
    };
  } catch {
    return { drawable: null, naturalWidth: 0, naturalHeight: 0, ownedBitmap: null };
  } finally {
    URL.revokeObjectURL(decodeUrl);
  }
}

/**
 * Escape HTML special characters for safe credit markup insertion.
 * @param {any} str
 * @returns {string}
 */
function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Stateless desktop wallpaper renderer.
 */
class WallpaperRenderer {
  constructor() {
    this.globalUI = null;
    this.hasActiveBackground = false;
    this.currentBlobUrl = null;
    this.currentBitmap = null;
    this.currentType = null;
    this.currentId = null;
    this.currentCardUrl = null;
    this._renderToken = 0;
    this._applyToken = 0;
    this.isBoundToDataControl = false;
  }

  /**
   * Cache core desktop wallpaper DOM layer references on first use.
   */
  initUI() {
    if (this.globalUI) return;
    this.globalUI = {
      canvas: document.getElementById("wallpaper_canvas"),
      video: document.querySelector(".video"),
      overlay: document.querySelector(".overlay"),
    };
  }

  /**
   * Render a pure wallpaper payload onto the desktop layers.
   *
   * @param {Object} data - Render payload (`{ id, blob, type, effects, width, height }`).
   * @param {Object} [options]
   * @param {boolean} [options.firstRun=false] - Play entrance animation instead of crossfade.
   * @param {((payload: Object) => void)|null} [options.onCommit=null] - Callback invoked once decode succeeds and the render token is still valid.
   * @returns {Promise<boolean>}
   */
  async apply(data, { firstRun = false, onCommit = null } = {}) {
    this.initUI();
    const ui = this.globalUI;
    if (!ui) return false;

    if (!data || !data.blob) {
      console.error("Invalid wallpaper data", data);
      return false;
    }

    if (
      !firstRun &&
      this.currentId &&
      data.id &&
      this.currentId === data.id &&
      (!data.url || data.url === this.currentCardUrl)
    ) {
      return true;
    }

    const token = ++this._renderToken;
    const oldBlob = this.currentBlobUrl;
    const isVideo = data.type === "video";
    const newBlobUrl = isVideo ? URL.createObjectURL(data.blob) : null;
    let naturalWidth = Number(data.width) || 0;
    let naturalHeight = Number(data.height) || 0;
    let decodedImage = null;
    let ownedBitmap = null;

    // Decode (and downscale >4K images) off the main thread to prevent UI freezes.
    if (!isVideo) {
      const decoded = await decodeImageForRender(data.blob);
      if (decoded.naturalWidth > 0 && decoded.naturalHeight > 0) {
        naturalWidth = decoded.naturalWidth;
        naturalHeight = decoded.naturalHeight;
      }
      decodedImage = decoded.drawable;
      ownedBitmap = decoded.ownedBitmap;
    }

    // Abort stale render if a newer request superseded this one during decode.
    if (token !== this._renderToken) {
      if (newBlobUrl) URL.revokeObjectURL(newBlobUrl);
      if (ownedBitmap) ownedBitmap.close();
      return false;
    }

    const oldBitmap = this.currentBitmap;
    this.currentId = data.id || null;
    this.currentCardUrl = data.url || null;
    this.currentType = data.type;
    this.currentBlobUrl = newBlobUrl;
    this.currentBitmap = ownedBitmap;
    this.hasActiveBackground = true;

    const effects = data.effects || getDefaultWallpaperEffects();
    // Filter.js reads this to skip bloom on video wallpapers everywhere.
    document.body.dataset.wallpaperType = isVideo ? "video" : "image";

    setActiveMediaNaturalSize({
      width: naturalWidth,
      height: naturalHeight,
      isVideo,
    });

    if (typeof onCommit === "function") {
      onCommit(data);
    }

    if (isVideo) {
      const webgl = getWebGLWallpaper();
      webgl?.stopVideo();

      const collectionConfig = getSettings().collectionConfig || {};
      const soundEnabled = Boolean(collectionConfig.videoSound);
      const volume = Math.max(
        0,
        Math.min(1, collectionConfig.videoVolume ?? 0.5),
      );

      let activeVideo = null;
      document.querySelectorAll(".video").forEach((v) => {
        if (!activeVideo) activeVideo = v;
        v.style.display = "block";
        v.muted = !soundEnabled;
        v.volume = volume;
        if (newBlobUrl) {
          v.src = newBlobUrl;
          v.play().catch(() => {});
        }
      });

      if (ui.canvas) ui.canvas.style.display = "block";
      if (webgl?.isSupported && activeVideo) {
        for (const v of document.querySelectorAll(".video")) {
          v.style.opacity = "0";
          v.style.filter = "";
        }
        webgl.setVideo(activeVideo, {
          crossfade: !firstRun,
          filters: effects.filter,
          position: effects.position,
        });
      } else {
        // Re-run filter & position routing now that `.video` has its src & display state set.
        applyWallpaperFilters(effects.filter, { isVideo: true });
        applyWallpaperPosition(effects.position);
      }
    } else {
      const webgl = getWebGLWallpaper();
      webgl?.stopVideo();

      document.querySelectorAll(".video").forEach((v) => {
        v.style.display = "none";
        v.style.opacity = "";
        v.pause();
        v.removeAttribute("src");
      });

      if (ui.canvas) ui.canvas.style.display = "block";
      if (webgl?.isSupported && decodedImage) {
        // Pass filters & position directly so `setImage` preserves the previous
        // wallpaper's filters & position in `prev*` during the crossfade.
        webgl.setImage(decodedImage, {
          crossfade: !firstRun,
          filters: effects.filter,
          position: effects.position,
        });
      } else {
        applyWallpaperFilters(effects.filter, { isVideo: false });
        applyWallpaperPosition(effects.position);
      }
    }

    if (oldBlob && oldBlob !== newBlobUrl) {
      URL.revokeObjectURL(oldBlob);
    }

    if (firstRun) {
      applyOnloadAnimation();
    } else if (ui.overlay) {
      ui.overlay.style.opacity = 0;
    }

    if (!isVideo) {
      // Run M3 color quantization mid-crossfade (~120ms) so frame 0 avoids the
      // texImage2D + QuantizerCelebi spike while glass colors still update during the fade.
      const themeSource = decodedImage || data.blob;
      const runTheme = () => {
        if (token !== this._renderToken) {
          if (oldBitmap && oldBitmap !== ownedBitmap) oldBitmap.close();
          return;
        }
        void this._applyM3GlassTheme(themeSource, token).finally(() => {
          if (oldBitmap && oldBitmap !== ownedBitmap) {
            oldBitmap.close();
          }
        });
      };
      setTimeout(runTheme, firstRun ? 50 : 120);
    } else {
      this._clearM3GlassTheme();
      if (oldBitmap && oldBitmap !== ownedBitmap) {
        oldBitmap.close();
      }
    }

    return true;
  }

  /**
   * Extract Material 3 tokens from the active wallpaper and apply them to root UI glass variables.
   * @param {Blob|HTMLImageElement} source
   * @param {number} token
   * @private
   */
  async _applyM3GlassTheme(source, token) {
    if (!source || typeof document === "undefined") return;
    try {
      const theme = await extractM3ThemeFromImage(source, { isDark: true });
      if (token !== this._renderToken) return;

      const rootStyle = document.documentElement.style;
      rootStyle.setProperty("--background", theme.glass.panelBg);
      rootStyle.setProperty("--bg-panel", theme.glass.panelBg);
      rootStyle.setProperty("--bg-surface", theme.glass.surfaceBg);
      rootStyle.setProperty("--bg-surface-act", theme.glass.surfaceActBg);
      rootStyle.setProperty("--button", theme.glass.buttonBg);
      rootStyle.setProperty("--button-hov", theme.glass.buttonHoverBg);
      rootStyle.setProperty("--button-act", theme.glass.buttonActBg);
    } catch (err) {
      console.warn("[WallpaperRenderer] Failed to apply M3 glass theme:", err);
    }
  }

  /**
   * Clear M3 inline overrides so root CSS variables fall back to defaults.
   * @private
   */
  _clearM3GlassTheme() {
    if (typeof document === "undefined") return;
    const rootStyle = document.documentElement.style;
    rootStyle.removeProperty("--background");
    rootStyle.removeProperty("--bg-panel");
    rootStyle.removeProperty("--bg-surface");
    rootStyle.removeProperty("--bg-surface-act");
    rootStyle.removeProperty("--button");
    rootStyle.removeProperty("--button-hov");
    rootStyle.removeProperty("--button-act");
  }

  /**
   * Connect this stateless renderer to a DataControl instance without creating
   * a static Layer 4 -> Layer 2 module dependency.
   *
   * @param {Object} dc - DataControl event emitter & payload/commit adapter.
   */
  bindDataControl(dc) {
    if (!dc || this.isBoundToDataControl) return;
    this.isBoundToDataControl = true;

    if (typeof dc.setMediaMetricsProvider === "function") {
      dc.setMediaMetricsProvider(() => getActiveMediaMetrics());
    }
    if (typeof dc.setMediaMetricsMeasurer === "function") {
      dc.setMediaMetricsMeasurer(() => measureActiveMediaMetrics());
    }

    dc.on("card:hard", async ({ card, sourceId, firstRun }) => {
      if (!card) return;
      if (
        !firstRun &&
        this.currentId &&
        card.id &&
        String(this.currentId) === String(card.id) &&
        (!card.url || card.url === this.currentCardUrl)
      ) {
        return;
      }
      const token = ++this._applyToken;
      try {
        const payload = await dc.resolveRenderPayload(card, sourceId);
        if (!payload || token !== this._applyToken) return;
        if (!payload.url && card.url) payload.url = card.url;

        const result = await this.apply(payload, {
          firstRun: Boolean(firstRun),
          onCommit: () => {
            void dc.commitAppliedCard(card, payload, sourceId);
          },
        });
        if (result === false || token !== this._applyToken) return;
        this.updateCredit(payload.credit || null);
      } catch (err) {
        if (token !== this._applyToken) return;
        console.error(
          "[WallpaperRenderer] Error applying wallpaper for card:",
          card.id,
          err,
        );
      }
    });

    dc.on("card:effects_changed", ({ card, effects, fromSettingsSync }) => {
      if (!effects || fromSettingsSync) return;
      if (
        card?.id &&
        this.currentId &&
        String(card.id) !== String(this.currentId)
      ) {
        return;
      }
      const isVideo =
        card?.mediaType === "video" || this.currentType === "video";
      if (effects.filter) {
        applyWallpaperFilters(effects.filter, { isVideo });
      }
      if (effects.position) {
        applyWallpaperPosition(effects.position);
      }
    });
  }

  /**
   * Show or hide the photo attribution overlay on the desktop wallpaper.
   * Accepts either a plain credit descriptor or `(source, card)` for compatibility.
   *
   * @param {{ name?: string, profileUrl?: string, photoUrl?: string, unsplashUrl?: string }|Object|null} creditOrSource
   * @param {Object} [maybeCard]
   */
  updateCredit(creditOrSource, maybeCard) {
    const el = document.getElementById("wallpaper_credit");
    if (!el) return;

    const credit =
      typeof creditOrSource?.getAttribution === "function"
        ? creditOrSource.getAttribution(maybeCard) || null
        : creditOrSource || null;

    if (!credit) {
      el.classList.remove("is-visible");
      el.setAttribute("aria-hidden", "true");
      el.replaceChildren();
      return;
    }

    const photoBy = escapeHtml(t("sp.meta.photo_by", "Photo by"));
    const onWord = escapeHtml(t("sp.meta.on", "on"));
    const authorLabel = escapeHtml(credit.name || "");
    const rawUnsplashUrl = String(
      credit.unsplashUrl || credit.photoUrl || "https://unsplash.com",
    ).trim();
    const unsplash = /^https?:\/\//i.test(rawUnsplashUrl)
      ? `<a href="${escapeHtml(rawUnsplashUrl)}" target="_blank" rel="noopener noreferrer">Unsplash</a>`
      : "Unsplash";

    if (!authorLabel) {
      // No photographer name (e.g. a seed card): link to the source only.
      el.innerHTML = `<span>${unsplash}</span>`;
    } else {
      const rawProfileUrl =
        typeof credit.profileUrl === "string" ? credit.profileUrl.trim() : "";
      const author = /^https?:\/\//i.test(rawProfileUrl)
        ? `<a href="${escapeHtml(rawProfileUrl)}" target="_blank" rel="noopener noreferrer">${authorLabel}</a>`
        : authorLabel;
      el.innerHTML = `<span>${photoBy} ${author} ${onWord} ${unsplash}</span>`;
    }

    el.classList.add("is-visible");
    el.setAttribute("aria-hidden", "false");
  }
}

export const wallpaperRenderer = new WallpaperRenderer();

/**
 * Updates video wallpaper audio (muted state and volume level).
 * @param {Object} [config]
 */
export function updateVideoAudio(config = getSettings().collectionConfig) {
  const soundEnabled = Boolean(config?.videoSound);
  const volume = Math.max(0, Math.min(1, config?.videoVolume ?? 1));
  document.querySelectorAll(".video").forEach((v) => {
    v.muted = !soundEnabled;
    v.volume = volume;
  });
}

subscribe("collectionConfig", (newConfig) => {
  updateVideoAudio(newConfig);
});
