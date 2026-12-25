import React, { useId } from 'react';
import { AbsoluteFill, random, useCurrentFrame, useVideoConfig } from 'remotion';
import { visualizeAudio, type MediaUtilsAudioData } from '@remotion/media-utils';
import type { ResolvedVisualParams } from '../utils/visualParams';

interface GlitchEffectProps {
  audioData: MediaUtilsAudioData | null;
  dataOffsetInSeconds: number;
  audioFrame: number;
  params: ResolvedVisualParams;
  children: React.ReactNode;
}

export const GlitchEffect: React.FC<GlitchEffectProps> = ({
  audioData,
  dataOffsetInSeconds,
  audioFrame,
  params,
  children,
}) => {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();
  const reactId = useId();
  const filterId = `vhs-tear-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const bassCache = new Map<number, number>();
  const getBassAt = (f: number): number => {
    if (!audioData) return 0;
    const clampedF = Math.max(0, f);
    const cached = bassCache.get(clampedF);
    if (cached !== undefined) return cached;
    const fr = visualizeAudio({
      fps,
      frame: clampedF,
      audioData,
      numberOfSamples: 64,
      optimizeFor: 'speed',
      smoothing: false,
      dataOffsetInSeconds,
    });
    let sum = 0;
    const count = Math.min(4, fr.length);
    for (let i = 0; i < count; i++) sum += fr[i];
    const avg = count > 0 ? sum / count : 0;
    const value = Math.min(1, Math.pow(avg * 1.8, 0.75));
    bassCache.set(clampedF, value);
    return value;
  };

  const glitchStyle = Math.round(params.glitch_style);
  if (glitchStyle >= 1) {
    const intensity = params.glitch_intensity / 100;
    const t = frame / fps;
    const bassBoost = getBassAt(audioFrame) * 0.45;
    const bandCenterPct =
      glitchStyle === 2
        ? ((t * 14) % 108) - 4
        : params.glitch_band_y + Math.sin(t * 2.1) * 1.6;
    const mainHeightPx = Math.round(height * (0.21 + bassBoost * 0.05));
    const mainTopPx = Math.round((bandCenterPct / 100) * height - mainHeightPx / 2);
    const fineHeightPx = Math.round(height * 0.075);
    const fineTopPx = mainTopPx + Math.round(mainHeightPx * 0.62);
    const mainScale = Math.max(0, (38 + bassBoost * 30) * intensity);
    const fineScale = Math.max(0, (64 + bassBoost * 36) * intensity);
    const seedMain = (Math.floor(frame / 2) % 97) + 1;
    const seedFine = ((frame * 3) % 131) + 1;

    const snowLines =
      intensity > 0.05
        ? Array.from({ length: 6 }, (_, i) => {
            const relY = random(`vs-y-${frame}-${i}`);
            const topPx = mainTopPx + relY * mainHeightPx;
            const leftPct = random(`vs-x-${frame}-${i}`) * 70;
            const wPct = 14 + random(`vs-w-${frame}-${i}`) * 34;
            const hPx = 1.5 + random(`vs-h-${frame}-${i}`) * 2;
            const alpha = Math.min(
              0.45,
              (0.14 + random(`vs-a-${frame}-${i}`) * 0.22) * intensity,
            );
            const isCyan = i % 3 === 0;
            return { topPx, leftPct, wPct, hPx, alpha, isCyan };
          })
        : [];

    return (
      <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#000' }}>
        <svg
          width="0"
          height="0"
          style={{ position: 'absolute', pointerEvents: 'none' }}
          aria-hidden="true"
        >
          <defs>
            <filter
              id={filterId}
              x="-8%"
              y="0%"
              width="116%"
              height="100%"
              colorInterpolationFilters="sRGB"
            >
              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.0026 0.24"
                numOctaves="2"
                seed={seedMain}
                result="n1"
              />
              <feColorMatrix
                in="n1"
                type="matrix"
                values="1 0 0 0 0  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 1 0"
                result="hn1"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="hn1"
                scale={mainScale}
                xChannelSelector="R"
                yChannelSelector="G"
                result="tornMain"
              />
              <feFlood
                floodColor="#ffffff"
                floodOpacity="1"
                x="-10%"
                y={mainTopPx}
                width="120%"
                height={mainHeightPx}
                result="maskMain"
              />
              <feComposite
                in="tornMain"
                in2="maskMain"
                operator="in"
                result="bandMain"
              />

              <feTurbulence
                type="fractalNoise"
                baseFrequency="0.006 0.62"
                numOctaves="2"
                seed={seedFine}
                result="n2"
              />
              <feColorMatrix
                in="n2"
                type="matrix"
                values="1 0 0 0 0  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 1 0"
                result="hn2"
              />
              <feDisplacementMap
                in="SourceGraphic"
                in2="hn2"
                scale={fineScale}
                xChannelSelector="R"
                yChannelSelector="G"
                result="tornFine"
              />
              <feFlood
                floodColor="#ffffff"
                floodOpacity="1"
                x="-10%"
                y={fineTopPx}
                width="120%"
                height={fineHeightPx}
                result="maskFine"
              />
              <feComposite
                in="tornFine"
                in2="maskFine"
                operator="in"
                result="bandFine"
              />

              <feOffset
                in="bandMain"
                dx={+(2.4 * intensity).toFixed(2)}
                dy="0"
                result="bandShift"
              />
              <feColorMatrix
                in="bandShift"
                type="matrix"
                values="0 0 0 0 0  0 0.85 0 0 0  0 0 1 0 0  0 0 0 0.26 0"
                result="bandChroma"
              />

              <feMerge>
                <feMergeNode in="SourceGraphic" />
                <feMergeNode in="bandMain" />
                <feMergeNode in="bandFine" />
                <feMergeNode in="bandChroma" />
              </feMerge>
            </filter>
          </defs>
        </svg>

        <AbsoluteFill
          data-testid="glitch-content"
          data-glitch-style={glitchStyle === 2 ? 'vhs_roll' : 'vhs_tear'}
          style={{
            filter: intensity > 0.01 ? `url(#${filterId})` : undefined,
            willChange: 'filter',
          }}
        >
          {children}
        </AbsoluteFill>

        {intensity > 0.05 ? (
          <AbsoluteFill style={{ pointerEvents: 'none' }}>
            <div
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                top: mainTopPx,
                height: mainHeightPx,
                background:
                  'repeating-linear-gradient(to bottom, rgba(255,255,255,0.06) 0px, rgba(255,255,255,0.06) 1px, transparent 1px, transparent 4px)',
                opacity: Math.min(0.9, 0.5 * intensity),
                mixBlendMode: 'screen',
              }}
            />
            {snowLines.map((line, idx) => (
              <div
                key={idx}
                style={{
                  position: 'absolute',
                  top: line.topPx,
                  left: `${line.leftPct}%`,
                  width: `${line.wPct}%`,
                  height: line.hPx,
                  backgroundColor: line.isCyan
                    ? `rgba(140, 235, 255, ${line.alpha.toFixed(2)})`
                    : `rgba(255, 255, 255, ${line.alpha.toFixed(2)})`,
                  mixBlendMode: 'screen',
                }}
              />
            ))}
          </AbsoluteFill>
        ) : null}
      </AbsoluteFill>
    );
  }

  const sens = Math.max(0.25, params.glitch_sensitivity / 100);
  const minLevel = 0.58 / sens;
  const minDelta = 0.25 / sens;
  const rawTransientCache = new Map<number, boolean>();
  const isRawTransient = (f: number): boolean => {
    const cached = rawTransientCache.get(f);
    if (cached !== undefined) return cached;
    const curr = getBassAt(f);
    let result = false;
    if (curr >= minLevel) {
      const prev = getBassAt(f - 1);
      if (curr >= prev) {
        const baseline =
          (getBassAt(f - 3) + getBassAt(f - 4) + getBassAt(f - 5) + getBassAt(f - 6)) / 4;
        result = curr - baseline > minDelta;
      }
    }
    rawTransientCache.set(f, result);
    return result;
  };

  const isHitStart = (f: number): boolean => {
    if (!isRawTransient(f)) return false;
    for (let back = 1; back <= 18; back++) {
      if (isRawTransient(f - back)) return false;
    }
    return true;
  };

  let glitchIntensity = 0;
  if (isHitStart(audioFrame)) {
    glitchIntensity = 1.0;
  } else if (isHitStart(audioFrame - 1)) {
    glitchIntensity = 0.6;
  } else if (isHitStart(audioFrame - 2)) {
    glitchIntensity = 0.25;
  }
  glitchIntensity *= params.glitch_intensity / 100;
  const isGlitching = glitchIntensity > 0.01;

  const jitterX = isGlitching ? (random(`gx-${frame}`) - 0.5) * 20 * glitchIntensity : 0;
  const jitterY = isGlitching ? (random(`gy-${frame}`) - 0.5) * 8 * glitchIntensity : 0;
  const skewX = isGlitching ? (random(`sk-${frame}`) - 0.5) * 3.2 * glitchIntensity : 0;
  const barTop1 = Math.round(random(`b1-${frame}`) * 75);
  const barTop2 = Math.round(random(`b2-${frame}`) * 80);

  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#000' }}>
      <AbsoluteFill
        data-testid="glitch-content"
        style={{
          transform: isGlitching
            ? `translate(${jitterX.toFixed(2)}px, ${jitterY.toFixed(2)}px) skewX(${skewX.toFixed(2)}deg)`
            : undefined,
          filter: isGlitching
            ? `contrast(${(1 + 0.22 * glitchIntensity).toFixed(2)}) saturate(${(1 + 0.5 * glitchIntensity).toFixed(2)}) drop-shadow(${(-5 * glitchIntensity).toFixed(1)}px 0 0 rgba(255,0,85,0.65)) drop-shadow(${(5 * glitchIntensity).toFixed(1)}px 0 0 rgba(0,240,255,0.65))`
            : undefined,
          transformOrigin: 'center center',
        }}
      >
        {children}
      </AbsoluteFill>

      {isGlitching ? (
        <>
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: `${barTop1}%`,
              height: Math.round(14 * glitchIntensity),
              backgroundColor: `rgba(0, 240, 255, ${(0.22 * glitchIntensity).toFixed(2)})`,
              mixBlendMode: 'screen',
              pointerEvents: 'none',
            }}
          />
          <div
            style={{
              position: 'absolute',
              left: 0,
              right: 0,
              top: `${barTop2}%`,
              height: Math.round(8 * glitchIntensity),
              backgroundColor: `rgba(255, 0, 100, ${(0.24 * glitchIntensity).toFixed(2)})`,
              mixBlendMode: 'screen',
              pointerEvents: 'none',
            }}
          />
          <AbsoluteFill
            style={{
              background: `repeating-linear-gradient(0deg, rgba(255,255,255,${(0.06 * glitchIntensity).toFixed(3)}) 0px, rgba(255,255,255,${(0.06 * glitchIntensity).toFixed(3)}) 1px, transparent 1px, transparent 5px)`,
              pointerEvents: 'none',
            }}
          />
        </>
      ) : null}
    </AbsoluteFill>
  );
};
