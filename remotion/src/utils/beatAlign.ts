import type { BeatMap, PlaylistConfig, SongItem } from '../types';
import { parseTime } from './clipTime';

/**
 * Reveal progress ratio `r` in [0, 1]: the normalized transition progress
 * at which incoming clip B first becomes clearly visible.
 */
export const REVEAL: Record<string, number> = {
  wipe: 0.05,
  slide: 0.05,
  curtain_split: 0.1,
  blur_slide: 0.35,
  cross_dissolve: 0.4,
  zoom_blur: 0.4,
  cross_zoom: 0.5,
  whip_pan: 0.5,
  flash_white: 0.5,
  flip: 0.5,
  dip_to_black: 0.55,
  light_leak: 0.45,
  light_leak_neon: 0.45,
  light_leak_warm: 0.45,
  light_leak_cool: 0.45,
  color_flood: 0.55,
  cover_match: 0.6,
  title_mask: 0.3,
  none: 0,
  lyric_glow: 0,
};

const DEFAULT_VIDEO_TRANSITION_SECS = 0.6;
const DEFAULT_AUDIO_TRANSITION_SECS = 0.8;
const DEFAULT_INNER_CLIP_SECS = 0.35;
const MIN_CLIP_DURATION_SECS = 1.0;
const PHRASE_MATCH_TOLERANCE_SECS = 0.05;

export function getRevealRatio(style: string): number {
  return REVEAL[style] ?? 0.4;
}

export function isValidBpm(bpm: number | null | undefined): bpm is number {
  return typeof bpm === 'number' && Number.isFinite(bpm) && bpm > 0;
}

export function isBeatModeTransition(
  playlist: PlaylistConfig,
  outgoingSong: SongItem | null | undefined,
): boolean {
  const videoBeats = playlist.transition?.video_beats;
  return (
    typeof videoBeats === 'number' &&
    Number.isFinite(videoBeats) &&
    videoBeats > 0 &&
    isValidBpm(outgoingSong?.bpm)
  );
}

/**
 * Compute video transition duration in frames.
 * When `playlist.transition.video_beats` is set and `outgoingSong.bpm` is valid,
 * converts `video_beats * 60 / bpm` to frames; otherwise falls back to `video_duration`.
 */
export function transitionFrames(
  playlist: PlaylistConfig,
  outgoingSong: SongItem | null | undefined,
  fps: number,
): number {
  const safeFps = Math.max(1, fps);
  const videoBeats = playlist.transition?.video_beats;
  const bpm = outgoingSong?.bpm;
  if (
    typeof videoBeats === 'number' &&
    Number.isFinite(videoBeats) &&
    videoBeats > 0 &&
    isValidBpm(bpm)
  ) {
    return Math.max(1, Math.round(((videoBeats * 60) / bpm) * safeFps));
  }
  const defaultSecs = Math.max(0, playlist.transition?.video_duration ?? DEFAULT_VIDEO_TRANSITION_SECS);
  return Math.round(defaultSecs * safeFps);
}

/**
 * Compute audio crossfade duration in frames.
 * When `playlist.transition.audio_beats` is set and `outgoingSong.bpm` is valid,
 * converts `audio_beats * 60 / bpm` to frames; otherwise falls back to `audio_duration`.
 */
export function audioTransitionFrames(
  playlist: PlaylistConfig,
  outgoingSong: SongItem | null | undefined,
  fps: number,
): number {
  const safeFps = Math.max(1, fps);
  const audioBeats = playlist.transition?.audio_beats;
  const bpm = outgoingSong?.bpm;
  if (
    typeof audioBeats === 'number' &&
    Number.isFinite(audioBeats) &&
    audioBeats > 0 &&
    isValidBpm(bpm)
  ) {
    return Math.max(1, Math.round(((audioBeats * 60) / bpm) * safeFps));
  }
  const audioSecs = Math.max(0, playlist.transition?.audio_duration ?? DEFAULT_AUDIO_TRANSITION_SECS);
  return Math.round(audioSecs * safeFps);
}

/**
 * Compute transition duration in frames between consecutive clips of the same song.
 * In beat mode, quantizes to at most 1 beat of the song; otherwise uses 0.35s.
 */
export function innerClipTransitionFrames(
  playlist: PlaylistConfig,
  outgoingSong: SongItem | null | undefined,
  fps: number,
): number {
  const safeFps = Math.max(1, fps);
  const videoBeats = playlist.transition?.video_beats;
  const bpm = outgoingSong?.bpm;
  if (
    typeof videoBeats === 'number' &&
    Number.isFinite(videoBeats) &&
    videoBeats > 0 &&
    isValidBpm(bpm)
  ) {
    const innerBeats = Math.min(videoBeats, 1);
    return Math.max(1, Math.round(((innerBeats * 60) / bpm) * safeFps));
  }
  return Math.round(DEFAULT_INNER_CLIP_SECS * safeFps);
}

function roundMs(sec: number): number {
  return Math.round(Math.max(0, sec) * 1000) / 1000;
}

function collectDownbeatCandidates(beatMap: BeatMap): Array<{ time: number; isPhrase: boolean }> {
  const phrases = Array.isArray(beatMap.phrases) ? beatMap.phrases : [];
  const base =
    Array.isArray(beatMap.downbeats) && beatMap.downbeats.length > 0
      ? beatMap.downbeats
      : Array.isArray(beatMap.beats)
        ? beatMap.beats
        : [];

  const isPhraseTime = (t: number) =>
    phrases.some((p) => Number.isFinite(p) && Math.abs(p - t) <= PHRASE_MATCH_TOLERANCE_SECS);

  const candidates: Array<{ time: number; isPhrase: boolean }> = [];
  for (const t of base) {
    if (!Number.isFinite(t)) continue;
    candidates.push({ time: t, isPhrase: isPhraseTime(t) });
  }
  for (const p of phrases) {
    if (!Number.isFinite(p)) continue;
    const exists = candidates.some((c) => Math.abs(c.time - p) <= PHRASE_MATCH_TOLERANCE_SECS);
    if (!exists) {
      candidates.push({ time: p, isPhrase: true });
    }
  }
  return candidates;
}

function findBestCandidate(
  targetSec: number,
  beatMap: BeatMap | null | undefined,
  windowSec: number,
  toResult: (candidateTime: number) => number,
  minResult: number,
  maxResult: number,
): number | null {
  if (!beatMap) return null;
  const candidates = collectDownbeatCandidates(beatMap);
  if (candidates.length === 0) return null;

  let bestResult: number | null = null;
  let bestScore = Infinity;
  let bestDist = Infinity;

  for (const cand of candidates) {
    const dist = Math.abs(cand.time - targetSec);
    if (dist > windowSec + 1e-9) continue;
    const res = toResult(cand.time);
    if (res < minResult - 1e-9 || res > maxResult + 1e-9) continue;
    const effectiveDist = cand.isPhrase ? dist / 2 : dist;
    if (
      effectiveDist < bestScore - 1e-9 ||
      (Math.abs(effectiveDist - bestScore) <= 1e-9 && dist < bestDist)
    ) {
      bestScore = effectiveDist;
      bestDist = dist;
      bestResult = res;
    }
  }

  return bestResult;
}

export interface ClipTimeBounds {
  start: string | number;
  end: string | number;
}

/**
 * Align a junction between outgoing clip A and incoming clip B so that the transition's
 * reveal frame lands on a downbeat (preferring phrase boundaries with ×2 weight) of both tracks:
 * - B.start = d_B - r * D / fps
 * - A.end   = d_A + (1 - r) * D / fps
 */
export function alignJunction(
  clipA: ClipTimeBounds,
  clipB: ClipTimeBounds,
  beatMapA: BeatMap | null | undefined,
  beatMapB: BeatMap | null | undefined,
  style: string,
  transitionFramesD: number,
  fps: number,
): { aEnd: number; bStart: number } {
  const safeFps = Math.max(1, fps);
  const r = getRevealRatio(style);
  const dSec = Math.max(0, transitionFramesD) / safeFps;

  const aStartCur = Math.max(0, parseTime(clipA.start));
  const aEndCur = Math.max(aStartCur + MIN_CLIP_DURATION_SECS, parseTime(clipA.end));
  const bStartCur = Math.max(0, parseTime(clipB.start));
  const bEndCur = Math.max(bStartCur + MIN_CLIP_DURATION_SECS, parseTime(clipB.end));

  let aEnd = aEndCur;
  if (beatMapA) {
    const bpmA = isValidBpm(beatMapA.bpm) ? beatMapA.bpm : 120;
    const barsA = beatMapA.beats_per_bar > 0 ? beatMapA.beats_per_bar : 4;
    const windowA = 2 * barsA * (60 / bpmA);
    const targetRevealA = aEndCur - (1 - r) * dSec;
    const maxAEnd = beatMapA.duration > 0 ? beatMapA.duration : Infinity;
    const snappedAEnd = findBestCandidate(
      targetRevealA,
      beatMapA,
      windowA,
      (dA) => dA + (1 - r) * dSec,
      aStartCur + MIN_CLIP_DURATION_SECS,
      maxAEnd,
    );
    if (snappedAEnd !== null) {
      aEnd = snappedAEnd;
    }
  }

  let bStart = bStartCur;
  if (beatMapB) {
    const bpmB = isValidBpm(beatMapB.bpm) ? beatMapB.bpm : 120;
    const barsB = beatMapB.beats_per_bar > 0 ? beatMapB.beats_per_bar : 4;
    const windowB = 2 * barsB * (60 / bpmB);
    const targetRevealB = bStartCur + r * dSec;
    const snappedBStart = findBestCandidate(
      targetRevealB,
      beatMapB,
      windowB,
      (dB) => dB - r * dSec,
      0,
      Math.max(0, bEndCur - MIN_CLIP_DURATION_SECS),
    );
    if (snappedBStart !== null) {
      bStart = snappedBStart;
    }
  }

  return {
    aEnd: roundMs(aEnd),
    bStart: roundMs(bStart),
  };
}

/**
 * Snap a scrubber drag timestamp (in seconds) to the nearest downbeat or phrase boundary
 * within `toleranceSec` (phrase boundaries weighted ×2).
 */
export function snapTimeToBeat(
  sec: number,
  beatMap: BeatMap | null | undefined,
  toleranceSec?: number,
): number {
  if (!beatMap || !Number.isFinite(sec)) return sec;
  const bpm = isValidBpm(beatMap.bpm) ? beatMap.bpm : 120;
  const tol =
    typeof toleranceSec === 'number' && Number.isFinite(toleranceSec) && toleranceSec >= 0
      ? toleranceSec
      : Math.min(0.35, (60 / bpm) * 0.45);
  const maxSec = beatMap.duration > 0 ? beatMap.duration : Infinity;
  const snapped = findBestCandidate(sec, beatMap, tol, (t) => t, 0, maxSec);
  return snapped !== null ? roundMs(snapped) : sec;
}
