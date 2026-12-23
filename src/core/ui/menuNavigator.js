import "./menuNavigator.css";

/** Allowed slide directions for MenuNavigator transitions. */
const VALID_DIRECTIONS = new Set(["right", "left", "bottom", "top"]);

/**
 * Thời gian dự phòng (ms) để dọn DOM nếu trình duyệt không bắn `transitionend`.
 * Cần khớp với `--nav-motion` / `--settings-motion` (mặc định 800ms).
 */
const DEFAULT_TRANSITION_MS = 800;

/**
 * Custom event name bubbled from nested viewports whenever the active leaf
 * view changes its requested width/height.
 */
export const NAV_SIZE_CHANGE_EVENT = "menu-nav:sizechange";

/** Active navigator instances indexed by their viewport element. */
const viewportInstances = new Map();

/**
 * Normalize a CSS dimension input (number -> px string, empty -> null).
 * @param {string|number|null|undefined} value
 * @returns {string|null}
 */
function normalizeDimension(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? `${value}px` : null;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) return `${trimmed}px`;
    return trimmed;
  }
  return null;
}

/**
 * Normalize an element, selector, or array of elements into an HTMLElement array.
 * @param {HTMLElement|HTMLElement[]|NodeList|string|null|undefined} input
 * @param {ParentNode} [scope]
 * @returns {HTMLElement[]}
 */
function normalizeElements(input, scope = document) {
  if (!input) return [];
  if (input instanceof HTMLElement) return [input];
  if (typeof input === "string") {
    const found = scope.querySelectorAll(input);
    return Array.from(found).filter((el) => el instanceof HTMLElement);
  }
  if (Array.isArray(input) || input instanceof NodeList) {
    return Array.from(input).filter((el) => el instanceof HTMLElement);
  }
  return [];
}

/**
 * @typedef {Object} NavSize
 * @property {string|number|null} [width]
 * @property {string|number|null} [height]
 */

/**
 * @typedef {Object} MenuNavigatorOptions
 * @property {HTMLElement} viewport - Parent viewport element hosting both views.
 * @property {HTMLElement} defaultView - Primary child view shown at rest.
 * @property {HTMLElement} secondaryView - Secondary child view sliding in when opened.
 * @property {HTMLElement} [contentTarget] - Element inside `secondaryView` where dynamic content is mounted (defaults to `.nav_body` / `.submenu_body` or `secondaryView`).
 * @property {HTMLElement} [sizeTarget] - Element receiving `--nav-active-width` / `--nav-active-height` (defaults to `viewport`).
 * @property {"right"|"left"|"bottom"|"top"} [direction="right"] - Slide-in direction.
 * @property {number} [transitionMs=800] - Fallback transition duration in milliseconds.
 * @property {NavSize} [defaultSize] - Optional desired size when showing `defaultView`.
 * @property {NavSize} [secondarySize] - Optional desired size when showing `secondaryView`.
 * @property {HTMLElement|HTMLElement[]|NodeList|string} [triggers] - Elements that open `secondaryView` on click.
 * @property {HTMLElement|HTMLElement[]|NodeList|string} [backTriggers] - Elements that close `secondaryView` on click.
 * @property {boolean} [clearOnClose=false] - Clear `contentTarget.innerHTML` after exit transition completes.
 * @property {(root: HTMLElement) => void} [hydrate] - Optional subtree initializer (i18n, icons, buttons) run when mounting dynamic content.
 * @property {(nav: MenuNavigator) => boolean|void} [onBeforeOpen] - Guard before opening; return `false` to cancel.
 * @property {(nav: MenuNavigator) => void} [onOpen] - Called immediately when opening starts.
 * @property {(nav: MenuNavigator) => void} [onEntered] - Called once the enter transition finishes.
 * @property {(nav: MenuNavigator, force: boolean) => boolean|void} [onBeforeClose] - Guard before closing (skipped when `force` is true); return `false` to cancel.
 * @property {(nav: MenuNavigator) => void} [onClose] - Called immediately when closing starts (including forced close).
 * @property {(nav: MenuNavigator) => void} [onExited] - Called once the exit transition finishes.
 */

/**
 * Modular 1-viewport / 2-view sliding navigator.
 *
 * Each instance binds strictly one parent `viewport` and two child views
 * (`defaultView` and `secondaryView`). A child view of one `MenuNavigator` can
 * simultaneously be registered as the `viewport` of a nested `MenuNavigator`,
 * enabling arbitrary multi-level navigation with isolated CSS state and
 * automatic size bubbling up to the outermost host.
 */
export class MenuNavigator {
  /**
   * @param {MenuNavigatorOptions} options
   */
  constructor(options = {}) {
    const {
      viewport,
      defaultView,
      secondaryView,
      contentTarget = null,
      sizeTarget = null,
      direction = "right",
      transitionMs = DEFAULT_TRANSITION_MS,
      defaultSize = null,
      secondarySize = null,
      triggers = null,
      backTriggers = null,
      clearOnClose = false,
      hydrate = null,
      onBeforeOpen = null,
      onOpen = null,
      onEntered = null,
      onBeforeClose = null,
      onClose = null,
      onExited = null,
    } = options;

    if (!viewport || !defaultView || !secondaryView) {
      throw new Error(
        "MenuNavigator requires viewport, defaultView, and secondaryView elements.",
      );
    }

    this.viewport = viewport;
    this.defaultView = defaultView;
    this.secondaryView = secondaryView;
    this.contentTarget =
      contentTarget ||
      secondaryView.querySelector(":scope > .nav_body, :scope > .submenu_body") ||
      secondaryView;
    this.sizeTarget = sizeTarget || viewport;

    this._direction = VALID_DIRECTIONS.has(direction) ? direction : "right";
    this._transitionMs = transitionMs;
    this._clearOnClose = Boolean(clearOnClose);
    this._hydrate = typeof hydrate === "function" ? hydrate : null;

    this._defaultSize = {
      width: normalizeDimension(defaultSize?.width),
      height: normalizeDimension(defaultSize?.height),
    };
    this._baseSecondarySize = {
      width: normalizeDimension(secondarySize?.width),
      height: normalizeDimension(secondarySize?.height),
    };
    this._activeSecondarySize = { ...this._baseSecondarySize };
    this._childSize = { width: null, height: null };

    this._hooks = {
      onBeforeOpen,
      onOpen,
      onEntered,
      onBeforeClose,
      onClose,
      onExited,
    };

    this._isOpen = false;
    this._destroyed = false;
    this._enterTimer = null;
    this._exitTimer = null;
    this._activeTransitionListener = null;
    this._boundListeners = [];
    this._dynamicBackBtns = [];
    this._frozenStyles = new Map();

    // Register instance for nested coordination
    viewportInstances.set(this.viewport, this);

    // Initialize DOM state attributes
    this.viewport.setAttribute("data-nav-viewport", "");
    this.viewport.setAttribute("data-nav-open", "false");
    this.defaultView.setAttribute("data-nav-view", "primary");
    this.defaultView.setAttribute("data-nav-state", "active");
    this.defaultView.setAttribute("data-nav-direction", this._direction);
    this.secondaryView.setAttribute("data-nav-view", "secondary");
    this.secondaryView.setAttribute("data-nav-state", "inactive");
    this.secondaryView.setAttribute("data-nav-direction", this._direction);
    this.secondaryView.removeAttribute("data-nav-content-visible");

    // Listen for size changes bubbling up from nested navigators inside secondaryView
    this._onChildSizeChange = (e) => {
      if (this._destroyed) return;
      const detail = e.detail;
      if (!detail || detail.navigator === this) return;
      if (
        this.secondaryView.contains(e.target) ||
        e.target === this.secondaryView
      ) {
        e.stopPropagation();
        this._childSize = {
          width: normalizeDimension(detail.width),
          height: normalizeDimension(detail.height),
        };
        this._syncEffectiveSize();
      }
    };
    this.viewport.addEventListener(NAV_SIZE_CHANGE_EVENT, this._onChildSizeChange);

    // Bind static trigger buttons
    this._bindTriggerList(triggers, () => this.open());
    this._bindTriggerList(backTriggers, () => this.back());
  }

  /** Whether `secondaryView` is currently open. */
  get isOpen() {
    return this._isOpen;
  }

  /** Current slide direction. */
  get direction() {
    return this._direction;
  }

  /**
   * Look up a `MenuNavigator` registered on a given viewport element.
   * @param {HTMLElement} viewport
   * @returns {MenuNavigator|null}
   */
  static getInstance(viewport) {
    return viewportInstances.get(viewport) || null;
  }

  /**
   * Update the slide direction. When closed, snaps `secondaryView` to the new
   * resting offset without animating across the viewport.
   * @param {"right"|"left"|"bottom"|"top"} direction
   */
  setDirection(direction) {
    if (this._destroyed) return;
    const normalized = VALID_DIRECTIONS.has(direction) ? direction : "right";
    this._direction = normalized;

    if (!this._isOpen) {
      this.secondaryView.style.transition = "none";
      this.defaultView.setAttribute("data-nav-direction", normalized);
      this.secondaryView.setAttribute("data-nav-direction", normalized);
      void this.secondaryView.offsetWidth;
      this.secondaryView.style.removeProperty("transition");
    } else {
      this.defaultView.setAttribute("data-nav-direction", normalized);
      this.secondaryView.setAttribute("data-nav-direction", normalized);
    }
  }

  /**
   * Update the desired size of the currently open `secondaryView` and bubble
   * the change upward to any ancestor navigator / host.
   * @param {NavSize} size
   */
  setSize(size = {}) {
    if (this._destroyed) return;
    if ("width" in size) {
      this._activeSecondarySize.width = normalizeDimension(size.width);
    }
    if ("height" in size) {
      this._activeSecondarySize.height = normalizeDimension(size.height);
    }
    if (this._isOpen) {
      this._syncEffectiveSize();
    }
  }

  /**
   * Open `secondaryView` and recede `defaultView`.
   *
   * @param {Object} [overrides={}]
   * @param {HTMLElement|Node|string} [overrides.content] - Optional dynamic content to mount into `contentTarget`.
   * @param {"right"|"left"|"bottom"|"top"} [overrides.direction] - Optional slide direction override.
   * @param {string|number|null} [overrides.width] - Optional requested width for this open session.
   * @param {string|number|null} [overrides.height] - Optional requested height for this open session.
   * @param {boolean} [overrides.isFullScreen=false] - Shortcut for `width: "100vw"`.
   * @param {HTMLElement|HTMLElement[]|string} [overrides.backTriggers] - Optional per-open back buttons inside dynamic content.
   * @param {boolean} [overrides.clearOnClose] - Override `clearOnClose` for this session.
   * @returns {boolean} True if opening proceeded, false if cancelled by `onBeforeOpen`.
   */
  open(overrides = {}) {
    if (this._destroyed) return false;

    if (typeof this._hooks.onBeforeOpen === "function") {
      if (this._hooks.onBeforeOpen(this) === false) return false;
    }

    this._clearPendingTransitions();

    // Release any stale freeze on secondaryView before measuring/opening anew
    this._unfreezeElement(this.secondaryView);

    // Lock defaultView's width during horizontal transitions so it never
    // stretches or squishes when the outer viewport resizes for secondaryView.
    const nextDir = overrides.direction || this._direction;
    if (nextDir === "right" || nextDir === "left") {
      this._freezeWidth(this.defaultView);
    }

    // If replacing an already-open secondary view, reset any nested navigators inside it
    if (this._isOpen && overrides.content !== undefined) {
      this._closeChildNavigators(true);
      this._childSize = { width: null, height: null };
    }

    if (overrides.direction) {
      this.setDirection(overrides.direction);
    }

    if (typeof overrides.clearOnClose === "boolean") {
      this._sessionClearOnClose = overrides.clearOnClose;
    } else {
      this._sessionClearOnClose = undefined;
    }

    // Resolve requested size for this session
    this._activeSecondarySize = { ...this._baseSecondarySize };
    if (overrides.isFullScreen) {
      this._activeSecondarySize.width = "100vw";
    } else if ("width" in overrides) {
      this._activeSecondarySize.width = normalizeDimension(overrides.width);
    }
    if ("height" in overrides) {
      this._activeSecondarySize.height = normalizeDimension(overrides.height);
    }

    // Mount dynamic content if provided
    this._unbindDynamicBackBtns();
    if (overrides.content !== undefined) {
      this._mountContent(overrides.content);
      if (this._hydrate) {
        this._hydrate(this.secondaryView);
      }
    }

    if (overrides.backTriggers) {
      const btns = normalizeElements(overrides.backTriggers, this.secondaryView);
      for (const btn of btns) {
        const handler = (e) => {
          e.stopPropagation();
          this.back();
        };
        btn.addEventListener("click", handler);
        this._dynamicBackBtns.push({ el: btn, handler });
      }
    }

    this._isOpen = true;
    this.viewport.setAttribute("data-nav-open", "true");
    this.defaultView.setAttribute("data-nav-state", "receded");
    this.secondaryView.setAttribute("data-nav-state", "active");

    // Replay content fade-in even when replacing content while already open
    this.secondaryView.removeAttribute("data-nav-content-visible");
    void this.secondaryView.offsetWidth;
    this.secondaryView.setAttribute("data-nav-content-visible", "true");

    this._syncEffectiveSize();

    if (typeof this._hooks.onOpen === "function") {
      this._hooks.onOpen(this);
    }

    this._waitForTransition(this.secondaryView, () => {
      if (!this._isOpen || this._destroyed) return;
      if (typeof this._hooks.onEntered === "function") {
        this._hooks.onEntered(this);
      }
    }, "enter");

    return true;
  }

  /**
   * Close `secondaryView` and return to `defaultView`.
   * @param {boolean} [force=false] - Bypass `onBeforeClose` guard when true.
   * @returns {boolean} True if closing started (or already closed), false if blocked by guard.
   */
  back(force = false) {
    if (this._destroyed) return false;
    if (!this._isOpen) return true;

    if (!force && typeof this._hooks.onBeforeClose === "function") {
      if (this._hooks.onBeforeClose(this, force) === false) return false;
    }

    this._clearPendingTransitions();

    // Lock secondaryView's width while sliding out so it doesn't squish when
    // the outer viewport shrinks back to defaultView's size.
    if (this._direction === "right" || this._direction === "left") {
      this._freezeWidth(this.secondaryView);
    }

    // Cascade close to any open child navigators nested inside secondaryView
    this._closeChildNavigators(true);
    this._childSize = { width: null, height: null };

    this._isOpen = false;
    this.viewport.setAttribute("data-nav-open", "false");
    this.defaultView.setAttribute("data-nav-state", "active");
    this.secondaryView.setAttribute("data-nav-state", "inactive");
    this.secondaryView.removeAttribute("data-nav-content-visible");

    this._syncEffectiveSize();

    if (typeof this._hooks.onClose === "function") {
      try {
        this._hooks.onClose(this);
      } catch (err) {
        console.error("Error in MenuNavigator onClose hook:", err);
      }
    }

    const shouldClear =
      this._sessionClearOnClose !== undefined
        ? this._sessionClearOnClose
        : this._clearOnClose;

    this._waitForTransition(this.secondaryView, () => {
      if (this._isOpen || this._destroyed) return;
      this._unfreezeElement(this.defaultView);
      this._unfreezeElement(this.secondaryView);
      this._unbindDynamicBackBtns();
      if (shouldClear && this.contentTarget) {
        this.contentTarget.innerHTML = "";
      }
      if (typeof this._hooks.onExited === "function") {
        try {
          this._hooks.onExited(this);
        } catch (err) {
          console.error("Error in MenuNavigator onExited hook:", err);
        }
      }
    }, "exit");

    return true;
  }

  /**
   * Step back one level from the deepest open nested navigator inside this
   * navigator's `secondaryView`. If no child navigator is open, closes this
   * navigator itself. Useful for shared Back buttons or Escape key handling.
   *
   * @param {boolean} [force=false]
   * @returns {boolean}
   */
  backDeepest(force = false) {
    if (this._destroyed || !this._isOpen) return true;

    const openChild = this._findDirectOpenChild();
    if (openChild) {
      return openChild.backDeepest(force);
    }
    return this.back(force);
  }

  /**
   * Toggle between `defaultView` and `secondaryView`.
   * @param {boolean} [force=false] - Passed to `back(force)` when closing.
   * @returns {boolean}
   */
  toggle(force = false) {
    return this._isOpen ? this.back(force) : this.open();
  }

  /**
   * Unbind all listeners, cancel timers, and unregister this navigator.
   */
  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    this._clearPendingTransitions();
    this._unfreezeElement(this.defaultView);
    this._unfreezeElement(this.secondaryView);
    this._unbindDynamicBackBtns();

    this.viewport.removeEventListener(
      NAV_SIZE_CHANGE_EVENT,
      this._onChildSizeChange,
    );

    for (const { el, type, handler } of this._boundListeners) {
      el.removeEventListener(type, handler);
    }
    this._boundListeners = [];

    if (viewportInstances.get(this.viewport) === this) {
      viewportInstances.delete(this.viewport);
    }
  }

  /**
   * Compute and apply the effective size for this viewport, then bubble it up
   * so outer hosts can resize smoothly to the deepest active view.
   * @private
   */
  _syncEffectiveSize() {
    const width = this._isOpen
      ? (this._childSize.width ?? this._activeSecondarySize.width ?? null)
      : (this._defaultSize.width ?? null);
    const height = this._isOpen
      ? (this._childSize.height ?? this._activeSecondarySize.height ?? null)
      : (this._defaultSize.height ?? null);

    if (this.sizeTarget) {
      if (width) {
        this.sizeTarget.style.setProperty("--nav-active-width", width);
      } else {
        this.sizeTarget.style.removeProperty("--nav-active-width");
      }

      if (height) {
        this.sizeTarget.style.setProperty("--nav-active-height", height);
      } else {
        this.sizeTarget.style.removeProperty("--nav-active-height");
      }
    }

    this.viewport.dispatchEvent(
      new CustomEvent(NAV_SIZE_CHANGE_EVENT, {
        bubbles: true,
        detail: { width, height, navigator: this },
      }),
    );
  }

  /**
   * Find direct child navigators registered inside `secondaryView`.
   * @returns {MenuNavigator[]}
   * @private
   */
  _getChildNavigators() {
    const children = [];
    for (const [vp, instance] of viewportInstances.entries()) {
      if (instance === this) continue;
      if (vp === this.secondaryView || this.secondaryView.contains(vp)) {
        children.push(instance);
      }
    }
    return children;
  }

  /**
   * Find the outermost open child navigator inside `secondaryView`.
   * @returns {MenuNavigator|null}
   * @private
   */
  _findDirectOpenChild() {
    const openChildren = this._getChildNavigators().filter((c) => c.isOpen);
    if (openChildren.length === 0) return null;
    // Prefer the shallowest open child so its own `backDeepest` recurses cleanly
    return openChildren.reduce((best, candidate) =>
      candidate.viewport.contains(best.viewport) ? candidate : best,
    );
  }

  /**
   * Force-close all open child navigators inside `secondaryView`.
   * @param {boolean} force
   * @private
   */
  _closeChildNavigators(force = true) {
    for (const child of this._getChildNavigators()) {
      if (child.isOpen) {
        child.back(force);
      }
    }
  }

  /**
   * Mount HTML string or DOM Node into `contentTarget`.
   * @param {HTMLElement|Node|string} content
   * @private
   */
  _mountContent(content) {
    const target = this.contentTarget;
    if (!target) return;
    target.innerHTML = "";
    if (typeof content === "string") {
      const temp = document.createElement("div");
      temp.innerHTML = content;
      while (temp.firstChild) {
        target.appendChild(temp.firstChild);
      }
    } else if (content instanceof Node) {
      target.appendChild(content);
    }
  }

  /**
   * Bind click listeners to trigger elements.
   * @private
   */
  _bindTriggerList(input, action) {
    const elements = normalizeElements(input, this.viewport);
    for (const el of elements) {
      const handler = (e) => {
        e.stopPropagation();
        action();
      };
      el.addEventListener("click", handler);
      this._boundListeners.push({ el, type: "click", handler });
    }
  }

  /** @private */
  _unbindDynamicBackBtns() {
    for (const { el, handler } of this._dynamicBackBtns) {
      el.removeEventListener("click", handler);
    }
    this._dynamicBackBtns = [];
  }

  /**
   * Freeze an element's current rendered width so it does not reflow while
   * the parent viewport animates to a different width.
   * @param {HTMLElement} el
   * @private
   */
  _freezeWidth(el) {
    if (!el || this._frozenStyles.has(el)) return;
    const rect = el.getBoundingClientRect?.();
    const width = rect?.width || el.offsetWidth || 0;
    if (width <= 0) return;

    this._frozenStyles.set(el, {
      width: el.style.width,
      minWidth: el.style.minWidth,
      maxWidth: el.style.maxWidth,
      boxSizing: el.style.boxSizing,
    });

    const px = `${Math.round(width * 100) / 100}px`;
    el.style.width = px;
    el.style.minWidth = px;
    el.style.maxWidth = px;
    el.style.boxSizing = "border-box";
  }

  /**
   * Restore an element's inline width styles after a transition completes.
   * @param {HTMLElement} el
   * @private
   */
  _unfreezeElement(el) {
    const saved = this._frozenStyles.get(el);
    if (!saved) return;
    el.style.width = saved.width;
    el.style.minWidth = saved.minWidth;
    el.style.maxWidth = saved.maxWidth;
    el.style.boxSizing = saved.boxSizing;
    this._frozenStyles.delete(el);
  }

  /** @private */
  _clearPendingTransitions() {
    if (this._enterTimer) {
      clearTimeout(this._enterTimer);
      this._enterTimer = null;
    }
    if (this._exitTimer) {
      clearTimeout(this._exitTimer);
      this._exitTimer = null;
    }
    if (this._activeTransitionListener) {
      const { el, handler } = this._activeTransitionListener;
      el.removeEventListener("transitionend", handler);
      this._activeTransitionListener = null;
    }
  }

  /**
   * Wait for the transform transition on `el` to finish, with a fallback timer
   * for environments where `transitionend` does not fire (e.g. reduced motion,
   * hidden tabs, or jsdom tests).
   * @param {HTMLElement} el
   * @param {() => void} callback
   * @param {"enter"|"exit"} kind
   * @private
   */
  _waitForTransition(el, callback, kind) {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      this._clearPendingTransitions();
      callback();
    };

    const onTransitionEnd = (e) => {
      if (e.target !== el || e.propertyName !== "transform") return;
      finish();
    };

    el.addEventListener("transitionend", onTransitionEnd);
    this._activeTransitionListener = { el, handler: onTransitionEnd };

    const timer = setTimeout(finish, this._transitionMs);
    if (kind === "enter") {
      this._enterTimer = timer;
    } else {
      this._exitTimer = timer;
    }
  }
}
