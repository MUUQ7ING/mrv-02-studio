import React, { useEffect, useMemo, useState } from 'react';
import {
  AbsoluteFill,
  Audio,
  Img,
  OffthreadVideo,
  continueRender,
  delayRender,
  interpolate,
  useCurrentFrame,
  useRemotionEnvironment,
  useVideoConfig,
} from 'remotion';
import type { BeatMap, HudStyleParams, IntroConfig, LyricsFile, SongClip, SongItem } from '../types';
import {
  computeReasonTimeline,
  pad2,
  parseTime,
  resolveAssetUrl,
  resolveDisplayIndex,
  type IndexOrder,
} from '../utils/time';
import { createAudioEnvelope } from '../utils/audioEnvelope';
import { computeTransitionAwareVolume, type SegmentAudioTransitionCue } from '../utils/audioTransitions';
import { AudioAnalysisProvider } from '../utils/audioAnalysisContext';
import { BeatMapProvider } from '../utils/beatMapContext';
import { resolveEffectsState, usesFluidBackdrop } from '../effects/registry';
import { BackgroundBlur, IntroCard, PagedCopy } from './IntroCard';
import { MediaLayers, WakeOverlay, WarningOverlay, computeWakeEnvelope, isActiveSpan, spanFade, type WakeStyle } from './SegmentOverlays';
import { getIntroFrames, type TimedOverlay, type TimedOutro, type TimedWarning } from '../utils/segments';
import { LyricGlowTransition, lyricGlowEnvelope } from './LyricGlowTransition';
import { VisualEffects } from './VisualEffects';
import { HudBar } from './HudBar';
import { mergeHudParams, resolveFontFamily, resolveHudStyle, type HudStyleConfig } from '../utils/hudStyle';

interface SongSegmentProps {
  song: SongItem;
  index: number;
  totalSongs?: number;
  indexOrder?: IndexOrder;
  clipOverride?: SongClip;
  mediaOffsetFrames?: number;
  intro?: IntroConfig;
  overlays?: TimedOverlay[];
  outro?: TimedOutro;
  warning?: TimedWarning;
  wakeStyle?: WakeStyle;
  lyricGlowFrames?: number;
  playlistHud?: HudStyleParams | null;
  audioInFrames?: number;
  audioOutFrames?: number;
  audioTransitionCue?: SegmentAudioTransitionCue;
  bassSwap?: boolean;
  bassSwapInFrame?: number | null;
  bassSwapOutFrame?: number | null;
  mediaBaseUrl?: string;
  meterMix?: boolean;
  hudOverrides?: Partial<HudStyleConfig>;
}

export function computeBassSwapLowVolume(
  frame: number,
  durationInFrames: number,
  audioInFrames: number,
  audioOutFrames: number,
  bassSwapInFrame: number | null | undefined,
  bassSwapOutFrame: number | null | undefined,
): number {
  let gain = 1;
  if (typeof bassSwapInFrame === 'number' && Number.isFinite(bassSwapInFrame)) {
    if (frame < bassSwapInFrame) {
      gain *= 0;
    }
  } else if (audioInFrames > 0 && frame < audioInFrames) {
    const t = Math.max(0, Math.min(1, frame / audioInFrames));
    gain *= Math.sin((t * Math.PI) / 2);
  }

  if (typeof bassSwapOutFrame === 'number' && Number.isFinite(bassSwapOutFrame)) {
    if (frame >= bassSwapOutFrame - 1) {
      gain *= 0;
    }
  } else {
    const remaining = durationInFrames - 1 - frame;
    if (audioOutFrames > 0 && remaining < audioOutFrames) {
      const t = Math.max(0, Math.min(1, remaining / audioOutFrames));
      gain *= Math.sin((t * Math.PI) / 2);
    }
  }

  return gain;
}

export const SongSegment: React.FC<SongSegmentProps> = ({
  song,
  index,
  totalSongs = 0,
  indexOrder = 'asc',
  clipOverride,
  mediaOffsetFrames = 0,
  intro,
  overlays = [],
  outro,
  warning,
  wakeStyle,
  lyricGlowFrames = 0,
  playlistHud,
  audioInFrames = 24,
  audioOutFrames = 48,
  audioTransitionCue,
  bassSwap = false,
  bassSwapInFrame = null,
  bassSwapOutFrame = null,
  mediaBaseUrl,
  meterMix,
  hudOverrides,
}) => {
  const hud = useMemo(
    () => resolveHudStyle(song, playlistHud, hudOverrides),
    [song, playlistHud, hudOverrides],
  );
  // The opening and closing copy belong to the whole video, not to the song they happen to play over.
  const playlistFont = useMemo(() => resolveFontFamily(mergeHudParams(playlistHud)), [playlistHud]);
  const frame = useCurrentFrame();
  const { isPlayer } = useRemotionEnvironment();
  const { fps, height, durationInFrames } = useVideoConfig();
  const reasonLineHeight = hud.reasonFontSize * 1.4;
  const reasonBoxHeight = hud.reasonHeightPct > 0
    ? Math.max(reasonLineHeight, (height * hud.reasonHeightPct) / 100)
    : undefined;

  const [lyrics, setLyrics] = useState<LyricsFile | null>(null);
  const lyricsUrl = useMemo(
    () =>
      song.lyrics_enabled !== false && song.lyrics_path
        ? resolveAssetUrl(song.lyrics_path, mediaBaseUrl)
        : '',
    [song.lyrics_enabled, song.lyrics_path, mediaBaseUrl],
  );

  useEffect(() => {
    if (!lyricsUrl) {
      setLyrics(null);
      return;
    }
    const handle = isPlayer ? null : delayRender(`Loading lyrics for ${song.title}`);
    let cancelled = false;
    fetch(lyricsUrl)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: LyricsFile | null) => {
        if (!cancelled) {
          setLyrics(data);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLyrics(null);
        }
      })
      .finally(() => {
        if (handle !== null) continueRender(handle);
      });
    return () => {
      cancelled = true;
    };
  }, [isPlayer, lyricsUrl, song.title]);

  const [beatMap, setBeatMap] = useState<BeatMap | null>(null);
  const beatUrl = useMemo(
    () => (song.beat_path ? resolveAssetUrl(song.beat_path, mediaBaseUrl) : ''),
    [song.beat_path, mediaBaseUrl],
  );

  useEffect(() => {
    if (!beatUrl) {
      setBeatMap(null);
      return;
    }
    const handle = isPlayer ? null : delayRender(`Loading beat map for ${song.title}`);
    let cancelled = false;
    fetch(beatUrl)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: BeatMap | null) => {
        if (!cancelled) {
          setBeatMap(data && Array.isArray(data.beats) ? data : null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setBeatMap(null);
        }
      })
      .finally(() => {
        if (handle !== null) continueRender(handle);
      });
    return () => {
      cancelled = true;
    };
  }, [beatUrl, isPlayer, song.title]);

  const [stemUrls, setStemUrls] = useState<{ low: string; high: string } | null>(null);
  const stemId = useMemo(() => {
    const explicit = (song.song_id || '').trim();
    if (explicit) return explicit;
    if (song.beat_path) {
      const base = song.beat_path.replace(/^.*\//, '').replace(/\.json$/i, '');
      if (base) return base;
    }
    return '';
  }, [song.song_id, song.beat_path]);
  const stemMetaUrl = useMemo(
    () => (bassSwap && stemId ? resolveAssetUrl(`processed/stems/${stemId}.json`, mediaBaseUrl) : ''),
    [bassSwap, stemId, mediaBaseUrl],
  );

  useEffect(() => {
    if (!stemMetaUrl) {
      setStemUrls(null);
      return;
    }
    const handle = isPlayer ? null : delayRender(`Loading bass-swap stems for ${song.title}`);
    let cancelled = false;
    fetch(stemMetaUrl)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { low?: string; high?: string } | null) => {
        if (!cancelled) {
          if (data?.low && data?.high) {
            setStemUrls({
              low: resolveAssetUrl(data.low, mediaBaseUrl),
              high: resolveAssetUrl(data.high, mediaBaseUrl),
            });
          } else {
            setStemUrls(null);
          }
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStemUrls(null);
        }
      })
      .finally(() => {
        if (handle !== null) continueRender(handle);
      });
    return () => {
      cancelled = true;
    };
  }, [isPlayer, stemMetaUrl, mediaBaseUrl, song.title]);

  const activeStart = clipOverride ? clipOverride.start : song.start;
  const activeReason =
    clipOverride && clipOverride.reason && clipOverride.reason.trim()
      ? clipOverride.reason
      : song.reason;
  const activeReasonMode =
    clipOverride && clipOverride.reason && clipOverride.reason.trim()
      ? clipOverride.reason_mode ?? song.reason_mode
      : song.reason_mode;
  const activeReasonTimings =
    clipOverride && clipOverride.reason && clipOverride.reason.trim()
      ? clipOverride.reason_timings ?? song.reason_timings
      : song.reason_timings;
  const baseStartSec = parseTime(activeStart);
  const safeMediaOffset = Math.max(0, Math.round(mediaOffsetFrames));
  const startSec = baseStartSec + safeMediaOffset / fps;
  const startFrom = Math.max(0, Math.round(baseStartSec * fps) + safeMediaOffset);

  const visualEffect = clipOverride?.visual_effect ?? song.visual_effect;
  const visualModifiers = clipOverride?.visual_modifiers ?? song.visual_modifiers;
  const videoPath = song.normalized_path || song.file_path;
  const videoUrl = resolveAssetUrl(videoPath, mediaBaseUrl);
  const audioUrl = resolveAssetUrl(song.audio_path, mediaBaseUrl);
  const mediaAudioUrl = videoUrl || audioUrl;
  const coverUrl = resolveAssetUrl(song.cover_path, mediaBaseUrl) || song.cover_url || '';

  const introFrames = getIntroFrames(intro, durationInFrames, fps);
  const uiStartFrame = Math.max(0, introFrames - Math.round(0.25 * fps));
  const lyricGlowOpacity = lyricGlowEnvelope(frame, lyricGlowFrames, fps);
  const outroFadeFrames = Math.round(0.6 * fps);
  const outroOpacity = outro ? spanFade(outro, frame, outroFadeFrames) : 0;
  const outroHudHide = outro
    ? interpolate(frame, [outro.from, outro.from + Math.max(1, outroFadeFrames)], [0, 1], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      })
    : 0;
  const blurFadeFrames = Math.round(0.25 * fps);
  const blurEnvelope = (effect: TimedOverlay) => {
    const touchesStart = effect.from <= 2;
    const touchesEnd = effect.to >= durationInFrames - 2;
    if (frame < (touchesStart ? 0 : effect.from) || frame >= (touchesEnd ? durationInFrames : effect.to)) {
      return 0;
    }
    const fade = Math.min(blurFadeFrames, Math.floor((effect.to - effect.from - 1) / 3));
    const enter = touchesStart || !fade ? 1 : Math.min(1, (frame - effect.from) / fade);
    const exit = touchesEnd || !fade ? 1 : Math.min(1, (effect.to - 1 - frame) / fade);
    return Math.max(0, Math.min(1, enter, exit));
  };
  const blurOverlayFade = overlays.reduce(
    (fade, effect) => (effect.layer.kind === 'blur' ? Math.max(fade, blurEnvelope(effect)) : fade),
    0,
  );
  const blurTextFade = overlays.reduce(
    (fade, effect) =>
      effect.layer.kind === 'blur' && effect.layer.text?.trim()
        ? Math.max(fade, blurEnvelope(effect))
        : fade,
    0,
  );
  const wake = computeWakeEnvelope(wakeStyle, frame, fps);
  const blurStrength = overlays.reduce(
    (strength, effect) =>
      effect.layer.kind === 'blur'
        ? Math.max(strength, (effect.layer.blur ?? 32) * blurEnvelope(effect))
        : strength,
    Math.max(32 * outroOpacity, wake.blur),
  );
  const uiElapsed = Math.max(0, frame - uiStartFrame);
  const uiDuration = Math.max(1, durationInFrames - uiStartFrame - 1);

  const fadeFrames = Math.round(0.35 * fps);
  const rawOpacity = interpolate(frame, [uiStartFrame, uiStartFrame + fadeFrames], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const uiOpacity = hud.textMotion === 'none' ? 1 : rawOpacity;
  const barTranslateY =
    hud.textMotion === 'slide_up'
      ? interpolate(frame, [uiStartFrame, uiStartFrame + fadeFrames], [18, 0], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 0;
  const uiBlurPx =
    hud.textMotion === 'blur_in'
      ? interpolate(frame, [uiStartFrame, uiStartFrame + fadeFrames], [10, 0], {
          extrapolateLeft: 'clamp',
          extrapolateRight: 'clamp',
        })
      : 0;
  const uiBlurFilter = uiBlurPx > 0.05 ? `blur(${uiBlurPx.toFixed(2)}px)` : undefined;

  const displayNum = resolveDisplayIndex(index, totalSongs, indexOrder, song.display_index);
  const indexText = `#${pad2(displayNum)}`;
  const progressPct = Math.min(100, Math.max(0, (uiElapsed / uiDuration) * 100));

  const reasonSlices = useMemo(
    () =>
      computeReasonTimeline(
        activeReason,
        activeReasonMode,
        activeReasonTimings,
        uiDuration,
        fps,
      ),
    [activeReason, activeReasonMode, activeReasonTimings, uiDuration, fps],
  );

  let currentReasonText = '';
  let reasonOpacity = uiOpacity;
  let reasonTranslateY = 0;
  let reasonBlurPx = uiBlurPx;
  if (reasonSlices.length === 1) {
    currentReasonText = reasonSlices[0].text;
  } else if (reasonSlices.length > 1) {
    let activeSlice = reasonSlices[reasonSlices.length - 1];
    for (let i = 0; i < reasonSlices.length; i++) {
      if (uiElapsed < reasonSlices[i].startFrame + reasonSlices[i].lengthFrames) {
        activeSlice = reasonSlices[i];
        break;
      }
    }
    if (uiElapsed >= activeSlice.startFrame) {
      currentReasonText = activeSlice.text;
      const localF = uiElapsed - activeSlice.startFrame;
      const inF = Math.min(Math.round(0.4 * fps), Math.floor(activeSlice.lengthFrames / 3));
      const outF = Math.min(Math.round(0.35 * fps), Math.floor(activeSlice.lengthFrames / 3));
      const isLastSlice = activeSlice === reasonSlices[reasonSlices.length - 1];
      const localAlpha =
        hud.textMotion === 'none'
          ? 1
          : isLastSlice
            ? interpolate(localF, [0, inF], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
            : interpolate(
                localF,
                [0, inF, activeSlice.lengthFrames - outF, activeSlice.lengthFrames],
                [0, 1, 1, 0],
                { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' },
              );
      reasonOpacity = uiOpacity * localAlpha;
      reasonTranslateY =
        hud.textMotion === 'slide_up'
          ? interpolate(localF, [0, inF], [10, 0], {
              extrapolateLeft: 'clamp',
              extrapolateRight: 'clamp',
            })
          : 0;
      reasonBlurPx =
        hud.textMotion === 'blur_in'
          ? interpolate(localF, [0, inF], [10, 0], {
              extrapolateLeft: 'clamp',
              extrapolateRight: 'clamp',
            })
          : 0;
    } else {
      reasonOpacity = 0;
    }
  }
  const reasonBlurFilter = reasonBlurPx > 0.05 ? `blur(${reasonBlurPx.toFixed(2)}px)` : undefined;

  const currentMediaSec = startSec + frame / fps - (song.lyrics_offset ?? 0);
  const lyricIndex = useMemo(() => {
    if (!lyrics?.lines?.length) return -1;
    let current = -1;
    for (let i = 0; i < lyrics.lines.length; i++) {
      if (lyrics.lines[i].time <= currentMediaSec) {
        current = i;
      } else {
        break;
      }
    }
    return current;
  }, [lyrics, currentMediaSec]);
  const activeLyric = lyrics?.lines?.[lyricIndex] ?? null;

  const computeVolume = useMemo(
    () =>
      audioTransitionCue
        ? (f: number) =>
            computeTransitionAwareVolume(
              f,
              durationInFrames,
              audioInFrames,
              audioOutFrames,
              audioTransitionCue,
            )
        : createAudioEnvelope(durationInFrames, audioInFrames, audioOutFrames),
    [audioTransitionCue, durationInFrames, audioInFrames, audioOutFrames],
  );
  const computeLowVolume = useMemo(
    () => (f: number) =>
      computeBassSwapLowVolume(
        f,
        durationInFrames,
        audioInFrames,
        audioOutFrames,
        bassSwapInFrame,
        bassSwapOutFrame,
      ),
    [durationInFrames, audioInFrames, audioOutFrames, bassSwapInFrame, bassSwapOutFrame],
  );
  const useBassSwapStems = Boolean(bassSwap && stemUrls && mediaAudioUrl);

  const visualParams = clipOverride?.visual_params ?? song.visual_params;
  const hasVideo = Boolean(videoUrl) && song.media_source !== 'netease_cover';
  const isCoverMode = song.media_source === 'netease_cover' || Boolean(!videoUrl && audioUrl);
  const shouldAnalyzeAudio = useMemo(() => {
    if (!mediaAudioUrl) return false;
    if (hud.showBottomBar && hud.showSpectrum) return true;
    const state = resolveEffectsState(visualEffect, visualModifiers ?? [], isCoverMode);
    if (
      usesFluidBackdrop(state.resolvedEffect, visualParams?.bg_source ?? 0, hasVideo) ||
      state.hasBeatPulse ||
      state.hasGlitch ||
      state.showAudioOverlays ||
      state.activeModifiers.has('spectrum_terrain')
    ) {
      return true;
    }
    return (
      state.resolvedEffect === 'spectrum_terrain' ||
      state.resolvedEffect === 'vinyl_spin' ||
      state.resolvedEffect === 'cyber_hud' ||
      state.resolvedEffect === 'waveform_aura' ||
      state.resolvedEffect === 'flow_lyrics'
    );
  }, [mediaAudioUrl, hud.showBottomBar, hud.showSpectrum, visualEffect, visualModifiers, visualParams, hasVideo, isCoverMode]);

  return (
    <BeatMapProvider beatMap={beatMap}>
    <AudioAnalysisProvider
      audioSrc={mediaAudioUrl}
      startSec={startSec}
      enabled={shouldAnalyzeAudio}
    >
    <AbsoluteFill style={{ backgroundColor: '#000000', isolation: 'isolate', overflow: 'hidden', fontFamily: hud.fontFamily }}>
      <BackgroundBlur strength={frame >= introFrames ? blurStrength : 0} dim={Math.max(outroOpacity * 0.48, blurTextFade * 0.42, wake.dim)}>
        <AbsoluteFill style={wake.scale !== 1 ? { transform: `scale(${wake.scale.toFixed(4)})` } : undefined}>
          <VisualEffects
            effect={visualEffect}
            modifiers={visualModifiers}
            visualParams={visualParams}
            audioSrc={mediaAudioUrl}
            startSec={startSec}
            coverUrl={coverUrl}
            lyrics={lyrics}
            currentMediaSec={currentMediaSec}
            isCoverMode={isCoverMode}
            hasVideo={hasVideo}
          >
            {videoUrl ? (
              <OffthreadVideo
                src={videoUrl}
                startFrom={startFrom}
                muted={useBassSwapStems}
                volume={useBassSwapStems ? 0 : computeVolume}
                useWebAudioApi={meterMix}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : coverUrl ? (
              <Img
                src={coverUrl}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : null}
          </VisualEffects>
        </AbsoluteFill>
      </BackgroundBlur>

      {useBassSwapStems && stemUrls ? (
        <>
          <Audio
            src={stemUrls.high}
            startFrom={startFrom}
            volume={computeVolume}
            useWebAudioApi={meterMix}
          />
          <Audio
            src={stemUrls.low}
            startFrom={startFrom}
            volume={computeLowVolume}
            useWebAudioApi={meterMix}
          />
        </>
      ) : !videoUrl && audioUrl ? (
        <Audio
          src={audioUrl}
          startFrom={startFrom}
          volume={computeVolume}
          useWebAudioApi={meterMix}
        />
      ) : null}

      <MediaLayers overlays={overlays} frame={frame} mediaBaseUrl={mediaBaseUrl} />
      {introFrames > 0 && intro ? (
        <AbsoluteFill style={{ fontFamily: playlistFont, pointerEvents: 'none' }}>
          <IntroCard
            intro={intro}
            introFrames={introFrames}
            mediaBaseUrl={mediaBaseUrl}
          />
        </AbsoluteFill>
      ) : null}

      <AbsoluteFill style={{ opacity: 1 - Math.max(outroHudHide, lyricGlowOpacity, blurOverlayFade), pointerEvents: 'none' }}>
        {hud.showIndex ? (
          <div
            data-hud-part="index"
            style={{
              position: 'absolute',
              left: 34,
              top: 30,
              fontFamily: hud.fontFamily,
              fontSize: hud.indexFontSize,
              fontWeight: 600,
              lineHeight: 1.05,
              color: hud.indexColor,
              letterSpacing: '0.02em',
              textShadow: hud.indexShadow,
              opacity: uiOpacity,
              filter: uiBlurFilter,
            }}
          >
            {indexText}
          </div>
        ) : null}

        {hud.showReason && currentReasonText ? (
          <div
            data-hud-part="reason"
            style={{
              position: 'absolute',
              top: 38,
              ...(hud.reasonWidthPct > 0 || hud.reasonAlign === 'left'
                ? { right: '1.875%', width: `${hud.reasonWidthPct || 62.5}%`, overflowWrap: 'anywhere' }
                : { right: 36, maxWidth: 1200 }),
              height: reasonBoxHeight,
              overflow: reasonBoxHeight === undefined ? undefined : 'hidden',
              fontFamily: hud.fontFamily,
              fontSize: hud.reasonFontSize,
              fontWeight: 600,
              lineHeight: 1.4,
              color: hud.reasonColor,
              textAlign: hud.reasonAlign,
              whiteSpace: 'pre-wrap',
              letterSpacing: '0.02em',
              textShadow: hud.reasonShadow,
              opacity: reasonOpacity,
              transform: `translateY(${reasonTranslateY}px)`,
              filter: reasonBlurFilter,
            }}
          >
            {reasonBoxHeight === undefined ? currentReasonText : (
              <div style={{
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: Math.floor(reasonBoxHeight / reasonLineHeight),
                overflow: 'hidden',
              }}>
                {currentReasonText}
              </div>
            )}
          </div>
        ) : null}

        <HudBar
          hud={hud}
          song={song}
          coverUrl={coverUrl}
          mediaAudioUrl={mediaAudioUrl}
          startSec={startSec}
          visualEffect={visualEffect}
          activeLyric={activeLyric}
          progressPct={progressPct}
          uiOpacity={uiOpacity}
          barTranslateY={barTranslateY}
          uiBlurFilter={uiBlurFilter}
          uiElapsed={uiElapsed}
          uiDuration={uiDuration}
          fps={fps}
        />
      </AbsoluteFill>
      {lyricGlowOpacity > 0 && (
        <LyricGlowTransition
          frame={frame}
          frames={lyricGlowFrames}
          opacity={lyricGlowOpacity}
          sourceSec={currentMediaSec}
          lineIndex={lyricIndex}
          lines={lyrics?.lines}
        />
      )}
      {warning && <WarningOverlay effect={warning} frame={frame} fps={fps} />}
      <WakeOverlay style={wakeStyle} frame={frame} fps={fps} />
      {overlays.map((effect, idx) =>
        effect.layer.kind === 'blur' && effect.layer.text?.trim() && isActiveSpan(effect, frame) ? (
          <PagedCopy
            key={`blur-copy-${idx}`}
            text={effect.layer.text}
            frame={frame - effect.from}
            frames={effect.to - effect.from}
            mode={effect.layer.text_mode === 'manual' ? 'manual' : 'auto'}
            timings={effect.layer.text_timings ?? undefined}
          />
        ) : null,
      )}
      {outro && isActiveSpan(outro, frame) && (
        <AbsoluteFill style={{ fontFamily: playlistFont, pointerEvents: 'none' }}>
          <PagedCopy text={outro.outro.text} frame={frame - outro.from} frames={outro.to - outro.from} />
        </AbsoluteFill>
      )}
    </AbsoluteFill>
    </AudioAnalysisProvider>
    </BeatMapProvider>
  );
};
