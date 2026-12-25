import React from 'react';
import { AbsoluteFill, Easing, interpolate, random, useCurrentFrame, useVideoConfig } from 'remotion';
import type { LyricsFile } from '../types';
import type { ResolvedVisualParams } from '../utils/visualParams';
import { BackgroundParticles } from '../components/BackgroundParticles';
import { FlowLyricsStage } from '../components/FlowLyricsStage';
import { SpectrumTerrain } from '../components/SpectrumTerrain';
import { AudioDrivenEffect } from './AudioDrivenEffect';
import type { ResolvedEffectsState } from './registry';

export const GridBackgroundOverlay: React.FC<{
  gridSize: number;
  gridOpacity: number;
}> = ({ gridSize, gridOpacity }) => {
  const { width, height } = useVideoConfig();
  const step = Math.max(24, Math.round(gridSize));
  const lines: string[] = [];
  for (let x = step; x < width; x += step) lines.push(`M${x},0V${height}`);
  for (let y = step; y < height; y += step) lines.push(`M0,${y}H${width}`);
  return (
    <svg
      aria-hidden="true"
      data-testid="grid-background"
      viewBox={`0 0 ${width} ${height}`}
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
    >
      <path
        d={lines.join('')}
        fill="none"
        stroke={`rgba(110, 195, 213, ${(gridOpacity / 100).toFixed(2)})`}
        strokeWidth={1.5}
      />
    </svg>
  );
};

export const EffectBackdrop: React.FC<{
  state: ResolvedEffectsState;
  params: ResolvedVisualParams;
  audioSrc: string;
  startSec: number;
  hasAudio: boolean;
}> = ({ state, params, audioSrc, startSec, hasAudio }) => (
  <>
    {state.activeModifiers.has('grid_background') && (
      <GridBackgroundOverlay gridSize={params.grid_size} gridOpacity={params.grid_opacity} />
    )}
    {state.activeModifiers.has('background_particles') && (
      <BackgroundParticles
        density={params.particle_density / 100}
        speed={params.particle_speed / 100}
      />
    )}
    {state.activeModifiers.has('spectrum_terrain') && hasAudio && (
      <SpectrumTerrain
        key={audioSrc}
        audioSrc={audioSrc}
        startSec={startSec}
        amplitude={params.amplitude / 100}
        speed={params.terrain_speed / 100}
      />
    )}
    {hasAudio && state.showAudioOverlays && (
      <AudioDrivenEffect
        mode="overlays"
        audioSrc={audioSrc}
        startSec={startSec}
        params={params}
        showWave={state.showWave}
        showSpectrum={state.showSpectrum}
        showRadial={state.showRadial}
        showVu={state.showVu}
        showRibbons={state.showRibbons}
      >
        {null}
      </AudioDrivenEffect>
    )}
  </>
);

export const FlowLyricsOverlay: React.FC<{
  lyrics?: LyricsFile | null;
  currentMediaSec: number;
  params: ResolvedVisualParams;
}> = ({ lyrics, currentMediaSec, params }) => {
  const { width, height } = useVideoConfig();
  return (
    <div
      data-testid="flow-lyrics-layer"
      style={{
        position: 'absolute',
        left: 160,
        right: 160,
        top: 193,
        height: 630,
        pointerEvents: 'none',
        transform: `translate(${(width * params.lyrics_x) / 100}px, ${(height * params.lyrics_y) / 100}px) scale(${params.lyrics_scale / 100})`,
      }}
    >
      <FlowLyricsStage lyrics={lyrics} currentMediaSec={currentMediaSec} />
    </div>
  );
};

export const RetroCrtOverlay: React.FC<{ intensity?: number; children: React.ReactNode }> = ({
  intensity = 1,
  children,
}) => {
  const frame = useCurrentFrame();
  const clamped = Math.max(0, Math.min(2, intensity));
  const flicker = 1 - 0.04 * clamped + random(`crt-${Math.floor(frame / 2)}`) * 0.05 * clamped;
  const scanOpacity = Math.min(0.65, 0.22 * clamped);
  const vignetteOpacity = Math.min(0.92, 0.65 * clamped);
  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#000' }}>
      <AbsoluteFill
        style={{
          filter: `sepia(${(0.18 * clamped).toFixed(3)}) contrast(${(1 + 0.08 * clamped).toFixed(3)}) saturate(${(1 + 0.15 * clamped).toFixed(3)}) brightness(${flicker.toFixed(3)})`,
          transform: 'scale(1.02)',
        }}
      >
        {children}
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          background: `repeating-linear-gradient(0deg, rgba(0,0,0,${scanOpacity.toFixed(3)}) 0px, rgba(0,0,0,${scanOpacity.toFixed(3)}) 1px, transparent 1px, transparent 4px)`,
          pointerEvents: 'none',
        }}
      />
      <AbsoluteFill
        style={{
          background: `radial-gradient(circle at center, transparent 52%, rgba(0, 0, 0, ${vignetteOpacity.toFixed(3)}) 100%)`,
          pointerEvents: 'none',
        }}
      />
    </AbsoluteFill>
  );
};

export const KenBurnsStage: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const progress = interpolate(frame, [0, Math.max(1, durationInFrames - 1)], [0, 1], {
    easing: Easing.inOut(Easing.sin),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const scale = interpolate(progress, [0, 1], [1.0, 1.12]);
  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#000' }}>
      <AbsoluteFill
        style={{
          transform: `scale(${scale.toFixed(5)})`,
          transformOrigin: '50% 45%',
          willChange: 'transform',
          backfaceVisibility: 'hidden',
        }}
      >
        {children}
      </AbsoluteFill>
      <AbsoluteFill
        style={{
          background:
            'radial-gradient(circle at center, transparent 60%, rgba(0, 0, 0, 0.35) 100%)',
          pointerEvents: 'none',
        }}
      />
    </AbsoluteFill>
  );
};
