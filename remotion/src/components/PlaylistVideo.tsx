import React, { useMemo } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import {
  TransitionSeries,
  type TransitionPresentation,
  linearTiming,
  springTiming,
} from '@remotion/transitions';
import { fade } from '@remotion/transitions/fade';
import { flip } from '@remotion/transitions/flip';
import type { PlaylistVideoProps, SongItem } from '../types';
import {
  cssBlurSlide,
  cssColorFlood,
  cssCoverMatch,
  cssCrossZoom,
  cssCurtainSplit,
  cssDipToBlack,
  cssFlashWhite,
  cssTitleMask,
  cssWhipPan,
  cssZoomBlur,
} from '../utils/customTransitions';
import { expandPlaylistSegments } from '../utils/segments';
import { PREVIEW_PREROLL_SECONDS } from '../utils/audioTransitions';
import { glide, impulse } from '../utils/motion';
import { mergeHudParams, resolveFontFamily } from '../utils/hudStyle';
import { resolveAssetUrl } from '../utils/time';
import { LightLeakOverlay } from './LightLeakOverlay';
import { PagedCopy } from './IntroCard';
import { SongSegment } from './SongSegment';
import { TransitionSfxLayer } from './TransitionSfxLayer';
import {
  AudioTransitionLayer,
  resolvePlaylistAudioJunctions,
  useAudioTransitionManifest,
} from './AudioTransitionLayer';

const BlackInterlude: React.FC<{ text?: string; fadeFrames: number; holdFrames: number }> = ({
  text,
  fadeFrames,
  holdFrames,
}) => {
  const frame = useCurrentFrame();
  const hasText = Boolean(text && text.trim());
  const localFrame = frame - fadeFrames;
  return (
    <AbsoluteFill data-testid="black-interlude" style={{ backgroundColor: '#000000' }}>
      {hasText && localFrame >= 0 && localFrame < holdFrames ? (
        <PagedCopy text={text!} frame={localFrame} frames={holdFrames} />
      ) : null}
    </AbsoluteFill>
  );
};

function resolveSongCoverUrl(song: SongItem | undefined, mediaBaseUrl?: string): string {
  if (!song) return '';
  return resolveAssetUrl(song.cover_path, mediaBaseUrl) || song.cover_url || '';
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function resolvePresentation(
  style: string,
  outgoingSong?: SongItem,
  incomingSong?: SongItem,
  mediaBaseUrl?: string,
): TransitionPresentation<any> {
  switch (style) {
    case 'whip_pan':
      return cssWhipPan();
    case 'curtain_split':
      return cssCurtainSplit();
    case 'blur_slide':
      return cssBlurSlide();
    case 'zoom_blur':
      return cssZoomBlur();
    case 'cross_zoom':
      return cssCrossZoom();
    case 'color_flood':
      return cssColorFlood({
        accentColor: incomingSong?.palette?.accent,
      });
    case 'cover_match':
      return cssCoverMatch({
        outgoingCoverUrl: resolveSongCoverUrl(outgoingSong, mediaBaseUrl),
        incomingCoverUrl: resolveSongCoverUrl(incomingSong, mediaBaseUrl),
        accentColor: incomingSong?.palette?.accent,
      });
    case 'title_mask':
      return cssTitleMask({
        title: incomingSong?.title,
        accentColor: incomingSong?.palette?.accent,
      });
    case 'dip_to_black':
      return cssDipToBlack();
    case 'flash_white':
      return cssFlashWhite();
    case 'flip':
      return flip({ direction: 'from-right' });
    case 'cross_dissolve':
    default:
      return fade();
  }
}

function resolveTiming(style: string, durationInFrames: number, isBeatMode = false) {
  if (isBeatMode) {
    return linearTiming({ durationInFrames });
  }
  // Custom transitions (whip_pan, curtain_split, blur_slide) already apply their own
  // internal easing curves; wrapping them in springTiming double-eases and shifts the
  // visual reveal ~10 frames earlier than REVEAL[style]. Only keep springTiming for
  // Remotion's built-in flip presentation when not in beat mode.
  if (style === 'flip') {
    return springTiming({
      config: { damping: 200 },
      durationInFrames,
    });
  }
  return linearTiming({ durationInFrames });
}

const BreathInWrapper: React.FC<{
  active: boolean;
  localRevealFrame: number | null;
  bpm: number | null;
  children: React.ReactNode;
}> = ({ active, localRevealFrame, bpm, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  if (!active || localRevealFrame === null || !bpm || bpm <= 0) {
    return <>{children}</>;
  }

  const halfBeatFrames = Math.max(1, Math.round((30 / bpm) * fps));
  const breathStart = localRevealFrame - halfBeatFrames;
  let style: React.CSSProperties | undefined;

  if (frame >= breathStart) {
    const p = Math.min(1, Math.max(0, (frame - breathStart) / halfBeatFrames));
    const eased = glide(p);
    const brightness = 1 - 0.15 * eased;
    const scale = 1 - 0.015 * eased;
    style = {
      transform: `scale(${scale.toFixed(5)})`,
      filter: `brightness(${brightness.toFixed(4)})`,
      transformOrigin: 'center center',
    };
  }

  return <AbsoluteFill style={style}>{children}</AbsoluteFill>;
};

export const PlaylistVideo: React.FC<PlaylistVideoProps> = ({
  playlist,
  mediaBaseUrl,
  meterMix,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const intro = playlist.intro;
  const hasIntro = Boolean(intro?.enabled && intro?.text?.trim());
  const segments = useMemo(
    () => expandPlaylistSegments(playlist, fps),
    [playlist, fps],
  );
  const needsAudioManifest = segments.some((seg, index) => {
    const next = segments[index + 1];
    return next && seg.songIndex !== next.songIndex && seg.blackAfterFrames === 0;
  });
  const audioManifest = useAudioTransitionManifest(mediaBaseUrl, needsAudioManifest);
  const { junctions: audioJunctions, cuesBySegment: audioCuesBySegment } = useMemo(
    () => resolvePlaylistAudioJunctions(segments, playlist, fps, audioManifest, mediaBaseUrl),
    [segments, playlist, fps, audioManifest, mediaBaseUrl],
  );
  const beatRevealFrames = useMemo(
    () =>
      segments
        .filter((seg) => seg.isBeatMode && seg.revealFrame !== null)
        .map((seg) => seg.revealFrame as number),
    [segments],
  );

  let impact = 0;
  for (let i = 0; i < beatRevealFrames.length; i++) {
    const tSec = (frame - beatRevealFrames[i]) / fps;
    if (tSec >= 0 && tSec <= 1.2) {
      impact += impulse(tSec, 0.14, 1, fps);
    }
  }
  const stageScale = 1 + Math.min(1.5, impact) * 0.025;
  const stageStyle: React.CSSProperties | undefined =
    stageScale > 1.0001
      ? {
          transform: `scale(${stageScale.toFixed(5)})`,
          transformOrigin: 'center center',
        }
      : undefined;

  return (
    <AbsoluteFill
      style={{
        backgroundColor: '#000000',
        overflow: 'hidden',
        fontFamily: resolveFontFamily(mergeHudParams(playlist.hud_style)),
      }}
    >
      <AbsoluteFill style={stageStyle}>
        <TransitionSeries>
          {segments.map((seg, flatIdx) => (
            <React.Fragment
              key={`${seg.song.netease_id || seg.song.title}-${seg.songIndex}-${seg.clipIndex}`}
            >
              <TransitionSeries.Sequence
                durationInFrames={seg.visualDurationFrames}
                premountFor={flatIdx > 0 ? Math.round(fps * PREVIEW_PREROLL_SECONDS) : 0}
              >
                <BreathInWrapper
                  active={seg.isBeatMode && seg.revealFrame !== null}
                  localRevealFrame={
                    seg.revealFrame !== null ? seg.revealFrame - seg.visualStartFrame : null
                  }
                  bpm={seg.outgoingBpm}
                >
                  <SongSegment
                    song={seg.song}
                    index={seg.songIndex}
                    totalSongs={playlist.songs.length}
                    indexOrder={playlist.index_order}
                    clipOverride={seg.clip}
                    mediaOffsetFrames={seg.visualStartFrame - seg.startFrame}
                    intro={flatIdx === 0 && hasIntro ? intro : undefined}
                    overlays={seg.overlays}
                    outro={seg.outro}
                    warning={seg.warning}
                    wakeStyle={seg.wakeStyle}
                    lyricGlowFrames={seg.lyricGlowFrames}
                    playlistHud={playlist.hud_style}
                    audioInFrames={seg.audioInFrames}
                    audioOutFrames={seg.audioOutFrames}
                    audioTransitionCue={audioCuesBySegment.get(flatIdx)}
                    bassSwap={Boolean(playlist.transition?.bass_swap) && !audioCuesBySegment.has(flatIdx)}
                    bassSwapOutFrame={
                      seg.revealFrame !== null &&
                      flatIdx < segments.length - 1 &&
                      segments[flatIdx + 1].songIndex !== seg.songIndex
                        ? seg.revealFrame - seg.visualStartFrame
                        : null
                    }
                    bassSwapInFrame={
                      flatIdx > 0 &&
                      segments[flatIdx - 1].revealFrame !== null &&
                      segments[flatIdx - 1].songIndex !== seg.songIndex
                        ? segments[flatIdx - 1].revealFrame! - seg.visualStartFrame
                        : null
                    }
                    mediaBaseUrl={mediaBaseUrl}
                    meterMix={meterMix}
                  />
                </BreathInWrapper>
              </TransitionSeries.Sequence>
              {seg.blackAfterFrames > 0 ? (
                <>
                  {seg.blackAfterFadeFrames > 0 ? (
                    <TransitionSeries.Transition
                      presentation={fade()}
                      timing={linearTiming({ durationInFrames: seg.blackAfterFadeFrames })}
                    />
                  ) : null}
                  <TransitionSeries.Sequence durationInFrames={seg.blackAfterFrames + seg.blackAfterFadeFrames * 2}>
                    <BlackInterlude
                      text={seg.blackAfterText}
                      fadeFrames={seg.blackAfterFadeFrames}
                      holdFrames={seg.blackAfterFrames}
                    />
                  </TransitionSeries.Sequence>
                  {seg.blackAfterFadeFrames > 0 ? (
                    <TransitionSeries.Transition
                      presentation={fade()}
                      timing={linearTiming({ durationInFrames: seg.blackAfterFadeFrames })}
                    />
                  ) : null}
                </>
              ) : seg.transitionAfterFrames > 0 ? (
                <TransitionSeries.Transition
                  presentation={resolvePresentation(
                    seg.transitionAfterStyle,
                    seg.song,
                    segments[flatIdx + 1]?.song,
                    mediaBaseUrl,
                  )}
                  timing={resolveTiming(
                    seg.transitionAfterStyle,
                    seg.transitionAfterFrames,
                    seg.isBeatMode,
                  )}
                />
              ) : seg.overlayAfterFrames > 0 ? (
                <TransitionSeries.Overlay durationInFrames={seg.overlayAfterFrames}>
                  <LightLeakOverlay
                    seed={2 + (flatIdx % 4)}
                    targetColors={[
                      segments[flatIdx + 1]?.song?.palette?.accent,
                      segments[flatIdx + 1]?.song?.palette?.primary,
                      segments[flatIdx + 1]?.song?.palette?.bg,
                    ]}
                    hueShift={seg.overlayAfterStyle === 'light_leak_neon' ? 240 : 0}
                  />
                </TransitionSeries.Overlay>
              ) : null}
            </React.Fragment>
          ))}
        </TransitionSeries>
      </AbsoluteFill>
      <TransitionSfxLayer
        segments={segments}
        playlist={playlist}
        fps={fps}
        mediaBaseUrl={mediaBaseUrl}
      />
      <AudioTransitionLayer
        junctions={audioJunctions}
        meterMix={meterMix}
      />
    </AbsoluteFill>
  );
};
