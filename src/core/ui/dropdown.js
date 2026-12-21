import "./dropdown.css";
import { Icons } from "/src/core/icon.js";

// Spring tuning parameters (Vietnamese per project comment rules).
const SPRING = {
  // Độ cứng lò xo khi mở — cao hơn sẽ bung nhanh và dứt khoát hơn.
  openStiffness: 550,
  // Độ cản khi mở — giảm nhẹ để có cảm giác mượt mà gần tắt dần tới hạn (ζ ≈ 0.88).
  openDamping: 32,
  // Độ cứng lò xo khi đóng — cao hơn mở để thu gọn nhanh, phản hồi tốt.
  closeStiffness: 800,
  // Độ cản khi đóng — giữ không bị nảy ngược khi đóng về trigger (ζ ≈ 0.92).
  closeDamping: 42,
  // Ngưỡng sai số vị trí và vận tốc để coi như animation đã dừng hẳn.
  epsilonP: 0.001,
  epsilonV: 0.005,
};

const REDUCED_MOTION = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function stopSpring(dropdown) {
  if (dropdown?._spring?.rafId) {
    cancelAnimationFrame(dropdown._spring.rafId);
    dropdown._spring.rafId = null;
  }
}

// Apply a single scalar spring progress `p` (0 = closed, 1 = open) to every
// geometric property in the exact same frame so outer & inner NEVER desync.
function applySpringFrame(dropdown, inner, p) {
  const geom = dropdown._geom;
  if (!geom) return;

  const clampedR = Math.max(0, Math.min(1, p));
  if (geom.isCapsule) {
    const top = lerp(geom.closedTop, geom.openTop, p);
    const height = Math.max(geom.closedHeight * 0.5, lerp(geom.closedHeight, geom.openHeight, p));
    const innerY = lerp(geom.closedInnerY, geom.openInnerY, p);
    const radius = lerp(20, 18, clampedR);

    dropdown.style.top = `${top}px`;
    dropdown.style.height = `${height}px`;
    dropdown.style.borderRadius = `${radius}px`;
    if (inner) {
      inner.style.top = `${innerY}px`;
    }
  } else {
    const height = Math.max(0, lerp(0, geom.openHeight, p));
    const radius = lerp(20, 18, clampedR);
    dropdown.style.height = `${height}px`;
    dropdown.style.borderRadius = `${radius}px`;
  }
}

function finalizeClose(dropdown, btn) {
  stopSpring(dropdown);
  const inner = dropdown.querySelector(".dropdown_inner");

  if (btn) btn.classList.remove("btn_active");
  dropdown.classList.remove("active", "opening", "closing", "is-scrollable", "open_upwards", "is-capsule", "is-action-menu");
  dropdown._geom = null;
  dropdown._spring = null;

  // Return to original DOM placeholder if portaled
  if (dropdown._placeholder && dropdown._placeholder.parentNode) {
    dropdown._placeholder.parentNode.insertBefore(dropdown, dropdown._placeholder);
    dropdown._placeholder.remove();
    dropdown._placeholder = null;
  }

  dropdown.style.removeProperty("position");
  dropdown.style.removeProperty("left");
  dropdown.style.removeProperty("top");
  dropdown.style.removeProperty("bottom");
  dropdown.style.removeProperty("width");
  dropdown.style.removeProperty("z-index");
  dropdown.style.removeProperty("max-height");
  dropdown.style.removeProperty("height");
  dropdown.style.removeProperty("border-radius");
  dropdown.style.removeProperty("overflow");
  if (inner) {
    inner.style.removeProperty("top");
  }
}

function finalizeOpen(dropdown) {
  const geom = dropdown._geom;
  const inner = dropdown.querySelector(".dropdown_inner");
  applySpringFrame(dropdown, inner, 1);

  if (geom?.needsScroll && inner && dropdown.classList.contains("opening")) {
    dropdown.classList.add("is-scrollable");
    inner.style.removeProperty("top");
    dropdown.scrollTop = geom.initialScrollTop || 0;
  }
}

function runSpring(dropdown, btn, target) {
  if (!dropdown._spring) {
    dropdown._spring = { p: 0, v: 0, target, lastTime: 0, rafId: null };
  } else {
    dropdown._spring.target = target;
  }

  const spring = dropdown._spring;
  const inner = dropdown.querySelector(".dropdown_inner");

  if (REDUCED_MOTION()) {
    spring.p = target;
    spring.v = 0;
    if (target === 0) {
      finalizeClose(dropdown, btn);
    } else {
      finalizeOpen(dropdown);
    }
    return;
  }

  if (spring.rafId) return; // Already ticking; updated `spring.target` takes effect seamlessly.

  spring.lastTime = performance.now();

  const tick = (now) => {
    const rawDt = (now - spring.lastTime) / 1000;
    spring.lastTime = now;
    const dt = Math.min(Math.max(rawDt, 0.001), 0.05);

    const isOpening = spring.target === 1;
    const stiffness = isOpening ? SPRING.openStiffness : SPRING.closeStiffness;
    const damping = isOpening ? SPRING.openDamping : SPRING.closeDamping;

    // Substep integration for consistent stability across 60Hz–240Hz displays.
    const steps = dt > 0.02 ? 3 : 2;
    const subDt = dt / steps;
    for (let i = 0; i < steps; i++) {
      const displacement = spring.p - spring.target;
      const force = -stiffness * displacement - damping * spring.v;
      spring.v += force * subDt;
      spring.p += spring.v * subDt;
    }

    const settled = Math.abs(spring.p - spring.target) < SPRING.epsilonP && Math.abs(spring.v) < SPRING.epsilonV;

    if (settled) {
      spring.p = spring.target;
      spring.v = 0;
      spring.rafId = null;
      if (spring.target === 0) {
        finalizeClose(dropdown, btn);
      } else {
        finalizeOpen(dropdown);
      }
      return;
    }

    applySpringFrame(dropdown, inner, spring.p);
    spring.rafId = requestAnimationFrame(tick);
  };

  spring.rafId = requestAnimationFrame(tick);
}

// Resolve the `.dropdown` panel that belongs to a `.btn[data-action="dropdown"]`, looking
// through any non-dropdown siblings in between (e.g. labels or svg wrappers).
function findDropdown(btn) {
  if (btn?._dropdown) return btn._dropdown;
  let node = btn ? btn.nextElementSibling : null;
  while (node && !node.classList.contains("dropdown")) {
    node = node.nextElementSibling;
  }
  if (node) {
    btn._dropdown = node;
    node._controlBtn = btn;
  }
  return node;
}

// Resolve the dropdown trigger that controls a `.dropdown` panel.
function findControlButton(dropdown) {
  if (dropdown?._controlBtn) return dropdown._controlBtn;
  let node = dropdown ? dropdown.previousElementSibling : null;
  while (node && !node.matches(".btn[data-action='dropdown']")) {
    node = node.previousElementSibling;
  }
  if (node) {
    dropdown._controlBtn = node;
    node._dropdown = dropdown;
  }
  return node;
}

// Close every open dropdown on the page except `except`.
export function closeAllDropdowns(except = null) {
  document.querySelectorAll(".dropdown.opening").forEach((sub) => {
    if (sub !== except) closeDropdown(sub, findControlButton(sub));
  });
}

export function ensureDropdownInner(dropdown) {
  let inner = dropdown.querySelector(".dropdown_inner");
  if (!inner) {
    inner = document.createElement("div");
    inner.className = "dropdown_inner";
    while (dropdown.firstChild) {
      inner.appendChild(dropdown.firstChild);
    }
    dropdown.appendChild(inner);
  }
  return inner;
}

// Open a dropdown using a single-scalar rAF spring so outer morph & inner
// position share the exact same frame and reverse seamlessly mid-flight.
export function openDropdown(dropdown, btn) {
  if (!dropdown || !btn) return;
  closeAllDropdowns(dropdown);

  const inner = ensureDropdownInner(dropdown);

  // Fast path: interrupted mid-close — preserve spring `p` and velocity `v`.
  if (dropdown.classList.contains("active") && dropdown._geom && dropdown._spring) {
    dropdown.classList.remove("closing");
    dropdown.classList.add("opening");
    btn.classList.add("btn_active");
    runSpring(dropdown, btn, 1);
    return;
  }

  const valueItems = dropdown.querySelectorAll(".dropdown_item[data-value]");
  const isCapsule = valueItems.length > 0;

  if (isCapsule) {
    const flagged = dropdown.querySelector('.dropdown_item[data-selected="true"]');
    if (!flagged) markSelectedItem(dropdown, valueItems[0]);
  }

  // Portal to document.body to break free from ancestor Backdrop Roots and overflow clipping
  if (dropdown.parentElement !== document.body) {
    dropdown._placeholder = document.createComment("dropdown-portal-placeholder");
    dropdown.parentElement?.insertBefore(dropdown._placeholder, dropdown);
    document.body.appendChild(dropdown);
  }

  const rect = btn.getBoundingClientRect();
  const gap = 6;
  const padding = 8;
  const maxCap = 440;
  const borderY = 2; // 1px top + 1px bottom
  const borderTop = 1;

  // Position base coordinates before hidden measurement pass (keep sub-pixel precision)
  dropdown.style.position = "fixed";
  dropdown.style.left = `${rect.left}px`;
  dropdown.style.width = `${rect.width}px`;
  dropdown.style.maxHeight = "none";
  dropdown.style.removeProperty("height");
  dropdown.style.removeProperty("border-radius");
  dropdown.style.removeProperty("overflow");
  dropdown.scrollTop = 0;

  dropdown.classList.remove("closing", "opening", "is-scrollable", "open_upwards", "is-capsule", "is-action-menu");
  dropdown.classList.add(isCapsule ? "is-capsule" : "is-action-menu");
  dropdown.classList.add("measuring");

  const innerHeight = inner.offsetHeight;
  const naturalHeight = innerHeight + borderY;
  const activeItem = isCapsule ? dropdown.querySelector('.dropdown_item[data-selected="true"]') : null;
  const activeCenterInInner = activeItem ? activeItem.offsetTop + activeItem.offsetHeight / 2 : innerHeight / 2;

  dropdown.classList.remove("measuring");

  // Ensure stacking z-index is higher than parent containers (modals, popovers, sidebars)
  let highestZ = 40;
  const dialogRoot = btn.closest(".dialog_root");
  if (dialogRoot) {
    const dialogZ = parseInt(getComputedStyle(dialogRoot).zIndex, 10);
    if (!isNaN(dialogZ)) highestZ = Math.max(highestZ, dialogZ + 10);
  }
  const parentContainer = btn.closest(".wallpaper_switcher_sidebar, .popover_panel");
  if (parentContainer) {
    const containerZ = parseInt(getComputedStyle(parentContainer).zIndex, 10);
    if (!isNaN(containerZ)) highestZ = Math.max(highestZ, containerZ + 10);
  }
  dropdown.style.zIndex = highestZ;

  if (isCapsule && activeItem) {
    btn.classList.add("is-capsule-trigger");

    const maxAllowed = Math.max(120, Math.min(maxCap, window.innerHeight - padding * 2));
    const needsScroll = naturalHeight > maxAllowed;
    const openHeight = Math.min(naturalHeight, maxAllowed);

    const closedTop = rect.top;
    const closedHeight = rect.height;
    const closedInnerY = closedHeight / 2 - borderTop - activeCenterInInner;

    const triggerCenterY = rect.top + rect.height / 2;
    const rawOpenTop = triggerCenterY - (borderTop + activeCenterInInner);
    const maxTop = Math.max(padding, window.innerHeight - padding - openHeight);
    const openTop = Math.min(Math.max(padding, rawOpenTop), maxTop);

    let initialScrollTop = 0;
    if (needsScroll) {
      const maxScroll = Math.max(0, innerHeight - (openHeight - borderY));
      const desiredScroll = Math.round(activeCenterInInner - (openHeight - borderY) / 2);
      initialScrollTop = Math.min(Math.max(0, desiredScroll), maxScroll);
    }

    dropdown._geom = {
      isCapsule: true,
      closedTop,
      closedHeight,
      closedInnerY,
      openTop,
      openHeight,
      openInnerY: -initialScrollTop,
      needsScroll,
      initialScrollTop,
    };
    dropdown.style.bottom = "auto";
  } else {
    btn.classList.remove("is-capsule-trigger");

    const spaceBelow = window.innerHeight - rect.bottom - gap - padding;
    const spaceAbove = rect.top - gap - padding;
    const openUpwards = spaceBelow < naturalHeight && spaceAbove > spaceBelow;
    const available = Math.max(120, Math.min(maxCap, openUpwards ? spaceAbove : spaceBelow));
    const needsScroll = naturalHeight > available;
    const openHeight = Math.min(naturalHeight, available);

    dropdown.classList.toggle("open_upwards", openUpwards);
    if (openUpwards) {
      dropdown.style.bottom = `${window.innerHeight - rect.top + gap}px`;
      dropdown.style.top = "auto";
    } else {
      dropdown.style.top = `${rect.bottom + gap}px`;
      dropdown.style.bottom = "auto";
    }

    dropdown._geom = {
      isCapsule: false,
      openHeight,
      needsScroll,
      initialScrollTop: 0,
    };
  }

  dropdown._spring = { p: 0, v: 0, target: 1, lastTime: 0, rafId: null };
  dropdown.classList.add("active", "opening");
  btn.classList.add("btn_active");

  applySpringFrame(dropdown, inner, 0);
  runSpring(dropdown, btn, 1);
}

// Close an open dropdown seamlessly from its current spring position & velocity.
export function closeDropdown(dropdown, btn) {
  if (!dropdown) return;
  if (!btn) btn = findControlButton(dropdown);

  if (!dropdown.classList.contains("active")) return;

  const inner = dropdown.querySelector(".dropdown_inner");
  const geom = dropdown._geom;

  // Preserve exact scroll offset before collapsing so there is zero jump
  if (dropdown.classList.contains("is-scrollable") && inner && geom) {
    const currentScroll = dropdown.scrollTop;
    dropdown.classList.remove("is-scrollable");
    dropdown.scrollTop = 0;
    if (geom.isCapsule) {
      geom.openInnerY = -currentScroll;
      inner.style.top = `${-currentScroll}px`;
    }
  }

  // Recompute closedInnerY from the *current* selected item so picking a
  // different row collapses smoothly onto the newly chosen item.
  if (geom?.isCapsule && inner) {
    const activeItem = inner.querySelector('.dropdown_item[data-selected="true"]');
    if (activeItem) {
      const borderTop = 1;
      const activeCenterInInner = activeItem.offsetTop + activeItem.offsetHeight / 2;
      geom.closedInnerY = geom.closedHeight / 2 - borderTop - activeCenterInInner;
    }
  }

  dropdown.classList.remove("opening");
  dropdown.classList.add("closing");

  if (geom && !geom.isCapsule && btn) {
    btn.classList.remove("btn_active");
  }

  runSpring(dropdown, btn, 0);
}

// Toggle a dropdown open/closed, closing any other open panel first.
export function toggleDropdown(dropdown, btn) {
  if (!dropdown || !btn) return;
  if (dropdown.classList.contains("opening")) {
    closeDropdown(dropdown, btn);
  } else {
    openDropdown(dropdown, btn);
  }
}

// Flag exactly one item as the current selection so the checkmark (CSS ::before)
// appears on it and nowhere else.
function markSelectedItem(dropdown, item) {
  dropdown.querySelectorAll(".dropdown_item[data-selected]").forEach((el) => {
    if (el !== item) el.removeAttribute("data-selected");
  });
  item.setAttribute("data-selected", "true");
}

// Upgrade every native select that opted in (`.native_select` or `[data-custom]`)
// inside `rootNode`. Safe to call repeatedly.
export function initCustomSelects(rootNode = document) {
  rootNode.querySelectorAll("select.native_select, select[data-custom]").forEach((sel) => {
    upgradeSelectToDropdown(sel);
  });
}

// Ensure every value-selecting custom dropdown shows its checkmark on the row
// matching the button's current `data-selected`. Called whenever markup is
// (re)populated. Action menus (rows without `data-value`, e.g. "add effect")
// are left untouched — they have no persistent selection.
export function syncDropdownSelection(rootNode = document) {
  rootNode.querySelectorAll(".dropdown_wrapper").forEach((wrapper) => {
    const btn = wrapper.querySelector(".btn[data-action='dropdown']");
    const dropdown = wrapper.querySelector(".dropdown");
    if (!btn || !dropdown) return;

    const items = dropdown.querySelectorAll(".dropdown_item[data-value]");
    if (items.length === 0) return;

    // An explicit data-selected on a row wins; otherwise fall back to the
    // wrapper's selected value, then to the first row.
    const flagged = Array.from(dropdown.querySelectorAll('.dropdown_item[data-selected="true"]')).pop();
    const currentValue = btn.getAttribute("data-selected");
    const item =
      flagged || (currentValue != null ? dropdown.querySelector(`.dropdown_item[data-value="${currentValue}"]`) : null) || items[0];

    if (item) markSelectedItem(dropdown, item);
  });
}

// Build the unified custom dropdown markup for a value list and insert it next
// to `selectEl`, hiding the native `<select>` but keeping it in the DOM (and
// keeping its `id`) as the source of truth. Returns the trigger button.
//
// The native select keeps receiving programmatic `.value` writes, so existing
// code that reads `select.value` / attaches a `change` listener continues to
// work; picks in the custom UI are mirrored back onto it and a native `change`
// is fired.
export function upgradeSelectToDropdown(selectEl) {
  if (!selectEl || selectEl.dataset.dropdownUpgraded === "true") return null;
  selectEl.dataset.dropdownUpgraded = "true";

  const options = Array.from(selectEl.options).map((opt) => ({
    value: opt.value,
    label: opt.textContent,
    i18n: opt.getAttribute("data-i18n"),
  }));

  const wrapper = document.createElement("div");
  wrapper.className = "dropdown_wrapper";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn";
  btn.setAttribute("data-action", "dropdown");
  // The trigger carries the original id so `getElementById(name)` keeps finding
  // a single element (the visible control). The hidden select gets a derived id.
  if (selectEl.id) {
    btn.id = selectEl.id;
    selectEl.id = `${selectEl.id}-native`;
  }

  const label = document.createElement("span");
  label.className = "selected_value";
  btn.appendChild(label);

  const chevron = document.createElement("div");
  chevron.className = "sbsctsvg";
  chevron.innerHTML = Icons.chevronUpDown;
  btn.appendChild(chevron);

  const panel = document.createElement("div");
  panel.className = "dropdown";
  const inner = document.createElement("div");
  inner.className = "dropdown_inner";
  options.forEach((opt) => {
    const item = document.createElement("div");
    item.className = "dropdown_item";
    item.dataset.value = opt.value;
    if (opt.i18n) item.setAttribute("data-i18n", opt.i18n);
    item.textContent = opt.label;
    inner.appendChild(item);
  });
  panel.appendChild(inner);

  wrapper.append(btn, panel);
  btn._dropdown = panel;
  panel._controlBtn = btn;
  // Hide the select but keep it as the value store; link the pair both ways so
  // `setDropdownValue` can find the visible UI from the select.
  selectEl.classList.add("hidden");
  selectEl.dataset.dropdownFor = "true";
  selectEl.parentElement.insertBefore(wrapper, selectEl);
  selectEl._customDropdown = wrapper;
  // Link the panel back to the select so the document-level `dropdownChange`
  // handler (dispatched on `document`, not on the panel) can find it.
  panel._nativeSelect = selectEl;

  // Seed the label/checkmark from the select's current value.
  syncDropdownFromSelect(selectEl, options[0] && options[0].value);

  return btn;
}

// Push a value into a select's paired custom dropdown (label + checkmark).
function syncDropdownFromSelect(selectEl, fallbackValue) {
  const wrapper = selectEl._customDropdown;
  if (!wrapper) return;
  const btn = wrapper.querySelector(".btn[data-action='dropdown']");
  const value = selectEl.value || fallbackValue;
  if (btn && value != null) setDropdownValue(btn, value);
}

export function setDropdownValue(btn, value) {
  if (!btn) return;

  if (btn.tagName === "SELECT") {
    btn.value = value;
    btn.setAttribute("data-selected", value);
    // Keep the paired custom dropdown in sync when this select was upgraded.
    syncDropdownFromSelect(btn, value);
    return;
  }

  let dropdown = findDropdown(btn);

  if (dropdown) {
    const item = dropdown.querySelector(`.dropdown_item[data-value="${value}"]`);
    const displaySpan = btn.querySelector(".selected_value");

    if (item && displaySpan) {
      displaySpan.textContent = item.textContent;

      if (item.hasAttribute("data-i18n")) {
        displaySpan.setAttribute("data-i18n", item.getAttribute("data-i18n"));
      } else {
        displaySpan.removeAttribute("data-i18n");
      }

      markSelectedItem(dropdown, item);
      btn.setAttribute("data-selected", value);

      // Mirror onto the hidden native select when this came from one, so its
      // `.value` stays authoritative for code that reads it.
      if (dropdown._nativeSelect) dropdown._nativeSelect.value = value;
    }
  }
}

function updateDropdownUI(dropdownId, value) {
  const btn = document.getElementById(dropdownId);
  setDropdownValue(btn, value);
}

let isSubToggleInitialized = false;

export function initSubToggle() {
  if (isSubToggleInitialized) return;
  isSubToggleInitialized = true;

  document.addEventListener("change", (event) => {
    const target = event.target;
    // Upgraded selects are hidden value stores: the custom dropdown already
    // announced the pick with the trigger's id, so ignore their synthetic
    // `change` to avoid a duplicate `dropdownChange` under the wrong id.
    if (target && target.tagName === "SELECT") {
      if (target.dataset.dropdownUpgraded === "true") return;
      target.blur();
      target.setAttribute("data-selected", target.value);
      const changeEvent = new CustomEvent("dropdownChange", {
        bubbles: true,
        detail: { id: target.id, value: target.value },
      });
      document.dispatchEvent(changeEvent);
    }
  });

  // Prevent mouse focus on the trigger button so scrollable containers don't
  // focus-scroll on mousedown and trigger closeAllDropdowns() before `click`.
  document.addEventListener("mousedown", (event) => {
    if (event.target.closest?.(".btn[data-action='dropdown']")) {
      event.preventDefault();
    }
  });

  document.addEventListener("click", (event) => {
    const target = event.target;
    const isClickInsideDropdown = target.closest(".dropdown_wrapper") || target.closest(".dropdown");

    if (!isClickInsideDropdown) {
      closeAllDropdowns();
    }

    const btn = target.closest(".btn[data-action='dropdown']");
    if (btn) {
      const dropdown = findDropdown(btn);
      if (dropdown) {
        toggleDropdown(dropdown, btn);
      }
      return;
    }

    const item = target.closest(".dropdown_item");
    if (item) {
      const dropdown = item.closest(".dropdown");
      const controlBtn = findControlButton(dropdown);

      if (controlBtn) {
        const value = item.getAttribute("data-value");
        const id = controlBtn.id;

        if (value !== null) {
          // Value row: reflect the choice immediately (label, checkmark and data-selected).
          markSelectedItem(dropdown, item);
          setDropdownValue(controlBtn, value);

          // If this dropdown was upgraded from a native select, mirror the
          // pick onto it and re-emit a native `change` for legacy listeners.
          if (dropdown._nativeSelect) {
            dropdown._nativeSelect.value = value;
            dropdown._nativeSelect.dispatchEvent(new Event("change", { bubbles: true }));
          }

          const changeEvent = new CustomEvent("dropdownChange", {
            bubbles: true,
            detail: { id: id, value: value },
          });
          document.dispatchEvent(changeEvent);
        } else {
          // Action menu row (no data-value, e.g. "Add effect"):
          item._handled = true;
          if (typeof item._action === "function") {
            item._action(item);
          }
          const actionEvent = new CustomEvent("dropdownAction", {
            bubbles: true,
            detail: { id: id, item },
          });
          item.dispatchEvent(actionEvent);
          setTimeout(() => {
            item._handled = false;
          }, 300);
        }

        closeDropdown(dropdown, controlBtn);
      }
    }
  });

  // Close open dropdowns when scrolling any container (except when scrolling the dropdown itself)
  window.addEventListener(
    "scroll",
    (event) => {
      if (event.target && (event.target.classList?.contains("dropdown") || event.target.closest?.(".dropdown"))) {
        return;
      }
      closeAllDropdowns();
    },
    true,
  );

  window.addEventListener("resize", () => {
    closeAllDropdowns();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      closeAllDropdowns();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      const btn = event.target.closest?.(".btn[data-action='dropdown']");
      if (btn) {
        event.preventDefault();
        const dropdown = findDropdown(btn);
        if (dropdown) toggleDropdown(dropdown, btn);
      }
    }
  });

  document.addEventListener("dropdownChange", (e) => {
    const { id, value } = e.detail;
    if (id && value !== undefined && value !== null) {
      updateDropdownUI(id, value);
    }
  });
}
