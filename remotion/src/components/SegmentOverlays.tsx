import React from 'react';
import { AbsoluteFill, Img, OffthreadVideo, Sequence, interpolate, useVideoConfig } from 'remotion';
import { Gif } from '@remotion/gif';
import type { FrameSpan, TimedOverlay, TimedWarning } from '../utils/segments';
import { resolveAssetUrl } from '../utils/time';

export const isActiveSpan = (span: FrameSpan, frame: number) => frame >= span.from && frame < span.to;

export function spanFade(span: FrameSpan, frame: number, fadeFrames: number): number {
  if (!isActiveSpan(span, frame)) return 0;
  const fade = Math.min(fadeFrames, Math.floor((span.to - span.from - 1) / 3));
  return fade ? Math.min(1, (frame - span.from) / fade, (span.to - 1 - frame) / fade) : 1;
}

export const MediaLayers: React.FC<{
  overlays: TimedOverlay[];
  frame: number;
  mediaBaseUrl?: string;
}> = ({ overlays, frame, mediaBaseUrl }) => {
  const { width, height, fps } = useVideoConfig();
  return <>
    {overlays.map(({ from, to, layer }, index) => {
      if (layer.kind === 'blur' || !layer.path || frame < from || frame >= to) return null;
      const src = resolveAssetUrl(layer.path, mediaBaseUrl);
      const fadeInFrames = layer.kind === 'image' ? Math.min(Math.round(fps * 0.4), Math.floor((to - from) / 3)) : 0;
      const fadeOutFrames = Math.min(Math.round(fps * 0.35), Math.floor((to - from) / 3));
      const enterOpacity = fadeInFrames > 0 ? Math.max(0, Math.min(1, (frame - from) / fadeInFrames)) : 1;
      const exitOpacity = fadeOutFrames > 0 ? Math.max(0, Math.min(1, (to - frame) / fadeOutFrames)) : 1;
      const baseStyle: React.CSSProperties = layer.full
        ? { width: '100%', height: '100%', objectFit: 'cover' }
        : { position: 'absolute', left: `${layer.x ?? 50}%`, top: `${layer.y ?? 50}%`,
          width: `${layer.width ?? 45}%`, maxHeight: '100%', objectFit: 'contain', transform: 'translate(-50%, -50%)' };
      const style: React.CSSProperties = { ...baseStyle, opacity: Math.min(enterOpacity, exitOpacity) };
      return (
        <Sequence key={`${index}:${layer.path}`} from={from} durationInFrames={to - from}>
          {layer.kind === 'gif' ? <Gif src={src} fit={layer.full ? 'cover' : 'contain'} width={layer.full ? width : Math.round(width * (layer.width ?? 45) / 100)}
              height={layer.full ? height : Math.round(height * (layer.width ?? 45) / 100)}
              style={layer.full ? style : { ...style, height: `${layer.width ?? 45}%` }} />
            : layer.kind === 'video' ? <OffthreadVideo src={src} muted style={style} />
            : <Img src={src} style={style} />}
        </Sequence>
      );
    })}
  </>;
};

export const WarningOverlay: React.FC<{ effect: TimedWarning; frame: number; fps: number }> = ({ effect, frame, fps }) => {
  const opacity = spanFade(effect, frame, Math.round(fps * 0.18));
  if (!opacity) return null;
  const center = effect.warning.style === 'center';
  return (
    <AbsoluteFill style={{
      opacity, alignItems: center ? 'center' : 'flex-start', justifyContent: center ? 'center' : 'flex-start',
      padding: center ? '8%' : '9% 3% 0', pointerEvents: 'none',
    }}>
      <div style={{
        maxWidth: '90%', padding: center ? '0.24em 0.6em' : '0.35em 0.75em',
        background: '#211600', borderLeft: '0.18em solid #ffb93f', color: '#ffdc88',
        font: `800 ${center ? 82 : 35}px "Noto Sans SC", system-ui, sans-serif`,
        letterSpacing: '0.07em', overflowWrap: 'anywhere', textAlign: center ? 'center' : 'left',
      }}>
        {effect.warning.text}
      </div>
    </AbsoluteFill>
  );
};

export type WakeStyle = 'none' | 'eye_open' | 'flash_wake' | 'light_rise';

export function computeWakeEnvelope(style: WakeStyle | undefined, frame: number, fps: number) {
  if (!style || style === 'none') {
    return { blur: 0, dim: 0, scale: 1 };
  }
  const t = frame / Math.max(1, fps);
  if (style === 'eye_open') {
    if (t >= 2.0) return { blur: 0, dim: 0, scale: 1 };
    const blur = interpolate(t, [0, 0.45, 0.7, 1.85], [26, 16, 20, 0], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const scale = interpolate(t, [0, 1.85], [1.04, 1], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    return { blur, dim: 0, scale };
  }
  if (style === 'flash_wake') {
    if (t >= 1.5) return { blur: 0, dim: 0, scale: 1 };
    const blur = interpolate(t, [0, 0.3, 1.35], [18, 12, 0], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const scale = interpolate(t, [0, 1.4], [1.06, 1], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    return { blur, dim: 0, scale };
  }
  if (t >= 2.3) return { blur: 0, dim: 0, scale: 1 };
  const blur = interpolate(t, [0, 2.2], [32, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const dim = interpolate(t, [0, 1.9], [0.92, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const scale = interpolate(t, [0, 2.2], [1.04, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  return { blur, dim, scale };
}

export const WakeOverlay: React.FC<{ style?: WakeStyle; frame: number; fps: number }> = ({ style, frame, fps }) => {
  if (!style || style === 'none') return null;
  const t = frame / Math.max(1, fps);

  if (style === 'eye_open') {
    if (t >= 1.85) return null;
    const open = interpolate(t, [0, 0.44, 0.62, 1.48], [0, 0.42, 0.12, 1.15], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    const lidPct = Math.max(0, 52 - open * 52);
    const glare = interpolate(t, [0, 0.35, 1.35], [0.34, 0.24, 0], {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
    return (
      <AbsoluteFill data-testid="wake-overlay" data-wake-style="eye_open" style={{ pointerEvents: 'none', overflow: 'hidden' }}>
        {glare > 0.005 && (
          <AbsoluteFill
            style={{
              background: 'radial-gradient(ellipse at 50% 50%, rgba(255, 255, 255, 0.95) 0%, rgba(220, 238, 255, 0.45) 55%, rgba(255, 255, 255, 0) 100%)',
              opacity: glare,
              mixBlendMode: 'screen',
            }}
          />
        )}
        {lidPct > 0.2 && (
          <>
            <div
              style={{
                position: 'absolute',
                left: '-8%',
                right: '-8%',
                top: '-6%',
                height: `${lidPct + 10}%`,
                background: 'linear-gradient(to bottom, #000000 0%, #000000 72%, rgba(0, 0, 0, 0) 100%)',
                borderBottomLeftRadius: '50% 24%',
                borderBottomRightRadius: '50% 24%',
                filter: 'blur(12px)',
              }}
            />
            <div
              style={{
                position: 'absolute',
                left: '-8%',
                right: '-8%',
                bottom: '-6%',
                height: `${lidPct + 10}%`,
                background: 'linear-gradient(to top, #000000 0%, #000000 72%, rgba(0, 0, 0, 0) 100%)',
                borderTopLeftRadius: '50% 24%',
                borderTopRightRadius: '50% 24%',
                filter: 'blur(12px)',
              }}
            />
          </>
        )}
      </AbsoluteFill>
    );
  }

  if (style === 'flash_wake') {
    if (t >= 1.35) return null;
    const progress = Math.min(1, t / 1.25);
    const alpha = Math.pow(1 - progress, 2.4) * 0.96;
    if (alpha <= 0.004) return null;
    return (
      <AbsoluteFill
        data-testid="wake-overlay"
        data-wake-style="flash_wake"
        style={{
          pointerEvents: 'none',
          background: 'radial-gradient(circle at 50% 50%, rgba(255, 255, 255, 1) 0%, rgba(235, 245, 255, 0.92) 55%, rgba(255, 255, 255, 0.78) 100%)',
          opacity: alpha,
        }}
      />
    );
  }

  return null;
};
