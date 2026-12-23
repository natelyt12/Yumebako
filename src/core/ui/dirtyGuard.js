import { t } from "../i18n.js";
import { showNotification } from "./notification.js";

/**
 * Thời gian (ms) cho phép người dùng bấm đóng lần 2 để xác nhận bỏ thay đổi chưa lưu.
 */
const DEFAULT_CONFIRM_WINDOW_MS = 5000;

/**
 * @typedef {Object} DirtyGuardOptions
 * @property {boolean|(() => boolean)} [isDirty=false] - Initial dirty state or predicate function.
 * @property {HTMLElement|null} [indicatorEl=null] - Optional visual dot indicator toggled when dirty.
 * @property {number} [timeoutMs=5000] - Confirmation window duration in ms.
 * @property {() => void} [onWarn] - Custom warning handler (defaults to `showNotification`).
 * @property {() => void} [onCancel] - Callback invoked when the user confirms leaving with unsaved changes.
 */

/**
 * Create a standalone 2-step unsaved-changes guard that plugs directly into
 * `MenuNavigator`'s `onBeforeClose` hook.
 *
 * First close attempt while dirty shows a warning and opens a short exit window.
 * A second close attempt within that window runs `onCancel()` and allows closing.
 *
 * @param {DirtyGuardOptions} [options={}]
 */
export function createDirtyGuard(options = {}) {
  let dirtySource = options.isDirty ?? false;
  let indicatorEl = options.indicatorEl || null;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFIRM_WINDOW_MS;
  const onWarn =
    typeof options.onWarn === "function"
      ? options.onWarn
      : () => showNotification(t("common.unsaved_changes"), "warning");
  const onCancel =
    typeof options.onCancel === "function" ? options.onCancel : null;

  let canExit = false;
  let exitTimer = null;

  function clearExitTimer() {
    if (exitTimer) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
    canExit = false;
  }

  /**
   * Evaluate whether there are currently unsaved changes.
   * @returns {boolean}
   */
  function evaluate() {
    if (typeof dirtySource === "function") {
      try {
        return Boolean(dirtySource());
      } catch (err) {
        console.error("Error evaluating dirtyGuard predicate:", err);
        return false;
      }
    }
    return Boolean(dirtySource);
  }

  /**
   * Sync the optional visual indicator dot with the current dirty state.
   */
  function updateIndicator() {
    if (!indicatorEl) return;
    indicatorEl.style.display = evaluate() ? "inline-block" : "none";
  }

  /**
   * Update the dirty state or predicate function.
   * @param {boolean|(() => boolean)} [value=true]
   */
  function setDirty(value = true) {
    dirtySource = value;
    if (!evaluate()) {
      clearExitTimer();
    }
    updateIndicator();
  }

  /**
   * Attach or swap the indicator element.
   * @param {HTMLElement|null} el
   */
  function setIndicator(el) {
    indicatorEl = el || null;
    updateIndicator();
  }

  /**
   * Guard check suitable for `MenuNavigator.onBeforeClose`.
   * @returns {boolean} `true` to allow closing, `false` to block and warn.
   */
  function canClose() {
    if (!evaluate()) {
      clearExitTimer();
      return true;
    }

    if (!canExit) {
      onWarn();
      canExit = true;
      if (exitTimer) clearTimeout(exitTimer);
      exitTimer = setTimeout(() => {
        canExit = false;
        exitTimer = null;
      }, timeoutMs);
      return false;
    }

    clearExitTimer();
    if (onCancel) {
      try {
        onCancel();
      } catch (err) {
        console.error("Error executing dirtyGuard onCancel callback:", err);
      }
    }
    return true;
  }

  /**
   * Reset dirty state and clear any pending confirmation timer.
   */
  function reset() {
    dirtySource = false;
    clearExitTimer();
    updateIndicator();
  }

  /**
   * Clean up timers when unmounting.
   */
  function destroy() {
    clearExitTimer();
    indicatorEl = null;
  }

  updateIndicator();

  return {
    setDirty,
    setIndicator,
    evaluate,
    updateIndicator,
    canClose,
    reset,
    destroy,
  };
}
