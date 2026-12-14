import { getSettings, subscribe } from "/src/core/storageHandler.js";
import { DEFAULT_MOTION } from "./registry.js";
import { createMotionSampler, resolveMotionConfig } from "./MotionEngine.js";

/**
 * WavyEngine.js
 * ---------------------------------------------------------------------------
 * The runtime half of the wavy feature: owns the wallpaper animation loop, the
 * single controller instance and the smoothed mouse state that every parallax
 * consumer reads.
 *
 * Counterpart of `particles/EffectsEngine.js`:
 *   WavyEngine      (this file)      ↔ EffectsEngine      — runtime
 *   frontend/customize/panels/wavy   ↔ particles panel    — settings UI
 *   motion/registry  + motion/impl   ↔ particles/registry — pluggable modules
 *
 * The settings panel never touches the controller directly; it goes through
 * `getWavyController()`.
 */

/** Deep copy for plain-JSON config bags (never share references with settings). */
export const cloneData = (value) => JSON.parse(JSON.stringify(value ?? {}));

let wavyInstance = null;

function createWavyController(element, initialConfig = null) {
  // Shared across every motion type. Per-motion parameters live in `motions`,
  // keyed by motion id — each generator declares its own defaults in its class.
  const DEFAULT_CONFIG = {
    motionType: DEFAULT_MOTION,
    scale: 1.04,
    // Whether the per-motion parameter sliders are expanded in the panel.
    advanced: false,
    parallaxInertia: 0.03,
    parallaxAmplitude: -30,
    motions: {},
  };

  let config = {
    ...DEFAULT_CONFIG,
    ...(initialConfig || {}),
    motions: cloneData(initialConfig?.motions ?? DEFAULT_CONFIG.motions),
  };
  // Tốc độ làm mượt khi bật/tắt wavy, parallax hoặc đổi mức scale (đơn vị 1/giây, khớp nhịp crossfade ~500ms).
  const TRANSITION_SMOOTH_SPEED = 7;

  const getConfiguredScale = () => {
    const value = Number(config.scale);
    return Number.isFinite(value) ? value : DEFAULT_CONFIG.scale;
  };

  let animationId = null;
  let lastTimestamp = null;
  let isActive = false;
  let isSettling = false;
  let hasInitialized = false;
  let wavyWeight = 0;
  let parallaxWeight = 0;
  let lastMotionX = 0;
  let lastMotionY = 0;
  let lastMotionRot = 0;
  let displayedScale = getConfiguredScale();

  // Motion sampler (see MotionEngine.js). Rebuilt only when the motion type or
  // the seed changes; plain parameter edits are swapped in place so the
  // generator's internal state (spring velocity, phase) never resets.
  let sampler = null;
  let samplerMode = null;
  let samplerSeed = Math.floor(Math.random() * 1e6);
  let builtSeed = null;
  let samplerSource = null;

  function ensureSampler() {
    const mode = config.motionType || DEFAULT_MOTION;
    const stored = config.motions?.[mode];

    if (sampler && samplerMode === mode && builtSeed === samplerSeed) {
      // Parameter bags are replaced wholesale on every edit, so an identity
      // check is enough — nothing gets allocated on the animation hot path.
      if (samplerSource !== stored) {
        sampler.setConfig(resolveMotionConfig(mode, stored));
        samplerSource = stored;
      }
      return;
    }

    samplerMode = mode;
    builtSeed = samplerSeed;
    samplerSource = stored;
    sampler = createMotionSampler({
      motionType: mode,
      motions: config.motions,
      seed: samplerSeed,
    });
  }

  let targetMouseX = 0;
  let targetMouseY = 0;
  let mouseX = 0;
  let mouseY = 0;
  let pointerBound = false;

  // pointermove fires reliably even when a mouse button is held down on another element,
  // unlike mousemove which can be blocked by pointer capture during mousedown.
  function onPointerMove(e) {
    if (e.pointerType !== "mouse") return; // ignore touch/pen to avoid conflicts
    targetMouseX = (e.clientX / window.innerWidth - 0.5) * 2;
    targetMouseY = (e.clientY / window.innerHeight - 0.5) * 2;
  }

  function syncPointerListener() {
    const shouldBind = isActive && config.parallaxEnabled === true;
    if (shouldBind === pointerBound) return;
    pointerBound = shouldBind;
    if (shouldBind) {
      window.addEventListener("pointermove", onPointerMove);
    } else {
      window.removeEventListener("pointermove", onPointerMove);
    }
  }

  function animate(timestamp) {
    if (lastTimestamp === null) lastTimestamp = timestamp;
    let dt = (timestamp - lastTimestamp) / 1000;
    lastTimestamp = timestamp;
    if (!(dt > 0)) dt = 0; // guard against NaN / clock going backwards
    if (dt > 0.05) dt = 0.05; // clamp after tab switches to keep the integrator stable

    const isWavyOn = isActive && config.enabled !== false;
    const isParallaxOn = isActive && config.parallaxEnabled === true;
    const smoothAlpha = 1 - Math.exp(-TRANSITION_SMOOTH_SPEED * dt);

    const targetWavyWeight = isWavyOn ? 1 : 0;
    wavyWeight =
      Math.abs(targetWavyWeight - wavyWeight) < 0.001
        ? targetWavyWeight
        : wavyWeight + (targetWavyWeight - wavyWeight) * smoothAlpha;

    const targetParallaxWeight = isParallaxOn ? 1 : 0;
    parallaxWeight =
      Math.abs(targetParallaxWeight - parallaxWeight) < 0.001
        ? targetParallaxWeight
        : parallaxWeight + (targetParallaxWeight - parallaxWeight) * smoothAlpha;

    if (isParallaxOn) {
      const inertia =
        config.parallaxInertia !== undefined ? config.parallaxInertia : 0.025;
      mouseX += (targetMouseX - mouseX) * inertia;
      mouseY += (targetMouseY - mouseY) * inertia;
    } else if (parallaxWeight <= 0) {
      mouseX = 0;
      mouseY = 0;
    }

    if (isWavyOn) {
      ensureSampler();
      const motion = sampler.update(dt);
      lastMotionX = motion.x;
      lastMotionY = motion.y;
      lastMotionRot = motion.rot;
    } else if (wavyWeight <= 0) {
      lastMotionX = 0;
      lastMotionY = 0;
      lastMotionRot = 0;
    }

    // Dynamic Wallpaper Mouse Parallax Shift
    const parallaxAmp =
      config.parallaxAmplitude !== undefined ? config.parallaxAmplitude : -15;
    const parallaxX = mouseX * parallaxAmp * parallaxWeight;
    const parallaxY = mouseY * (parallaxAmp * 0.65) * parallaxWeight;

    const totalX = lastMotionX * wavyWeight + parallaxX;
    const totalY = lastMotionY * wavyWeight + parallaxY;
    const currentRot = lastMotionRot * wavyWeight;

    const targetScale = isWavyOn || isParallaxOn ? getConfiguredScale() : 1;
    const scaleDiff = targetScale - displayedScale;
    displayedScale =
      Math.abs(scaleDiff) < 0.0002
        ? targetScale
        : displayedScale + scaleDiff * smoothAlpha;

    if (
      !isActive &&
      wavyWeight <= 0 &&
      parallaxWeight <= 0 &&
      Math.abs(displayedScale - 1) < 0.0002
    ) {
      displayedScale = 1;
      isSettling = false;
      animationId = null;
      element.style.transform = "translate(-50%, -50%) rotate(0deg) scale(1)";
      return;
    }

    element.style.transform = `
            translate(calc(-50% + ${totalX}px), calc(-50% + ${totalY}px)) 
            rotate(${currentRot}deg) 
            scale(${displayedScale})
        `;

    if (isActive || isSettling) {
      animationId = requestAnimationFrame(animate);
    } else {
      animationId = null;
    }
  }

  function start() {
    if (isActive) {
      syncPointerListener();
      return;
    }
    isActive = true;
    isSettling = false;
    syncPointerListener();
    lastTimestamp = null;

    if (!hasInitialized) {
      hasInitialized = true;
      wavyWeight = config.enabled !== false ? 1 : 0;
      parallaxWeight = config.parallaxEnabled === true ? 1 : 0;
      displayedScale = getConfiguredScale();
    } else if (wavyWeight <= 0 && sampler) {
      sampler.reset();
    }

    if (!animationId) {
      animationId = requestAnimationFrame(animate);
    }
  }

  function stop(resetPosition = true) {
    const wasActive = isActive;
    isActive = false;
    syncPointerListener();

    if (!hasInitialized) {
      hasInitialized = true;
      wavyWeight = 0;
      parallaxWeight = 0;
      displayedScale = 1;
      isSettling = false;
      if (resetPosition) {
        element.style.transform = "translate(-50%, -50%) rotate(0deg) scale(1)";
      }
      return;
    }

    if (!resetPosition) {
      isSettling = false;
      if (animationId) {
        cancelAnimationFrame(animationId);
        animationId = null;
      }
      return;
    }

    if (!wasActive && !animationId) {
      wavyWeight = 0;
      parallaxWeight = 0;
      displayedScale = 1;
      element.style.transform = "translate(-50%, -50%) rotate(0deg) scale(1)";
      return;
    }

    // Keep the rAF loop running briefly so active motion/parallax/scale ease back to neutral smoothly.
    isSettling = true;
    if (!animationId) {
      lastTimestamp = null;
      animationId = requestAnimationFrame(animate);
    }
  }

  function updateConfig(newConfig) {
    const next = { ...newConfig };
    if (next.motions) next.motions = cloneData(next.motions);
    config = { ...config, ...next };
    syncPointerListener();
  }

  function getConfig() {
    return { ...config, motions: cloneData(config.motions) };
  }

  function getDefaultConfig() {
    return { ...DEFAULT_CONFIG };
  }

  return {
    start,
    stop,
    updateConfig,
    getConfig,
    getDefaultConfig,
    // Roll a new noise seed so "randomize" produces a genuinely different
    // motion shape instead of only scaling the same curve.
    reseed() {
      samplerSeed = Math.floor(Math.random() * 1e6);
    },
    get isActive() {
      return isActive;
    },
    // Single Source of Truth: smoothed mouse state for all parallax consumers
    getSmoothedMouse() {
      return { mouseX, mouseY };
    },
  };
}

/** The live controller, or null before the engine has booted. */
export function getWavyController() {
  return wavyInstance;
}

export function getWavyParallaxState() {
  if (!wavyInstance) {
    const wavySettings = getSettings().wavy || {};
    const wavyConfig = wavySettings.config || {};
    const isParallaxOn = wavySettings.parallaxEnabled === true;
    return {
      enabled: isParallaxOn,
      inertia:
        wavyConfig.parallaxInertia !== undefined
          ? Number(wavyConfig.parallaxInertia)
          : 0.03,
      amplitude: isParallaxOn
        ? wavyConfig.parallaxAmplitude !== undefined
          ? Number(wavyConfig.parallaxAmplitude)
          : -30
        : 0,
    };
  }
  const currentConfig = wavyInstance.getConfig();
  const isParallaxOn = currentConfig.parallaxEnabled === true;
  return {
    enabled: isParallaxOn,
    inertia:
      currentConfig.parallaxInertia !== undefined
        ? Number(currentConfig.parallaxInertia)
        : 0.03,
    amplitude: isParallaxOn
      ? currentConfig.parallaxAmplitude !== undefined
        ? Number(currentConfig.parallaxAmplitude)
        : -30
      : 0,
  };
}

/**
 * Returns the already-lerped mouse position from the wavy animation loop.
 * This is the Single Source of Truth for parallax across wallpaper + particles.
 * Always safe to call — returns {0,0} if the wavy controller hasn't started yet.
 */
export function getSmoothedMouse() {
  if (!wavyInstance) return { mouseX: 0, mouseY: 0 };
  return wavyInstance.getSmoothedMouse();
}

// Boot: react to every "wavy" setting change (fires immediately on subscribe).
subscribe("wavy", (wavyConfig) => {
  const wavyLayer = document.querySelector(".wavy");
  if (!wavyLayer) return;

  const fullConfig = {
    ...(wavyConfig.config || {}),
    enabled: wavyConfig.enabled !== false,
    parallaxEnabled: wavyConfig.parallaxEnabled === true,
  };

  if (!wavyInstance) {
    wavyInstance = createWavyController(wavyLayer, fullConfig);
  } else {
    wavyInstance.updateConfig(fullConfig);
  }

  if (fullConfig.enabled || fullConfig.parallaxEnabled) {
    wavyInstance.start();
  } else {
    wavyInstance.stop();
  }
});
