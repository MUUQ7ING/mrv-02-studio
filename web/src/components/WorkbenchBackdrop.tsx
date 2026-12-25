import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { useBackdropPrefs } from '../state/backdropPrefs';
import { useStudioStore } from '../state/useStudioStore';
import { coverSrc } from '../utils/time';

const STAGE_SIZE = 240;
const BAKE_SIZE = 80;
const MAX_BASE_CACHE = 16;
const MAX_BAKED_CACHE = 32;
const SLIDER_DEBOUNCE_MS = 32;
const DESK_R = 18;
const DESK_G = 20;
const DESK_B = 24;

const BAYER_4X4 = [
  0, 8, 2, 10,
  12, 4, 14, 6,
  3, 11, 1, 9,
  15, 7, 13, 5,
];

const basePixelsCache = new Map<string, Uint8ClampedArray>();
const bakedUrlCache = new Map<string, string>();
const inflightCoverLoads = new Map<string, Promise<Uint8ClampedArray | null>>();

let stageCanvas: HTMLCanvasElement | null = null;
let bakeCanvas: HTMLCanvasElement | null = null;
let scratchA: Float32Array | null = null;
let scratchB: Float32Array | null = null;
let scratchAcc: Float32Array | null = null;
let scratchOut: ImageData | null = null;

function setLru<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function getLru<K, V>(map: Map<K, V>, key: K): V | undefined {
  const val = map.get(key);
  if (val !== undefined) {
    map.delete(key);
    map.set(key, val);
  }
  return val;
}

function ensureBakeContexts(): {
  stageCtx: CanvasRenderingContext2D;
  bakeCtx: CanvasRenderingContext2D;
  bakeEl: HTMLCanvasElement;
} | null {
  if (typeof document === 'undefined') return null;
  if (!stageCanvas) {
    stageCanvas = document.createElement('canvas');
    stageCanvas.width = STAGE_SIZE;
    stageCanvas.height = STAGE_SIZE;
  }
  if (!bakeCanvas) {
    bakeCanvas = document.createElement('canvas');
    bakeCanvas.width = BAKE_SIZE;
    bakeCanvas.height = BAKE_SIZE;
  }
  const stageCtx = stageCanvas.getContext('2d', { willReadFrequently: false });
  const bakeCtx = bakeCanvas.getContext('2d', { willReadFrequently: true });
  if (!stageCtx || !bakeCtx) return null;
  return { stageCtx, bakeCtx, bakeEl: bakeCanvas };
}

function decodeCoverBasePixels(coverUrl: string): Promise<Uint8ClampedArray | null> {
  const cached = getLru(basePixelsCache, coverUrl);
  if (cached) return Promise.resolve(cached);

  const existing = inflightCoverLoads.get(coverUrl);
  if (existing) return existing;

  const task = new Promise<Uint8ClampedArray | null>((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.decoding = 'async';
    if (
      /^https?:\/\//i.test(coverUrl) &&
      typeof window !== 'undefined' &&
      !coverUrl.startsWith(window.location.origin)
    ) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      try {
        const iw = img.naturalWidth;
        const ih = img.naturalHeight;
        const ctxs = ensureBakeContexts();
        if (!iw || !ih || !ctxs) {
          resolve(null);
          return;
        }
        const { stageCtx, bakeCtx } = ctxs;
        stageCtx.imageSmoothingEnabled = true;
        bakeCtx.imageSmoothingEnabled = true;

        // Slight 1.14x overscan matches the framing of the retired inset:-14% scale(1.12) layer
        const scale = Math.max(STAGE_SIZE / iw, STAGE_SIZE / ih) * 1.14;
        const dw = iw * scale;
        const dh = ih * scale;
        const dx = (STAGE_SIZE - dw) * 0.5;
        const dy = (STAGE_SIZE - dh) * 0.5;

        stageCtx.clearRect(0, 0, STAGE_SIZE, STAGE_SIZE);
        stageCtx.drawImage(img, dx, dy, dw, dh);

        bakeCtx.clearRect(0, 0, BAKE_SIZE, BAKE_SIZE);
        bakeCtx.drawImage(stageCanvas!, 0, 0, STAGE_SIZE, STAGE_SIZE, 0, 0, BAKE_SIZE, BAKE_SIZE);

        const pixels = new Uint8ClampedArray(bakeCtx.getImageData(0, 0, BAKE_SIZE, BAKE_SIZE).data);
        setLru(basePixelsCache, coverUrl, pixels, MAX_BASE_CACHE);
        resolve(pixels);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = coverUrl;
  }).finally(() => {
    inflightCoverLoads.delete(coverUrl);
  });

  inflightCoverLoads.set(coverUrl, task);
  return task;
}

function blurSeparablePass(
  src: Float32Array,
  dst: Float32Array,
  acc: Float32Array,
  size: number,
  r: number,
  alpha: number,
  horizontal: boolean,
) {
  const pad = r + 2;
  const paddedLen = size + pad * 2;
  const invWeight = 1 / (2 * r + 1 + 2 * alpha);

  for (let line = 0; line < size; line += 1) {
    acc[0] = 0;
    acc[1] = 0;
    acc[2] = 0;
    for (let i = 0; i < paddedLen; i += 1) {
      const clamped = Math.max(0, Math.min(size - 1, i - pad));
      const idx = (horizontal ? line * size + clamped : clamped * size + line) * 3;
      const base = (i + 1) * 3;
      const prev = i * 3;
      acc[base] = acc[prev] + src[idx];
      acc[base + 1] = acc[prev + 1] + src[idx + 1];
      acc[base + 2] = acc[prev + 2] + src[idx + 2];
    }

    for (let pos = 0; pos < size; pos += 1) {
      const c = pos + pad;
      const leftInner = (c - r) * 3;
      const rightInner = (c + r + 1) * 3;
      const leftOuter = (c - r - 1) * 3;
      const rightOuter = (c + r + 2) * 3;
      const outIdx = (horizontal ? line * size + pos : pos * size + line) * 3;

      for (let ch = 0; ch < 3; ch += 1) {
        const inner = acc[rightInner + ch] - acc[leftInner + ch];
        const outer =
          (acc[leftInner + ch] - acc[leftOuter + ch]) +
          (acc[rightOuter + ch] - acc[rightInner + ch]);
        dst[outIdx + ch] = (inner + alpha * outer) * invWeight;
      }
    }
  }
}

function bakeCoverAmbientUrl(
  coverUrl: string,
  basePixels: Uint8ClampedArray,
  blurPx: number,
  saturatePct: number,
  brightnessPct: number,
): string {
  const cacheKey = `${coverUrl}|${blurPx}|${saturatePct}|${brightnessPct}`;
  const cached = getLru(bakedUrlCache, cacheKey);
  if (cached) return cached;

  const ctxs = ensureBakeContexts();
  if (!ctxs) return '';
  const { bakeCtx, bakeEl } = ctxs;

  const count = BAKE_SIZE * BAKE_SIZE;
  if (!scratchA || scratchA.length !== count * 3) {
    scratchA = new Float32Array(count * 3);
    scratchB = new Float32Array(count * 3);
  }
  const h = Math.max(1.2, blurPx * (BAKE_SIZE / 1380));
  const r = Math.min(24, Math.floor(h));
  const alpha = h - r;
  const neededAcc = (BAKE_SIZE + (r + 2) * 2 + 1) * 3;
  if (!scratchAcc || scratchAcc.length < neededAcc) {
    scratchAcc = new Float32Array(neededAcc + 32);
  }
  if (!scratchOut || scratchOut.width !== BAKE_SIZE) {
    scratchOut = bakeCtx.createImageData(BAKE_SIZE, BAKE_SIZE);
  }

  for (let i = 0; i < count; i += 1) {
    const p4 = i * 4;
    const p3 = i * 3;
    scratchA[p3] = basePixels[p4];
    scratchA[p3 + 1] = basePixels[p4 + 1];
    scratchA[p3 + 2] = basePixels[p4 + 2];
  }

  // 3 separable passes converge to an isotropic 2D Gaussian with edge clamping (zero dark border bleed)
  for (let pass = 0; pass < 3; pass += 1) {
    blurSeparablePass(scratchA, scratchB!, scratchAcc, BAKE_SIZE, r, alpha, true);
    blurSeparablePass(scratchB!, scratchA, scratchAcc, BAKE_SIZE, r, alpha, false);
  }

  const sat = saturatePct / 100;
  const bri = brightnessPct / 100;
  const out = scratchOut.data;
  const liftR = 1 - DESK_R / 255;
  const liftG = 1 - DESK_G / 255;
  const liftB = 1 - DESK_B / 255;

  for (let y = 0; y < BAKE_SIZE; y += 1) {
    for (let x = 0; x < BAKE_SIZE; x += 1) {
      const i = y * BAKE_SIZE + x;
      const p3 = i * 3;
      const p4 = i * 4;
      const r0 = scratchA[p3];
      const g0 = scratchA[p3 + 1];
      const b0 = scratchA[p3 + 2];
      const lum = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;

      const rs = Math.min(255, Math.max(0, (lum + (r0 - lum) * sat) * bri));
      const gs = Math.min(255, Math.max(0, (lum + (g0 - lum) * sat) * bri));
      const bs = Math.min(255, Math.max(0, (lum + (b0 - lum) * sat) * bri));

      // Pre-bake screen blend curve over charcoal studio desk so normal compositing needs zero GPU readback
      const dither = (BAYER_4X4[(y & 3) * 4 + (x & 3)] / 16 - 0.5) * 1.25;
      out[p4] = Math.min(255, Math.max(0, Math.round(DESK_R + rs * liftR + dither)));
      out[p4 + 1] = Math.min(255, Math.max(0, Math.round(DESK_G + gs * liftG + dither)));
      out[p4 + 2] = Math.min(255, Math.max(0, Math.round(DESK_B + bs * liftB + dither)));
      out[p4 + 3] = 255;
    }
  }

  bakeCtx.putImageData(scratchOut, 0, 0);
  const dataUrl = bakeEl.toDataURL('image/png');
  setLru(bakedUrlCache, cacheKey, dataUrl, MAX_BAKED_CACHE);
  return dataUrl;
}

function parseHexRgb(hex: string, fallback: [number, number, number]): [number, number, number] {
  const clean = hex.trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(clean)) return fallback;
  return [
    parseInt(clean.slice(1, 3), 16),
    parseInt(clean.slice(3, 5), 16),
    parseInt(clean.slice(5, 7), 16),
  ];
}

function gradeAndLiftRgb(
  rgb: [number, number, number],
  baseRgb: [number, number, number],
  saturatePct: number,
  brightnessPct: number,
): [number, number, number] {
  const sat = saturatePct / 100;
  const bri = brightnessPct / 100;
  const [r, g, b] = rgb;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const rs = Math.min(255, Math.max(0, (lum + (r - lum) * sat) * bri));
  const gs = Math.min(255, Math.max(0, (lum + (g - lum) * sat) * bri));
  const bs = Math.min(255, Math.max(0, (lum + (b - lum) * sat) * bri));
  return [
    Math.round(baseRgb[0] + rs * (1 - baseRgb[0] / 255)),
    Math.round(baseRgb[1] + gs * (1 - baseRgb[1] / 255)),
    Math.round(baseRgb[2] + bs * (1 - baseRgb[2] / 255)),
  ];
}

function buildCustomAmbientGradient(
  baseColor: string,
  primaryColor: string,
  secondaryColor: string,
  blurPx: number,
  saturatePct: number,
  brightnessPct: number,
): string {
  const baseRgb = parseHexRgb(baseColor, [21, 23, 27]);
  const [pr, pg, pb] = gradeAndLiftRgb(
    parseHexRgb(primaryColor, [124, 156, 245]),
    baseRgb,
    saturatePct,
    brightnessPct,
  );
  const [sr, sg, sb] = gradeAndLiftRgb(
    parseHexRgb(secondaryColor, [58, 66, 84]),
    baseRgb,
    saturatePct,
    brightnessPct,
  );

  const t = Math.min(1, Math.max(0, (blurPx - 40) / 140));
  const rx1 = Math.round(68 + t * 26);
  const ry1 = Math.round(64 + t * 26);
  const rx2 = Math.round(64 + t * 26);
  const ry2 = Math.round(62 + t * 26);
  const a0 = (0.90 - t * 0.16).toFixed(3);
  const a1 = (0.68 - t * 0.08).toFixed(3);
  const a2 = (0.38 + t * 0.04).toFixed(3);
  const a3 = (0.14 + t * 0.05).toFixed(3);

  const stops = (r: number, g: number, b: number) =>
    `rgba(${r}, ${g}, ${b}, ${a0}) 0%, rgba(${r}, ${g}, ${b}, ${a1}) 24%, rgba(${r}, ${g}, ${b}, ${a2}) 50%, rgba(${r}, ${g}, ${b}, ${a3}) 74%, rgba(${r}, ${g}, ${b}, 0) 100%`;

  return [
    `radial-gradient(ellipse ${rx1}% ${ry1}% at 24% 26%, ${stops(pr, pg, pb)})`,
    `radial-gradient(ellipse ${rx2}% ${ry2}% at 78% 74%, ${stops(sr, sg, sb)})`,
  ].join(', ');
}

function formatPixel(value: number) {
  const rounded = Math.round(value);
  return (rounded < 0 ? '−' : '') + String(Math.abs(rounded)).padStart(3, '0');
}

export function WorkbenchBackdrop({
  shellRef,
  viewMode = 'flat',
}: {
  shellRef: RefObject<HTMLDivElement | null>;
  viewMode?: 'flat' | 'loading' | 'projected';
}) {
  const { activeSong } = useStudioStore();
  const { config } = useBackdropPrefs();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const xRef = useRef<HTMLSpanElement>(null);
  const yRef = useRef<HTMLSpanElement>(null);
  const is3d = viewMode !== 'flat';
  const ambientCover = activeSong ? coverSrc(activeSong) : '';
  const isCustom = config.mode === 'custom';

  const [bakedCoverState, setBakedCoverState] = useState<{
    cover: string;
    backgroundImage: string;
  }>({ cover: '', backgroundImage: '' });

  const exactCoverKey =
    !isCustom && ambientCover
      ? `${ambientCover}|${config.blur}|${config.saturate}|${config.brightness}`
      : '';

  useEffect(() => {
    if (!exactCoverKey) return;
    if (getLru(bakedUrlCache, exactCoverKey)) return;

    let cancelled = false;
    let timerId: number | undefined;

    const runBake = () => {
      void decodeCoverBasePixels(ambientCover).then((basePixels) => {
        if (cancelled) return;
        if (!basePixels) {
          const fallback = buildCustomAmbientGradient(
            '#15171b',
            '#5b6f99',
            '#2b3345',
            config.blur,
            config.saturate,
            config.brightness,
          );
          setBakedCoverState({ cover: ambientCover, backgroundImage: fallback });
          return;
        }
        const url = bakeCoverAmbientUrl(
          ambientCover,
          basePixels,
          config.blur,
          config.saturate,
          config.brightness,
        );
        if (!cancelled && url) {
          setBakedCoverState({ cover: ambientCover, backgroundImage: `url("${url}")` });
        }
      });
    };

    if (basePixelsCache.has(ambientCover)) {
      timerId = window.setTimeout(runBake, SLIDER_DEBOUNCE_MS);
    } else {
      runBake();
    }

    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [exactCoverKey, ambientCover, config.blur, config.saturate, config.brightness]);

  useEffect(() => {
    const shell = shellRef.current;
    const surface = surfaceRef.current;
    const x = xRef.current;
    const y = yRef.current;
    if (!shell || !surface || !x || !y) return;

    const readPosition = () => {
      if (shell.hasAttribute('data-workstation3d')) return;
      const { left, top, width, height } = shell.getBoundingClientRect();
      x.textContent = formatPixel(left);
      y.textContent = formatPixel(top);
      surface.style.setProperty('--workbench-center-x', `${left + width / 2}px`);
      surface.style.setProperty('--workbench-center-y', `${top + height / 2}px`);
      surface.style.setProperty('--workbench-case-left', `${left}px`);
      surface.style.setProperty('--workbench-case-bottom', `${top + height}px`);
      surface.style.setProperty('--workbench-case-width', `${width}px`);
      surface.style.setProperty('--workbench-case-height', `${height}px`);
    };

    const sizeObserver = new ResizeObserver(readPosition);
    const positionObserver = new MutationObserver(readPosition);
    sizeObserver.observe(shell);
    positionObserver.observe(shell, { attributes: true, attributeFilter: ['style'] });
    const parent = shell.parentElement;
    if (parent) {
      sizeObserver.observe(parent);
      positionObserver.observe(parent, {
        attributes: true,
        attributeFilter: ['data-companion-visible', 'data-hud-visible', 'style'],
      });
      parent.addEventListener('scroll', readPosition, { passive: true });
    }
    window.addEventListener('resize', readPosition);
    window.addEventListener('scroll', readPosition, { passive: true });
    readPosition();

    return () => {
      sizeObserver.disconnect();
      positionObserver.disconnect();
      parent?.removeEventListener('scroll', readPosition);
      window.removeEventListener('resize', readPosition);
      window.removeEventListener('scroll', readPosition);
    };
  }, [shellRef]);

  const customGradient = useMemo(
    () =>
      isCustom
        ? buildCustomAmbientGradient(
            config.baseColor,
            config.primaryColor,
            config.secondaryColor,
            config.blur,
            config.saturate,
            config.brightness,
          )
        : '',
    [
      isCustom,
      config.baseColor,
      config.primaryColor,
      config.secondaryColor,
      config.blur,
      config.saturate,
      config.brightness,
    ],
  );

  const surfaceVars = {
    ...(isCustom ? { '--workbench-surface': config.baseColor } : {}),
    '--backdrop-opacity': String(config.opacity / 100),
    '--backdrop-grid-scale': String(config.gridOpacity / 100),
  } as CSSProperties;

  const cachedCoverDataUrl = exactCoverKey ? bakedUrlCache.get(exactCoverKey) : undefined;
  const activeCoverBg = ambientCover
    ? cachedCoverDataUrl
      ? `url("${cachedCoverDataUrl}")`
      : bakedCoverState.backgroundImage
    : '';
  const ambientBackgroundImage = isCustom ? customGradient : activeCoverBg;
  const isAmbientActive = Boolean(ambientBackgroundImage);

  const ambientStyle: CSSProperties = ambientBackgroundImage
    ? { backgroundImage: ambientBackgroundImage }
    : {};

  return (
    <>
      <div
        ref={surfaceRef}
        className="workbench-surface"
        data-view-mode={is3d ? '3d' : '2d'}
        data-backdrop-mode={config.mode}
        style={surfaceVars}
        aria-hidden="true"
      >
        <div
          className="workbench-ambient-glow"
          data-active={isAmbientActive ? 'true' : undefined}
          style={ambientStyle}
        />
        <div className="workbench-dot-grid" />
      </div>
      <div
        className="workbench-marks"
        data-view-mode={is3d ? '3d' : '2d'}
        aria-hidden="true"
      >
        <span className="workbench-crosshair" />
        <span className="workbench-crosshair" />
        <span className="workbench-crosshair" />
        <span className="workbench-crosshair" />
        <span className="workbench-surface-tag">
          MRV-02 STUDIO DESK · <span className="workbench-mode-code">{is3d ? '3D' : '2D'}</span>
        </span>
        <span className="workbench-coordinates">
          X <span ref={xRef} className="workbench-digits">000</span> / Y <span ref={yRef} className="workbench-digits">000</span>
        </span>
      </div>
    </>
  );
}
