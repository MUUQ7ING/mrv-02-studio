import type { PlaylistConfig, SongItem } from '../types';
import { audioTransitionFrames, isValidBpm } from './beatAlign';
import { parseTime } from './time';

export type AudioTransitionMode =
  | 'equal_power'
  | 'echo_out'
  | 'filter_sweep'
  | 'bass_swap'
  | 'beat_cut';

export type AudioTransitionStyle = 'inherit' | 'auto' | AudioTransitionMode;

export const AUDIO_TRANSITION_VERSION = 3;
export const AUDIO_TRANSITIONS_UPDATED = 'audio-transitions-updated';
export const PREVIEW_PREROLL_SECONDS = 1.25;

export interface AudioTransitionManifestEntry {
  path: string;
  mode: AudioTransitionMode;
  kind: 'tail' | 'bridge';
  duration_sec: number;
  window_sec: number;
  reveal_ratio: number;
  duration_frames: number;
  fps: number;
  before_cut_frames: number;
  out_cut_frame: number;
}

export interface AudioTransitionManifest {
  version: number;
  entries: Record<string, AudioTransitionManifestEntry>;
}

const VALID_STYLES = new Set<string>([
  'auto',
  'equal_power',
  'echo_out',
  'filter_sweep',
  'bass_swap',
  'beat_cut',
]);

export function parseCamelot(code?: string | null): [number, 'A' | 'B'] | null {
  if (!code) return null;
  const text = code.trim().toUpperCase();
  if (text.length < 2) return null;
  const letter = text[text.length - 1];
  if (letter !== 'A' && letter !== 'B') return null;
  const num = Number.parseInt(text.slice(0, -1), 10);
  if (!Number.isFinite(num) || num < 1 || num > 12) return null;
  return [num, letter];
}

export function areKeysCompatible(keyA?: string | null, keyB?: string | null): boolean {
  const a = parseCamelot(keyA);
  const b = parseCamelot(keyB);
  if (!a || !b) return false;
  if (a[0] === b[0]) return true;
  if (a[1] === b[1]) {
    const diff = ((a[0] - b[0]) % 12 + 12) % 12;
    return diff === 1 || diff === 11;
  }
  return false;
}

export function bpmDistanceRatio(bpmA?: number | null, bpmB?: number | null): number | null {
  if (!isValidBpm(bpmA) || !isValidBpm(bpmB)) return null;
  let best = 1;
  for (const mult of [0.5, 1, 2]) {
    const scaled = bpmB * mult;
    const ratio = Math.abs(bpmA - scaled) / Math.max(bpmA, scaled);
    if (ratio < best) best = ratio;
  }
  return best;
}

export function resolveAudioTransitionMode(
  requestedStyle?: string | null,
  globalStyle?: string | null,
  opts?: {
    outBpm?: number | null;
    inBpm?: number | null;
    outKey?: string | null;
    inKey?: string | null;
    legacyBassSwap?: boolean;
  },
): AudioTransitionMode {
  const req = (requestedStyle || 'inherit').trim();
  const glob = (globalStyle || 'equal_power').trim();
  let effective = req && req !== 'inherit' ? req : glob;
  if (!VALID_STYLES.has(effective)) effective = 'equal_power';
  if (effective === 'equal_power' && opts?.legacyBassSwap) return 'bass_swap';
  if (effective !== 'auto') return effective as AudioTransitionMode;

  const dist = bpmDistanceRatio(opts?.outBpm, opts?.inBpm);
  const harmonic = areKeysCompatible(opts?.outKey, opts?.inKey);
  if (dist !== null && dist <= 0.06 && harmonic) return 'bass_swap';
  if (dist !== null && dist <= 0.14) return 'filter_sweep';
  return 'echo_out';
}

export function stemIdForSong(song: SongItem): string {
  if (song.song_id && song.song_id.trim()) return song.song_id.trim();
  if (song.beat_path && song.beat_path.trim()) {
    const base = song.beat_path.split('/').pop() ?? '';
    const stem = base.replace(/\.json$/i, '');
    if (stem) return stem;
  }
  return '';
}

export function junctionCacheKey(
  outSongId: string,
  inSongId: string,
  outEndSec: number,
  inStartSec: number,
  mode: AudioTransitionMode,
  windowSec: number,
): string {
  return `${outSongId}__${inSongId}__${Math.round(outEndSec * 1000)}__${Math.round(inStartSec * 1000)}__${mode}__${Math.round(windowSec * 1000)}`;
}

export function getAudioTransitionWindowSec(playlist: PlaylistConfig, outSong: SongItem, fps: number): number {
  const frames = audioTransitionFrames(playlist, outSong, fps);
  return frames / Math.max(1, fps);
}

export function getSongJunctionEndSec(song: SongItem): number {
  const clips = song.clips && song.clips.length > 0 ? song.clips : [{ start: song.start, end: song.end }];
  return parseTime(clips[clips.length - 1].end);
}

export function getSongJunctionStartSec(song: SongItem): number {
  const clips = song.clips && song.clips.length > 0 ? song.clips : [{ start: song.start, end: song.end }];
  return parseTime(clips[0].start);
}

export interface SegmentAudioTransitionCue {
  /** Local dry-audio boundaries. These may differ from the visual clip boundaries. */
  inDryStartFrame?: number;
  outDryEndFrame?: number;
  /** Fades immediately inside the dry boundaries. */
  inFadeFrames?: number;
  outFadeFrames?: number;
}

export const audioFadeIn = (progress: number): number =>
  Math.sin(Math.max(0, Math.min(1, progress)) * Math.PI / 2);

export function computeTransitionAwareVolume(
  frame: number,
  durationInFrames: number,
  audioInFrames: number,
  audioOutFrames: number,
  cue: SegmentAudioTransitionCue,
): number {
  const inStart = cue.inDryStartFrame ?? 0;
  const outEnd = cue.outDryEndFrame ?? durationInFrames;
  if (frame < inStart || frame >= outEnd) return 0;
  const fadeIn = cue.inFadeFrames ?? audioInFrames;
  const fadeOut = cue.outFadeFrames ?? audioOutFrames;
  const incoming = fadeIn > 0 ? audioFadeIn((frame - inStart) / fadeIn) : 1;
  const remaining = outEnd - frame - (cue.outDryEndFrame === undefined ? 1 : 0);
  const outgoing = fadeOut > 0 ? audioFadeIn(remaining / fadeOut) : 1;
  return incoming * outgoing;
}
