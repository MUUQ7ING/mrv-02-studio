import React, { useId } from 'react';
import { AbsoluteFill, Img, random, useCurrentFrame, useVideoConfig } from 'remotion';
import type { MediaUtilsAudioData } from '@remotion/media-utils';
import type { ResolvedVisualParams } from '../utils/visualParams';
import { useBeatMap } from '../utils/beatMapContext';
import {
  beatEnvelope,
  beatShapeForMode,
  isBeatGridMode,
  isHybridBeatMode,
  resolveBeatTarget,
  shake,
} from '../utils/beatPulse';
import { inOutSine } from '../utils/motion';
import { AuraWaveform, HudSpectrum } from '../components/StageWaveforms';

export interface WaveformInput {
  samples: Float32Array;
  sampleRate: number;
  time: number;
}

const FullCoverBlurredBackdrop: React.FC<{
  coverUrl?: string;
  filter: string;
  transform: string;
  children: React.ReactNode;
}> = ({ coverUrl, filter, transform, children }) => (
  <>
    <AbsoluteFill style={{ opacity: 0, pointerEvents: 'none' }}>
      {children}
    </AbsoluteFill>
    {coverUrl ? (
      <AbsoluteFill
        style={{
          filter,
          transform,
          transformOrigin: 'center center',
          willChange: 'transform, filter',
        }}
      >
        <Img
          src={coverUrl}
          style={{ width: '100%', height: '100%', objectFit: 'cover' }}
        />
      </AbsoluteFill>
    ) : null}
  </>
);

export const BeatPulseLayer: React.FC<{
  bassEnergy: number;
  kickEnergy?: number;
  beatStrength: number;
  coverPulse: boolean;
  startSec?: number;
  params?: ResolvedVisualParams;
  children: React.ReactNode;
}> = ({ bassEnergy, kickEnergy, beatStrength, coverPulse, startSec = 0, params, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const beatMap = useBeatMap();
  const useBeatGrid = isBeatGridMode(params?.beat_mode);
  const useHybrid = isHybridBeatMode(params?.beat_mode);
  const hasBeatMap = Boolean(useBeatGrid && beatMap && beatMap.beats.length > 0);
  const beatTarget = resolveBeatTarget(params?.beat_target);
  const effectiveKick = kickEnergy ?? bassEnergy;

  let pulse = 0;
  let shakeX = 0;
  let shakeY = 0;

  if (hasBeatMap) {
    const leadMs = params?.beat_lead ?? 0;
    const sourceSec = startSec + frame / fps;
    const { pulse: rawPulse } = beatEnvelope(sourceSec, beatMap, {
      decayMs: params?.beat_decay ?? 180,
      accent: params?.beat_accent ?? 100,
      leadMs,
      shape: beatShapeForMode(params?.beat_mode),
      fps,
    });
    pulse = useHybrid
      ? rawPulse * (0.18 + 0.82 * Math.min(1, effectiveKick * 1.35))
      : rawPulse;
    if (!coverPulse && beatTarget === 1) {
      const dropShake = shake(sourceSec + leadMs / 1000, beatMap?.drops, {
        amp: 8 * (beatStrength / 100),
        tau: 0.22,
      });
      shakeX = dropShake.x;
      shakeY = dropShake.y;
    }
  } else {
    pulse = effectiveKick;
  }

  const strength = beatStrength / 100;
  const scale = coverPulse
    ? beatTarget === 2
      ? 1
      : 1 + pulse * 0.065 * strength
    : beatTarget === 1
      ? 1.02 + pulse * 0.06 * strength
      : beatTarget === 0
        ? 1.01 + pulse * 0.025 * strength
        : 1;
  const brightness =
    beatTarget === 2
      ? 1
      : Math.max(0.5, 1 + pulse * (beatTarget === 1 ? 0.08 : 0.04));

  const hasShake = Math.abs(shakeX) > 0.05 || Math.abs(shakeY) > 0.05;
  const transform = hasShake
    ? `translate3d(${shakeX.toFixed(2)}px, ${shakeY.toFixed(2)}px, 0) scale(${scale})`
    : `scale(${scale})`;

  const layer = (
    <AbsoluteFill
      data-testid={coverPulse ? 'lyric-stage-cover-pulse' : undefined}
      style={{
        transform,
        filter: `brightness(${brightness})`,
        transformOrigin: 'center center',
        willChange: 'transform',
      }}
    >
      {children}
    </AbsoluteFill>
  );
  return coverPulse ? (
    layer
  ) : (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#000' }}>
      {layer}
    </AbsoluteFill>
  );
};

export const VinylSpinStage: React.FC<{
  bassEnergy: number;
  frequencies: number[];
  coverUrl?: string;
  children: React.ReactNode;
}> = ({ bassEnergy, frequencies, coverUrl, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const deg = (frame / fps) * 24;
  const barCount = 48;
  const radius = 252;

  return (
    <AbsoluteFill style={{ backgroundColor: '#09090b', overflow: 'hidden' }}>
      <AbsoluteFill
        style={{
          filter: 'blur(38px) brightness(0.36)',
          transform: `scale(${1.12 + bassEnergy * 0.04})`,
        }}
      >
        {children}
      </AbsoluteFill>

      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          paddingBottom: 130,
        }}
      >
        <div
          style={{
            position: 'relative',
            width: 580,
            height: 580,
            display: 'flex',
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <svg
            width={580}
            height={580}
            viewBox="0 0 580 580"
            style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
          >
            {Array.from({ length: barCount }).map((_, i) => {
              const angle = (i / barCount) * Math.PI * 2 - Math.PI / 2;
              const bin = Math.min(frequencies.length - 1, Math.floor((i / barCount) * 44) + 1);
              const val = frequencies[bin] ?? 0;
              const len = 8 + Math.min(52, Math.pow(val * (1 + i * 0.02), 0.65) * 68);
              const x1 = 290 + Math.cos(angle) * radius;
              const y1 = 290 + Math.sin(angle) * radius;
              const x2 = 290 + Math.cos(angle) * (radius + len);
              const y2 = 290 + Math.sin(angle) * (radius + len);
              return (
                <line
                  key={i}
                  x1={x1}
                  y1={y1}
                  x2={x2}
                  y2={y2}
                  stroke="rgba(255, 255, 255, 0.72)"
                  strokeWidth={3.5}
                  strokeLinecap="round"
                />
              );
            })}
          </svg>

          <div
            style={{
              width: 450,
              height: 450,
              borderRadius: '50%',
              padding: 28,
              background:
                'radial-gradient(circle, #18181b 0%, #09090b 60%, #27272a 82%, #09090b 100%)',
              boxShadow: `0 24px 70px rgba(0, 0, 0, 0.8), 0 0 ${Math.round(24 + bassEnergy * 32)}px rgba(255, 255, 255, ${0.08 + bassEnergy * 0.16})`,
              transform: `rotate(${deg}deg)`,
              display: 'flex',
              justifyContent: 'center',
              alignItems: 'center',
              position: 'relative',
            }}
          >
            {coverUrl ? (
              <Img
                src={coverUrl}
                style={{
                  width: '100%',
                  height: '100%',
                  borderRadius: '50%',
                  objectFit: 'cover',
                  border: '4px solid rgba(255, 255, 255, 0.14)',
                }}
              />
            ) : null}
            <div
              style={{
                position: 'absolute',
                width: 28,
                height: 28,
                borderRadius: '50%',
                backgroundColor: '#09090b',
                border: '3px solid rgba(255, 255, 255, 0.35)',
              }}
            />
          </div>
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export const WaveformAuraStage: React.FC<{
  bassEnergy: number;
  midEnergy: number;
  waveformInput: WaveformInput | null;
  coverUrl?: string;
  params: ResolvedVisualParams;
  coverOffset: string;
  coverTilt: string;
  coverBeat: number;
  children: React.ReactNode;
}> = ({
  bassEnergy,
  midEnergy,
  waveformInput,
  coverUrl,
  params,
  coverOffset,
  coverTilt,
  coverBeat,
  children,
}) => {
  const { width } = useVideoConfig();
  const coverScale = (params.cover_scale / 100) * (1 + coverBeat);

  return (
    <AbsoluteFill style={{ backgroundColor: '#09090b', overflow: 'hidden' }}>
      <FullCoverBlurredBackdrop
        coverUrl={coverUrl}
        filter="blur(56px) brightness(0.38) saturate(1.4)"
        transform={`scale(${1.14 + midEnergy * 0.05})`}
      >
        {children}
      </FullCoverBlurredBackdrop>

      {waveformInput ? (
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
            width={width}
            amplitude={params.amplitude / 100}
            waveStyle={Math.round(params.wave_style)}
          />
        </AbsoluteFill>
      ) : null}

      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          paddingBottom: 64,
        }}
      >
        {coverUrl ? (
          <div
            data-testid="aura-cover"
            style={{
              width: 605,
              height: 605,
              borderRadius: 24,
              overflow: 'hidden',
              transform: `${coverOffset}${coverTilt} scale(${coverScale})`,
              boxShadow: `0 28px 80px rgba(0, 0, 0, 0.78), 0 0 ${Math.round(20 + bassEnergy * 40)}px rgba(255, 255, 255, ${0.12 + bassEnergy * 0.2})`,
              border: '1px solid rgba(255, 255, 255, 0.22)',
            }}
          >
            <Img src={coverUrl} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
          </div>
        ) : null}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

export const CyberHudStage: React.FC<{
  audioData: MediaUtilsAudioData | null;
  bassEnergy: number;
  frequencies: number[];
  hudSpectrum: number[];
  coverUrl?: string;
  params: ResolvedVisualParams;
  coverOffset: string;
  coverTilt: string;
  coverBeat: number;
  timeSec: number;
  children: React.ReactNode;
}> = ({
  audioData,
  bassEnergy,
  frequencies,
  hudSpectrum,
  coverUrl,
  params,
  coverOffset,
  coverTilt,
  coverBeat,
  timeSec,
  children,
}) => {
  const { width } = useVideoConfig();
  const particleGradId = useId().replace(/:/g, '');
  const diamondScale = (params.cover_scale / 100) * (1 + coverBeat);
  const particleCount = 68;

  return (
    <AbsoluteFill style={{ backgroundColor: '#05080f', overflow: 'hidden' }}>
      <AbsoluteFill
        style={{
          filter: 'blur(36px) brightness(0.32) saturate(1.2)',
          transform: 'scale(1.12)',
        }}
      >
        {children}
      </AbsoluteFill>

      <AbsoluteFill
        style={{
          backgroundImage:
            'linear-gradient(rgba(56, 189, 248, 0.06) 1px, transparent 1px), linear-gradient(90deg, rgba(56, 189, 248, 0.06) 1px, transparent 1px)',
          backgroundSize: '48px 48px',
          pointerEvents: 'none',
        }}
      />

      <AbsoluteFill style={{ pointerEvents: 'none' }}>
        <svg width={width} height={900} viewBox={`0 0 ${width} 900`}>
          <defs>
            <radialGradient id={`hud-particle-${particleGradId}`} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="rgba(224, 242, 254, 1)" />
              <stop offset="45%" stopColor="rgba(56, 189, 248, 0.85)" />
              <stop offset="100%" stopColor="rgba(56, 189, 248, 0)" />
            </radialGradient>
          </defs>
          {Array.from({ length: particleCount }).map((_, i) => {
            const angle = random(`pa-${i}`) * Math.PI * 2;
            const speed = 0.06 + random(`ps-${i}`) * 0.12;
            const rawPhase = (random(`pp-${i}`) + timeSec * speed) % 1;
            const phase = inOutSine(rawPhase);
            const bin = Math.min(frequencies.length - 1, (i % 40) + 1);
            const freqVal = frequencies[bin] ?? 0;
            const energy = Math.min(1, Math.pow(freqVal * 2.2, 0.7));

            const dist = 190 + phase * 480 + bassEnergy * 32;
            const cx = width / 2 + Math.cos(angle) * dist * 1.35;
            const cy = 440 + Math.sin(angle) * dist * 0.72;
            const baseR = 3 + random(`pr-${i}`) * 5.5;
            const r = baseR * (0.75 + energy * 1.45 + bassEnergy * 0.45);
            const lifeAlpha = Math.sin(rawPhase * Math.PI);
            const opacity = Math.min(0.95, lifeAlpha * (0.32 + energy * 0.68));

            return (
              <circle
                key={i}
                cx={cx}
                cy={cy}
                r={r}
                fill={`url(#hud-particle-${particleGradId})`}
                opacity={opacity}
              />
            );
          })}
        </svg>
      </AbsoluteFill>

      {audioData ? (
        <HudSpectrum
          spectrum={hudSpectrum}
          sampleRate={audioData.sampleRate}
          amplitude={params.amplitude / 100}
        />
      ) : null}

      <AbsoluteFill
        style={{
          justifyContent: 'center',
          alignItems: 'center',
          paddingBottom: 215,
        }}
      >
        <div
          data-testid="hud-cover"
          style={{
            width: 408,
            height: 408,
            transform: `${coverOffset}${coverTilt} rotate(45deg) scale(${diamondScale})`,
            borderRadius: 20,
            overflow: 'hidden',
            border: '2px solid rgba(56, 189, 248, 0.65)',
            boxShadow: `0 0 ${Math.round(24 + bassEnergy * 42)}px rgba(56, 189, 248, ${0.35 + bassEnergy * 0.35})`,
            backgroundColor: '#0f172a',
          }}
        >
          {coverUrl ? (
            <Img
              src={coverUrl}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
              }}
            />
          ) : null}
        </div>
      </AbsoluteFill>
    </AbsoluteFill>
  );
};
