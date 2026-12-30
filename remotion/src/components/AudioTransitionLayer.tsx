import React, { useEffect, useMemo, useState } from 'react';
import {
  Audio,
  Sequence,
  continueRender,
  delayRender,
  useCurrentFrame,
  useRemotionEnvironment,
  useVideoConfig,
} from 'remotion';
import type { PlaylistConfig } from '../types';
import type { ExpandedSegment } from '../utils/segments';
import {
  AUDIO_TRANSITION_VERSION,
  AUDIO_TRANSITIONS_UPDATED,
  audioFadeIn,
  getAudioTransitionWindowSec,
  getSongJunctionEndSec,
  getSongJunctionStartSec,
  junctionCacheKey,
  resolveAudioTransitionMode,
  stemIdForSong,
  type AudioTransitionManifest,
  type AudioTransitionManifestEntry,
  type AudioTransitionMode,
  type SegmentAudioTransitionCue,
} from '../utils/audioTransitions';
import { parseTime, resolveAssetUrl } from '../utils/time';

export interface TransitionAudio {
  key: string;
  from: number;
  durationInFrames: number;
  src: string;
  sourceStart?: number;
  envelope?: 'flat' | 'fade_in' | 'fade_out';
  fadeFrames?: number;
}

export function computeTransitionAudioVolume(
  junction: Pick<TransitionAudio, 'durationInFrames' | 'sourceStart' | 'envelope' | 'fadeFrames'>,
  localFrame: number,
): number {
  if (junction.envelope === 'fade_in') {
    const fade = junction.fadeFrames ?? junction.durationInFrames;
    if (fade <= 0) return 1;
    return audioFadeIn(localFrame / fade);
  }
  if (junction.envelope === 'fade_out') {
    const fade = junction.fadeFrames ?? junction.durationInFrames;
    if (fade <= 0) return 1;
    const remaining = junction.durationInFrames - 1 - localFrame;
    return audioFadeIn(remaining / fade);
  }
  if (junction.sourceStart !== undefined) {
    return audioFadeIn(localFrame / Math.max(1, junction.durationInFrames));
  }
  return 1;
}

export function useAudioTransitionManifest(mediaBaseUrl?: string, enabled = true): AudioTransitionManifest | null {
  const [manifest, setManifest] = useState<AudioTransitionManifest | null>(null);
  const [revision, setRevision] = useState(0);
  const manifestUrl = useMemo(
    () => (enabled ? resolveAssetUrl('processed/audio_transitions/manifest.json', mediaBaseUrl) : ''),
    [enabled, mediaBaseUrl],
  );

  useEffect(() => {
    if (!manifestUrl) return;
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener(AUDIO_TRANSITIONS_UPDATED, refresh);
    return () => window.removeEventListener(AUDIO_TRANSITIONS_UPDATED, refresh);
  }, [manifestUrl]);

  useEffect(() => {
    if (!manifestUrl) {
      setManifest(null);
      return;
    }
    let cancelled = false;
    const handle = delayRender(`load-audio-transitions-manifest`);
    fetch(manifestUrl, { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: AudioTransitionManifest | null) => {
        if (!cancelled) {
          setManifest(data?.version === AUDIO_TRANSITION_VERSION && data.entries ? data : null);
        }
      })
      .catch(() => {
        if (!cancelled) setManifest(null);
      })
      .finally(() => {
        continueRender(handle);
      });
    return () => {
      cancelled = true;
    };
  }, [manifestUrl, revision]);

  return manifest;
}

export function resolvePlaylistAudioJunctions(
  segments: ExpandedSegment[],
  playlist: PlaylistConfig,
  fps: number,
  manifest: AudioTransitionManifest | null,
  mediaBaseUrl?: string,
): {
  junctions: TransitionAudio[];
  cuesBySegment: Map<number, SegmentAudioTransitionCue>;
} {
  const safeFps = Math.max(1, fps);
  const globalAudioStyle = playlist.transition?.audio_style ?? 'equal_power';
  const legacyBassSwap = Boolean(playlist.transition?.bass_swap);
  const junctions: TransitionAudio[] = [];
  const cuesBySegment = new Map<number, SegmentAudioTransitionCue>();

  const ensureCue = (segIdx: number): SegmentAudioTransitionCue => {
    let cue = cuesBySegment.get(segIdx);
    if (!cue) {
      cue = {};
      cuesBySegment.set(segIdx, cue);
    }
    return cue;
  };

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const next = segments[i + 1];
    if (!next || seg.blackAfterFrames > 0) continue;

    const sameSong = seg.songIndex === next.songIndex;
    const requested = next.song.audio_transition;
    const requestedRaw = requested && requested !== 'inherit' ? requested : globalAudioStyle;
    const mode = sameSong ? 'equal_power' : resolveAudioTransitionMode(requested, globalAudioStyle, {
      outBpm: seg.song.bpm ?? null,
      inBpm: next.song.bpm ?? null,
      legacyBassSwap,
    });

    // Explicit A/B dual-track audio overlap (cross-song or same-song multi-clip): both tracks play simultaneously
    // across [overlapStart, overlapEnd], independent of the visual cut centered at the midpoint.
    if (seg.overlapAfterFrames > 0) {
      const overlapStart = next.startFrame;
      const overlapEnd = seg.startFrame + seg.durationFrames;
      const overlapFrames = Math.max(0, overlapEnd - overlapStart);
      const outCue = ensureCue(i);
      const inCue = ensureCue(i + 1);
      outCue.outDryEndFrame = Math.max(0, overlapStart - seg.visualStartFrame);
      outCue.outFadeFrames = 0;
      inCue.inDryStartFrame = Math.max(0, overlapEnd - next.visualStartFrame);
      inCue.inFadeFrames = 0;

      if (overlapFrames > 0) {
        const outFadeSec = typeof seg.clip.audio_fade_out === 'number'
          ? seg.clip.audio_fade_out
          : (!sameSong && typeof seg.song.audio_fade_out === 'number' ? seg.song.audio_fade_out : null);
        const inFadeSec = typeof next.clip.audio_fade_in === 'number'
          ? next.clip.audio_fade_in
          : (!sameSong && typeof next.song.audio_fade_in === 'number' ? next.song.audio_fade_in : null);
        const outFade = outFadeSec !== null
          ? Math.min(overlapFrames, Math.max(0, Math.round(outFadeSec * safeFps)))
          : overlapFrames;
        const inFade = inFadeSec !== null
          ? Math.min(overlapFrames, Math.max(0, Math.round(inFadeSec * safeFps)))
          : overlapFrames;
        const outSource = seg.song.normalized_path || seg.song.file_path || seg.song.audio_path;
        const inSource = next.song.normalized_path || next.song.file_path || next.song.audio_path;
        const outSourceStart = Math.max(0, Math.round(parseTime(seg.clip.start) * safeFps)) + (overlapStart - seg.startFrame);
        const inSourceStart = Math.max(0, Math.round(parseTime(next.clip.start) * safeFps));

        if (outSource) {
          junctions.push({
            key: `overlap-out-${i}`,
            from: overlapStart,
            durationInFrames: overlapFrames,
            src: resolveAssetUrl(outSource, mediaBaseUrl),
            sourceStart: outSourceStart,
            envelope: 'fade_out',
            fadeFrames: outFade,
          });
        }
        if (inSource) {
          junctions.push({
            key: `overlap-in-${i}`,
            from: overlapStart,
            durationInFrames: overlapFrames,
            src: resolveAssetUrl(inSource, mediaBaseUrl),
            sourceStart: inSourceStart,
            envelope: 'fade_in',
            fadeFrames: inFade,
          });
        }
      }
      continue;
    }

    // The incoming clip start is the shared edit point. The visual reveal and
    // the amount of video overlap do not determine the length of the music mix.
    const cut = next.startFrame;
    const outCutLocal = cut - seg.visualStartFrame;
    const outSourceCut = Math.max(0, Math.round(parseTime(seg.clip.start) * safeFps)) + (cut - seg.startFrame);
    const inSourceStart = Math.max(0, Math.round(parseTime(next.clip.start) * safeFps));
    const windowSec = getAudioTransitionWindowSec(playlist, seg.song, safeFps);
    const windowFrames = Math.round(windowSec * safeFps);
    const customFade = !sameSong && mode === 'equal_power' && (
      typeof seg.song.audio_fade_out === 'number' || typeof next.song.audio_fade_in === 'number'
    );
    const outCue = ensureCue(i);
    const inCue = ensureCue(i + 1);
    outCue.outDryEndFrame = Math.max(0, outCutLocal);
    outCue.outFadeFrames = 0;
    inCue.inDryStartFrame = 0;
    inCue.inFadeFrames = 0;

    if (customFade) {
      if (typeof seg.song.audio_fade_out === 'number') outCue.outFadeFrames = seg.audioOutFrames;
      if (typeof next.song.audio_fade_in === 'number') inCue.inFadeFrames = next.audioInFrames;
      continue;
    }

    const entries = manifest?.version === AUDIO_TRANSITION_VERSION ? manifest.entries : undefined;
    const availableModes: AudioTransitionMode[] = requestedRaw === 'auto'
      ? [mode, 'bass_swap', 'filter_sweep', 'echo_out']
      : [mode];
    let asset: AudioTransitionManifestEntry | undefined;
    let key = '';
    if (!sameSong && entries) {
      for (const candidate of new Set(availableModes)) {
        key = junctionCacheKey(
          stemIdForSong(seg.song), stemIdForSong(next.song),
          getSongJunctionEndSec(seg.song), getSongJunctionStartSec(next.song), candidate, windowSec,
        );
        const entry = entries[key];
        if (entry && entry.fps === safeFps && entry.out_cut_frame === outSourceCut &&
            entry.duration_frames > 0 && entry.before_cut_frames <= outCutLocal &&
            (entry.kind === 'tail' || entry.duration_frames - entry.before_cut_frames <= next.durationFrames)) {
          asset = entry;
          break;
        }
      }
    }

    if (asset) {
      const from = cut - asset.before_cut_frames;
      outCue.outDryEndFrame = from - seg.visualStartFrame;
      if (asset.kind === 'bridge') {
        inCue.inDryStartFrame = asset.duration_frames - asset.before_cut_frames;
      }
      junctions.push({
        key, from, durationInFrames: asset.duration_frames,
        src: resolveAssetUrl(asset.path, mediaBaseUrl),
      });
      continue;
    }

    // An uncached mix can play live from the incoming file's pre-roll.
    const duration = Math.min(windowFrames, inSourceStart, outCutLocal);
    const source = next.song.normalized_path || next.song.file_path || next.song.audio_path;
    if (duration > 0 && source && mode !== 'beat_cut') {
      const from = cut - duration;
      outCue.outFadeFrames = duration;
      junctions.push({
        key: `preroll-${i}`, from, durationInFrames: duration,
        src: resolveAssetUrl(source, mediaBaseUrl),
        sourceStart: inSourceStart - duration,
      });
    }
  }

  return { junctions, cuesBySegment };
}

const CachedAudio: React.FC<{ src: string; meterMix?: boolean }> = ({ src, meterMix }) => {
  // Keep the playback URL fixed even if a slow preload completes mid-mix.
  const [playbackSrc] = useState(src);
  return (
    <Audio
      src={playbackSrc}
      preload="auto"
      pauseWhenBuffering={!playbackSrc.startsWith('blob:')}
      useWebAudioApi={meterMix}
    />
  );
};

const CachedAudioPreview: React.FC<{
  junction: TransitionAudio;
  active: boolean;
  meterMix?: boolean;
}> = ({ junction, active, meterMix }) => {
  const [preloadedSrc, setPreloadedSrc] = useState<string>();

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    // A premounted Remotion Audio is still in the player's shared audio pool.
    // Preload the bytes without letting the player start or seek that element.
    fetch(junction.src, { signal: controller.signal })
      .then((response) => response.ok ? response.blob() : null)
      .then((blob) => {
        if (!blob || controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setPreloadedSrc(objectUrl);
      })
      .catch(() => {
        // Audio can still load the original URL when playback starts.
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [junction.src]);

  if (!active) return null;
  return (
    <Sequence from={junction.from} durationInFrames={junction.durationInFrames} layout="none">
      <CachedAudio src={preloadedSrc ?? junction.src} meterMix={meterMix} />
    </Sequence>
  );
};

export const AudioTransitionLayer: React.FC<{
  junctions: TransitionAudio[];
  meterMix?: boolean;
}> = ({ junctions, meterMix }) => {
  const { fps } = useVideoConfig();
  const frame = useCurrentFrame();
  const { isPlayer } = useRemotionEnvironment();
  if (junctions.length === 0) return null;

  return (
    <>
      {junctions.map((junction) => {
        if (isPlayer && junction.sourceStart === undefined) {
          if (frame < junction.from - Math.round(fps * 1.25)
            || frame >= junction.from + junction.durationInFrames) return null;
          return (
            <CachedAudioPreview
              key={`${junction.key}-${junction.from}-${junction.src}`}
              junction={junction}
              active={frame >= junction.from}
              meterMix={meterMix}
            />
          );
        }
        return (
          <Sequence
            key={junction.key}
            from={junction.from}
            durationInFrames={junction.durationInFrames}
            premountFor={Math.round(fps * 0.45)}
            style={{ pointerEvents: 'none' }}
          >
            <Audio
              src={junction.src}
              preload="auto"
              trimBefore={junction.sourceStart}
              volume={(localFrame) => computeTransitionAudioVolume(junction, localFrame)}
              useWebAudioApi={meterMix}
            />
          </Sequence>
        );
      })}
    </>
  );
};
