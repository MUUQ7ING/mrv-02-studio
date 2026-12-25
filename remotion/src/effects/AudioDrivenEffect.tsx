import React, { useRef } from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import {
  useWindowedAudioData,
  visualizeAudio,
  type MediaUtilsAudioData,
} from '@remotion/media-utils';
import { defaultVisualParams, type ResolvedVisualParams } from '../utils/visualParams';
import { canDecodeAudioUrl } from '../utils/audioSources';
import { useBeatMap } from '../utils/beatMapContext';
import {
  beatEnvelope,
  beatShapeForMode,
  computeKickPulse,
  isBeatGridMode,
  isHybridBeatMode,
  resolveBeatTarget,
} from '../utils/beatPulse';
import { inOutSine } from '../utils/motion';
import {
  createSpectrumGetter,
  useAudioAnalysisContext,
  useIsCompactPreview,
  type SpectrumRequest,
} from '../utils/audioAnalysisContext';
import {
  AuraWaveform,
  HudSpectrum,
  LedVuMatrix,
  NeonRibbons,
  RadialSpectrum,
} from '../components/StageWaveforms';
import { GlitchEffect } from './GlitchEffect';
import {
  BeatPulseLayer,
  CyberHudStage,
  VinylSpinStage,
  WaveformAuraStage,
} from './StageEffectModes';

export type AudioDrivenMode =
  | 'beat_pulse'
  | 'glitch'
  | 'vinyl_spin'
  | 'cyber_hud'
  | 'overlays'
  | 'waveform_aura';

export interface AudioDrivenEffectProps {
  mode: AudioDrivenMode;
  audioSrc: string;
  startSec: number;
  coverUrl?: string;
  params?: ResolvedVisualParams;
  animateBeat?: boolean;
  float3d?: boolean;
  coverPulse?: boolean;
  showWave?: boolean;
  showSpectrum?: boolean;
  showRadial?: boolean;
  showVu?: boolean;
  showRibbons?: boolean;
  children: React.ReactNode;
}

const AudioDrivenEffectInner: React.FC<AudioDrivenEffectProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const audioFrame = Math.max(0, frame + Math.round(props.startSec * fps));
  const audio = useWindowedAudioData({
    src: props.audioSrc,
    frame: audioFrame,
    fps,
    windowInSeconds: 30,
  });

  const cacheRef = useRef<{
    audioSrc: string;
    fps: number;
    audioData: MediaUtilsAudioData | null;
    dataOffsetInSeconds: number;
    entries: Map<string, number[]>;
  }>({
    audioSrc: props.audioSrc,
    fps,
    audioData: audio.audioData,
    dataOffsetInSeconds: audio.dataOffsetInSeconds,
    entries: new Map(),
  });

  if (
    cacheRef.current.audioSrc !== props.audioSrc ||
    cacheRef.current.fps !== fps ||
    cacheRef.current.audioData !== audio.audioData ||
    cacheRef.current.dataOffsetInSeconds !== audio.dataOffsetInSeconds
  ) {
    cacheRef.current.audioSrc = props.audioSrc;
    cacheRef.current.fps = fps;
    cacheRef.current.audioData = audio.audioData;
    cacheRef.current.dataOffsetInSeconds = audio.dataOffsetInSeconds;
    cacheRef.current.entries.clear();
  }

  const getSpectrum = createSpectrumGetter(
    audio.audioData,
    audio.dataOffsetInSeconds,
    fps,
    audioFrame,
    cacheRef.current.entries,
  );

  return <AudioDrivenEffectLayers {...props} {...audio} getSpectrum={getSpectrum} />;
};

const AudioDrivenEffectLayers: React.FC<
  AudioDrivenEffectProps & {
    audioData: MediaUtilsAudioData | null;
    dataOffsetInSeconds: number;
    getSpectrum?: (req: SpectrumRequest) => number[];
  }
> = ({
  mode,
  startSec,
  coverUrl,
  children,
  audioData,
  dataOffsetInSeconds,
  getSpectrum,
  params = defaultVisualParams,
  animateBeat = false,
  float3d = false,
  coverPulse = false,
  showWave = false,
  showSpectrum = false,
  showRadial = false,
  showVu = false,
  showRibbons = false,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isCompactPreview = useIsCompactPreview();
  const beatMap = useBeatMap();
  const audioFrame = Math.max(0, frame + Math.round(startSec * fps));

  let bassEnergy = 0;
  let midEnergy = 0;
  let frequencies: number[] = [];

  if (audioData && mode !== 'glitch' && mode !== 'overlays') {
    frequencies = getSpectrum
      ? getSpectrum({
          frame: audioFrame,
          numberOfSamples: 128,
          optimizeFor: 'speed',
          smoothing: true,
        })
      : visualizeAudio({
          fps,
          frame: audioFrame,
          audioData,
          numberOfSamples: 128,
          optimizeFor: 'speed',
          smoothing: true,
          dataOffsetInSeconds,
        });
    const bassSlice = frequencies.slice(0, 6);
    const midSlice = frequencies.slice(6, 28);
    const bassAvg =
      bassSlice.reduce((sum, v) => sum + v, 0) / Math.max(1, bassSlice.length);
    const midAvg =
      midSlice.reduce((sum, v) => sum + v, 0) / Math.max(1, midSlice.length);
    bassEnergy = Math.min(1, Math.pow(bassAvg * 1.8, 0.75));
    midEnergy = Math.min(1, Math.pow(midAvg * 2.4, 0.75));
  }

  const needsKickPulse = Boolean(
    audioData &&
      (mode === 'beat_pulse' || animateBeat) &&
      (!isBeatGridMode(params.beat_mode) || isHybridBeatMode(params.beat_mode)),
  );
  const kickEnergy =
    needsKickPulse && audioData
      ? computeKickPulse(
          audioFrame,
          fps,
          (f) => {
            const fr = getSpectrum
              ? getSpectrum({
                  frame: f,
                  numberOfSamples: 256,
                  optimizeFor: 'speed',
                  smoothing: false,
                })
              : visualizeAudio({
                  fps,
                  frame: f,
                  audioData,
                  numberOfSamples: 256,
                  optimizeFor: 'speed',
                  smoothing: false,
                  dataOffsetInSeconds,
                });
            return fr.length >= 3 ? (fr[0] + fr[1] + fr[2]) / 3 : 0;
          },
          params.beat_decay,
        )
      : bassEnergy;

  const waveform = audioData?.channelWaveforms[0];
  const waveformInput =
    (mode === 'waveform_aura' || showWave || showRibbons) && waveform && audioData
      ? {
          samples: waveform,
          sampleRate: audioData.sampleRate,
          time: audioFrame / fps - dataOffsetInSeconds,
        }
      : null;

  const spectrumSize = isCompactPreview ? 512 : 2048;
  const needsHudSpectrum =
    mode === 'cyber_hud' ||
    showSpectrum ||
    showRadial ||
    showVu ||
    showRibbons ||
    (showWave && Math.round(params.wave_style) === 1);
  const hudSpectrum =
    needsHudSpectrum && audioData && waveform && waveform.length >= spectrumSize * 2
      ? getSpectrum
        ? getSpectrum({
            frame: audioFrame,
            numberOfSamples: spectrumSize,
            optimizeFor: 'speed',
            smoothing: false,
          })
        : visualizeAudio({
            fps,
            frame: audioFrame,
            audioData,
            numberOfSamples: spectrumSize,
            optimizeFor: 'speed',
            smoothing: false,
            dataOffsetInSeconds,
          })
      : [];

  if (mode === 'overlays') {
    const amp = params.amplitude / 100;
    const glow = params.glow_intensity / 100;
    const t = frame / fps;
    const radialCenterX = width / 2 + (width * params.cover_x) / 100;
    const radialCenterY = 508 + (height * params.cover_y) / 100;
    return (
      <>
        {showRibbons && audioData && (
          <NeonRibbons
            spectrum={hudSpectrum}
            sampleRate={audioData.sampleRate}
            amplitude={amp}
            timeSec={t}
            width={width}
            waveform={waveformInput}
            speed={params.ribbon_speed / 100}
            glow={glow}
          />
        )}
        {showWave && waveformInput && (
          <AbsoluteFill
            style={{
              justifyContent: 'center',
              alignItems: 'center',
              paddingBottom: 64,
              pointerEvents: 'none',
            }}
          >
            <AuraWaveform
              source={waveformInput}
              spectrum={hudSpectrum}
              sampleRate={audioData?.sampleRate}
              width={width}
              amplitude={amp}
              glow={glow}
              waveStyle={Math.round(params.wave_style)}
            />
          </AbsoluteFill>
        )}
        {showRadial && audioData && (
          <RadialSpectrum
            spectrum={hudSpectrum}
            sampleRate={audioData.sampleRate}
            amplitude={amp}
            timeSec={t}
            centerX={radialCenterX}
            centerY={radialCenterY}
            scale={params.cover_scale / 100}
            spinSpeed={params.vinyl_speed / 100}
            glow={glow}
          />
        )}
        {showSpectrum && audioData && (
          <HudSpectrum
            spectrum={hudSpectrum}
            sampleRate={audioData.sampleRate}
            amplitude={amp}
            glow={glow}
          />
        )}
        {showVu && audioData && (
          <LedVuMatrix
            spectrum={hudSpectrum}
            sampleRate={audioData.sampleRate}
            amplitude={amp}
            columns={params.vu_columns}
          />
        )}
      </>
    );
  }

  if (mode === 'beat_pulse') {
    return (
      <BeatPulseLayer
        bassEnergy={bassEnergy}
        kickEnergy={kickEnergy}
        beatStrength={params.beat_strength}
        coverPulse={coverPulse}
        startSec={startSec}
        params={params}
      >
        {children}
      </BeatPulseLayer>
    );
  }

  if (mode === 'glitch') {
    return (
      <GlitchEffect
        audioData={audioData}
        dataOffsetInSeconds={dataOffsetInSeconds}
        audioFrame={audioFrame}
        params={params}
      >
        {children}
      </GlitchEffect>
    );
  }

  if (mode === 'vinyl_spin') {
    return (
      <VinylSpinStage
        bassEnergy={bassEnergy}
        frequencies={frequencies}
        coverUrl={coverUrl}
      >
        {children}
      </VinylSpinStage>
    );
  }

  const timeSec = frame / fps;
  const smoothOsc = (phase: number) => {
    const cycle = ((phase % 2) + 2) % 2;
    const tri = cycle <= 1 ? cycle : 2 - cycle;
    return inOutSine(tri) * 2 - 1;
  };
  const floatOffsetY = float3d ? smoothOsc(timeSec * 0.34) * 6 : 0;
  const coverOffset = `translate(${(width * params.cover_x) / 100}px, ${(height * params.cover_y) / 100 + floatOffsetY}px)`;
  const coverTilt = float3d
    ? ` perspective(1200px) rotateX(${(smoothOsc(timeSec * 0.18 + 0.5) * 3.5).toFixed(2)}deg) rotateY(${(smoothOsc(timeSec * 0.22) * 5).toFixed(2)}deg)`
    : '';
  const useBeatGrid = isBeatGridMode(params.beat_mode);
  const useHybrid = isHybridBeatMode(params.beat_mode);
  const hasBeatMap = Boolean(useBeatGrid && beatMap && beatMap.beats.length > 0);
  const beatTarget = resolveBeatTarget(params.beat_target);
  const rawCoverPulse = !animateBeat
    ? 0
    : hasBeatMap
      ? beatEnvelope(startSec + timeSec, beatMap, {
          decayMs: params.beat_decay,
          accent: params.beat_accent,
          leadMs: params.beat_lead,
          shape: beatShapeForMode(params.beat_mode),
          fps,
        }).pulse * (useHybrid ? 0.18 + 0.82 * Math.min(1, kickEnergy * 1.35) : 1)
      : kickEnergy;
  const coverBeat =
    !animateBeat || beatTarget === 2
      ? 0
      : rawCoverPulse * 0.065 * (params.beat_strength / 100);

  if (mode === 'waveform_aura') {
    return (
      <WaveformAuraStage
        bassEnergy={bassEnergy}
        midEnergy={midEnergy}
        waveformInput={waveformInput}
        coverUrl={coverUrl}
        params={params}
        coverOffset={coverOffset}
        coverTilt={coverTilt}
        coverBeat={coverBeat}
      >
        {children}
      </WaveformAuraStage>
    );
  }

  return (
    <CyberHudStage
      audioData={audioData}
      bassEnergy={bassEnergy}
      frequencies={frequencies}
      hudSpectrum={hudSpectrum}
      coverUrl={coverUrl}
      params={params}
      coverOffset={coverOffset}
      coverTilt={coverTilt}
      coverBeat={coverBeat}
      timeSec={timeSec}
    >
      {children}
    </CyberHudStage>
  );
};

export const AudioDrivenEffect: React.FC<AudioDrivenEffectProps> = (props) => {
  const ctx = useAudioAnalysisContext();
  const beatMap = useBeatMap();
  if (!canDecodeAudioUrl(props.audioSrc)) {
    if (
      props.mode === 'waveform_aura' ||
      props.mode === 'cyber_hud' ||
      (props.mode === 'beat_pulse' && beatMap && beatMap.beats.length > 0)
    ) {
      return <AudioDrivenEffectLayers {...props} audioData={null} dataOffsetInSeconds={0} />;
    }
    return <AbsoluteFill>{props.children}</AbsoluteFill>;
  }
  if (ctx && ctx.audioSrc === props.audioSrc && ctx.startSec === props.startSec) {
    return (
      <AudioDrivenEffectLayers
        {...props}
        audioData={ctx.audioData}
        dataOffsetInSeconds={ctx.dataOffsetInSeconds}
        getSpectrum={ctx.getSpectrum}
      />
    );
  }
  return <AudioDrivenEffectInner {...props} />;
};
