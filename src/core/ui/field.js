import "./field.css";
import { Icons } from "/src/core/icon.js";

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

let isToggleBlurListenerAttached = false;
function initToggleClickBlur() {
  if (isToggleBlurListenerAttached) return;
  isToggleBlurListenerAttached = true;
  document.addEventListener("click", (e) => {
    // e.detail > 0 means pointer/mouse click (keyboard Space/Enter has detail === 0)
    if (e.detail > 0) {
      const toggle =
        e.target.closest?.('.field[data-field="toggle"]') ||
        (e.target.matches?.('input[type="checkbox"]') ? e.target : null);
      if (toggle) {
        const input = toggle.matches?.('input[type="checkbox"]')
          ? toggle
          : toggle.querySelector('input[type="checkbox"]');
        if (input && document.activeElement === input) {
          input.blur();
        }
      }
    }
  });
}

/**
 * Wires a `.field[data-field="color"]` label: renders the trailing hex readout +
 * swatch and keeps them synced with the hidden native `<input type="color">`.
 *
 * @param {HTMLElement} field - The color field label.
 */
function initColorField(field) {
  const input = field.querySelector('input[type="color"]');
  if (!input || field.dataset.colorReady) return;
  field.dataset.colorReady = "1";

  field.insertAdjacentHTML(
    "beforeend",
    `<span class="field_color_trail"><span class="field_color_hex"></span><span class="field_color_swatch"></span></span>`,
  );
  const hexEl = field.querySelector(".field_color_hex");
  const sync = () => {
    hexEl.textContent = input.value.toUpperCase();
    field.style.setProperty("--field-color-value", input.value);
  };
  input.addEventListener("input", sync);
  input.addEventListener("change", sync);
  sync();
}

/**
 * Programmatically sets the value of a color field and refreshes its swatch.
 *
 * @param {HTMLElement} field - A `.field[data-field="color"]` element.
 * @param {string} hex - Color in `#rrggbb` form; invalid values are ignored.
 */
export function setColorFieldValue(field, hex) {
  const input = field?.querySelector('input[type="color"]');
  if (!input || !HEX_COLOR.test(hex)) return;
  input.value = hex.toLowerCase();
  const hexEl = field.querySelector(".field_color_hex");
  if (hexEl) hexEl.textContent = input.value.toUpperCase();
  field.style.setProperty("--field-color-value", input.value);
}

/**
 * Initializes all `.field[data-field]` interactive rows within `rootNode`
 * (including `rootNode` itself), injecting trailing affordances:
 *   toggle   -> switch track (.ts-track > .ts-thumb)
 *   submenu  -> chevron right (.field_action_icon)
 *   external -> external link icon (.field_action_icon)
 *   color    -> hex readout + swatch (.field_color_trail)
 *
 * @param {HTMLElement|Document} [rootNode=document] - Subtree to scan.
 */
export function initFields(rootNode = document) {
  initToggleClickBlur();
  if (!rootNode || typeof rootNode.querySelectorAll !== "function") return;

  const fields = Array.from(rootNode.querySelectorAll(".field[data-field]"));
  if (rootNode.nodeType === 1 && rootNode.matches?.(".field[data-field]")) {
    fields.unshift(rootNode);
  }

  fields.forEach((field) => {
    const type = field.getAttribute("data-field");

    if (type === "toggle") {
      if (!field.querySelector(".ts-track")) {
        field.insertAdjacentHTML(
          "beforeend",
          `<div class="ts-track"><div class="ts-thumb"></div></div>`,
        );
      }
    } else if (type === "submenu") {
      if (!field.querySelector(".field_action_icon")) {
        field.insertAdjacentHTML(
          "beforeend",
          `<span class="field_action_icon">${Icons.chevronRight}</span>`,
        );
      }
    } else if (type === "external") {
      if (!field.querySelector(".field_action_icon")) {
        field.insertAdjacentHTML(
          "beforeend",
          `<span class="field_action_icon">${Icons.externalLink}</span>`,
        );
      }
    } else if (type === "color") {
      initColorField(field);
    }
  });
}

/**
 * Create a `.field` interactive row from JavaScript.
 *
 * @param {Object} [options] - Field configuration.
 * @param {string} [options.id] - Element id.
 * @param {string} [options.icon] - Phosphor icon key (leading icon beside title).
 * @param {string} [options.title] - Primary label.
 * @param {string} [options.dataI18n] - i18n key applied to the title.
 * @param {string} [options.desc] - Optional secondary description (rendered flush left).
 * @param {'toggle'|'submenu'|'external'|'color'|'action'} [options.type='action'] - Field type.
 * @param {boolean} [options.checked=false] - Initial checked state for toggle fields.
 * @param {string} [options.value='#ffffff'] - Initial `#rrggbb` value for color fields.
 * @param {string} [options.href=''] - Destination URL for external link fields.
 * @param {Function} [options.onClick] - Click handler (for submenu/action/external).
 * @param {function(string): void} [options.onChange] - Live change handler for color fields.
 * @returns {HTMLElement & { value?: string }}
 */
export function createField({
  id = "",
  icon = "",
  title = "",
  dataI18n = "",
  desc = "",
  type = "action",
  checked = false,
  value = "#ffffff",
  href = "",
  onClick = null,
  onChange = null,
} = {}) {
  const isToggle = type === "toggle";
  const isColor = type === "color";
  const isLink = type === "external" && Boolean(href);
  const tag = isToggle || isColor ? "label" : isLink ? "a" : "button";
  const el = document.createElement(tag);
  el.className = "field";
  if (id) el.id = id;
  if (tag === "button") el.type = "button";
  if (isLink) {
    el.href = href;
    el.target = "_blank";
    el.rel = "noopener noreferrer";
  }
  if (type !== "action") el.setAttribute("data-field", type);

  let html = "";
  if (icon) html += `<i data-icon="${icon}"></i>`;

  html += `<div class="field_body">`;
  if (title) {
    html += `<span class="field_title"${dataI18n ? ` data-i18n="${dataI18n}"` : ""}>${title}</span>`;
  }
  if (desc) html += `<span class="field_desc">${desc}</span>`;
  html += `</div>`;

  if (isToggle) {
    html += `<input type="checkbox"${id ? ` id="${id}_input"` : ""}${checked ? " checked" : ""} />`;
  }
  if (isColor) {
    html += `<input type="color"${id ? ` id="${id}_input"` : ""} value="${HEX_COLOR.test(value) ? value.toLowerCase() : "#ffffff"}" />`;
  }

  el.innerHTML = html;
  initFields(el);

  if (isColor) {
    const input = el.querySelector('input[type="color"]');
    if (onChange) input.addEventListener("input", () => onChange(input.value));
    Object.defineProperty(el, "value", {
      get: () => input.value,
      set: (hex) => setColorFieldValue(el, hex),
    });
  } else if (onClick && !isToggle) {
    el.addEventListener("click", onClick);
  }

  return el;
}
