import React, { useMemo } from 'react';
import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from 'remotion';
import type { LyricsFile } from '../types';
import type { ResolvedVisualParams } from '../utils/visualParams';
import { buildWordsFromLine, clamp01, springStep } from '../components/FlowLyricsStage';
import { FluidBackdrop } from '../components/FluidBackdrop';
import { VinylSleeveCover } from '../components/VinylSleeveCover';
import { AudioDrivenEffect } from './AudioDrivenEffect';
import { usesFluidBackdrop } from './registry';

interface LyricStageEffectProps {
  lyrics?: LyricsFile | null;
  currentMediaSec: number;
  coverUrl?: string;
  audioSrc: string;
  startSec: number;
  hasAudio: boolean;
  hasBeatPulse: boolean;
  hasFloat3d: boolean;
  hasVinylSleeve: boolean;
  hasVideo: boolean;
  params: ResolvedVisualParams;
  backdrop: React.ReactNode;
  children: React.ReactNode;
}

export const LyricStageEffect: React.FC<LyricStageEffectProps> = ({
  lyrics,
  currentMediaSec,
  coverUrl,
  audioSrc,
  startSec,
  hasAudio,
  hasBeatPulse,
  hasFloat3d,
  hasVinylSleeve,
  hasVideo,
  params,
  backdrop,
  children,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();

  const lines = useMemo(() => lyrics?.lines || [], [lyrics]);
  const wordsByLine = useMemo(
    () =>
      lines.map((ln, i) => {
        const nextLineTime = lines[i + 1]?.time ?? ln.time + 4.5;
        return buildWordsFromLine(ln, nextLineTime);
      }),
    [lines],
  );
  let activeIdx = 0;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= currentMediaSec) {
      activeIdx = i;
    } else {
      break;
    }
  }
  const rowHeight = params.stage_row_height;
  const viewportH = 560;
  const anchorY = viewportH * 0.36 - rowHeight / 2;
  const lineStartSec = lines[activeIdx]?.time ?? 0;
  const elapsedSinceLine = Math.max(0, currentMediaSec - lineStartSec);
  const prevIdx = Math.max(0, activeIdx - 1);
  const prevOffset = -(prevIdx * rowHeight) + anchorY;
  const currOffset = -(activeIdx * rowHeight) + anchorY;
  const scrollSpring =
    activeIdx === 0
      ? 1
      : springStep((elapsedSinceLine * 1.35 * params.stage_scroll_speed) / 100);
  const targetOffset = Math.round(prevOffset + (currOffset - prevOffset) * scrollSpring);
  const lyricsTransform =
    params.stage_lyrics_tilt === 0 && params.lyrics_scale === 100
      ? undefined
      : `rotateY(${-params.stage_lyrics_tilt}deg) scale(${params.lyrics_scale / 100})`;
  const lyricShadow = '0 1px 2px rgba(0, 0, 0, 0.9), 0 2px 6px rgba(0, 0, 0, 0.65)';

  const t = frame / fps;
  const motionScale = params.stage_motion / 100;
  const floatScale = hasFloat3d ? params.float_intensity / 100 : 0;
  const coverRotX = 2 + Math.cos(t * 0.55) * 6 * floatScale;
  const coverRotY =
    params.stage_cover_tilt +
    Math.sin(t * 0.6) * 3 * motionScale +
    Math.sin(t * 0.7) * 9 * floatScale;
  const coverY = Math.sin(t * 0.9) * 6 * motionScale + Math.sin(t * 1.1) * 10 * floatScale;

  const cover = coverUrl ? (
    <div
      data-testid="lyric-stage-cover"
      data-vinyl-sleeve={hasVinylSleeve ? 'true' : undefined}
      data-vinyl-spinning={
        hasVinylSleeve ? (params.vinyl_speed > 0 ? 'true' : 'false') : undefined
      }
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        transform: `perspective(1200px) translate3d(0, ${coverY.toFixed(2)}px, 0) rotateY(${coverRotY.toFixed(2)}deg) rotateX(${coverRotX.toFixed(2)}deg) scale(${params.cover_scale / 100})`,
        willChange: 'transform',
      }}
    >
      {hasVinylSleeve ? (
        <VinylSleeveCover
          coverUrl={coverUrl}
          vinylDeg={(t * 24 * params.vinyl_speed) / 100}
          sleeveSize={470}
          discSize={446}
          discLeft={230}
          discTop={12}
          spindleSize={22}
          discShadow="-10px 24px 64px rgba(0, 0, 0, 0.8), 0 0 0 2px rgba(255, 255, 255, 0.14)"
          sleeveShadow="-18px 28px 75px rgba(0, 0, 0, 0.85), 0 0 0 1px rgba(255, 255, 255, 0.22)"
          sleevePosition="relative"
        />
      ) : (
        <div
          style={{
            position: 'relative',
            width: 470,
            height: 470,
            borderRadius: 22,
            overflow: 'hidden',
            boxShadow:
              '-18px 28px 75px rgba(0, 0, 0, 0.85), 0 0 0 1px rgba(255, 255, 255, 0.22)',
          }}
        >
          <Img
            src={coverUrl}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        </div>
      )}
    </div>
  ) : null;

  const forceCoverBackdrop = Math.round(params.bg_source) === 1 && Boolean(coverUrl);
  const fluidCoverUrl = usesFluidBackdrop('lyric_stage', params.bg_source, hasVideo) ? coverUrl : undefined;
  return (
    <AbsoluteFill style={{ backgroundColor: '#09090b', overflow: 'hidden' }}>
      {(forceCoverBackdrop || fluidCoverUrl) && children ? (
        <AbsoluteFill style={{ opacity: 0, pointerEvents: 'none' }}>
          {children}
        </AbsoluteFill>
      ) : null}
      {fluidCoverUrl ? (
        // Slightly deeper than the plain stage so the dimmed lyric rows stay legible.
        <FluidBackdrop coverUrl={fluidCoverUrl} startSec={startSec} params={params} lift={-0.05} />
      ) : (
        <AbsoluteFill
          data-testid="lyric-stage-background"
          data-bg-source={forceCoverBackdrop ? 'cover' : 'mv'}
          style={{
            filter: `blur(${(46 * params.bg_blur) / 100}px) brightness(${params.stage_bg_brightness / 100}) saturate(1.4)`,
            transform: 'scale(1.16)',
          }}
        >
          {forceCoverBackdrop && coverUrl ? (
            <Img src={coverUrl} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          ) : (
            children
          )}
        </AbsoluteFill>
      )}

      {backdrop}

      <AbsoluteFill
        style={{
          left: (hasVinylSleeve ? 76 : 110) + (width * params.cover_x) / 100,
          top: 195 + (height * params.cover_y) / 100,
          width: hasVinylSleeve ? 680 : 470,
          height: 470,
        }}
      >
        {cover && hasBeatPulse && hasAudio ? (
          <AudioDrivenEffect
            mode="beat_pulse"
            audioSrc={audioSrc}
            startSec={startSec}
            params={params}
            coverPulse
          >
            {cover}
          </AudioDrivenEffect>
        ) : (
          cover
        )}
      </AbsoluteFill>

      <div
        style={{
          position: 'absolute',
          left: (hasVinylSleeve ? 780 : 700) + (width * params.lyrics_x) / 100,
          right: (hasVinylSleeve ? 80 : 110) - (width * params.lyrics_x) / 100,
          top: 185 + (height * params.lyrics_y) / 100,
          height: viewportH,
          perspective: 1200,
        }}
      >
        <div
          data-testid="lyric-stage-lyrics"
          style={{
            width: '100%',
            height: '100%',
            padding: '0 24px',
            boxSizing: 'border-box',
            overflow: 'hidden',
            transform: lyricsTransform,
            transformOrigin: 'center center',
          }}
        >
          {lines.length > 0 ? (() => {
            const windowStart = Math.max(0, activeIdx - 6);
            const windowEnd = Math.min(lines.length, activeIdx + 8);
            const visibleLines = lines.slice(windowStart, windowEnd);
            return (
            <div
              style={{
                position: 'relative',
                top: targetOffset + windowStart * rowHeight,
              }}
            >
              {visibleLines.map((ln, offset) => {
                const lIdx = windowStart + offset;
                const dist = Math.abs(lIdx - activeIdx);
                const isActive = lIdx === activeIdx;
                const centerY = targetOffset + (lIdx + 0.5) * rowHeight;
                const edgeFade =
                  clamp01(centerY / (viewportH * 0.16)) *
                  clamp01((viewportH - centerY) / (viewportH * 0.18));
                const contextOpacity = clamp01(
                  ((dist === 1 ? 0.5 : dist === 2 ? 0.36 : 0.24) *
                    params.stage_context_opacity) /
                    100,
                );
                const activeWords = isActive ? wordsByLine[lIdx] : null;

                return (
                  <div
                    key={lIdx}
                    style={{
                      height: rowHeight,
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'center',
                      alignItems: 'flex-start',
                      textAlign: 'left',
                      opacity: edgeFade * (isActive ? 1 : contextOpacity),
                    }}
                  >
                    {isActive && activeWords ? (
                      <div
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'baseline',
                          fontSize: 38,
                          fontWeight: 700,
                          lineHeight: 1.28,
                          textShadow: lyricShadow,
                        }}
                      >
                        {activeWords.map((w, wIdx) => {
                          const lit = clamp01(
                            (currentMediaSec - w.startSec) /
                              Math.max(0.06, w.endSec - w.startSec),
                          );
                          const alpha = (0.58 + 0.42 * lit).toFixed(3);
                          return (
                            <span
                              key={wIdx}
                              style={{
                                display: 'inline-block',
                                marginRight: w.hasTrailingSpace ? '0.28em' : '0.01em',
                                color: `rgba(255, 255, 255, ${alpha})`,
                              }}
                            >
                              {w.text}
                            </span>
                          );
                        })}
                      </div>
                    ) : (
                      <div
                        style={{
                          maxWidth: '100%',
                          fontSize: 34,
                          fontWeight: 600,
                          lineHeight: 1.28,
                          color: 'rgba(255, 255, 255, 0.92)',
                          textShadow: lyricShadow,
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {ln.orig}
                      </div>
                    )}
                    {ln.trans ? (
                      <div
                        style={{
                          maxWidth: '100%',
                          fontSize: isActive ? 22 : 19,
                          fontWeight: 400,
                          lineHeight: 1.32,
                          color: isActive
                            ? 'rgba(241, 245, 249, 0.92)'
                            : 'rgba(226, 232, 240, 0.82)',
                          marginTop: 5,
                          textShadow: lyricShadow,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {ln.trans}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
            );
          })() : (
            <div
              style={{
                height: '100%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'rgba(255, 255, 255, 0.45)',
                fontSize: 28,
              }}
            >
              纯音乐 / 暂无歌词
            </div>
          )}
        </div>
      </div>
    </AbsoluteFill>
  );
};
