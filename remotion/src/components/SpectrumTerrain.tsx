import React, { useLayoutEffect, useRef } from 'react';
import { useCurrentFrame, useDelayRender, useVideoConfig } from 'remotion';
import {
  useWindowedAudioData,
  visualizeAudio,
  type MediaUtilsAudioData,
} from '@remotion/media-utils';
import {
  COMPACT_PREVIEW_SCALE,
  useAudioAnalysisContext,
  useIsCompactPreview,
} from '../utils/audioAnalysisContext';

const ROW_COUNT = 22;
const COMPACT_ROW_COUNT = 14;
const BAND_COUNT = 30;
const COMPACT_BAND_COUNT = 22;
const SPECTRUM_SIZE = 1024;
const COMPACT_SPECTRUM_SIZE = 512;
const ROW_FFT_CACHE_MAX = 32;
const BAND_EDGES_HZ = Array.from({ length: BAND_COUNT + 1 }, (_, index) =>
  45 * Math.pow(6000 / 45, index / BAND_COUNT),
);
const COMPACT_BAND_EDGES_HZ = Array.from({ length: COMPACT_BAND_COUNT + 1 }, (_, index) =>
  45 * Math.pow(6000 / 45, index / COMPACT_BAND_COUNT),
);
const ZERO_BANDS_FULL = Array.from({ length: BAND_COUNT }, () => 0);
const ZERO_BANDS_COMPACT = Array.from({ length: COMPACT_BAND_COUNT }, () => 0);

function pathFrom(points: string[]) {
  return 'M' + points.join('L');
}

interface SpectrumTerrainProps {
  audioSrc: string;
  startSec: number;
  amplitude: number;
  speed?: number;
}

const SpectrumTerrainView: React.FC<
  SpectrumTerrainProps & {
    audioData: MediaUtilsAudioData | null;
    dataOffsetInSeconds: number;
  }
> = ({
  audioSrc,
  startSec,
  amplitude,
  speed = 1,
  audioData,
  dataOffsetInSeconds,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isCompactPreview = useIsCompactPreview();

  const rowCount = isCompactPreview ? COMPACT_ROW_COUNT : ROW_COUNT;
  const bandCount = isCompactPreview ? COMPACT_BAND_COUNT : BAND_COUNT;
  const spectrumSize = isCompactPreview ? COMPACT_SPECTRUM_SIZE : SPECTRUM_SIZE;
  const bandEdges = isCompactPreview ? COMPACT_BAND_EDGES_HZ : BAND_EDGES_HZ;
  const zeroBands = isCompactPreview ? ZERO_BANDS_COMPACT : ZERO_BANDS_FULL;
  const stageWidth = isCompactPreview
    ? Math.max(1, Math.round(width * COMPACT_PREVIEW_SCALE))
    : width;
  const stageHeight = isCompactPreview
    ? Math.max(1, Math.round(height * COMPACT_PREVIEW_SCALE))
    : height;

  const audioFrame = Math.max(0, frame + Math.round(startSec * fps));
  const rowStep = Math.max(1, Math.round(fps / Math.max(4, 18 * speed)));
  const rowPhase = (audioFrame % rowStep) / rowStep;
  const latestRowFrame = audioFrame - audioFrame % rowStep;
  const oldestRowFrame = Math.max(0, latestRowFrame - (rowCount - 1) * rowStep);

  const { delayRender, continueRender } = useDelayRender();
  const historyPending = Boolean(audioData && dataOffsetInSeconds > oldestRowFrame / fps);

  useLayoutEffect(() => {
    if (!historyPending) return;
    const handle = delayRender('Loading spectrum terrain audio history');
    return () => continueRender(handle);
  }, [historyPending, delayRender, continueRender]);

  const cacheRef = useRef<{
    audioSrc: string;
    fps: number;
    sampleRate: number;
    spectrumSize: number;
    bandCount: number;
    rows: Map<number, number[]>;
  }>({
    audioSrc,
    fps,
    sampleRate: audioData?.sampleRate ?? 0,
    spectrumSize,
    bandCount,
    rows: new Map(),
  });

  if (
    cacheRef.current.audioSrc !== audioSrc ||
    cacheRef.current.fps !== fps ||
    cacheRef.current.spectrumSize !== spectrumSize ||
    cacheRef.current.bandCount !== bandCount ||
    (audioData && cacheRef.current.sampleRate !== audioData.sampleRate)
  ) {
    cacheRef.current.audioSrc = audioSrc;
    cacheRef.current.fps = fps;
    cacheRef.current.sampleRate = audioData?.sampleRate ?? 0;
    cacheRef.current.spectrumSize = spectrumSize;
    cacheRef.current.bandCount = bandCount;
    cacheRef.current.rows.clear();
  }

  const canReadSpectrum = audioData && audioData.channelWaveforms[0].length >= spectrumSize * 2;
  const binsPerHz = audioData ? spectrumSize * 2 / audioData.sampleRate : 0;
  const rowCache = cacheRef.current.rows;
  const tiltStep = bandCount === BAND_COUNT
    ? 0.24
    : (0.24 * (BAND_COUNT - 1)) / Math.max(1, bandCount - 1);

  const getRowBandEnergies = (rowFrame: number): number[] => {
    if (!canReadSpectrum || rowFrame / fps < dataOffsetInSeconds) {
      return zeroBands;
    }
    const cached = rowCache.get(rowFrame);
    if (cached) {
      return cached;
    }
    const spectrum = visualizeAudio({
      audioData,
      frame: rowFrame,
      fps,
      numberOfSamples: spectrumSize,
      optimizeFor: 'speed',
      smoothing: false,
      dataOffsetInSeconds,
    });
    const energies = Array.from({ length: bandCount }, (_, band) => {
      const firstBin = Math.max(1, Math.floor(bandEdges[band] * binsPerHz));
      const endBin = Math.max(firstBin + 1, Math.ceil(bandEdges[band + 1] * binsPerHz));
      let magnitude = 0;
      const limit = Math.min(endBin, spectrum.length);
      for (let bin = firstBin; bin < limit; bin++) {
        magnitude = Math.max(magnitude, spectrum[bin]);
      }
      return Math.min(1, Math.pow(magnitude * (6 + band * tiltStep), 0.64));
    });
    if (rowCache.size >= ROW_FFT_CACHE_MAX) {
      const oldestKey = rowCache.keys().next().value;
      if (oldestKey !== undefined) {
        rowCache.delete(oldestKey);
      }
    }
    rowCache.set(rowFrame, energies);
    return energies;
  };

  const rows = Array.from({ length: rowCount }, (_, index) => {
    const rowFrame = latestRowFrame - index * rowStep;
    const depth = (index + rowPhase) / (rowCount - 1);
    const perspective = Math.max(0, 1 - depth) ** 1.65;
    const halfWidth = stageWidth * (0.29 + perspective * 0.37);
    const baseline = stageHeight * (0.57 + perspective * 0.36);
    const peakHeight = stageHeight * (0.09 + perspective * 0.18);
    const energies = getRowBandEnergies(rowFrame);
    const points = Array.from({ length: bandCount }, (_, band) => {
      const energy = energies[band] ?? 0;
      const x = stageWidth / 2 + (2 * band / (bandCount - 1) - 1) * halfWidth;
      const y = baseline - energy * peakHeight * amplitude;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return { points, perspective };
  }).reverse();

  const columns = Array.from({ length: bandCount }, (_, band) =>
    pathFrom(rows.map(row => row.points[band])),
  ).join('');
  const lineWidth = Math.min(stageWidth, stageHeight) / 720;

  return (
    <svg
      aria-hidden="true"
      data-testid="spectrum-terrain"
      viewBox={`0 0 ${stageWidth} ${stageHeight}`}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        background: 'linear-gradient(transparent 53%, rgba(8, 17, 19, 0.34) 78%, rgba(8, 17, 19, 0.65))',
      }}
      fill="none"
      strokeLinejoin="round"
    >
      <path d={columns} stroke="#91b9b0" opacity={0.42} strokeWidth={lineWidth} />
      {rows.map(({ points, perspective }, index) => (
        <path
          key={index}
          d={pathFrom(points)}
          stroke={index === rows.length - 1 ? '#ffbf79' : '#b7d6c9'}
          strokeWidth={lineWidth * (0.55 + perspective * 0.65)}
          opacity={0.18 + perspective * 0.65}
        />
      ))}
    </svg>
  );
};

const SpectrumTerrainStandalone: React.FC<SpectrumTerrainProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const audioFrame = Math.max(0, frame + Math.round(props.startSec * fps));
  const { audioData, dataOffsetInSeconds } = useWindowedAudioData({
    src: props.audioSrc,
    frame: audioFrame,
    fps,
    windowInSeconds: 8,
  });
  return (
    <SpectrumTerrainView
      {...props}
      audioData={audioData}
      dataOffsetInSeconds={dataOffsetInSeconds}
    />
  );
};

export const SpectrumTerrain: React.FC<SpectrumTerrainProps> = (props) => {
  const ctx = useAudioAnalysisContext();
  if (ctx && ctx.audioSrc === props.audioSrc && ctx.startSec === props.startSec) {
    return (
      <SpectrumTerrainView
        {...props}
        audioData={ctx.audioData}
        dataOffsetInSeconds={ctx.dataOffsetInSeconds}
      />
    );
  }
  return <SpectrumTerrainStandalone {...props} />;
};
