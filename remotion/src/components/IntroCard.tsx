import React, { useMemo } from 'react';
import { AbsoluteFill, Img, interpolate, useCurrentFrame, useVideoConfig } from 'remotion';
import type { IntroConfig } from '../types';
import {
  COMPACT_PREVIEW_SCALE,
  useIsCompactPreview,
} from '../utils/audioAnalysisContext';
import { computeIntroTiming, resolveAssetUrl } from '../utils/time';

export const BackgroundBlur: React.FC<{
  strength: number; dim?: number; children?: React.ReactNode;
}> = ({ strength, dim = 0, children }) => {
  const isCompactPreview = useIsCompactPreview();
  const blurThreshold = isCompactPreview ? 0.5 : 0;
  const activeBlur = strength > blurThreshold;
  const resolvedBlurPx = isCompactPreview
    ? Number(Math.min(18, strength * COMPACT_PREVIEW_SCALE).toFixed(1))
    : strength;
  const filter = activeBlur ? `blur(${resolvedBlurPx}px)` : undefined;
  const showDim = isCompactPreview ? dim > 0.004 : dim > 0;

  if (children) return (
    <AbsoluteFill>
      <AbsoluteFill style={{ filter,
        transform: activeBlur ? 'scale(1.035)' : undefined }}>
        {children}
      </AbsoluteFill>
      {showDim && <AbsoluteFill style={{ backgroundColor: `rgba(0, 0, 0, ${dim})` }} />}
    </AbsoluteFill>
  );
  if (!activeBlur && !showDim) return null;
  return (
    <AbsoluteFill style={{
      backgroundColor: `rgba(0, 0, 0, ${dim})`,
      backdropFilter: filter,
      WebkitBackdropFilter: filter,
      pointerEvents: 'none',
    }} />
  );
};

export const PagedCopy: React.FC<{
  text: string;
  frame: number;
  frames: number;
  mode?: 'auto' | 'manual';
  timings?: number[];
}> = ({ text, frame, frames, mode = 'auto', timings }) => {
  const { fps } = useVideoConfig();
  const slices = useMemo(() => {
    const { pages, pageWeights } = computeIntroTiming(text, false, frames / fps);
    const computed: Array<{ page: string; start: number; end: number }> = [];
    if (!pages.length) return computed;
    if (mode === 'manual') {
      const starts = pages.map((_, index) => {
        const raw = timings?.[index];
        return typeof raw === 'number' && Number.isFinite(raw)
          ? Math.max(0, Math.round(raw * fps))
          : Math.round((index / pages.length) * frames);
      });
      for (let i = 1; i < starts.length; i++) {
        if (starts[i] < starts[i - 1]) starts[i] = starts[i - 1];
      }
      for (let i = 0; i < pages.length; i++) {
        const start = starts[i];
        const end = i === pages.length - 1 ? frames : Math.min(frames, starts[i + 1]);
        if (end > start) {
          computed.push({ page: pages[i], start, end });
        }
      }
    } else {
      const weightSum = pageWeights.reduce((total, weight) => total + weight, 0) || 1;
      let start = 0;
      let cumulativeWeight = 0;
      for (const [index, page] of pages.entries()) {
        cumulativeWeight += pageWeights[index];
        const end = index === pages.length - 1 ? frames : Math.round(cumulativeWeight * frames / weightSum);
        if (end > start) {
          computed.push({ page, start, end });
        }
        start = end;
      }
    }
    return computed;
  }, [text, frames, fps, mode, timings]);

  if (!slices.length || frame < 0 || frame >= frames) return null;

  for (const { page, start, end } of slices) {
    if (frame < start || frame >= end) continue;
    const length = end - start;
    const local = frame - start;
    const fadeIn = Math.min(Math.round(0.75 * fps), Math.floor(length / 3));
    const fadeOut = Math.min(Math.round(0.65 * fps), Math.floor(length / 3));
    const progressIn = fadeIn ? Math.min(1, local / fadeIn) : 1;
    const progressOut = fadeOut ? Math.min(1, (length - 1 - local) / fadeOut) : 1;
    return (
      <AbsoluteFill style={{
        justifyContent: 'center', alignItems: 'center', padding: '0 9%',
        opacity: Math.min(progressIn, progressOut),
        transform: `translateY(${18 * (1 - progressIn) - 10 * (1 - progressOut)}px)`,
        pointerEvents: 'none',
      }}>
        <div style={{
          fontFamily: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif',
          fontSize: 46, lineHeight: 1.8, fontWeight: 600, color: '#fff', textAlign: 'center',
          whiteSpace: 'pre-wrap', letterSpacing: '0.06em', textShadow: '0 4px 24px #000d',
        }}>
          {page}
        </div>
      </AbsoluteFill>
    );
  }
  return null;
};

export const IntroCard: React.FC<{
  intro: IntroConfig;
  introFrames: number;
  mediaBaseUrl?: string;
}> = ({ intro, introFrames, mediaBaseUrl }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const isCompactPreview = useIsCompactPreview();
  if (frame >= introFrames) return null;
  const fadeFrames = Math.max(1, Math.min(Math.round(0.6 * fps), Math.floor(introFrames / 3)));
  const opacity = interpolate(frame, [introFrames - fadeFrames, introFrames], [1, 0], {
    extrapolateLeft: 'clamp', extrapolateRight: 'clamp',
  });
  const image = resolveAssetUrl(intro.bg_image, mediaBaseUrl);
  const imageFilter = isCompactPreview
    ? 'blur(9px) brightness(0.45)'
    : 'blur(14px) brightness(0.45)';
  return (
    <AbsoluteFill style={{ opacity, pointerEvents: 'none' }}>
      {intro.bg_mode === 'blur_first_song' ? <BackgroundBlur strength={32} dim={0.48} />
        : intro.bg_mode === 'image' && image ? (
          <AbsoluteFill style={{ filter: imageFilter }}>
            <Img src={image} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          </AbsoluteFill>
        ) : <AbsoluteFill style={{ backgroundColor: '#000' }} />}
      <PagedCopy text={intro.text} frame={frame} frames={introFrames} />
    </AbsoluteFill>
  );
};
