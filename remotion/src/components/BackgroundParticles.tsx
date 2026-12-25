import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { AbsoluteFill, random, useCurrentFrame, useVideoConfig } from 'remotion';
import {
  COMPACT_PREVIEW_SCALE,
  useIsCompactPreview,
} from '../utils/audioAnalysisContext';
import { inOutSine } from '../utils/motion';

function smoothWave(phase: number): number {
  const cycle = ((phase % 2) + 2) % 2;
  const tri = cycle <= 1 ? cycle : 2 - cycle;
  return inOutSine(tri) * 2 - 1;
}

interface ParticleSpec {
  id: number;
  xPct: number;
  yOffset: number;
  speed: number;
  driftAmp: number;
  driftFreq: number;
  size: number;
  isBokeh: boolean;
  baseOpacity: number;
  hueShift: number;
}

const MAX_PARTICLE_COUNT = 72;
const BASE_PARTICLE_COUNT = 36;

export const BackgroundParticles: React.FC<{
  midEnergy?: number;
  highEnergy?: number;
  density?: number;
  speed?: number;
}> = ({
  midEnergy = 0,
  highEnergy = 0,
  density = 1,
  speed = 1,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isCompactPreview = useIsCompactPreview();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const t = frame / fps;

  const particles = useMemo<ParticleSpec[]>(() => {
    return Array.from({ length: MAX_PARTICLE_COUNT }, (_, i) => {
      const isBokeh = i % 5 < 2;
      return {
        id: i,
        xPct: random(`acs-x-${i}`) * 100,
        yOffset: random(`acs-y-${i}`) * 110,
        speed: (isBokeh ? 2.2 : 4.2) + random(`acs-spd-${i}`) * (isBokeh ? 2.6 : 4.5),
        driftAmp: (isBokeh ? 26 : 16) + random(`acs-amp-${i}`) * 24,
        driftFreq: 0.25 + random(`acs-frq-${i}`) * 0.45,
        size: isBokeh
          ? 28 + random(`acs-sz-${i}`) * 64
          : 3 + random(`acs-sz-${i}`) * 6,
        isBokeh,
        baseOpacity: isBokeh
          ? 0.08 + random(`acs-op-${i}`) * 0.14
          : 0.24 + random(`acs-op-${i}`) * 0.36,
        hueShift: random(`acs-hue-${i}`),
      };
    });
  }, []);

  const visibleCount = Math.max(4, Math.min(MAX_PARTICLE_COUNT, Math.round(BASE_PARTICLE_COUNT * density)));
  const backingWidth = Math.max(1, Math.round(width * COMPACT_PREVIEW_SCALE));
  const backingHeight = Math.max(1, Math.round(height * COMPACT_PREVIEW_SCALE));

  useLayoutEffect(() => {
    if (!isCompactPreview) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scaleX = backingWidth / width;
    const scaleY = backingHeight / height;
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const speedFactor = Math.max(0.15, speed);
    for (let i = 0; i < visibleCount; i++) {
      const p = particles[i];
      const yWave = smoothWave(t * p.speed * 0.04 * speedFactor + p.id * 0.37);
      const yPct = p.yOffset + yWave * (p.isBokeh ? 7.5 : 11.5);
      const xWave = smoothWave(t * p.driftFreq * 0.32 * speedFactor + p.id * 0.61);
      const xDriftPx = xWave * p.driftAmp * 0.65;
      const shimmer = p.isBokeh ? midEnergy * 0.2 : highEnergy * 0.25;
      const opacity = Math.min(0.8, p.baseOpacity * (0.9 + shimmer));
      const rgb = p.hueShift > 0.5 ? '255, 226, 185' : '185, 220, 255';
      const radius = p.size * 0.5;
      const cx = (p.xPct / 100) * width + xDriftPx + radius;
      const cy = (yPct / 100) * height + radius;

      if (p.isBokeh) {
        const outerR = radius * 1.12;
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, outerR);
        grad.addColorStop(0, `rgba(${rgb}, ${opacity.toFixed(3)})`);
        grad.addColorStop(0.75, `rgba(${rgb}, 0)`);
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(${rgb}, ${(opacity * 0.28).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(cx, cy, radius + 2.5, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = `rgba(${rgb}, ${opacity.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }, [
    isCompactPreview,
    backingWidth,
    backingHeight,
    width,
    height,
    visibleCount,
    particles,
    t,
    speed,
    midEnergy,
    highEnergy,
  ]);

  if (isCompactPreview) {
    return (
      <AbsoluteFill data-testid="background-particles" style={{ pointerEvents: 'none' }}>
        <canvas
          ref={canvasRef}
          width={backingWidth}
          height={backingHeight}
          style={{ width: '100%', height: '100%', display: 'block' }}
        />
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill data-testid="background-particles" style={{ pointerEvents: 'none' }}>
      {particles.slice(0, visibleCount).map((p) => {
        const speedFactor = Math.max(0.15, speed);
        const yWave = smoothWave(t * p.speed * 0.04 * speedFactor + p.id * 0.37);
        const yPct = p.yOffset + yWave * (p.isBokeh ? 7.5 : 11.5);
        const xWave = smoothWave(t * p.driftFreq * 0.32 * speedFactor + p.id * 0.61);
        const xDriftPx = xWave * p.driftAmp * 0.65;
        const shimmer = p.isBokeh ? midEnergy * 0.2 : highEnergy * 0.25;
        const opacity = Math.min(0.8, p.baseOpacity * (0.9 + shimmer));
        const warmTint =
          p.hueShift > 0.5
            ? `rgba(255, 226, 185, ${opacity.toFixed(3)})`
            : `rgba(185, 220, 255, ${opacity.toFixed(3)})`;

        return (
          <div
            key={p.id}
            style={{
              position: 'absolute',
              left: `${p.xPct.toFixed(2)}%`,
              top: `${yPct.toFixed(2)}%`,
              width: p.size,
              height: p.size,
              borderRadius: '50%',
              transform: `translate3d(${xDriftPx.toFixed(1)}px, 0, 0)`,
              background: p.isBokeh
                ? `radial-gradient(circle, ${warmTint} 0%, rgba(255, 255, 255, 0) 70%)`
                : warmTint,
              filter: p.isBokeh ? 'blur(4px)' : undefined,
              boxShadow: p.isBokeh ? undefined : `0 0 6px ${warmTint}`,
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};
