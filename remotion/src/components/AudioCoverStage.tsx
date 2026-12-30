import React, { useRef } from 'react';
import {
  AbsoluteFill,
  Img,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {
  useWindowedAudioData,
  type MediaUtilsAudioData,
} from '@remotion/media-utils';
import { defaultVisualParams, type ResolvedVisualParams } from '../utils/visualParams';
import { canDecodeAudioUrl } from '../utils/audioSources';
import {
  COMPACT_PREVIEW_SCALE,
  createSpectrumGetter,
  useAudioAnalysisContext,
  useIsCompactPreview,
} from '../utils/audioAnalysisContext';
import { useBeatMap } from '../utils/beatMapContext';
import {
  beatEnvelope,
  beatShapeForMode,
  computeKickPulse,
  isBeatGridMode,
  isHybridBeatMode,
  resolveBeatTarget,
  shake,
} from '../utils/beatPulse';
import { inOutSine } from '../utils/motion';
import { usesFluidBackdrop } from '../effects/registry';
import { BackgroundParticles } from './BackgroundParticles';
import { FluidBackdrop } from './FluidBackdrop';
import { VinylSleeveCover } from './VinylSleeveCover';

interface AudioCoverStageProps {
  audioSrc?: string;
  startSec: number;
  coverUrl?: string;
  coverBrightness?: number;
  animateBeat?: boolean;
  float3d?: boolean;
  vinylSpin?: boolean;
  vinylSleeve?: boolean;
  hasVideo?: boolean;
  showParticles?: boolean;
  backdropOverlay?: React.ReactNode;
  params?: ResolvedVisualParams;
  children?: React.ReactNode;
}

interface StageRenderProps extends AudioCoverStageProps {
  bassEnergy: number;
  midEnergy: number;
  highEnergy: number;
  kickEnergy?: number;
}

const AudioCoverStageBase: React.FC<StageRenderProps> = ({
  startSec,
  coverUrl = '',
  coverBrightness = 0.52,
  animateBeat = false,
  float3d = false,
  vinylSpin = false,
  vinylSleeve = false,
  hasVideo = false,
  showParticles = true,
  backdropOverlay,
  params = defaultVisualParams,
  bassEnergy,
  midEnergy,
  highEnergy,
  kickEnergy,
  children,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isCompactPreview = useIsCompactPreview();
  const beatMap = useBeatMap();
  const t = frame / fps;
  const useBeatGrid = isBeatGridMode(params.beat_mode);
  const useHybrid = isHybridBeatMode(params.beat_mode);
  const hasBeatMap = Boolean(useBeatGrid && beatMap && beatMap.beats.length > 0);
  const beatTarget = resolveBeatTarget(params.beat_target);
  const effectiveKick = kickEnergy ?? bassEnergy;
  const strengthFactor = params.beat_strength / 100;

  let beat = 0;
  let shakeX = 0;
  let shakeY = 0;

  if (animateBeat && hasBeatMap) {
    const sourceSec = startSec + t;
    const { pulse: rawPulse } = beatEnvelope(sourceSec, beatMap, {
      decayMs: params.beat_decay,
      accent: params.beat_accent,
      leadMs: params.beat_lead,
      shape: beatShapeForMode(params.beat_mode),
      fps,
    });
    const pulse = useHybrid
      ? rawPulse * (0.18 + 0.82 * Math.min(1, effectiveKick * 1.35))
      : rawPulse;
    beat = pulse * strengthFactor;
    if (beatTarget === 1) {
      const dropShake = shake(sourceSec + params.beat_lead / 1000, beatMap?.drops, {
        amp: 6 * strengthFactor,
        tau: 0.22,
      });
      shakeX = dropShake.x;
      shakeY = dropShake.y;
    }
  } else if (animateBeat) {
    beat = effectiveKick * strengthFactor;
  }

  const bgScale = beatTarget === 1 ? 1.1 + beat * 0.045 : 1.1;
  const bgBrightness =
    beatTarget === 1
      ? Math.max(0.05, params.bg_brightness / 100 + beat * 0.09)
      : beatTarget === 0
        ? Math.max(0.05, params.bg_brightness / 100 + beat * 0.035)
        : params.bg_brightness / 100;
  const coverScale =
    beatTarget === 2
      ? params.cover_scale / 100
      : (params.cover_scale / 100) * (1 + beat * 0.065);
  const auraScale = animateBeat
    ? 1 + Math.max(-0.08, beat) * 0.16 + midEnergy * 0.05 * strengthFactor
    : 1;
  const auraOpacity = animateBeat
    ? Math.max(0.12, Math.min(1, 0.28 + beat * 0.36))
    : 0.22;
  const glowBeat = Math.max(0, beat);
  const useMvBackdrop = Boolean(children) && hasVideo && Math.round(params.bg_source) === 2;
  const useFluid = Boolean(coverUrl) && !useMvBackdrop && usesFluidBackdrop('cover', params.bg_source, hasVideo);
  const hasShake = Math.abs(shakeX) > 0.05 || Math.abs(shakeY) > 0.05;
  const bgTransform = hasShake
    ? `translate3d(${shakeX.toFixed(2)}px, ${shakeY.toFixed(2)}px, 0) scale(${bgScale.toFixed(4)})`
    : `scale(${bgScale.toFixed(4)})`;

  const smoothOsc = (phase: number) => {
    const cycle = ((phase % 2) + 2) % 2;
    const tri = cycle <= 1 ? cycle : 2 - cycle;
    return inOutSine(tri) * 2 - 1;
  };
  const floatFactor = params.float_intensity / 100;
  const floatY = float3d ? smoothOsc(t * 0.34) * 6 * floatFactor : 0;
  const rotX = float3d ? smoothOsc(t * 0.18 + 0.5) * 3.5 * floatFactor : 0;
  const rotY = float3d ? smoothOsc(t * 0.22) * 5 * floatFactor : 0;
  const bgBlurPx = 36 * params.bg_blur / 100;
  const compactBlurPx = Math.min(20, bgBlurPx * COMPACT_PREVIEW_SCALE);
  const backdropFilter = isCompactPreview
    ? compactBlurPx > 0.5
      ? `blur(${compactBlurPx.toFixed(1)}px) brightness(${bgBrightness.toFixed(3)}) saturate(1.15)`
      : `brightness(${bgBrightness.toFixed(3)}) saturate(1.15)`
    : `blur(${bgBlurPx.toFixed(1)}px) brightness(${bgBrightness.toFixed(3)}) saturate(1.15)`;
  const backdropWillChange = isCompactPreview
    ? animateBeat
      ? 'transform'
      : undefined
    : 'transform, filter';
  const vinylDeg = t * 24 * params.vinyl_speed / 100;

  const coverSize = 605;
  const coverCenterX = width / 2 + (width * params.cover_x) / 100 + shakeX;
  const coverCenterY = 508 + (height * params.cover_y) / 100 + shakeY;

  const coverTransform = float3d
    ? `translate3d(-50%, calc(-50% + ${floatY.toFixed(2)}px), 0) perspective(1200px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg) scale(${coverScale.toFixed(4)})`
    : `translate3d(-50%, -50%, 0) scale(${coverScale.toFixed(4)})`;

  return (
    <AbsoluteFill style={{ backgroundColor: '#07070a', overflow: 'hidden' }}>
      {children && !useMvBackdrop ? (
        <AbsoluteFill style={{ opacity: 0, pointerEvents: 'none' }}>
          {children}
        </AbsoluteFill>
      ) : null}

      {useMvBackdrop ? (
        <AbsoluteFill
          data-testid="audio-stage-mv-backdrop"
          style={{
            transform: bgTransform,
            filter: backdropFilter,
            transformOrigin: 'center center',
            willChange: backdropWillChange,
          }}
        >
          {children}
        </AbsoluteFill>
      ) : useFluid ? (
        // Moves on its own: it already breathes with the beat, so the stage pulse is left to the cover.
        <FluidBackdrop coverUrl={coverUrl} startSec={startSec} params={params} />
      ) : coverUrl ? (
        <AbsoluteFill
          data-testid="audio-stage-cover-backdrop"
          style={{
            transform: bgTransform,
            filter: backdropFilter,
            transformOrigin: 'center center',
            willChange: backdropWillChange,
          }}
        >
          <Img
            src={coverUrl}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        </AbsoluteFill>
      ) : null}

      {coverBrightness < 1 ? (
        <AbsoluteFill
          style={{
            background:
              'radial-gradient(circle at 50% 42%, rgba(10, 12, 20, 0.12) 0%, rgba(5, 6, 10, 0.54) 68%, rgba(0, 0, 0, 0.76) 100%)',
            pointerEvents: 'none',
          }}
        />
      ) : null}

      {backdropOverlay}

      {showParticles ? (
        <BackgroundParticles
          midEnergy={midEnergy}
          highEnergy={highEnergy}
          density={params.particle_density / 100}
          speed={params.particle_speed / 100}
        />
      ) : null}

      {/* Layer 3: Radial Halo */}
      <div
        style={{
          position: 'absolute',
          left: coverCenterX,
          top: coverCenterY,
          width: coverSize + 190,
          height: coverSize + 190,
          borderRadius: '50%',
          transform: `translate3d(-50%, -50%, 0) scale(${auraScale.toFixed(4)})`,
          background:
            'radial-gradient(circle, rgba(255, 255, 255, 0.22) 0%, rgba(160, 200, 255, 0.14) 45%, rgba(0, 0, 0, 0) 72%)',
          opacity: auraOpacity,
          filter: isCompactPreview ? undefined : 'blur(22px)',
          pointerEvents: 'none',
        }}
      />

      {coverUrl && vinylSleeve ? (
        <div
          data-testid="audio-stage-cover"
          data-vinyl-sleeve="true"
          data-vinyl-spinning={params.vinyl_speed > 0 ? 'true' : 'false'}
          style={{
            position: 'absolute',
            left: coverCenterX,
            top: coverCenterY,
            width: 800,
            height: 540,
            transform: coverTransform,
            filter: `brightness(${coverBrightness}) saturate(1.08)`,
            pointerEvents: 'none',
            willChange: 'transform',
          }}
        >
          <VinylSleeveCover
            coverUrl={coverUrl}
            vinylDeg={vinylDeg}
            sleeveSize={540}
            discSize={516}
            discLeft={280}
            discTop={12}
            spindleSize={24}
            discShadow={`0 24px 68px rgba(0, 0, 0, 0.8), 0 0 ${Math.round(16 + glowBeat * 32)}px rgba(255, 255, 255, ${(0.08 + glowBeat * 0.18).toFixed(2)}), 0 0 0 2px rgba(255, 255, 255, 0.14)`}
            sleeveShadow={`16px 26px 72px rgba(0, 0, 0, 0.84), 0 0 ${Math.round(18 + glowBeat * 34)}px rgba(255, 255, 255, ${(0.1 + glowBeat * 0.2).toFixed(2)}), 0 0 0 1px rgba(255, 255, 255, 0.22)`}
          />
        </div>
      ) : coverUrl ? (
        <div
          data-testid="audio-stage-cover"
          data-vinyl={vinylSpin ? 'true' : undefined}
          style={{
            position: 'absolute',
            left: coverCenterX,
            top: coverCenterY,
            width: coverSize,
            height: coverSize,
            borderRadius: vinylSpin ? '50%' : 24,
            overflow: 'hidden',
            transform: coverTransform,
            filter: `brightness(${coverBrightness}) saturate(1.08)`,
            boxShadow: `0 28px 80px rgba(0, 0, 0, 0.78), 0 0 ${Math.round(18 + glowBeat * 38)}px rgba(255, 255, 255, ${(0.12 + glowBeat * 0.22).toFixed(2)}), 0 0 0 ${vinylSpin ? 2 : 1}px rgba(255, 255, 255, ${vinylSpin ? 0.16 : 0.22})`,
            background: vinylSpin
              ? 'radial-gradient(circle, #141418 0%, #09090c 56%, #1c1c22 66%, #0b0b0e 78%, #1a1a20 88%, #09090b 100%)'
              : undefined,
            pointerEvents: 'none',
            willChange: 'transform',
          }}
        >
          {vinylSpin ? (
            <>
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  borderRadius: '50%',
                  background:
                    'repeating-radial-gradient(circle at center, rgba(255, 255, 255, 0.045) 0px, rgba(255, 255, 255, 0.045) 1px, transparent 1px, transparent 5px)',
                  transform: `rotate(${vinylDeg.toFixed(2)}deg)`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <div
                  style={{
                    width: '66%',
                    height: '66%',
                    borderRadius: '50%',
                    overflow: 'hidden',
                    boxShadow: '0 0 0 4px rgba(10, 10, 14, 0.9), 0 0 0 6px rgba(255, 255, 255, 0.16)',
                  }}
                >
                  <Img
                    src={coverUrl}
                    style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                </div>
              </div>
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  borderRadius: '50%',
                  background:
                    'conic-gradient(from 35deg, transparent 0deg, rgba(255, 255, 255, 0.1) 28deg, transparent 58deg, transparent 180deg, rgba(255, 255, 255, 0.08) 210deg, transparent 242deg)',
                }}
              />
              <div
                style={{
                  position: 'absolute',
                  left: '50%',
                  top: '50%',
                  width: 34,
                  height: 34,
                  borderRadius: '50%',
                  transform: 'translate(-50%, -50%)',
                  backgroundColor: '#09090b',
                  border: '3px solid rgba(255, 255, 255, 0.34)',
                  boxShadow: 'inset 0 2px 6px rgba(0, 0, 0, 0.9)',
                }}
              />
            </>
          ) : (
            <Img
              src={coverUrl}
              style={{ width: '100%', height: '100%', objectFit: 'cover' }}
            />
          )}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

function computeStageEnergies(frequencies: number[]): {
  bassEnergy: number;
  midEnergy: number;
  highEnergy: number;
} {
  if (frequencies.length === 0) {
    return { bassEnergy: 0, midEnergy: 0, highEnergy: 0 };
  }
  const avgRange = (from: number, to: number) => {
    const end = Math.min(to, frequencies.length);
    if (end <= from) return 0;
    let sum = 0;
    for (let i = from; i < end; i++) sum += frequencies[i];
    return sum / (end - from);
  };
  return {
    bassEnergy: Math.min(1, Math.pow(avgRange(0, 6) * 1.9, 0.72)),
    midEnergy: Math.min(1, Math.pow(avgRange(6, 28) * 2.4, 0.72)),
    highEnergy: Math.min(1, Math.pow(avgRange(28, 72) * 3.2, 0.75)),
  };
}

const AudioCoverStageWithAudio: React.FC<AudioCoverStageProps> = (props) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const audioSrc = props.audioSrc || '';
  const audioFrame = Math.max(0, frame + Math.round(props.startSec * fps));

  const { audioData, dataOffsetInSeconds } = useWindowedAudioData({
    src: audioSrc,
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
    audioSrc,
    fps,
    audioData,
    dataOffsetInSeconds,
    entries: new Map(),
  });

  if (
    cacheRef.current.audioSrc !== audioSrc ||
    cacheRef.current.fps !== fps ||
    cacheRef.current.audioData !== audioData ||
    cacheRef.current.dataOffsetInSeconds !== dataOffsetInSeconds
  ) {
    cacheRef.current.audioSrc = audioSrc;
    cacheRef.current.fps = fps;
    cacheRef.current.audioData = audioData;
    cacheRef.current.dataOffsetInSeconds = dataOffsetInSeconds;
    cacheRef.current.entries.clear();
  }

  const getSpectrum = createSpectrumGetter(
    audioData,
    dataOffsetInSeconds,
    fps,
    audioFrame,
    cacheRef.current.entries,
  );

  const energies = audioData
    ? computeStageEnergies(
        getSpectrum({
          frame: audioFrame,
          numberOfSamples: 128,
          optimizeFor: 'speed',
          smoothing: true,
        }),
      )
    : { bassEnergy: 0, midEnergy: 0, highEnergy: 0 };

  const needsKickPulse = Boolean(
    audioData &&
      props.animateBeat &&
      (!isBeatGridMode(props.params?.beat_mode) || isHybridBeatMode(props.params?.beat_mode)),
  );
  const kickEnergy = needsKickPulse && audioData
    ? computeKickPulse(
        audioFrame,
        fps,
        (f) => {
          const fr = getSpectrum({
            frame: f,
            numberOfSamples: 256,
            optimizeFor: 'speed',
            smoothing: false,
          });
          return fr.length >= 3 ? (fr[0] + fr[1] + fr[2]) / 3 : 0;
        },
        props.params?.beat_decay ?? 150,
      )
    : energies.bassEnergy;

  return (
    <AudioCoverStageBase
      {...props}
      {...energies}
      kickEnergy={kickEnergy}
    />
  );
};

export const AudioCoverStage: React.FC<AudioCoverStageProps> = (props) => {
  const ctx = useAudioAnalysisContext();
  const shouldReadAudio = Boolean(
    canDecodeAudioUrl(props.audioSrc) && (props.animateBeat || props.showParticles)
  );
  if (shouldReadAudio) {
    if (ctx && ctx.audioSrc === props.audioSrc && ctx.startSec === props.startSec) {
      const energies = ctx.audioData
        ? computeStageEnergies(
            ctx.getSpectrum({
              numberOfSamples: 128,
              optimizeFor: 'speed',
              smoothing: true,
            }),
          )
        : { bassEnergy: 0, midEnergy: 0, highEnergy: 0 };
      const needsKickPulse = Boolean(
        ctx.audioData &&
          props.animateBeat &&
          (!isBeatGridMode(props.params?.beat_mode) || isHybridBeatMode(props.params?.beat_mode)),
      );
      const kickEnergy = needsKickPulse
        ? computeKickPulse(
            ctx.audioFrame,
            ctx.fps,
            (f) => {
              const fr = ctx.getSpectrum({
                frame: f,
                numberOfSamples: 256,
                optimizeFor: 'speed',
                smoothing: false,
              });
              return fr.length >= 3 ? (fr[0] + fr[1] + fr[2]) / 3 : 0;
            },
            props.params?.beat_decay ?? 150,
          )
        : energies.bassEnergy;
      return <AudioCoverStageBase {...props} {...energies} kickEnergy={kickEnergy} />;
    }
    return <AudioCoverStageWithAudio {...props} />;
  }
  return (
    <AudioCoverStageBase
      {...props}
      bassEnergy={0}
      midEnergy={0}
      highEnergy={0}
    />
  );
};
