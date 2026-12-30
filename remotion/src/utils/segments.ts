import type { PlaylistConfig, SongClip, SongItem } from '../types';
import {
  audioTransitionFrames,
  getRevealRatio,
  innerClipTransitionFrames,
  isBeatModeTransition,
  isValidBpm,
  transitionFrames,
} from './beatAlign';
import { getSongDurationSecs } from './clipTime';
import { computeIntroTiming } from './time';
import type { ClipOverlay, IncomingWarning, IntroConfig, OutroConfig } from '../types/generated';

export const LYRIC_GLOW_DEFAULT = 3;
export const LYRIC_GLOW_MIN = 0.3;
export const LYRIC_GLOW_MAX = 30;

export function resolveIncomingStyle(song: SongItem, playlist: PlaylistConfig): string {
  return song.transition_style && song.transition_style !== 'inherit'
    ? song.transition_style
    : playlist.transition?.video_style || 'cross_dissolve';
}

export interface FrameSpan {
  from: number;
  to: number;
}

export type TimedOverlay = FrameSpan & { layer: ClipOverlay };
export type TimedWarning = FrameSpan & { warning: IncomingWarning };
export type TimedOutro = FrameSpan & { outro: OutroConfig };

export function getIntroFrames(intro: IntroConfig | undefined, frames: number, fps: number): number {
  if (!intro?.enabled || !intro.text.trim()) return 0;
  const { totalSecs } = computeIntroTiming(intro.text, intro.auto_duration, intro.duration);
  return Math.max(0, Math.min(frames - fps, Math.max(fps, Math.round(totalSecs * fps))));
}

export function getClipOverlaySpan(layer: ClipOverlay, frames: number, fps: number): FrameSpan | null {
  const from = Math.max(0, Math.round(layer.start * fps));
  const mediaEnd = layer.kind === 'video' && layer.media_duration
    ? from + Math.max(1, Math.floor(layer.media_duration * fps))
    : frames;
  const to = Math.min(frames, mediaEnd, Math.round(layer.end * fps));
  return from < to ? { from, to } : null;
}

export interface ExpandedSegment {
  song: SongItem;
  songIndex: number;
  clipIndex: number;
  clip: SongClip;
  startFrame: number;
  durationFrames: number;
  visualStartFrame: number;
  visualDurationFrames: number;
  overlapAfterFrames: number;
  stepOverlapFrames: number;
  transitionAfterStyle: string;
  transitionAfterFrames: number;
  overlayAfterStyle: string;
  overlayAfterFrames: number;
  blackAfterFrames: number;
  blackAfterFadeFrames: number;
  blackAfterText?: string;
  wakeStyle?: 'none' | 'eye_open' | 'flash_wake' | 'light_rise';
  audioInFrames: number;
  audioOutFrames: number;
  revealFrame: number | null;
  isBeatMode: boolean;
  outgoingBpm: number | null;
  outro?: TimedOutro;
  warning?: TimedWarning;
  overlays: TimedOverlay[];
  lyricGlowFrames?: number;
}

export function getPlaylistDurationFrames(playlist: PlaylistConfig, fps: number): number {
  const frames = expandPlaylistSegments(playlist, fps).reduce(
    (total, segment) => total + segment.durationFrames - segment.stepOverlapFrames + segment.blackAfterFrames,
    0,
  );
  return Math.max(fps, frames);
}

export function expandPlaylistSegments(
  playlist: PlaylistConfig,
  fps: number,
): ExpandedSegment[] {
  const songs = playlist.songs || [];

  const flat: Array<{
    song: SongItem;
    songIndex: number;
    clipIndex: number;
    clip: SongClip;
    durationFrames: number;
  }> = [];

  songs.forEach((song, songIndex) => {
    const clips: SongClip[] =
      song.clips && song.clips.length > 0
        ? song.clips
        : [
            {
              start: song.start,
              end: song.end,
              reason: song.reason,
              reason_mode: song.reason_mode,
              reason_timings: song.reason_timings,
            },
          ];

    clips.forEach((clip, clipIndex) => {
      const secs = getSongDurationSecs(clip.start, clip.end);
      flat.push({
        song,
        songIndex,
        clipIndex,
        clip,
        durationFrames: Math.max(fps, Math.round(secs * fps)),
      });
    });
  });

  const segments: ExpandedSegment[] = flat.map((item, idx) => {
    const prev = idx > 0 ? flat[idx - 1] : null;
    const next = idx < flat.length - 1 ? flat[idx + 1] : null;
    const outgoingBpm = isValidBpm(item.song.bpm) ? item.song.bpm : null;
    const isBeatMode = isBeatModeTransition(playlist, item.song);

    const overlays = (item.clip.overlays ?? []).flatMap(layer => {
      const span = getClipOverlaySpan(layer, item.durationFrames, fps);
      return span ? [{ ...span, layer }] : [];
    });
    const isSongStart = !prev || prev.songIndex !== item.songIndex;
    const isSongEnd = !next || next.songIndex !== item.songIndex;
    const wakeStyle = isSongStart && prev && item.song.incoming_black && item.song.incoming_black.duration > 0
      ? (item.song.incoming_black.wake_style ?? 'none')
      : undefined;
    const defaultAudioIn = !prev
      ? Math.round(0.35 * fps)
      : prev.songIndex === item.songIndex
        ? innerClipTransitionFrames(playlist, prev.song, fps)
        : audioTransitionFrames(playlist, prev.song, fps);
    const defaultAudioOut = !next
      ? Math.max(audioTransitionFrames(playlist, item.song, fps), Math.round(1.0 * fps))
      : next.songIndex === item.songIndex
        ? innerClipTransitionFrames(playlist, item.song, fps)
        : audioTransitionFrames(playlist, item.song, fps);
    const clipFadeIn = typeof item.clip.audio_fade_in === 'number'
      ? item.clip.audio_fade_in
      : (isSongStart && typeof item.song.audio_fade_in === 'number' ? item.song.audio_fade_in : null);
    const clipFadeOut = typeof item.clip.audio_fade_out === 'number'
      ? item.clip.audio_fade_out
      : (isSongEnd && typeof item.song.audio_fade_out === 'number' ? item.song.audio_fade_out : null);
    const audioInFrames = clipFadeIn !== null
      ? Math.min(item.durationFrames, Math.max(0, Math.round(clipFadeIn * fps)))
      : defaultAudioIn;
    const audioOutFrames = clipFadeOut !== null
      ? Math.min(item.durationFrames, Math.max(0, Math.round(clipFadeOut * fps)))
      : defaultAudioOut;

    if (!next) {
      return {
        ...item,
        startFrame: 0,
        visualStartFrame: 0,
        visualDurationFrames: item.durationFrames,
        overlapAfterFrames: 0,
        stepOverlapFrames: 0,
        overlays,
        transitionAfterStyle: 'none',
        transitionAfterFrames: 0,
        overlayAfterStyle: 'none',
        overlayAfterFrames: 0,
        blackAfterFrames: 0,
        blackAfterFadeFrames: 0,
        wakeStyle,
        audioInFrames,
        audioOutFrames,
        revealFrame: null,
        isBeatMode,
        outgoingBpm,
      };
    }

    if (next.songIndex === item.songIndex) {
      const innerFrames = innerClipTransitionFrames(playlist, item.song, fps);
      const rawClipOverlapSec = typeof next.clip.audio_overlap === 'number' && Number.isFinite(next.clip.audio_overlap)
        ? Math.max(0, next.clip.audio_overlap)
        : 0;
      const maxOverlapFrames = Math.floor(Math.min(item.durationFrames, next.durationFrames) * 0.85);
      const overlapAfterFrames = rawClipOverlapSec > 0
        ? Math.max(0, Math.min(Math.round(rawClipOverlapSec * fps), maxOverlapFrames))
        : 0;
      return {
        ...item,
        startFrame: 0,
        visualStartFrame: 0,
        visualDurationFrames: item.durationFrames,
        overlapAfterFrames,
        stepOverlapFrames: Math.max(overlapAfterFrames, innerFrames),
        overlays,
        transitionAfterStyle: 'cross_dissolve',
        transitionAfterFrames: innerFrames,
        overlayAfterStyle: 'none',
        overlayAfterFrames: 0,
        blackAfterFrames: 0,
        blackAfterFadeFrames: 0,
        wakeStyle,
        audioInFrames,
        audioOutFrames,
        revealFrame: null,
        isBeatMode,
        outgoingBpm,
      };
    }

    const incomingBlack = next.song.incoming_black;
    if (incomingBlack && incomingBlack.duration > 0) {
      const blackFrames = Math.max(1, Math.round(incomingBlack.duration * fps));
      const fadeFrames = Math.min(
        Math.floor(item.durationFrames / 2),
        Math.floor(next.durationFrames / 2),
        Math.max(0, Math.round((incomingBlack.fade ?? 0.5) * fps)),
      );
      return {
        ...item,
        startFrame: 0,
        visualStartFrame: 0,
        visualDurationFrames: item.durationFrames,
        overlapAfterFrames: 0,
        stepOverlapFrames: 0,
        overlays,
        transitionAfterStyle: 'none',
        transitionAfterFrames: 0,
        overlayAfterStyle: 'none',
        overlayAfterFrames: 0,
        blackAfterFrames: blackFrames,
        blackAfterFadeFrames: fadeFrames,
        blackAfterText: incomingBlack.text || '',
        wakeStyle,
        audioInFrames,
        audioOutFrames,
        revealFrame: null,
        isBeatMode: false,
        outgoingBpm,
      };
    }

    const rawOverlapSec = typeof next.song.audio_overlap === 'number' && Number.isFinite(next.song.audio_overlap)
      ? Math.max(0, next.song.audio_overlap)
      : 0;
    const maxOverlapFrames = Math.floor(Math.min(item.durationFrames, next.durationFrames) * 0.85);
    const overlapAfterFrames = rawOverlapSec > 0
      ? Math.max(0, Math.min(Math.round(rawOverlapSec * fps), maxOverlapFrames))
      : 0;

    const style = resolveIncomingStyle(next.song, playlist);
    const videoFrames = transitionFrames(playlist, item.song, fps);

    if (style === 'light_leak' || style === 'light_leak_neon') {
      return {
        ...item,
        startFrame: 0,
        visualStartFrame: 0,
        visualDurationFrames: item.durationFrames,
        overlapAfterFrames,
        stepOverlapFrames: overlapAfterFrames,
        overlays,
        transitionAfterStyle: 'none',
        transitionAfterFrames: 0,
        overlayAfterStyle: style,
        overlayAfterFrames: isBeatMode
          ? videoFrames
          : Math.max(videoFrames, Math.round(0.7 * fps)),
        blackAfterFrames: 0,
        blackAfterFadeFrames: 0,
        wakeStyle,
        audioInFrames,
        audioOutFrames,
        revealFrame: null,
        isBeatMode,
        outgoingBpm,
      };
    }

    const frames = style === 'none' || style === 'lyric_glow' ? 0 : videoFrames;
    return {
      ...item,
      startFrame: 0,
      visualStartFrame: 0,
      visualDurationFrames: item.durationFrames,
      overlapAfterFrames,
      stepOverlapFrames: Math.max(overlapAfterFrames, frames),
      overlays,
      transitionAfterStyle: style,
      transitionAfterFrames: frames,
      overlayAfterStyle: 'none',
      overlayAfterFrames: 0,
      blackAfterFrames: 0,
      blackAfterFadeFrames: 0,
      wakeStyle,
      audioInFrames,
      audioOutFrames,
      revealFrame: null,
      isBeatMode,
      outgoingBpm,
    };
  });

  let cursor = 0;
  let prevStepOverlap = 0;
  const visualStartBefore = new Array<number>(segments.length).fill(0);
  const visualEndAfter = new Array<number>(segments.length).fill(0);

  segments.forEach((segment, index) => {
    segment.startFrame = cursor;
    const next = segments[index + 1];
    if (next && segment.blackAfterFrames === 0 && segment.overlapAfterFrames > 0) {
      // Prevent incoming and outgoing overlaps on the same segment from colliding.
      const roomAfterPrev = Math.max(0, segment.durationFrames - prevStepOverlap);
      if (segment.overlapAfterFrames > roomAfterPrev) {
        segment.overlapAfterFrames = roomAfterPrev;
      }
      segment.stepOverlapFrames = Math.max(segment.overlapAfterFrames, segment.transitionAfterFrames);
    }

    const segVisualStart = index === 0 ? 0 : visualStartBefore[index];
    segment.visualStartFrame = segVisualStart;

    if (next && segment.blackAfterFrames === 0) {
      if (segment.overlapAfterFrames > 0) {
        const overlapStart = cursor + segment.durationFrames - segment.stepOverlapFrames;
        const midpoint = overlapStart + Math.floor(segment.stepOverlapFrames / 2);
        const transStart = midpoint - Math.floor(segment.transitionAfterFrames / 2);
        const transEnd = transStart + segment.transitionAfterFrames;
        if (segment.transitionAfterFrames > 0) {
          const r = getRevealRatio(segment.transitionAfterStyle);
          segment.revealFrame = transStart + Math.round(r * segment.transitionAfterFrames);
        } else {
          segment.revealFrame = midpoint;
        }
        visualEndAfter[index] = transEnd;
        visualStartBefore[index + 1] = transStart;
      } else {
        if (segment.transitionAfterFrames > 0) {
          const r = getRevealRatio(segment.transitionAfterStyle);
          segment.revealFrame =
            cursor +
            segment.durationFrames -
            segment.transitionAfterFrames +
            Math.round(r * segment.transitionAfterFrames);
        } else {
          segment.revealFrame = cursor + segment.durationFrames;
        }
        visualEndAfter[index] = cursor + segment.durationFrames;
        visualStartBefore[index + 1] = cursor + segment.durationFrames - segment.transitionAfterFrames;
      }
    } else {
      segment.revealFrame = null;
      visualEndAfter[index] = cursor + segment.durationFrames;
      if (next) {
        visualStartBefore[index + 1] = cursor + segment.durationFrames + segment.blackAfterFrames;
      }
    }

    segment.visualDurationFrames = Math.max(1, visualEndAfter[index] - segVisualStart);
    const mediaOffset = segVisualStart - segment.startFrame;
    if (mediaOffset > 0 && segment.overlays.length > 0) {
      segment.overlays = segment.overlays.flatMap(ov => {
        const from = Math.max(0, ov.from - mediaOffset);
        const to = Math.min(segment.visualDurationFrames, ov.to - mediaOffset);
        return from < to ? [{ ...ov, from, to }] : [];
      });
    }

    prevStepOverlap = next && segment.blackAfterFrames === 0 ? segment.stepOverlapFrames : 0;
    cursor += segment.durationFrames - segment.stepOverlapFrames + segment.blackAfterFrames;

    const introEnd = index === 0 ? getIntroFrames(playlist.intro, segment.visualDurationFrames, fps) : 0;
    const outgoingEffectFrames = Math.max(segment.transitionAfterFrames, Math.ceil(segment.overlayAfterFrames / 2));
    const outro = !next ? playlist.outro : null;
    if (outro?.enabled && outro.text.trim()) {
      const to = segment.visualDurationFrames - Math.round(outro.clear_tail * fps);
      const from = Math.max(introEnd, to - Math.max(1, Math.round(outro.duration * fps)));
      if (from < to) segment.outro = { from, to, outro };
    }
    const warning = next && next.songIndex !== segment.songIndex ? next.song.incoming_warning : null;
    if (warning?.text.trim()) {
      const to = segment.visualDurationFrames - outgoingEffectFrames;
      const from = Math.max(introEnd, to - Math.max(1, Math.round(warning.duration * fps)));
      if (from < to) segment.warning = { from, to, warning };
    }
    if (segment.clipIndex === 0 && introEnd === 0 && resolveIncomingStyle(segment.song, playlist) === 'lyric_glow') {
      const seconds = segment.song.lyric_glow_return ?? LYRIC_GLOW_DEFAULT;
      const availableFrames = Math.min(
        segment.visualDurationFrames - outgoingEffectFrames - 1,
        segment.outro?.from ?? Infinity,
        segment.warning?.from ?? Infinity,
      );
      if (availableFrames > 0) segment.lyricGlowFrames = Math.min(availableFrames, Math.max(1, Math.round(seconds * fps)));
    }
  });
  return segments;
}

export function getIntroTransitionFrames(
  playlist: PlaylistConfig,
  fps: number,
): { style: string; frames: number } {
  const songs = playlist.songs || [];
  if (songs.length === 0) return { style: 'none', frames: 0 };
  const firstStyle = resolveIncomingStyle(songs[0], playlist);
  return {
    style: firstStyle,
    frames: firstStyle === 'none' || firstStyle === 'lyric_glow' ? 0 : transitionFrames(playlist, songs[0], fps),
  };
}
