import { Easing } from 'remotion';
import type { BeatMap } from '../types';
import { ANALYSIS_WINDOW_SEC, type AudioAnalysisContextValue } from './audioAnalysisContext';
import { computeKickPulse } from './beatPulse';

/**
 * Every beat is a focus pull, not a hit. Beat times are known ahead, so focus gathers before the beat,
 * crests just after it and lets go slowly, running into the next one. Both curves start and end with
 * zero slope: nothing on screen ever changes speed abruptly.
 */
const GATHER_SEC = 0.22;
const CREST_SEC = 0.08;
/** Letting go takes most of the time to the next beat, so fast songs still melt in between. */
const RELEASE_SHARE = 0.95;
const RELEASE_MIN_SEC = 0.3;
const RELEASE_MAX_SEC = 0.95;
const gather = Easing.bezier(0.4, 0, 0.45, 1);
const release = Easing.bezier(0.32, 0, 0.3, 1);

/** Extra flow speed (x realtime) at the loudest bar of the song. */
const ENERGY_FLOW_RATE = 0.7;

export interface FluidLevels {
  /** Focus pull of the beat, 0..1. */
  beat: number;
  /** Smoothed low band, 0..1. */
  bass: number;
  /** Smoothed high band, 0..1. */
  high: number;
  /** Loudness over the last couple of seconds, 0..1. */
  energy: number;
}

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** Index of the last entry <= target, or -1. */
function lastAtOrBefore(sorted: ReadonlyArray<number>, target: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

export interface FlowTimeline {
  beats: ReadonlyArray<number>;
  weights: number[];
  /** Middle of each bar, where the bar's loudness applies in full; in between it is interpolated. */
  middles: number[];
  energy: number[];
  /** flowed[i] = loudness integral up to middles[i]. */
  flowed: number[];
}

export function buildFlowTimeline(map: BeatMap | null): FlowTimeline | null {
  if (!map || map.beats.length === 0) return null;
  const downbeats = new Set((map.downbeats ?? []).map((time) => time.toFixed(2)));
  const weights = map.beats.map((time, index) => {
    const strength = clamp01(map.strength?.[index] ?? 0.5);
    return strength * (downbeats.has(time.toFixed(2)) ? 1 : 0.6);
  });

  const bars = map.downbeats ?? [];
  const middles = bars.map((start, i) => (start + (bars[i + 1] ?? map.duration ?? start)) / 2);
  const energy = bars.map((_, i) => clamp01(map.bar_energy?.[i] ?? 0));
  const flowed = [0];
  for (let i = 1; i < middles.length; i++) {
    flowed.push(flowed[i - 1] + ((energy[i - 1] + energy[i]) / 2) * (middles[i] - middles[i - 1]));
  }
  return { beats: map.beats, weights, middles, energy, flowed };
}

/**
 * How far the fluid has drifted at `sourceSec`, in seconds of unhurried flow. Loud bars drift faster;
 * single beats do not touch it, so the drift stays free. Closed form: every frame renders independently.
 */
export function flowDistance(sourceSec: number, timeline: FlowTimeline | null, react: number): number {
  if (!timeline || timeline.middles.length === 0) return sourceSec;

  const { middles, energy, flowed } = timeline;
  const i = lastAtOrBefore(middles, sourceSec);
  let loud: number;
  if (i < 0) {
    loud = energy[0] * (sourceSec - middles[0]);
  } else if (i === middles.length - 1) {
    loud = flowed[i] + energy[i] * (sourceSec - middles[i]);
  } else {
    const t = sourceSec - middles[i];
    loud = flowed[i] + energy[i] * t + ((energy[i + 1] - energy[i]) * t * t) / (2 * (middles[i + 1] - middles[i]));
  }
  return sourceSec + react * loud * ENERGY_FLOW_RATE;
}

/** Overlapping swells of the nearby beats, 0..1. */
export function beatSwell(sourceSec: number, timeline: FlowTimeline): number {
  const { beats, weights } = timeline;
  let sum = 0;
  for (let i = lastAtOrBefore(beats, sourceSec + GATHER_SEC); i >= 0; i--) {
    const since = sourceSec - beats[i];
    if (since >= CREST_SEC + RELEASE_MAX_SEC) break;
    const gap = i + 1 < beats.length ? beats[i + 1] - beats[i] : RELEASE_MAX_SEC;
    const releaseSec = Math.max(RELEASE_MIN_SEC, Math.min(RELEASE_MAX_SEC, gap * RELEASE_SHARE));
    sum += weights[i] * (since < CREST_SEC
      ? gather((since + GATHER_SEC) / (GATHER_SEC + CREST_SEC))
      : 1 - release(Math.min(1, (since - CREST_SEC) / releaseSec)));
  }
  return 1 - Math.exp(-1.2 * sum);
}

const BASS_BINS: readonly [number, number] = [0, 3];
const HIGH_BINS: readonly [number, number] = [56, 170];
const BODY_BINS: readonly [number, number] = [0, 48];
/** Half-width of the bell every level is averaged under. It reaches ahead as far as back, so nothing lags. */
const BELL_SEC = 0.24;
const ENERGY_LOOKBACK_SEC = 2.4;
const ENERGY_STEP_SEC = 0.2;

/** Whether audio that `computeFluidLevels` reads around `audioFrame` has yet to be loaded. */
export function levelsPending(audio: AudioAnalysisContextValue | null): boolean {
  if (!audio?.audioData) return false;
  const { audioData, audioFrame, dataOffsetInSeconds, fps } = audio;
  const from = Math.max(0, audioFrame / fps - ENERGY_LOOKBACK_SEC - ENERGY_STEP_SEC);
  if (dataOffsetInSeconds > from) return true;
  // Audio arrives in fixed windows; only a window that starts within reach and has not arrived is worth waiting for.
  const nextWindow = (Math.floor(audioFrame / fps / ANALYSIS_WINDOW_SEC) + 1) * ANALYSIS_WINDOW_SEC;
  const loadedTo = dataOffsetInSeconds + audioData.channelWaveforms[0].length / audioData.sampleRate;
  return audioFrame / fps + BELL_SEC >= nextWindow
    && nextWindow < audioData.durationInSeconds - 0.1
    && loadedTo < nextWindow + 0.1;
}

export function computeFluidLevels(
  audio: AudioAnalysisContextValue | null,
  timeline: FlowTimeline | null,
  sourceSec: number,
  fps: number,
): FluidLevels {
  const swell = timeline ? beatSwell(sourceSec, timeline) : 0;
  if (!audio?.audioData) {
    const bar = timeline ? lastAtOrBefore(timeline.middles, sourceSec) : -1;
    return { beat: swell, bass: swell * 0.6, high: 0, energy: timeline?.energy[bar] ?? 0 };
  }

  const { audioFrame, getSpectrum } = audio;
  const band = (frame: number, [from, to]: readonly [number, number]) => {
    const spectrum = getSpectrum({ frame, numberOfSamples: 256, optimizeFor: 'speed', smoothing: false });
    const end = Math.min(to, spectrum.length);
    if (end <= from) return 0;
    let sum = 0;
    for (let i = from; i < end; i++) sum += spectrum[i];
    return sum / (end - from);
  };
  const underBell = (read: (frame: number) => number) => {
    const reach = Math.max(1, Math.round(BELL_SEC * fps));
    let sum = 0;
    let total = 0;
    for (let offset = -reach; offset <= reach; offset++) {
      if (audioFrame + offset < 0) continue;
      const weight = Math.cos((Math.PI / 2) * (offset / (reach + 1))) ** 2;
      sum += weight * read(audioFrame + offset);
      total += weight;
    }
    return sum / total;
  };

  // Sampled on a fixed grid of source frames and windowed by age, so the value stays smooth as the grid slides.
  const step = Math.max(1, Math.round(ENERGY_STEP_SEC * fps));
  const span = ENERGY_LOOKBACK_SEC * fps;
  let energy = 0;
  let energyWeight = 0;
  for (let frame = audioFrame - (audioFrame % step); frame >= 0 && audioFrame - frame < span; frame -= step) {
    const weight = Math.sin((Math.PI * (audioFrame - frame)) / span) ** 2;
    energy += weight * band(frame, BODY_BINS);
    energyWeight += weight;
  }
  energy = energyWeight > 1e-6 ? energy / energyWeight : 0;

  const bass = clamp01(Math.pow(underBell((frame) => band(frame, BASS_BINS)) * 2, 0.8));
  return {
    // The beat map also ticks through passages without drums; there the bass decides how much of the swell shows.
    beat: timeline
      ? swell * (0.35 + 0.65 * bass)
      : clamp01(1.6 * underBell((frame) => computeKickPulse(frame, fps, (f) => band(f, BASS_BINS), 170))),
    bass,
    high: clamp01(Math.pow(underBell((frame) => band(frame, HIGH_BINS)) * 14, 0.8)),
    energy: clamp01(Math.pow(energy * 5, 0.8)),
  };
}
