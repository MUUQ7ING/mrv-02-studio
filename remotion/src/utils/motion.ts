export interface SpringConfig {
  freq: number;
  damp: number;
}

export interface SpringKey {
  time: number;
  value: number;
  cfg?: SpringConfig;
}

export const SPRING = {
  snappy: { freq: 3.6, damp: 0.8 },
  base: { freq: 2.4, damp: 0.75 },
  heavy: { freq: 1.6, damp: 0.95 },
  playful: { freq: 2.8, damp: 0.45 },
} as const satisfies Record<string, SpringConfig>;

function clamp01(p: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  return p;
}

/**
 * Closed-form damped harmonic oscillator step response (0 -> 1).
 * `t` is elapsed time in seconds. Pure and deterministic.
 */
export function spring(t: number, cfg: SpringConfig = SPRING.base): number {
  if (t <= 0) return 0;
  const freq = Math.max(1e-4, cfg.freq);
  const damp = Math.max(0, cfg.damp);
  const omega = 2 * Math.PI * freq;

  if (Math.abs(damp - 1) < 1e-6) {
    const decay = Math.exp(-omega * t);
    if (decay < 1e-7) return 1;
    return 1 - decay * (1 + omega * t);
  }

  if (damp < 1) {
    const decay = Math.exp(-damp * omega * t);
    if (decay < 1e-7) return 1;
    const sqrtTerm = Math.sqrt(1 - damp * damp);
    const omegaD = omega * sqrtTerm;
    return 1 - decay * (Math.cos(omegaD * t) + (damp / sqrtTerm) * Math.sin(omegaD * t));
  }

  const sqrtTerm = Math.sqrt(damp * damp - 1);
  const r1 = -omega * (damp - sqrtTerm);
  const r2 = -omega * (damp + sqrtTerm);
  const e1 = Math.exp(r1 * t);
  if (e1 < 1e-7) return 1;
  const e2 = Math.exp(r2 * t);
  return 1 - (r2 * e1 - r1 * e2) / (r2 - r1);
}

/**
 * Superposition of damped spring transitions across multiple target keyframes
 * without resetting position or velocity.
 */
export function springTo(t: number, keys: ReadonlyArray<SpringKey>): number {
  if (keys.length === 0) return 0;
  const ordered = keys.length > 1 ? [...keys].sort((a, b) => a.time - b.time) : keys;
  let value = ordered[0].value;
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const curr = ordered[i];
    if (t > curr.time) {
      value += (curr.value - prev.value) * spring(t - curr.time, curr.cfg ?? SPRING.base);
    }
  }
  return value;
}

/** Hard launch, long smooth coast (out-quart). */
export function snap(p: number): number {
  const t = clamp01(p);
  const inv = 1 - t;
  return 1 - inv * inv * inv * inv;
}

/** Exponential glide-out (~outExpo). */
export function glide(p: number): number {
  const t = clamp01(p);
  if (t === 0) return 0;
  if (t === 1) return 1;
  return 1 - Math.pow(2, -10 * t);
}

/** Fast in, fast out (in-out quart). */
export function whip(p: number): number {
  const t = clamp01(p);
  return t < 0.5
    ? 8 * t * t * t * t
    : 1 - Math.pow(-2 * t + 2, 4) / 2;
}

/** Smooth sinusoidal ease in-out. */
export function inOutSine(p: number): number {
  const t = clamp01(p);
  return -(Math.cos(Math.PI * t) - 1) / 2;
}

/**
 * Compute stagger delay in seconds for item `i` of `n`.
 */
export function stagger(
  i: number,
  n: number,
  eachMs: number,
  from: 'start' | 'center' = 'start',
): number {
  if (n <= 1 || eachMs <= 0) return 0;
  if (from === 'center') {
    const center = (n - 1) / 2;
    return (Math.abs(i - center) * eachMs) / 1000;
  }
  return (Math.max(0, i) * eachMs) / 1000;
}

/**
 * Exponential decay impulse.
 * - `t < 0`: returns `0`.
 * - `attackFrames === 0` (default): peaks immediately at `t = 0` (`exp(-t / tau)`).
 * - `attackFrames > 0`: ramps smoothly to 1 over `attackFrames / fps` seconds, then decays exponentially.
 */
export function impulse(
  t: number,
  tau: number,
  attackFrames = 0,
  fps = 60,
): number {
  if (t < 0 || tau <= 0) return 0;
  if (attackFrames > 0 && fps > 0) {
    const attackSec = attackFrames / fps;
    if (t < attackSec) {
      return t / attackSec;
    }
    return Math.exp(-(t - attackSec) / tau);
  }
  return Math.exp(-t / tau);
}
