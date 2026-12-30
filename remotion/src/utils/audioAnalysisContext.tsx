import React, {
  createContext,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import {
  useCurrentFrame,
  useRemotionEnvironment,
  useVideoConfig,
} from 'remotion';
import {
  useWindowedAudioData,
  visualizeAudio,
  type MediaUtilsAudioData,
} from '@remotion/media-utils';
import { canDecodeAudioUrl } from './audioSources';

/** Internal backing buffer scale (1920x1080 -> 1280x720) for non-fullscreen live Player preview. */
export const COMPACT_PREVIEW_SCALE = 2 / 3;

const CompactPreviewContext = createContext<boolean | null>(null);

export const CompactPreviewProvider = CompactPreviewContext.Provider;

function noopSubscribe(): () => void {
  return () => {};
}

function subscribeFullscreenChange(onStoreChange: () => void): () => void {
  if (typeof document === 'undefined') {
    return () => {};
  }
  document.addEventListener('fullscreenchange', onStoreChange);
  return () => document.removeEventListener('fullscreenchange', onStoreChange);
}

function getDocumentCompactSnapshot(): boolean {
  return typeof document !== 'undefined' && document.fullscreenElement === null;
}

function getServerCompactSnapshot(): boolean {
  return false;
}

/**
 * Returns true ONLY during live `<Player>` preview (`isPlayer === true`) when NOT in fullscreen.
 * Always returns `false` for offline MP4/still export (`!isPlayer`) and fullscreen playback.
 */
export function useIsCompactPreview(): boolean {
  const { isPlayer } = useRemotionEnvironment();
  const ctx = useContext(CompactPreviewContext);
  const shouldWatchDocument = isPlayer && ctx === null;
  const isDocCompact = useSyncExternalStore(
    shouldWatchDocument ? subscribeFullscreenChange : noopSubscribe,
    shouldWatchDocument ? getDocumentCompactSnapshot : getServerCompactSnapshot,
    getServerCompactSnapshot,
  );
  if (!isPlayer) {
    return false;
  }
  return ctx ?? isDocCompact;
}

export interface SpectrumRequest {
  frame?: number;
  numberOfSamples: number;
  optimizeFor?: 'accuracy' | 'speed';
  smoothing?: boolean;
}

export interface AudioAnalysisContextValue {
  audioSrc: string;
  startSec: number;
  audioFrame: number;
  fps: number;
  audioData: MediaUtilsAudioData | null;
  dataOffsetInSeconds: number;
  getSpectrum: (req: SpectrumRequest) => number[];
}

const AudioAnalysisContext = createContext<AudioAnalysisContextValue | null>(null);

export const useAudioAnalysisContext = (): AudioAnalysisContextValue | null =>
  useContext(AudioAnalysisContext);

/** Audio is decoded in windows of this length; the current one and its neighbors are kept. */
export const ANALYSIS_WINDOW_SEC = 30;

const MAX_SPECTRUM_CACHE_ENTRIES = 256;

export function createSpectrumGetter(
  audioData: MediaUtilsAudioData | null,
  dataOffsetInSeconds: number,
  fps: number,
  defaultAudioFrame: number,
  sharedCache?: Map<string, number[]>,
): (req: SpectrumRequest) => number[] {
  const cache = sharedCache ?? new Map<string, number[]>();
  return ({
    frame = defaultAudioFrame,
    numberOfSamples,
    optimizeFor = 'speed',
    smoothing = true,
  }: SpectrumRequest): number[] => {
    if (!audioData) return [];
    const clampedFrame = Math.max(0, frame);
    const key = `${clampedFrame}:${numberOfSamples}:${optimizeFor}:${smoothing ? 1 : 0}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const result = visualizeAudio({
      fps,
      frame: clampedFrame,
      audioData,
      numberOfSamples,
      optimizeFor,
      smoothing,
      dataOffsetInSeconds,
    });
    if (cache.size >= MAX_SPECTRUM_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(key, result);
    return result;
  };
}

interface AudioAnalysisProviderProps {
  audioSrc?: string;
  startSec: number;
  windowInSeconds?: number;
  enabled?: boolean;
  children: React.ReactNode;
}

const ActiveAudioAnalysisProvider: React.FC<{
  audioSrc: string;
  startSec: number;
  windowInSeconds: number;
  children: React.ReactNode;
}> = ({ audioSrc, startSec, windowInSeconds, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const audioFrame = Math.max(0, frame + Math.round(startSec * fps));

  const { audioData, dataOffsetInSeconds } = useWindowedAudioData({
    src: audioSrc,
    frame: audioFrame,
    fps,
    windowInSeconds,
  });

  const cacheStateRef = useRef<{
    audioSrc: string;
    fps: number;
    audioData: MediaUtilsAudioData | null;
    dataOffsetInSeconds: number;
    entries: Map<string, number[]>;
  }>({
    audioSrc,
    fps,
    audioData,
    dataOffsetInSeconds,
    entries: new Map(),
  });

  if (
    cacheStateRef.current.audioSrc !== audioSrc ||
    cacheStateRef.current.fps !== fps ||
    cacheStateRef.current.audioData !== audioData ||
    cacheStateRef.current.dataOffsetInSeconds !== dataOffsetInSeconds
  ) {
    cacheStateRef.current.audioSrc = audioSrc;
    cacheStateRef.current.fps = fps;
    cacheStateRef.current.audioData = audioData;
    cacheStateRef.current.dataOffsetInSeconds = dataOffsetInSeconds;
    cacheStateRef.current.entries.clear();
  }

  const sharedEntries = cacheStateRef.current.entries;

  const value = useMemo<AudioAnalysisContextValue>(() => {
    const getSpectrum = createSpectrumGetter(
      audioData,
      dataOffsetInSeconds,
      fps,
      audioFrame,
      sharedEntries,
    );
    return {
      audioSrc,
      startSec,
      audioFrame,
      fps,
      audioData,
      dataOffsetInSeconds,
      getSpectrum,
    };
  }, [audioSrc, startSec, audioFrame, fps, audioData, dataOffsetInSeconds, sharedEntries]);

  return (
    <AudioAnalysisContext.Provider value={value}>
      {children}
    </AudioAnalysisContext.Provider>
  );
};

export const AudioAnalysisProvider: React.FC<AudioAnalysisProviderProps> = ({
  audioSrc,
  startSec,
  windowInSeconds = ANALYSIS_WINDOW_SEC,
  enabled = true,
  children,
}) => {
  if (!enabled || !audioSrc || !canDecodeAudioUrl(audioSrc)) {
    return (
      <AudioAnalysisContext.Provider value={null}>
        {children}
      </AudioAnalysisContext.Provider>
    );
  }
  return (
    <ActiveAudioAnalysisProvider
      audioSrc={audioSrc}
      startSec={startSec}
      windowInSeconds={windowInSeconds}
    >
      {children}
    </ActiveAudioAnalysisProvider>
  );
};
