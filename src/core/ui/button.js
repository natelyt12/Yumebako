import "./button.css";
import { Icons } from "/src/core/icon.js";
import { initFields } from "/src/core/ui/field.js";
import {
  initCustomSelects,
  syncDropdownSelection,
  initSubToggle,
} from "/src/core/ui/dropdown.js";

/**
 * Initializer for `.btn` action buttons (and delegates `.field` rows & dropdowns
 * in the same subtree so one call initializes freshly mounted templates).
 *
 * Handles:
 *   - `data-action="dropdown"` -> chevron down (`.sbsctsvg`)
 *   - `data-variant="hold"` / `data-hold` -> hold-to-confirm interaction
 *   - `.field[data-field]` -> delegated to `initFields`
 *   - native `<select>` upgrades -> delegated to `initCustomSelects`
 *
 * @param {HTMLElement|Document} [rootNode=document] - Subtree to scan.
 */
export function initButtons(rootNode = document) {
  initSubToggle();
  initFields(rootNode);
  if (!rootNode || typeof rootNode.querySelectorAll !== "function") return;

  const buttons = Array.from(
    rootNode.querySelectorAll(
      '.btn[data-action="dropdown"], .btn[data-variant="hold"], .btn[data-hold]',
    ),
  );
  if (
    rootNode.nodeType === 1 &&
    rootNode.matches?.(
      '.btn[data-action="dropdown"], .btn[data-variant="hold"], .btn[data-hold]',
    )
  ) {
    buttons.unshift(rootNode);
  }

  buttons.forEach((btn) => {
    if (btn.getAttribute("data-action") === "dropdown") {
      if (!btn.querySelector(".sbsctsvg")) {
        // Value pickers use up-down chevrons; action menus (no data-value rows) keep chevronDown.
        let panel = btn._dropdown || btn.nextElementSibling;
        while (panel && !panel.classList?.contains("dropdown")) {
          panel = panel.nextElementSibling;
        }
        const isValuePicker = Boolean(
          panel?.querySelector(".dropdown_item[data-value]"),
        );
        const iconSvg = isValuePicker ? Icons.chevronUpDown : Icons.chevronDown;
        btn.insertAdjacentHTML(
          "beforeend",
          `<div class="sbsctsvg">${iconSvg}</div>`,
        );
      }
    }

    if (
      btn.getAttribute("data-variant") === "hold" ||
      btn.hasAttribute("data-hold")
    ) {
      initHoldButton(btn);
    }
  });

  initCustomSelects(rootNode);
  syncDropdownSelection(rootNode);
}

/**
 * Create a single-line `.btn` element from JavaScript (no subtitles).
 * Supports default pill button, icon button (leading icon + label), icon-only
 * button (`iconOnly: true`), danger, ghost, and hold-to-confirm.
 *
 * @param {Object} [options] - Button configuration.
 * @param {string} [options.id] - Element id.
 * @param {string} [options.icon] - Phosphor icon key (leading icon).
 * @param {boolean} [options.iconOnly=false] - Render as circular `.btn_icon` button.
 * @param {string} [options.title] - Button label text (ignored when `iconOnly`).
 * @param {string} [options.dataI18n] - i18n key applied to the label.
 * @param {'default'|'danger'|'ghost'|'hold'} [options.variant='default'] - Colour/behaviour variant.
 * @param {number|boolean} [options.hold=false] - Hold duration in ms (or `true` for default).
 * @param {Function} [options.onClick] - Click handler.
 * @returns {HTMLButtonElement}
 */
export function createButton({
  id = "",
  icon = "",
  iconOnly = false,
  title = "",
  dataI18n = "",
  variant = "default",
  hold = false,
  onClick = null,
} = {}) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = iconOnly ? "btn btn_icon" : "btn";
  if (id) el.id = id;
  if (variant && variant !== "default") {
    el.setAttribute("data-variant", variant);
  }
  if (hold) {
    el.setAttribute("data-hold", typeof hold === "number" ? String(hold) : "");
  }

  let html = "";
  if (icon) html += `<i data-icon="${icon}"></i>`;
  if (!iconOnly && title) {
    html += `<span class="btn_title"${dataI18n ? ` data-i18n="${dataI18n}"` : ""}>${title}</span>`;
  }
  el.innerHTML = html;

  initButtons(el);

  if (onClick) {
    el.addEventListener("click", onClick);
  }

  return el;
}

// Thời gian giữ chuột (ms) để xác nhận tác vụ trên nút dạng hold.
const DEFAULT_HOLD_DURATION_MS = 650;

/**
 * Wires a hold-to-confirm `.btn` (`data-variant="hold"` or `data-hold="<ms>"`).
 * Holding for the configured duration sweeps the background fill, then fires
 * `holdconfirm` and a synthetic `click`.
 *
 * @param {HTMLElement} btn - The button element to enhance.
 */
function initHoldButton(btn) {
  if (btn.dataset.holdReady) return;
  btn.dataset.holdReady = "1";

  const rawDuration = Number(btn.getAttribute("data-hold"));
  const duration =
    Number.isFinite(rawDuration) && rawDuration > 0
      ? rawDuration
      : DEFAULT_HOLD_DURATION_MS;
  btn.style.setProperty("--hold-duration", `${duration}ms`);

  let holdTimer = null;
  let bypassHold = false;

  const cancelHold = () => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
    btn.classList.remove("is_holding");
  };

  const startHold = () => {
    if (btn.disabled || btn.hasAttribute("disabled") || holdTimer) return;
    btn.classList.add("is_holding");
    holdTimer = setTimeout(() => {
      holdTimer = null;
      btn.classList.remove("is_holding");
      btn.dispatchEvent(new CustomEvent("holdconfirm", { bubbles: true }));
      bypassHold = true;
      btn.click();
      bypassHold = false;
    }, duration);
  };

  btn.addEventListener(
    "click",
    (e) => {
      if (!bypassHold) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    },
    true,
  );

  btn.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    startHold();
  });
  btn.addEventListener("pointerup", cancelHold);
  btn.addEventListener("pointerleave", cancelHold);
  btn.addEventListener("pointercancel", cancelHold);
  btn.addEventListener("blur", cancelHold);

  btn.addEventListener("keydown", (e) => {
    if (e.key === " " && !e.repeat) {
      e.preventDefault();
      startHold();
    }
  });
  btn.addEventListener("keyup", (e) => {
    if (e.key === " ") {
      cancelHold();
    }
  });
}
