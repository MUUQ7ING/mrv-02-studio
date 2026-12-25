import React from 'react';
import { AbsoluteFill, useVideoConfig } from 'remotion';
import type { LyricLine } from '../types';
import { visualWidth } from '../utils/time';
import { buildWordsFromLine, clamp01 } from './FlowLyricsStage';

const ramp = (value: number) => {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
};

export function lyricGlowEnvelope(frame: number, frames: number, fps: number) {
  if (frames <= 0 || frame >= frames) return 0;
  const fade = Math.max(1, Math.min(Math.round(fps * 0.45), Math.floor(frames / 3)));
  return ramp((frames - frame) / fade);
}

export const LyricGlowTransition: React.FC<{
  frame: number;
  frames: number;
  opacity: number;
  lines?: LyricLine[];
  lineIndex: number;
  sourceSec: number;
}> = ({ frame, frames, opacity, lines, lineIndex, sourceSec }) => {
  const { fps, width, height } = useVideoConfig();
  const fadeIn = Math.max(1, Math.min(Math.round(fps * 0.35), Math.floor(frames / 3)));
  const arrival = ramp(frame / fadeIn);
  const darkness = (1 - arrival * 0.25) * opacity;
  const line = lines?.[lineIndex];
  const nextStart = lines?.[lineIndex + 1]?.time;
  const lineEnd = line?.end ?? nextStart ?? (line ? line.time + 5 : 0);
  const words = line && line.orig?.trim() && sourceSec < lineEnd
    ? buildWordsFromLine(line, nextStart ?? lineEnd)
    : [];
  const size = Math.min(height * 0.092, width * 0.045, width * 1.5 / Math.max(1, line ? visualWidth(line.orig) : 1));
  const wordProgress = words.map(word => ramp((sourceSec - word.startSec + 0.04) / 0.25));
  const light = Math.max(0, ...wordProgress);

  return (
    <AbsoluteFill data-lyric-glow="" style={{ pointerEvents: 'none', overflow: 'hidden' }}>
      <AbsoluteFill style={{ backgroundColor: '#000', opacity: darkness }} />
      {light > 0 && (
        <AbsoluteFill
          style={{ justifyContent: 'center', alignItems: 'center', opacity: opacity * arrival }}
        >
          <AbsoluteFill style={{
            opacity: light * 0.82,
            background: [
              'radial-gradient(ellipse 41% 8% at 50% 50%, #91bdff55, transparent 88%)',
              'radial-gradient(ellipse 50% 1.6% at 50% 49%, #d1eaff63, transparent 95%)',
              'radial-gradient(ellipse 48% 0.55% at 48% 51%, #c0dbff61, transparent 97%)',
              'radial-gradient(ellipse 36% 1.3% at 52% 54%, #84b6ed48, transparent 96%)',
              'radial-gradient(ellipse 33% 16% at 50% 50%, #2b54854a, transparent 93%)',
            ].join(','),
          }} />
          <div data-lyric-glow-copy="" style={{
            position: 'relative', display: 'flex', flexWrap: 'wrap', justifyContent: 'center',
            alignItems: 'baseline', maxWidth: '86%', gap: '0.06em',
            fontFamily: '"Noto Serif SC", "Songti SC", "Source Han Serif SC", SimSun, Georgia, serif',
            fontSize: size, lineHeight: 1.25, fontWeight: 700, letterSpacing: '0.09em',
            color: '#f2f8ff', textAlign: 'center',
          }}>
            {words.map((word, index) => {
              const progress = wordProgress[index];
              const pulse = ramp(1 - Math.max(0, sourceSec - word.endSec) / 0.75);
              return (
                <span key={index} style={{
                  display: 'inline-block', whiteSpace: 'pre', opacity: progress,
                  transform: `translate(${(1 - progress) * size * 0.22}px, ${(1 - progress) * size * 0.12}px) scale(${0.85 + progress * 0.15})`,
                  filter: progress < 1 ? `blur(${(1 - progress) * size * 0.065}px)` : undefined,
                  textShadow: `0 0 ${size * (0.09 + pulse * 0.12)}px #e0efff, 0 0 ${size * 0.52}px #8bbfff, 0 0 ${size * 0.92}px #426da8`,
                }}>
                  {word.text}{word.hasTrailingSpace ? ' ' : ''}
                </span>
              );
            })}
          </div>
        </AbsoluteFill>
      )}
    </AbsoluteFill>
  );
};
