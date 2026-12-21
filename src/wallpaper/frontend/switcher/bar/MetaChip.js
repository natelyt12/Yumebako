import { renderIcons } from "/src/core/icon.js";
import { escapeHtml, formatMetaSummaryHtml, formatMetaDetailRows } from "../metaFormatter.js";

/**
 * Tần số lò xo suy từ `duration`: ω = SPRING_OMEGA / durationSec.
 * Khớp chính xác công thức giảm chấn tới hạn của `CarouselEngine`:
 * đi hết 99% quãng đường ở ω·t ≈ 6.6 và đứng hẳn ở ω·t ≈ 9.6.
 */
const SPRING_OMEGA = 10;
/** Bước thời gian tối đa (s): tránh nhảy khung hình khi tab bị treo. */
const SPRING_MAX_DT = 0.1;

// Thông số 2 chặng bằng lò xo tới hạn (không overshoot, không dùng expo_out):
const MORPH_OPEN = {
  // Thời lượng lò xo tới hạn di chuyển tâm pill ra chính giữa rect mở rộng (s).
  posDuration: 0.36,
  // Độ trễ siêu nhẹ trước khi bắt đầu bung kích thước width/height (s).
  sizeDelay: 0.04,
  // Thời lượng lò xo tới hạn mở rộng kích thước (s).
  sizeDuration: 0.38,
  // Thu nhỏ nhẹ lấy đà ở chặng 1.
  shrinkDip: 0.9,
  // Độ mờ nội dung (px) ở đỉnh chặng 1.
  blurPeak: 5,
  // Độ mờ nền phía sau (px) vọt lên ở chặng 1.
  backdropPeak: 36,
  // Độ mờ nền khi mở xong.
  backdropRest: 28,
  // Thời điểm chạm đỉnh thu nhỏ & blur (s).
  dipDuration: 0.08,
  // Thời lượng lò xo tới hạn đưa scale & blur về trạng thái nghỉ (s).
  recoverDuration: 0.4,
};

const MORPH_CLOSE = {
  sizeDelay: 0,
  sizeDuration: 0.28,
  posDelay: 0.025,
  posDuration: 0.3,
  shrinkDip: 0.95,
  blurPeak: 4,
  backdropPeak: 32,
  backdropRest: 0,
  dipDuration: 0.06,
  recoverDuration: 0.26,
};

/**
 * Exact closed-form critically-damped spring step (matches `CarouselEngine`).
 * @param {number} value
 * @param {number} velocity
 * @param {number} target
 * @param {number} durationSec
 * @param {number} dt
 * @returns {[number, number]}
 */
function stepCriticallyDamped(value, velocity, target, durationSec, dt) {
  const omega = SPRING_OMEGA / Math.max(0.05, durationSec);
  const u0 = value - target;
  const slope = velocity + omega * u0;
  const decay = Math.exp(-omega * dt);
  const nextValue = target + (u0 + slope * dt) * decay;
  const nextVelocity = (slope - omega * (u0 + slope * dt)) * decay;
  return [nextValue, nextVelocity];
}

/**
 * Top-bar wallpaper metadata chip with 2-stage staggered critically-damped
 * spring morph, synced content/backdrop blur, and union-rect pointer tracking.
 */
export class MetaChip {
  /**
   * @param {Object} options
   * @param {HTMLElement|null} options.wrapperEl
   * @param {HTMLElement|null} options.sizerEl
   * @param {HTMLElement|null} options.cardEl
   * @param {HTMLElement|null} options.headerEl
   * @param {HTMLElement|null} options.bodyEl
   * @param {import("../../../backend/data/DataControl.js").DataControl} options.dataControl
   */
  constructor({ wrapperEl, sizerEl, cardEl, headerEl, bodyEl, dataControl }) {
    this.wrapperEl = wrapperEl;
    this.sizerEl = sizerEl;
    this.cardEl = cardEl;
    this.headerEl = headerEl;
    this.bodyEl = bodyEl;
    this.dataControl = dataControl;

    this._heightRafId = null;
    this._deferredCard = null;
    this._detailsDirty = false;
    this._morph = null;
    this._pointerCleanup = null;
  }

  init() {
    if (!this.wrapperEl) return this;
    this.wrapperEl.addEventListener("mouseenter", () => {
      if (this._detailsDirty) {
        this._renderDetails(this._deferredCard || this.dataControl.softCard || this.dataControl.activeCard);
      }
      this.setExpanded(true);
      this._bindPointerTrack();
    });
    return this;
  }

  /**
   * Đồng bộ thông tin ảnh đang chọn lên chip info ở Top Bar.
   * @param {Object|null} [card]
   * @param {{ includeDetails?: boolean }} [options]
   */
  sync(card = this.dataControl.softCard || this.dataControl.activeCard, { includeDetails = true } = {}) {
    if (!this.wrapperEl) return;
    if (!card) {
      this._deferredCard = null;
      this._detailsDirty = false;
      if (this.headerEl) this.headerEl.innerHTML = "";
      if (this.sizerEl) this.sizerEl.innerHTML = "";
      if (this.bodyEl) this.bodyEl.innerHTML = "";
      this.wrapperEl.classList.add("is-empty");
      return;
    }

    this.wrapperEl.classList.remove("is-empty");

    const source = this.dataControl.activeSource || this.dataControl.sources.get(this.dataControl.activeSourceId);
    const metaData = source && typeof source.getMetaData === "function" ? source.getMetaData(card) : null;
    let summaryHtml = formatMetaSummaryHtml(metaData);
    if (!summaryHtml && card.title) {
      summaryHtml = `<span>${escapeHtml(card.title)}</span>`;
    }

    const summaryContentHtml = `<div class="meta_summary_content">${summaryHtml}</div>`;
    let changed = false;
    if (this.headerEl && this.headerEl.innerHTML !== summaryContentHtml) {
      this.headerEl.innerHTML = summaryContentHtml;
      changed = true;
    }
    if (this.sizerEl && this.sizerEl.innerHTML !== summaryContentHtml) {
      this.sizerEl.innerHTML = summaryContentHtml;
    }

    if (includeDetails) {
      const bodyChanged = this._renderDetails(card, { renderIconNow: false });
      changed = changed || bodyChanged;
    } else {
      this._deferredCard = card;
      this._detailsDirty = true;
    }

    if (changed) {
      renderIcons(this.wrapperEl);
    }
  }

  /**
   * Populate the expanded hover detail list (`bodyEl`) and update layout dimensions.
   * @param {Object|null} card
   * @param {{ renderIconNow?: boolean }} [options]
   * @returns {boolean}
   */
  _renderDetails(card, { renderIconNow = true } = {}) {
    this._deferredCard = card || null;
    this._detailsDirty = false;
    if (!this.bodyEl) return false;
    if (!card) {
      const hadContent = this.bodyEl.innerHTML !== "";
      if (hadContent) this.bodyEl.innerHTML = "";
      return hadContent;
    }

    const source = this.dataControl.activeSource || this.dataControl.sources.get(this.dataControl.activeSourceId);
    const details = source && typeof source.getMetaDetails === "function" ? formatMetaDetailRows(source.getMetaDetails(card)) : [];

    if (details.length > 0) {
      const rowsHtml = details
        .map((item) => {
          const stackedClass = item.stacked ? " is-stacked" : "";
          const valueHtml = item.html ? item.value : escapeHtml(item.value);
          return `
                        <div class="meta_detail_row${stackedClass}">
                            <span class="meta_label">${escapeHtml(item.label)}</span>
                            <span class="meta_value">${valueHtml}</span>
                        </div>
                    `;
        })
        .join("");

      const bodyHtml = `<div class="meta_details_list">${rowsHtml}</div>`;
      const changed = this.bodyEl.innerHTML !== bodyHtml;
      if (changed) {
        this.bodyEl.innerHTML = bodyHtml;
        if (renderIconNow) renderIcons(this.bodyEl);
      }
      this.scheduleMeasure();
      return changed;
    }

    const hadContent = this.bodyEl.innerHTML !== "";
    if (hadContent) this.bodyEl.innerHTML = "";
    return hadContent;
  }

  /** @private */
  _bindPointerTrack() {
    this._unbindPointerTrack();
    const wrapper = this.wrapperEl;
    const card = this.cardEl;
    if (!wrapper || !card) return;

    const isInside = (rect, x, y, pad = 4) =>
      x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad;

    const onPointerMove = (e) => {
      if (!wrapper.classList.contains("is-expanded")) {
        this._unbindPointerTrack();
        return;
      }

      const x = e.clientX;
      const y = e.clientY;
      const wRect = wrapper.getBoundingClientRect();
      const cRect = card.getBoundingClientRect();

      let inTarget = false;
      const m = this._morph;
      if (m && m.expanded) {
        const targetRect = {
          left: wRect.left + (m.targetCX - m.targetW / 2),
          right: wRect.left + (m.targetCX + m.targetW / 2),
          top: wRect.top + (m.targetCY - m.targetH / 2),
          bottom: wRect.top + (m.targetCY + m.targetH / 2),
        };
        inTarget = isInside(targetRect, x, y);
      }

      if (!isInside(wRect, x, y) && !isInside(cRect, x, y) && !inTarget) {
        this._unbindPointerTrack();
        this.setExpanded(false);
      }
    };

    const onWindowLeave = () => {
      this._unbindPointerTrack();
      this.setExpanded(false);
    };

    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerleave", onWindowLeave);
    window.addEventListener("blur", onWindowLeave);

    this._pointerCleanup = () => {
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerleave", onWindowLeave);
      window.removeEventListener("blur", onWindowLeave);
    };
  }

  /** @private */
  _unbindPointerTrack() {
    this._pointerCleanup?.();
    this._pointerCleanup = null;
  }

  /**
   * Measure expanded dimensions synchronously so hover morph starts accurately
   * on the very first frame.
   * @returns {{ expandedW: number, expandedH: number }}
   */
  measureExpandedSize() {
    if (!this.bodyEl || !this.cardEl) {
      return { expandedW: 0, expandedH: 0 };
    }

    const rows = this.bodyEl.querySelectorAll(".meta_detail_row:not(.is-stacked)");
    let maxRowWidth = 0;
    rows.forEach((row) => {
      const labelEl = row.querySelector(".meta_label");
      const valEl = row.querySelector(".meta_value");
      const total = (labelEl ? labelEl.scrollWidth : 0) + 12 + (valEl ? valEl.scrollWidth : 0);
      if (total > maxRowWidth) maxRowWidth = total;
    });

    const minW = 260;
    const maxW = Math.min(480, Math.floor(window.innerWidth * 0.45));
    const neededW = maxRowWidth > 0 ? Math.ceil(maxRowWidth + 36) : minW;
    const finalW = Math.min(maxW, Math.max(minW, neededW));

    this.cardEl.style.setProperty("--meta-expanded-w", `${finalW}px`);
    this.wrapperEl?.style.setProperty("--meta-expanded-w", `${finalW}px`);

    const h = this.bodyEl.offsetHeight;
    return { expandedW: finalW, expandedH: h > 0 ? h + 2 : 0 };
  }

  /** Coalesce expanded measurements to one animation frame. */
  scheduleMeasure() {
    if (!this.bodyEl || !this.cardEl) return;
    if (this._heightRafId !== null) {
      cancelAnimationFrame(this._heightRafId);
    }
    this._heightRafId = requestAnimationFrame(() => {
      this._heightRafId = null;
      this.measureExpandedSize();
    });
  }

  /** @private */
  _clearInlineStyles() {
    const card = this.cardEl;
    if (!card) return;
    card.style.removeProperty("left");
    card.style.removeProperty("top");
    card.style.removeProperty("right");
    card.style.removeProperty("width");
    card.style.removeProperty("height");
    card.style.removeProperty("transform");
    card.style.removeProperty("--meta-content-blur");
    card.style.removeProperty("--meta-backdrop-blur");
    card.style.removeProperty("--meta-backdrop-sat");
    card.style.removeProperty("--meta-backdrop-bri");
  }

  /**
   * Expand or collapse the chip using the analytical critically-damped spring
   * solver from `CarouselEngine`, with an ultra-light stage delay and synced
   * content/backdrop blur.
   * @param {boolean} expanded
   */
  setExpanded(expanded) {
    const wrapper = this.wrapperEl;
    const card = this.cardEl;
    if (!wrapper || !card) return;

    if (expanded && !this.bodyEl?.childElementCount) return;

    // Ignore redundant calls targeting the same state.
    if (this._morph && this._morph.expanded === expanded) return;
    if (!this._morph && !expanded && !wrapper.classList.contains("is-expanded")) {
      return;
    }

    const collapsedW = wrapper.offsetWidth || 120;
    const collapsedH = wrapper.offsetHeight || 28;
    const collapsedCX = collapsedW / 2;
    const collapsedCY = collapsedH / 2;

    let targetW = collapsedW;
    let targetH = collapsedH;
    let targetCX = collapsedCX;
    let targetCY = collapsedCY;

    if (expanded) {
      const measured = this.measureExpandedSize();
      targetW = Math.max(measured.expandedW || collapsedW, collapsedW);
      targetH = Math.max(measured.expandedH || collapsedH, collapsedH);
      targetCX = collapsedW - targetW / 2;
      targetCY = targetH / 2;
    }

    wrapper.classList.toggle("is-expanded", expanded);

    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      if (this._morph?.rafId) cancelAnimationFrame(this._morph.rafId);
      this._morph = null;
      wrapper.classList.remove("is-morphing");
      this._clearInlineStyles();
      if (expanded) {
        card.style.right = "auto";
        card.style.left = `${targetCX - targetW / 2}px`;
        card.style.top = `${targetCY - targetH / 2}px`;
        card.style.width = `${targetW}px`;
        card.style.height = `${targetH}px`;
      }
      return;
    }

    if (!this._morph) {
      this._morph = {
        cx: collapsedCX,
        cy: collapsedCY,
        vcx: 0,
        vcy: 0,
        w: collapsedW,
        h: collapsedH,
        vw: 0,
        vh: 0,
        scale: 1,
        vScale: 0,
        blur: 0,
        vBlur: 0,
        backdropBlur: 0,
        vBackdrop: 0,
        targetCX,
        targetCY,
        targetW,
        targetH,
        elapsed: 0,
        expanded,
        isReversal: false,
        lastTime: 0,
        rafId: null,
      };
    } else {
      // Retarget in place: preserve EVERY velocity for zero-snap reversal.
      const m = this._morph;
      m.targetCX = targetCX;
      m.targetCY = targetCY;
      m.targetW = targetW;
      m.targetH = targetH;
      m.elapsed = 0;
      m.expanded = expanded;
      // Only skip the anticipation dip when reversing a still-running animation.
      m.isReversal = m.rafId !== null;
    }

    wrapper.classList.add("is-morphing");

    const m = this._morph;
    if (m.rafId) return;

    m.lastTime = performance.now();

    const tick = (now) => {
      const rawDt = (now - m.lastTime) / 1000;
      m.lastTime = now;
      const dt = Math.min(Math.max(rawDt, 0.001), SPRING_MAX_DT);

      m.elapsed += dt;
      const cfg = m.expanded ? MORPH_OPEN : MORPH_CLOSE;

      // 1. Position spring (critically damped, CarouselEngine formula)
      if (m.elapsed >= (cfg.posDelay || 0)) {
        [m.cx, m.vcx] = stepCriticallyDamped(m.cx, m.vcx, m.targetCX, cfg.posDuration, dt);
        [m.cy, m.vcy] = stepCriticallyDamped(m.cy, m.vcy, m.targetCY, cfg.posDuration, dt);
      }

      // 2. Size spring (critically damped, ultra-light stagger delay)
      if (m.elapsed >= (cfg.sizeDelay || 0)) {
        [m.w, m.vw] = stepCriticallyDamped(m.w, m.vw, m.targetW, cfg.sizeDuration, dt);
        [m.h, m.vh] = stepCriticallyDamped(m.h, m.vh, m.targetH, cfg.sizeDuration, dt);
      }

      // 3. Stage-1 anticipation dip (skipped on mid-flight reversal) -> Stage-2 settle
      const inDip = !m.isReversal && m.elapsed < cfg.dipDuration;
      const targetScale = inDip ? cfg.shrinkDip : 1;
      const targetBlur = inDip ? cfg.blurPeak : 0;
      const targetBackdrop = inDip ? cfg.backdropPeak : cfg.backdropRest;
      const fxDur = inDip ? cfg.dipDuration : cfg.recoverDuration;

      [m.scale, m.vScale] = stepCriticallyDamped(m.scale, m.vScale, targetScale, fxDur, dt);
      [m.blur, m.vBlur] = stepCriticallyDamped(m.blur, m.vBlur, targetBlur, fxDur, dt);
      [m.backdropBlur, m.vBackdrop] = stepCriticallyDamped(m.backdropBlur, m.vBackdrop, targetBackdrop, fxDur, dt);

      const drawW = Math.max(12, m.w);
      const drawH = Math.max(12, m.h);
      const bdRatio = Math.max(0, Math.min(1, m.backdropBlur / 28));

      card.style.right = "auto";
      card.style.left = `${m.cx - drawW / 2}px`;
      card.style.top = `${m.cy - drawH / 2}px`;
      card.style.width = `${drawW}px`;
      card.style.height = `${drawH}px`;
      card.style.transform = Math.abs(m.scale - 1) < 0.0005 ? "" : `scale(${m.scale})`;
      card.style.setProperty("--meta-content-blur", m.blur < 0.05 ? "0px" : `${m.blur.toFixed(2)}px`);
      card.style.setProperty("--meta-backdrop-blur", m.backdropBlur < 0.1 ? "0px" : `${m.backdropBlur.toFixed(1)}px`);
      card.style.setProperty("--meta-backdrop-sat", `${(100 + 80 * bdRatio).toFixed(1)}%`);
      card.style.setProperty("--meta-backdrop-bri", (1 + 0.06 * bdRatio).toFixed(3));

      const settled =
        m.elapsed >= Math.max(cfg.posDelay || 0, cfg.sizeDelay || 0) &&
        !inDip &&
        Math.abs(m.cx - m.targetCX) < 0.15 &&
        Math.abs(m.cy - m.targetCY) < 0.15 &&
        Math.abs(m.w - m.targetW) < 0.2 &&
        Math.abs(m.h - m.targetH) < 0.2 &&
        Math.abs(m.vcx) < 0.5 &&
        Math.abs(m.vcy) < 0.5 &&
        Math.abs(m.vw) < 0.5 &&
        Math.abs(m.vh) < 0.5 &&
        Math.abs(m.scale - 1) < 0.002 &&
        Math.abs(m.blur) < 0.08 &&
        Math.abs(m.backdropBlur - cfg.backdropRest) < 0.15;

      if (settled) {
        m.rafId = null;
        wrapper.classList.remove("is-morphing");
        card.style.removeProperty("transform");
        card.style.removeProperty("--meta-content-blur");
        card.style.removeProperty("--meta-backdrop-blur");
        card.style.removeProperty("--meta-backdrop-sat");
        card.style.removeProperty("--meta-backdrop-bri");
        if (!m.expanded) {
          this._morph = null;
          this._clearInlineStyles();
        } else {
          m.cx = m.targetCX;
          m.cy = m.targetCY;
          m.vcx = 0;
          m.vcy = 0;
          m.w = m.targetW;
          m.h = m.targetH;
          m.vw = 0;
          m.vh = 0;
          m.scale = 1;
          m.vScale = 0;
          m.blur = 0;
          m.vBlur = 0;
          m.backdropBlur = cfg.backdropRest;
          m.vBackdrop = 0;
          card.style.left = `${m.targetCX - m.targetW / 2}px`;
          card.style.top = `${m.targetCY - m.targetH / 2}px`;
          card.style.width = `${m.targetW}px`;
          card.style.height = `${m.targetH}px`;
        }
        return;
      }

      m.rafId = requestAnimationFrame(tick);
    };

    m.rafId = requestAnimationFrame(tick);
  }
}
