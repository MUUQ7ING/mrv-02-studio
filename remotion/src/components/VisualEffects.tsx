import React from 'react';
import { AbsoluteFill } from 'remotion';
import type { LyricsFile } from '../types';
import type { VisualParams } from '../types/generated';
import { defaultVisualParams, resolveVisualParams } from '../utils/visualParams';
import { canDecodeAudioUrl } from '../utils/audioSources';
import { AudioCoverStage } from './AudioCoverStage';
import { FluidBackdrop } from './FluidBackdrop';
import { SpectrumTerrain } from './SpectrumTerrain';
import { AudioDrivenEffect } from '../effects/AudioDrivenEffect';
import { LyricStageEffect } from '../effects/LyricStageEffect';
import { resolveEffectsState } from '../effects/registry';
import {
  EffectBackdrop,
  FlowLyricsOverlay,
  KenBurnsStage,
  RetroCrtOverlay,
} from '../effects/ScreenModifiers';

export type VisualEffectType =
  | 'auto'
  | 'mv'
  | 'fluid'
  | 'cover'
  | 'vinyl_sleeve'
  | 'none'
  | 'beat_pulse'
  | 'ken_burns'
  | 'glitch'
  | 'vinyl_spin'
  | 'cyber_hud'
  | 'spectrum_terrain'
  | 'waveform_aura'
  | 'float_3d'
  | 'retro_crt'
  | 'lyric_stage'
  | 'flow_lyrics';

interface VisualEffectsProps {
  effect?: string;
  modifiers?: string[];
  visualParams?: VisualParams | null;
  audioSrc: string;
  startSec: number;
  coverUrl?: string;
  lyrics?: LyricsFile | null;
  currentMediaSec?: number;
  isCoverMode?: boolean;
  hasVideo?: boolean;
  children: React.ReactNode;
}

export const VisualEffects: React.FC<VisualEffectsProps> = ({
  effect = 'auto',
  modifiers = [],
  visualParams,
  audioSrc,
  startSec,
  coverUrl,
  lyrics,
  currentMediaSec = 0,
  isCoverMode = false,
  hasVideo = false,
  children,
}) => {
  const params = visualParams ? resolveVisualParams(visualParams) : defaultVisualParams;
  const state = resolveEffectsState(effect, modifiers, isCoverMode);
  const {
    resolvedEffect,
    activeModifiers,
    hasBeatPulse,
    hasFloat3d,
    hasGlitch,
    hasRetroCrt,
    hasVinylSleeve,
    showRadial,
    hasBackdrop,
  } = state;
  const hasAudio = canDecodeAudioUrl(audioSrc);

  const backdrop = (
    <EffectBackdrop
      state={state}
      params={params}
      audioSrc={audioSrc}
      startSec={startSec}
      hasAudio={hasAudio}
    />
  );

  const flowLyrics = (
    <FlowLyricsOverlay
      lyrics={lyrics}
      currentMediaSec={currentMediaSec}
      params={params}
    />
  );

  const wrapScreenModifiers = (node: React.ReactNode): React.ReactNode => {
    let wrapped = node;
    if (activeModifiers.has('flow_lyrics') && resolvedEffect !== 'flow_lyrics' && lyrics?.lines?.length) {
      wrapped = (
        <AbsoluteFill>
          {wrapped}
          {flowLyrics}
        </AbsoluteFill>
      );
    }
    if (hasGlitch && (audioSrc || Math.round(params.glitch_style) >= 1)) {
      wrapped = (
        <AudioDrivenEffect
          mode="glitch"
          audioSrc={audioSrc}
          startSec={startSec}
          coverUrl={coverUrl}
          params={params}
        >
          {wrapped}
        </AudioDrivenEffect>
      );
    }
    if (hasRetroCrt) {
      wrapped = <RetroCrtOverlay intensity={params.crt_intensity / 100}>{wrapped}</RetroCrtOverlay>;
    }
    return wrapped;
  };

  if (
    resolvedEffect === 'cover' ||
    resolvedEffect === 'vinyl_sleeve' ||
    (!hasVideo && (resolvedEffect === 'mv' || (resolvedEffect === 'none' && hasBackdrop)))
  ) {
    return wrapScreenModifiers(
      <AudioCoverStage
        audioSrc={audioSrc}
        startSec={startSec}
        coverUrl={coverUrl}
        coverBrightness={1}
        animateBeat={hasBeatPulse}
        float3d={hasFloat3d}
        vinylSpin={showRadial}
        vinylSleeve={hasVinylSleeve && !showRadial}
        hasVideo={hasVideo}
        showParticles={false}
        backdropOverlay={backdrop}
        params={params}
      >
        {children}
      </AudioCoverStage>,
    );
  }

  if (resolvedEffect === 'mv' || resolvedEffect === 'fluid') {
    const videoStage = (
      <AbsoluteFill>
        {resolvedEffect === 'fluid' && coverUrl ? (
          <>
            {/* Kept mounted because a video source also carries the song's audio. */}
            <AbsoluteFill style={{ opacity: 0, pointerEvents: 'none' }}>{children}</AbsoluteFill>
            <FluidBackdrop coverUrl={coverUrl} startSec={startSec} params={params} />
          </>
        ) : (
          children
        )}
        {backdrop}
      </AbsoluteFill>
    );
    return wrapScreenModifiers(
      // The fluid already breathes with the beat; pulsing the whole frame on top would make it jolt.
      resolvedEffect === 'mv' && hasBeatPulse && hasAudio ? (
        <AudioDrivenEffect mode="beat_pulse" audioSrc={audioSrc} startSec={startSec} params={params}>
          {videoStage}
        </AudioDrivenEffect>
      ) : (
        videoStage
      ),
    );
  }

  if (resolvedEffect === 'spectrum_terrain') {
    const terrain = canDecodeAudioUrl(audioSrc) ? (
      <SpectrumTerrain
        key={audioSrc}
        audioSrc={audioSrc}
        startSec={startSec}
        amplitude={params.amplitude / 100}
      />
    ) : null;
    return wrapScreenModifiers(
      coverUrl ? (
        <AudioCoverStage
          audioSrc={audioSrc}
          startSec={startSec}
          coverUrl={coverUrl}
          coverBrightness={1}
          animateBeat={hasBeatPulse}
          float3d={hasFloat3d}
          showParticles={false}
          backdropOverlay={terrain}
          hasVideo={hasVideo}
          params={params}
        >
          {children}
        </AudioCoverStage>
      ) : hasBeatPulse && audioSrc ? (
        <AudioDrivenEffect mode="beat_pulse" audioSrc={audioSrc} startSec={startSec} params={params}>
          {children}
          {terrain}
        </AudioDrivenEffect>
      ) : (
        <AbsoluteFill>
          {children}
          {terrain}
        </AbsoluteFill>
      ),
    );
  }

  if (
    (resolvedEffect === 'vinyl_spin' && audioSrc) ||
    resolvedEffect === 'cyber_hud' ||
    resolvedEffect === 'waveform_aura'
  ) {
    return wrapScreenModifiers(
      <AudioDrivenEffect
        mode={resolvedEffect}
        audioSrc={audioSrc}
        startSec={startSec}
        coverUrl={coverUrl}
        params={params}
        animateBeat={hasBeatPulse}
        float3d={hasFloat3d}
      >
        {children}
      </AudioDrivenEffect>,
    );
  }

  if (resolvedEffect === 'ken_burns') {
    return wrapScreenModifiers(<KenBurnsStage>{children}</KenBurnsStage>);
  }

  if (resolvedEffect === 'lyric_stage') {
    return wrapScreenModifiers(
      <LyricStageEffect
        lyrics={lyrics}
        currentMediaSec={currentMediaSec}
        coverUrl={coverUrl}
        audioSrc={audioSrc}
        startSec={startSec}
        hasAudio={hasAudio}
        hasBeatPulse={hasBeatPulse}
        hasFloat3d={hasFloat3d}
        hasVinylSleeve={hasVinylSleeve}
        hasVideo={hasVideo}
        params={params}
        backdrop={backdrop}
      >
        {children}
      </LyricStageEffect>,
    );
  }

  if (resolvedEffect === 'flow_lyrics') {
    return wrapScreenModifiers(
      <AbsoluteFill style={{ backgroundColor: '#07070a', overflow: 'hidden' }}>
        <AudioCoverStage
          audioSrc={audioSrc}
          startSec={startSec}
          coverUrl={coverUrl}
          coverBrightness={0.52}
          animateBeat={hasBeatPulse}
          float3d={hasFloat3d}
          vinylSpin={showRadial}
          showParticles={!activeModifiers.has('background_particles')}
          backdropOverlay={backdrop}
          hasVideo={hasVideo}
          params={params}
        >
          {children}
        </AudioCoverStage>

        {flowLyrics}
      </AbsoluteFill>,
    );
  }

  if (hasBeatPulse && audioSrc) {
    return wrapScreenModifiers(
      <AudioDrivenEffect
        mode="beat_pulse"
        audioSrc={audioSrc}
        startSec={startSec}
        coverUrl={coverUrl}
        params={params}
      >
        {children}
        {backdrop}
      </AudioDrivenEffect>,
    );
  }

  if (hasFloat3d) {
    return wrapScreenModifiers(
      <AudioCoverStage
        audioSrc={audioSrc}
        startSec={startSec}
        coverUrl={coverUrl}
        coverBrightness={1}
        animateBeat={false}
        float3d={true}
        showParticles={false}
        backdropOverlay={backdrop}
        hasVideo={hasVideo}
        params={params}
      >
        {children}
      </AudioCoverStage>,
    );
  }

  return wrapScreenModifiers(
    <AbsoluteFill>
      {children}
      {backdrop}
    </AbsoluteFill>,
  );
};
