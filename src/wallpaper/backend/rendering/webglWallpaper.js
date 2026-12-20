/**
 * webglWallpaper.js
 * ---------------------------------------------------------------------------
 * WebGL2 desktop wallpaper renderer for Layer 4 (`src/wallpaper/backend/rendering/`).
 * Combines image rendering, cover/contain/zoom positioning, color grading,
 * chromatic aberration (RGB shift), 1/4-resolution bloom (screen blend), and
 * texture-to-texture crossfade in a single GPU pipeline.
 *
 * Event-driven: renders only on image upload, filter/position updates, resize,
 * or active crossfade frames so idle wallpapers consume zero main-thread loop.
 */

// Thời gian chuyển cảnh mờ dần (crossfade) khi đổi hình nền bằng WebGL2 (ms).
const CROSSFADE_DURATION_MS = 500;

// Tỉ lệ thu nhỏ FBO dùng cho hiệu ứng Bloom (0.25 = 1/4 kích thước viewport).
const BLOOM_DOWNSCALE = 0.25;

// Số lần lặp Gaussian blur 2 chiều (H + V) cho lớp Bloom.
const BLOOM_BLUR_PASSES = 3;

// Tỉ lệ mở rộng dự phòng của canvas (1.16 = 116%, tạo viền 8% mỗi cạnh cho hiệu ứng mirror 8 hướng + blur).
const DEFAULT_OVERSCAN = 1.16;

// Độ mờ tối đa (px CSS) ở mép ngoài cùng phần viền mirror, tăng nhanh mượt từ 0 tại biên ảnh gốc.
const MIRROR_EDGE_BLUR_PX = 28;

const VS_QUAD = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FS_BRIGHT = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_saturate;
out vec4 fragColor;
void main() {
  vec3 c = texture(u_tex, v_uv).rgb;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = clamp(mix(vec3(lum), c, u_saturate), 0.0, 1.0);

  // Mild chroma boost so colored light sources keep their hue without clipping
  float blum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  vec3 richColor = clamp(mix(vec3(blum), c, 1.25), 0.0, 1.0);

  // Wide, gentle ramp so midtones transition smoothly into highlights
  float peak = max(lum, max(c.r, max(c.g, c.b)) * 0.85);
  float weight = smoothstep(0.18, 0.88, peak);
  fragColor = vec4(richColor * weight * 0.85, 1.0);
}`;

const FS_BLUR = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_dir;
out vec4 fragColor;
void main() {
  vec3 sum = texture(u_tex, v_uv).rgb * 0.227027;
  sum += texture(u_tex, v_uv + u_dir * 1.384615).rgb * 0.316216;
  sum += texture(u_tex, v_uv - u_dir * 1.384615).rgb * 0.316216;
  sum += texture(u_tex, v_uv + u_dir * 3.230769).rgb * 0.070270;
  sum += texture(u_tex, v_uv - u_dir * 3.230769).rgb * 0.070270;
  fragColor = vec4(sum, 1.0);
}`;

const FS_MAIN = `#version 300 es
precision highp float;
in vec2 v_uv;

uniform sampler2D u_currTex;
uniform sampler2D u_prevTex;
uniform sampler2D u_currBloom;
uniform sampler2D u_prevBloom;

uniform vec2 u_res;
uniform vec2 u_overscan;
uniform float u_edgeBlurPx;
uniform vec2 u_currRes;
uniform vec2 u_prevRes;
uniform vec4 u_currPos; // x (0..1), y (0..1), zoom, isContain (0 or 1)
uniform vec4 u_prevPos; // x (0..1), y (0..1), zoom, isContain (0 or 1)

uniform float u_mix;
uniform vec4 u_currGrade; // brightness, contrast, saturate, bloomAmt
uniform float u_currRgbShiftPx;
uniform vec4 u_prevGrade; // brightness, contrast, saturate, bloomAmt
uniform float u_prevRgbShiftPx;

out vec4 fragColor;

vec2 computeCoverFitScale(vec2 texRes) {
  float viewAspect = u_res.x / max(1.0, u_res.y);
  float texAspect = texRes.x / max(1.0, texRes.y);
  vec2 fitScale = vec2(1.0);
  if (viewAspect > texAspect) {
    fitScale.y = texAspect / viewAspect;
  } else {
    fitScale.x = viewAspect / texAspect;
  }
  return fitScale;
}

vec2 computeMediaUv(vec2 uv, vec2 texRes, vec4 pos) {
  float viewAspect = u_res.x / max(1.0, u_res.y);
  float texAspect = texRes.x / max(1.0, texRes.y);
  bool isContain = pos.w > 0.5;

  if (isContain) {
    vec2 scale = vec2(1.0);
    if (viewAspect > texAspect) {
      scale.x = viewAspect / texAspect;
    } else {
      scale.y = texAspect / viewAspect;
    }
    return (uv - 0.5) * scale + 0.5;
  }

  // Cover mode: matches background-position: x% y% + transform-origin: x% y% + scale(zoom)
  vec2 fitScale = computeCoverFitScale(texRes);
  vec2 anchor = pos.xy;
  float zoom = max(1.0, pos.z);
  return ((uv - anchor) / zoom) * fitScale + anchor;
}

vec2 mirrorUv(vec2 uv) {
  return 1.0 - abs(mod(uv, 2.0) - 1.0);
}

// 8-direction mirrored UV across edges and corners, plus normalized distance
// outside [0..1] (edgeT in [0..1]) to ramp the border blur smoothly.
vec2 computeMirrorEdgeUv(vec2 muv, vec2 maxBleedUv, out float edgeT) {
  vec2 outside = max(vec2(0.0), max(-muv, muv - 1.0));
  if (outside.x <= 0.0 && outside.y <= 0.0) {
    edgeT = 0.0;
    return muv;
  }

  edgeT = clamp(length(outside / max(vec2(0.0001), maxBleedUv)), 0.0, 1.0);
  return mirrorUv(muv);
}

vec3 sampleWithRgbShift(sampler2D tex, vec2 uv, float dx, bool useMirror) {
  vec2 baseUv = useMirror ? mirrorUv(uv) : clamp(uv, 0.0, 1.0);
  if (dx <= 0.0) {
    return texture(tex, baseUv).rgb;
  }
  vec2 rUv = useMirror ? mirrorUv(vec2(uv.x + dx, uv.y)) : clamp(vec2(uv.x + dx, uv.y), 0.0, 1.0);
  vec2 bUv = useMirror ? mirrorUv(vec2(uv.x - dx, uv.y)) : clamp(vec2(uv.x - dx, uv.y), 0.0, 1.0);
  float r = texture(tex, rUv).r;
  float g = texture(tex, baseUv).g;
  float b = texture(tex, bUv).b;
  return vec3(r, g, b);
}

// 24-tap Gaussian-weighted Vogel disk blur sampled in 8-direction mirrored UV space,
// eliminating grid/ring ghosting at wide blur radii while keeping edges and corners seamless.
vec3 sampleBlurredEdge(sampler2D tex, vec2 muv, vec2 radiusUv, float dx) {
  const int SAMPLES = 24;
  const float GOLDEN_ANGLE = 2.39996323;
  vec3 acc = vec3(0.0);
  float weightSum = 0.0;

  for (int i = 0; i < SAMPLES; i++) {
    float fi = float(i) + 0.5;
    float r = sqrt(fi / float(SAMPLES));
    float theta = fi * GOLDEN_ANGLE;
    vec2 offset = vec2(cos(theta), sin(theta)) * (r * radiusUv);
    float w = exp(-2.2 * r * r);
    acc += sampleWithRgbShift(tex, muv + offset, dx, true) * w;
    weightSum += w;
  }

  return acc / weightSum;
}

vec4 sampleLayer(
  sampler2D tex,
  sampler2D bloomTex,
  vec2 texRes,
  vec4 pos,
  vec4 grade,
  float rgbShiftPx,
  vec2 screenUv
) {
  bool isContain = pos.w > 0.5;
  vec2 muv = computeMediaUv(screenUv, texRes, pos);
  if (isContain && (muv.x < 0.0 || muv.x > 1.0 || muv.y < 0.0 || muv.y > 1.0)) {
    return vec4(0.0);
  }

  vec2 fitScale = computeCoverFitScale(texRes);
  float zoom = max(1.0, pos.z);
  vec2 uvScale = fitScale / zoom;
  vec2 maxBleedUv = ((u_overscan - 1.0) * 0.5) * uvScale;

  float edgeT = 0.0;
  vec2 sampleUv = isContain
    ? muv
    : computeMirrorEdgeUv(muv, maxBleedUv, edgeT);

  float dx = rgbShiftPx > 0.01 ? (rgbShiftPx / max(1.0, u_res.x)) : 0.0;
  // Ease-out ramp so blur builds up quickly past the seam and softens mirror edges smoothly.
  float blurFactor = edgeT * (2.0 - edgeT);
  float blurPx = blurFactor * u_edgeBlurPx;

  vec3 base;
  if (!isContain && blurPx > 0.1) {
    vec2 radiusUv = (vec2(blurPx) / max(vec2(1.0), u_res)) * uvScale;
    base = sampleBlurredEdge(tex, muv, radiusUv, dx);
  } else {
    base = sampleWithRgbShift(tex, sampleUv, dx, false);
  }

  base *= grade.x;
  base = (base - 0.5) * grade.y + 0.5;
  float lum = dot(base, vec3(0.2126, 0.7152, 0.0722));
  base = clamp(mix(vec3(lum), base, grade.z), 0.0, 1.0);

  if (grade.w > 0.001) {
    vec3 bl = clamp(texture(bloomTex, sampleUv).rgb * (grade.w * 0.8), 0.0, 0.85);
    base = 1.0 - (1.0 - base) * (1.0 - bl);
  }

  return vec4(base, 1.0);
}

void main() {
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  // Map overscanned canvas UV back to viewport-normalized space so [0..1] stays 1:1 with the screen
  // while the outer bleed region renders an 8-direction mirrored + blurred extension of the frame.
  vec2 screenUv = (uv - 0.5) * u_overscan + 0.5;
  vec4 curr = sampleLayer(
    u_currTex, u_currBloom, u_currRes, u_currPos, u_currGrade, u_currRgbShiftPx, screenUv
  );

  if (u_mix >= 0.999) {
    fragColor = curr;
    return;
  }

  vec4 prev = sampleLayer(
    u_prevTex, u_prevBloom, u_prevRes, u_prevPos, u_prevGrade, u_prevRgbShiftPx, screenUv
  );
  fragColor = mix(prev, curr, u_mix);
}`;

function easeInOutCubic(t) {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/**
 * Stateless-friendly WebGL2 wallpaper renderer managing GPU textures,
 * bloom FBOs, crossfade transitions, and context-loss recovery.
 */
export class WebGLWallpaper {
  /**
   * @param {HTMLCanvasElement|null} canvas
   */
  constructor(canvas) {
    this.canvas = canvas;
    this.gl = null;
    this.isSupported = false;
    this.hasImage = false;
    this.hasPrevImage = false;

    this.filterState = {
      brightness: 1,
      contrast: 1,
      saturate: 1,
      bloom: 0,
      rgbShift: 0,
    };
    this.prevFilterState = { ...this.filterState };

    this.currPos = { x: 50, y: 50, zoom: 1, mode: "cover" };
    this.prevPos = { x: 50, y: 50, zoom: 1, mode: "cover" };

    this.currRes = [1, 1];
    this.prevRes = [1, 1];

    this._mix = 1;
    this._crossfadeStart = null;
    this._rafId = null;
    this._videoEl = null;
    this._videoVfcId = null;
    this._videoRafId = null;
    this._bloomDirty = true;
    this._prevBloomDirty = false;
    this._lastSource = null;

    if (canvas) {
      this._initContext();
    }
  }

  /** @private */
  _initContext() {
    const gl = this.canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: "high-performance",
    });
    if (!gl) return;

    this.gl = gl;
    this.isSupported = true;
    const maxVp = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const maxVpDim =
      maxVp && maxVp.length >= 2 ? Math.min(maxVp[0], maxVp[1]) : 8192;
    this._maxCanvasDim = Math.max(2048, Math.min(maxVpDim || 8192, maxTex || 8192));
    this._buildPrograms();
    this._buildGeometry();
    this._buildTexturesAndFbos();
    this._bindEvents();
  }

  /** @private */
  _compileShader(type, source) {
    const gl = this.gl;
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      console.error("[WebGLWallpaper] Shader compile error:", gl.getShaderInfoLog(shader));
    }
    return shader;
  }

  /** @private */
  _createProgram(vsSrc, fsSrc, uniformNames) {
    const gl = this.gl;
    const program = gl.createProgram();
    const vs = this._compileShader(gl.VERTEX_SHADER, vsSrc);
    const fs = this._compileShader(gl.FRAGMENT_SHADER, fsSrc);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    const uniforms = {};
    for (const name of uniformNames) {
      uniforms[name] = gl.getUniformLocation(program, name);
    }
    return { program, uniforms };
  }

  /** @private */
  _buildPrograms() {
    this.progBright = this._createProgram(VS_QUAD, FS_BRIGHT, [
      "u_tex",
      "u_saturate",
    ]);
    this.progBlur = this._createProgram(VS_QUAD, FS_BLUR, ["u_tex", "u_dir"]);
    this.progMain = this._createProgram(VS_QUAD, FS_MAIN, [
      "u_currTex",
      "u_prevTex",
      "u_currBloom",
      "u_prevBloom",
      "u_res",
      "u_overscan",
      "u_edgeBlurPx",
      "u_currRes",
      "u_prevRes",
      "u_currPos",
      "u_prevPos",
      "u_mix",
      "u_currGrade",
      "u_currRgbShiftPx",
      "u_prevGrade",
      "u_prevRgbShiftPx",
    ]);
  }

  /** @private */
  _buildGeometry() {
    const gl = this.gl;
    const quad = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    gl.bufferData(gl.ARRAY_BUFFER, quad, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  /** @private */
  _createTexture(w = 1, h = 1) {
    const gl = this.gl;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** @private */
  _createFbo(w, h) {
    const gl = this.gl;
    const tex = this._createTexture(w, h);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fbo, tex, w, h };
  }

  /** @private */
  _buildTexturesAndFbos() {
    this.currTex = this._createTexture(1, 1);
    this.prevTex = this._createTexture(1, 1);

    const bw = Math.max(160, Math.round((window.innerWidth || 1280) * BLOOM_DOWNSCALE));
    const bh = Math.max(90, Math.round((window.innerHeight || 720) * BLOOM_DOWNSCALE));
    this.currBloom = this._createFbo(bw, bh);
    this.prevBloom = this._createFbo(bw, bh);
    this.scratchBloom = this._createFbo(bw, bh);
  }

  /** @private */
  _resizeBloomFbosIfNeeded() {
    const gl = this.gl;
    const bw = Math.max(160, Math.round((window.innerWidth || 1280) * BLOOM_DOWNSCALE));
    const bh = Math.max(90, Math.round((window.innerHeight || 720) * BLOOM_DOWNSCALE));
    if (this.currBloom.w === bw && this.currBloom.h === bh) return;

    [this.currBloom, this.prevBloom, this.scratchBloom].forEach((f) => {
      gl.deleteFramebuffer(f.fbo);
      gl.deleteTexture(f.tex);
    });
    this.currBloom = this._createFbo(bw, bh);
    this.prevBloom = this._createFbo(bw, bh);
    this.scratchBloom = this._createFbo(bw, bh);
    this._bloomDirty = true;
    this._prevBloomDirty = this.hasPrevImage;
  }

  /** @private */
  _bindEvents() {
    if (this._eventsBound) return;
    this._eventsBound = true;

    window.addEventListener("resize", () => {
      if (!this.isSupported || !this.hasImage) return;
      this._resizeBloomFbosIfNeeded();
      this.render();
    });

    this.canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this._stopCrossfade();
      if (this._videoVfcId !== null && this._videoEl?.cancelVideoFrameCallback) {
        this._videoEl.cancelVideoFrameCallback(this._videoVfcId);
      }
      if (this._videoRafId !== null) {
        cancelAnimationFrame(this._videoRafId);
      }
      this._videoVfcId = null;
      this._videoRafId = null;
      this.gl = null;
    });

    this.canvas.addEventListener("webglcontextrestored", () => {
      this._initContext();
      if (this._videoEl) {
        const video = this._videoEl;
        this._videoEl = null;
        this.setVideo(video);
      } else if (this._lastSource) {
        this.setImage(this._lastSource, { crossfade: false });
      }
    });
  }

  /** @private */
  _stopCrossfade() {
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._crossfadeStart = null;
  }

  /**
   * Stop tracking frames from any bound `<video>` element.
   */
  stopVideo() {
    if (this._videoVfcId !== null && this._videoEl?.cancelVideoFrameCallback) {
      this._videoEl.cancelVideoFrameCallback(this._videoVfcId);
    }
    if (this._videoRafId !== null) {
      cancelAnimationFrame(this._videoRafId);
    }
    this._videoVfcId = null;
    this._videoRafId = null;
    this._videoEl = null;
  }

  /**
   * Bind a `<video>` element to stream new frames into WebGL2 via
   * `requestVideoFrameCallback` (only uploading/rendering when a new frame arrives).
   *
   * @param {HTMLVideoElement|null} video
   * @param {{ crossfade?: boolean, filters?: Object, position?: Object }} [options]
   */
  setVideo(video, { crossfade = true, filters = null, position = null } = {}) {
    if (!this.isSupported || !this.gl || !video) return false;
    if (this._videoEl === video && (this._videoVfcId !== null || this._videoRafId !== null)) {
      return true;
    }

    this.stopVideo();
    this._stopCrossfade();
    this._resizeBloomFbosIfNeeded();

    const shouldCrossfade = Boolean(crossfade && this.hasImage);
    this._prepareCrossfade(shouldCrossfade, filters, position);
    this._videoEl = video;
    // Keep showing prevTex (old wallpaper) until the first video frame is decoded.
    this._mix = shouldCrossfade ? 0 : 1;

    let firstFrameUploaded = false;

    const uploadAndRender = () => {
      if (!this.isSupported || !this.gl || this._videoEl !== video) return;
      if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        const gl = this.gl;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.currTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
        this.currRes = [video.videoWidth, video.videoHeight];
        this.hasImage = true;
        this._bloomDirty = true;

        if (!firstFrameUploaded) {
          firstFrameUploaded = true;
          if (shouldCrossfade) {
            this._beginCrossfade();
            return;
          }
        }
        this.render();
      }
    };

    uploadAndRender();

    if (typeof video.requestVideoFrameCallback === "function") {
      const onFrame = () => {
        if (this._videoEl !== video) return;
        uploadAndRender();
        this._videoVfcId = video.requestVideoFrameCallback(onFrame);
      };
      this._videoVfcId = video.requestVideoFrameCallback(onFrame);
    } else {
      let lastTime = -1;
      const onRaf = () => {
        if (this._videoEl !== video) return;
        if (video.currentTime !== lastTime) {
          lastTime = video.currentTime;
          uploadAndRender();
        }
        this._videoRafId = requestAnimationFrame(onRaf);
      };
      this._videoRafId = requestAnimationFrame(onRaf);
    }

    return true;
  }

  /**
   * Upload a new decoded image/bitmap/canvas and optionally crossfade from the previous one.
   *
   * @param {HTMLImageElement|ImageBitmap|HTMLCanvasElement} source
   * @param {{ crossfade?: boolean, filters?: Object, position?: Object }} [options]
   */
  setImage(source, { crossfade = true, filters = null, position = null } = {}) {
    if (!this.isSupported || !this.gl || !source) return false;
    const gl = this.gl;

    const width = source.naturalWidth || source.videoWidth || source.width || 0;
    const height = source.naturalHeight || source.videoHeight || source.height || 0;
    if (width <= 0 || height <= 0) return false;

    this._lastSource = source;
    this.stopVideo();
    this._resizeBloomFbosIfNeeded();

    const shouldCrossfade = Boolean(crossfade && this.hasImage);
    this._prepareCrossfade(shouldCrossfade, filters, position);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.currTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

    this.currRes = [width, height];
    this.hasImage = true;
    this._bloomDirty = true;

    this._stopCrossfade();
    if (shouldCrossfade) {
      this._beginCrossfade();
    } else {
      this._mix = 1;
      this.render();
    }

    return true;
  }

  /** @private */
  _prepareCrossfade(shouldCrossfade, filters = null, position = null) {
    if (shouldCrossfade) {
      // Swap curr -> prev so the outgoing wallpaper keeps its exact texture, bloom,
      // filters, and position throughout the crossfade.
      [this.prevTex, this.currTex] = [this.currTex, this.prevTex];
      [this.prevBloom, this.currBloom] = [this.currBloom, this.prevBloom];
      this.prevRes = [...this.currRes];
      this.prevPos = { ...this.currPos };
      this.prevFilterState = { ...this.filterState };
      this.hasPrevImage = true;
      this._prevBloomDirty = this._bloomDirty;
    } else {
      this.hasPrevImage = false;
      this._prevBloomDirty = false;
    }

    if (filters) {
      this._applyFilterState(filters);
    }
    if (position) {
      this._applyPositionState(position);
    }
  }

  /** @private */
  _beginCrossfade() {
    this._stopCrossfade();
    this._mix = 0;
    this._crossfadeStart = performance.now();
    const tick = (now) => {
      const elapsed = now - this._crossfadeStart;
      const progress = Math.min(1, Math.max(0, elapsed / CROSSFADE_DURATION_MS));
      this._mix = easeInOutCubic(progress);
      this.render();
      if (progress < 1) {
        this._rafId = requestAnimationFrame(tick);
      } else {
        this._rafId = null;
        this._crossfadeStart = null;
        this.hasPrevImage = false;
      }
    };
    this.render();
    this._rafId = requestAnimationFrame(tick);
  }

  /** @private */
  _applyFilterState(config = {}) {
    const nextSat = config.saturate ?? 1;
    if (nextSat !== this.filterState.saturate) {
      this._bloomDirty = true;
    }

    this.filterState.brightness = config.brightness ?? 1;
    this.filterState.contrast = config.contrast ?? 1;
    this.filterState.saturate = nextSat;
    this.filterState.bloom = config.bloom ?? 0;
    this.filterState.rgbShift = Math.max(0, Number(config.rgbShift) || 0);
  }

  /**
   * Update filter uniforms and re-render.
   * @param {Object} config
   */
  setFilters(config = {}) {
    this._applyFilterState(config);
    if (this.hasImage) {
      this.render();
    }
  }

  /** @private */
  _applyPositionState(pos = {}) {
    this.currPos = {
      x: Number(pos.x ?? 50),
      y: Number(pos.y ?? 50),
      zoom: Number(pos.zoom ?? 1),
      mode: pos.mode || "cover",
    };
  }

  /**
   * Update cover/contain/pan/zoom parameters and re-render.
   * @param {Object} pos
   */
  setPosition(pos = {}) {
    this._applyPositionState(pos);
    if (this.hasImage) {
      this.render();
    }
  }

  /** @private */
  _generateBloomFor(sourceTex, targetFbo, saturate = this.filterState.saturate) {
    const gl = this.gl;
    const scratch = this.scratchBloom;

    gl.viewport(0, 0, targetFbo.w, targetFbo.h);

    // 1. Extract contrast(200%) + saturate into targetFbo
    gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo.fbo);
    gl.useProgram(this.progBright.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.uniform1i(this.progBright.uniforms.u_tex, 0);
    gl.uniform1f(this.progBright.uniforms.u_saturate, saturate);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 2. Separable Gaussian blur passes with progressive radius for wider halo
    gl.useProgram(this.progBlur.program);
    const uTex = this.progBlur.uniforms.u_tex;
    const uDir = this.progBlur.uniforms.u_dir;
    for (let i = 0; i < BLOOM_BLUR_PASSES; i++) {
      const step = 1.0 + i * 1.4;
      gl.bindFramebuffer(gl.FRAMEBUFFER, scratch.fbo);
      gl.bindTexture(gl.TEXTURE_2D, targetFbo.tex);
      gl.uniform1i(uTex, 0);
      gl.uniform2f(uDir, step / targetFbo.w, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo.fbo);
      gl.bindTexture(gl.TEXTURE_2D, scratch.tex);
      gl.uniform2f(uDir, 0, step / targetFbo.h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  /** Render the current wallpaper state to the canvas. */
  render() {
    if (!this.isSupported || !this.gl || !this.hasImage) return;
    const gl = this.gl;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const viewCssW = Math.max(
      1,
      this.canvas.parentElement?.clientWidth || window.innerWidth || 1,
    );
    const viewCssH = Math.max(
      1,
      this.canvas.parentElement?.clientHeight || window.innerHeight || 1,
    );
    const canvasCssW = Math.max(
      1,
      this.canvas.clientWidth || Math.round(viewCssW * DEFAULT_OVERSCAN),
    );
    const canvasCssH = Math.max(
      1,
      this.canvas.clientHeight || Math.round(viewCssH * DEFAULT_OVERSCAN),
    );
    const overscanX = Math.max(1, canvasCssW / viewCssW);
    const overscanY = Math.max(1, canvasCssH / viewCssH);

    // Keep the overscanned backing store inside GPU viewport/texture limits.
    const rawW = Math.max(1, Math.round(canvasCssW * dpr));
    const rawH = Math.max(1, Math.round(canvasCssH * dpr));
    const maxDim = this._maxCanvasDim || 8192;
    const dimScale = Math.min(1, maxDim / Math.max(rawW, rawH));
    const w = Math.max(1, Math.round(rawW * dimScale));
    const h = Math.max(1, Math.round(rawH * dimScale));
    const viewW = Math.max(1, Math.round(viewCssW * dpr * dimScale));
    const viewH = Math.max(1, Math.round(viewCssH * dpr * dimScale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }

    gl.bindVertexArray(this.vao);

    if (this.filterState.bloom > 0.001 && this._bloomDirty) {
      this._generateBloomFor(this.currTex, this.currBloom, this.filterState.saturate);
      this._bloomDirty = false;
    }
    if (
      this.hasPrevImage &&
      this._mix < 0.999 &&
      this.prevFilterState.bloom > 0.001 &&
      this._prevBloomDirty
    ) {
      this._generateBloomFor(this.prevTex, this.prevBloom, this.prevFilterState.saturate);
      this._prevBloomDirty = false;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(this.progMain.program);
    const u = this.progMain.uniforms;

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.currTex);
    gl.uniform1i(u.u_currTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.prevTex);
    gl.uniform1i(u.u_prevTex, 1);

    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.currBloom.tex);
    gl.uniform1i(u.u_currBloom, 2);

    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.prevBloom.tex);
    gl.uniform1i(u.u_prevBloom, 3);

    gl.uniform2f(u.u_res, viewW, viewH);
    gl.uniform2f(u.u_overscan, overscanX, overscanY);
    gl.uniform1f(u.u_edgeBlurPx, MIRROR_EDGE_BLUR_PX * dpr * dimScale);
    gl.uniform2f(u.u_currRes, this.currRes[0], this.currRes[1]);
    gl.uniform2f(u.u_prevRes, this.prevRes[0], this.prevRes[1]);
    gl.uniform4f(
      u.u_currPos,
      this.currPos.x / 100,
      this.currPos.y / 100,
      this.currPos.zoom,
      this.currPos.mode === "contain" ? 1 : 0,
    );
    gl.uniform4f(
      u.u_prevPos,
      this.prevPos.x / 100,
      this.prevPos.y / 100,
      this.prevPos.zoom,
      this.prevPos.mode === "contain" ? 1 : 0,
    );

    gl.uniform1f(u.u_mix, this._mix);
    gl.uniform4f(
      u.u_currGrade,
      this.filterState.brightness,
      this.filterState.contrast,
      this.filterState.saturate,
      this.filterState.bloom / 100,
    );
    gl.uniform1f(u.u_currRgbShiftPx, this.filterState.rgbShift * dpr * dimScale);
    gl.uniform4f(
      u.u_prevGrade,
      this.prevFilterState.brightness,
      this.prevFilterState.contrast,
      this.prevFilterState.saturate,
      this.prevFilterState.bloom / 100,
    );
    gl.uniform1f(u.u_prevRgbShiftPx, this.prevFilterState.rgbShift * dpr * dimScale);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

let sharedInstance = null;

/**
 * Return the singleton WebGLWallpaper bound to `#wallpaper_canvas`.
 * @returns {WebGLWallpaper|null}
 */
export function getWebGLWallpaper() {
  if (typeof document === "undefined") return null;
  if (sharedInstance?.canvas?.isConnected) return sharedInstance;
  const canvas = document.getElementById("wallpaper_canvas");
  if (!canvas) return null;
  sharedInstance = new WebGLWallpaper(canvas);
  return sharedInstance;
}
