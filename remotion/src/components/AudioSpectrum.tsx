import React, { useLayoutEffect, useRef } from 'react';
import { useCurrentFrame, useVideoConfig } from 'remotion';
import { useWindowedAudioData, visualizeAudio } from '@remotion/media-utils';
import { canDecodeAudioUrl } from '../utils/audioSources';
import {
  COMPACT_PREVIEW_SCALE,
  useAudioAnalysisContext,
  useIsCompactPreview,
} from '../utils/audioAnalysisContext';

interface AudioSpectrumProps {
  audioSrc: string;
  startSec: number;
  width?: number;
  height?: number;
  barCount?: number;
}

function computeSpectrumBins(frequencyData: number[], barCount: number): number[] {
  // Map bars logarithmically across musical frequencies (~60Hz to ~12kHz)
  // and apply perceptual high-frequency tilt so mids & highs dance naturally
  // instead of collapsing into a 1/f slope on the right.
  const minBin = 1;
  const scaledMax = frequencyData.length === 256
    ? 96
    : Math.max(12, Math.round((96 * frequencyData.length) / 256));
  const maxBin = Math.min(frequencyData.length - 1, scaledMax);
  const bins: number[] = [];

  for (let i = 0; i < barCount; i++) {
    const t0 = i / barCount;
    const t1 = (i + 1) / barCount;
    const startIdx = Math.floor(minBin * Math.pow(maxBin / minBin, t0));
    const endIdx = Math.max(
      startIdx + 1,
      Math.ceil(minBin * Math.pow(maxBin / minBin, t1)),
    );

    let peak = 0;
    for (let b = startIdx; b < endIdx && b < frequencyData.length; b++) {
      if (frequencyData[b] > peak) {
        peak = frequencyData[b];
      }
    }

    // Perceptual tilt (+3dB/oct style compensation) + dynamic range compression
    const tilt = 1 + (i / Math.max(1, barCount - 1)) * 2.2;
    const compressed = Math.pow(Math.min(1, peak * tilt), 0.55);
    bins.push(Math.min(1, compressed * 1.15));
  }
  return bins;
}

const AudioSpectrumBars: React.FC<{
  frequencyData: number[];
  width: number;
  height: number;
  barCount: number;
  compact?: boolean;
}> = ({ frequencyData, width, height, barCount, compact = false }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bins = computeSpectrumBins(frequencyData, barCount);

  const gap = 3;
  const barWidth = Math.max(2, (width - 16 - gap * (barCount - 1)) / barCount);
  const backingWidth = Math.max(1, Math.round(width * COMPACT_PREVIEW_SCALE));
  const backingHeight = Math.max(1, Math.round(height * COMPACT_PREVIEW_SCALE));

  useLayoutEffect(() => {
    if (!compact) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(backingWidth / width, 0, 0, backingHeight / height, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const totalBarsW = barCount * barWidth + (barCount - 1) * gap;
    const startX = (width - totalBarsW) * 0.5;
    const bottomY = height - 6;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
    for (let idx = 0; idx < bins.length; idx++) {
      const barH = Math.max(3, Math.round(bins[idx] * (height - 14)));
      const x = startX + idx * (barWidth + gap);
      const y = bottomY - barH;
      ctx.beginPath();
      ctx.roundRect(x, y, barWidth, barH, 2);
      ctx.fill();
    }
  }, [compact, backingWidth, backingHeight, width, height, barCount, barWidth, gap, bins]);

  if (compact) {
    return (
      <div
        style={{
          width,
          height,
          boxSizing: 'border-box',
          background:
            'linear-gradient(to top, rgba(0, 0, 0, 0.62) 0%, rgba(0, 0, 0, 0.2) 65%, rgba(0, 0, 0, 0) 100%)',
        }}
      >
        <canvas
          ref={canvasRef}
          width={backingWidth}
          height={backingHeight}
          style={{ width: '100%', height: '100%', display: 'block' }}
        />
      </div>
    );
  }

  return (
    <div
      style={{
        width,
        height,
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        gap,
        padding: '0 8px 6px 8px',
        boxSizing: 'border-box',
        background:
          'linear-gradient(to top, rgba(0, 0, 0, 0.62) 0%, rgba(0, 0, 0, 0.2) 65%, rgba(0, 0, 0, 0) 100%)',
      }}
    >
      {bins.map((val, idx) => {
        const barH = Math.max(3, Math.round(val * (height - 14)));
        return (
          <div
            key={idx}
            style={{
              width: barWidth,
              height: barH,
              borderRadius: 2,
              backgroundColor: 'rgba(255, 255, 255, 0.88)',
              boxShadow: '0 0 6px rgba(255, 255, 255, 0.35)',
            }}
          />
        );
      })}
    </div>
  );
};

const AudioSpectrumStandalone: React.FC<AudioSpectrumProps> = ({
  audioSrc,
  startSec,
  width = 186,
  height = 68,
  barCount = 24,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const isCompactPreview = useIsCompactPreview();
  const audioFrame = Math.max(0, frame + Math.round(startSec * fps));
  const { audioData, dataOffsetInSeconds } = useWindowedAudioData({
    src: audioSrc,
    frame: audioFrame,
    fps,
    windowInSeconds: 30,
  });

  if (!audioData) {
    return null;
  }

  const frequencyData = visualizeAudio({
    fps,
    frame: audioFrame,
    audioData,
    numberOfSamples: isCompactPreview ? 128 : 256,
    optimizeFor: 'speed',
    smoothing: true,
    dataOffsetInSeconds,
  });

  return (
    <AudioSpectrumBars
      frequencyData={frequencyData}
      width={width}
      height={height}
      barCount={barCount}
      compact={isCompactPreview}
    />
  );
};

export const AudioSpectrum: React.FC<AudioSpectrumProps> = (props) => {
  const { audioSrc, startSec, width = 186, height = 68, barCount = 24 } = props;
  const ctx = useAudioAnalysisContext();
  const isCompactPreview = useIsCompactPreview();

  if (!canDecodeAudioUrl(audioSrc)) {
    return null;
  }

  if (ctx && ctx.audioSrc === audioSrc && ctx.startSec === startSec) {
    if (!ctx.audioData) {
      return null;
    }
    // In compact preview, 128 smoothed samples shares the exact cached FFT with AudioCoverStage / AudioDrivenEffect.
    const frequencyData = ctx.getSpectrum({
      numberOfSamples: isCompactPreview ? 128 : 256,
      optimizeFor: 'speed',
      smoothing: true,
    });
    return (
      <AudioSpectrumBars
        frequencyData={frequencyData}
        width={width}
        height={height}
        barCount={barCount}
        compact={isCompactPreview}
      />
    );
  }

  return <AudioSpectrumStandalone {...props} />;
};
