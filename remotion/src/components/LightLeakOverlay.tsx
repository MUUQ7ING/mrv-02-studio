import React from 'react';
import { lightLeak } from '@remotion/effects/light-leak';
import { AbsoluteFill, interpolate, Solid, useCurrentFrame, useVideoConfig } from 'remotion';

interface LightLeakOverlayProps {
  seed?: number;
  hueShift?: number;
  targetColor?: string;
  targetColors?: Array<string | undefined>;
}

const LIGHT_LEAK_BASE_HUE = 32;

function parseChromaticHueShift(hex?: string): number | null {
  if (!hex || typeof hex !== 'string') return null;
  const normalized = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(normalized)) return null;

  const r = parseInt(normalized.slice(0, 2), 16) / 255;
  const g = parseInt(normalized.slice(2, 4), 16) / 255;
  const b = parseInt(normalized.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  // Near-neutral/grayscale or near-black colors have unreliable hue
  if (delta < 0.04 || max < 0.05) return null;

  let hue = 0;
  if (max === r) {
    hue = ((g - b) / delta) % 6;
  } else if (max === g) {
    hue = (b - r) / delta + 2;
  } else {
    hue = (r - g) / delta + 4;
  }
  const hueDeg = ((hue * 60) % 360 + 360) % 360;
  return Math.round(((hueDeg - LIGHT_LEAK_BASE_HUE) % 360 + 360) % 360);
}

export function hexToLightLeakHueShift(hex?: string, fallbackHueShift = 0): number {
  const parsed = parseChromaticHueShift(hex);
  return parsed !== null ? parsed : fallbackHueShift;
}

export const LightLeakOverlay: React.FC<LightLeakOverlayProps> = ({
  seed = 2,
  hueShift = 0,
  targetColor,
  targetColors,
}) => {
  const frame = useCurrentFrame();
  const { durationInFrames, height, width } = useVideoConfig();
  const candidates = targetColors && targetColors.length > 0 ? targetColors : [targetColor];
  let resolvedHueShift = hueShift;
  for (const hex of candidates) {
    const parsed = parseChromaticHueShift(hex);
    if (parsed !== null) {
      resolvedHueShift = parsed;
      break;
    }
  }

  return (
    <AbsoluteFill style={{ mixBlendMode: 'screen', pointerEvents: 'none' }}>
      <Solid
        width={width}
        height={height}
        style={{ mixBlendMode: 'screen' }}
        effects={[
          lightLeak({
            seed,
            hueShift: resolvedHueShift,
            progress: interpolate(frame, [0, Math.max(1, durationInFrames - 1)], [0, 1], {
              extrapolateLeft: 'clamp',
              extrapolateRight: 'clamp',
            }),
          }),
        ]}
      />
    </AbsoluteFill>
  );
};
