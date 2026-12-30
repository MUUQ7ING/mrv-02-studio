import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AbsoluteFill, Img, useCurrentFrame, useDelayRender, useVideoConfig } from 'remotion';
import { useAudioAnalysisContext, useIsCompactPreview } from '../utils/audioAnalysisContext';
import { useBeatMap } from '../utils/beatMapContext';
import { loadCoverField, type CoverField } from '../utils/coverField';
import {
  buildFlowTimeline,
  computeFluidLevels,
  flowDistance,
  levelsPending,
} from '../utils/fluidMotion';
import { drawFluid } from '../utils/fluidRenderer';
import type { ResolvedVisualParams } from '../utils/visualParams';

/** The fluid has no fine detail, so the windowed preview can draw it at half size. */
const COMPACT_FLUID_SCALE = 0.5;

interface FluidBackdropProps {
  coverUrl: string;
  startSec: number;
  params: ResolvedVisualParams;
  /** Darkens (negative) or lightens the backdrop to suit what stands on it. */
  lift?: number;
}

type LoadedCover = { url: string; field: CoverField | null };

/** Apple Music style backdrop: enlarged copies of the cover drifting out of focus, with the beat pulling focus. */
export const FluidBackdrop: React.FC<FluidBackdropProps> = ({ coverUrl, startSec, params, lift = 0 }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const isCompactPreview = useIsCompactPreview();
  const audio = useAudioAnalysisContext();
  const beatMap = useBeatMap();
  const { delayRender, continueRender } = useDelayRender();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [cover, setCover] = useState<LoadedCover | null>(null);
  const [unsupported, setUnsupported] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const handle = delayRender('Loading cover colors for the fluid backdrop');
    loadCoverField(coverUrl)
      .then((field) => { if (!cancelled) setCover({ url: coverUrl, field }); })
      .catch(() => { if (!cancelled) setCover({ url: coverUrl, field: null }); })
      .finally(() => continueRender(handle));
    return () => {
      cancelled = true;
      continueRender(handle);
    };
  }, [coverUrl, delayRender, continueRender]);

  const sourceSec = startSec + frame / fps;
  const react = params.fluid_react / 100;
  const timeline = useMemo(() => buildFlowTimeline(beatMap), [beatMap]);

  const audioPending = levelsPending(audio);
  useLayoutEffect(() => {
    if (!audioPending) return;
    const handle = delayRender('Loading the audio around this frame for the fluid backdrop');
    return () => continueRender(handle);
  }, [audioPending, delayRender, continueRender]);

  const current = cover?.url === coverUrl ? cover : null;
  const field = current?.field ?? null;
  const scale = isCompactPreview ? COMPACT_FLUID_SCALE : 1;

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !field) return;
    const raw = computeFluidLevels(audio, timeline, sourceSec, fps);
    try {
      drawFluid(canvas, {
        field,
        flow: flowDistance(sourceSec, timeline, react) * (params.fluid_speed / 100),
        levels: {
          beat: raw.beat * react,
          bass: raw.bass * react,
          high: raw.high * react,
          energy: raw.energy * react,
        },
        saturation: params.fluid_saturation / 100,
        brightness: params.fluid_brightness / 100,
        lift,
        ditherSeed: frame % 64,
      });
    } catch (error) {
      console.warn('Fluid backdrop falls back to a blurred cover', error);
      setUnsupported(true);
    }
  });

  // Covers served without CORS headers can be shown but not used as a texture, and some machines have no WebGL2.
  if (unsupported || (current && !field)) {
    return (
      <AbsoluteFill data-testid="fluid-backdrop-fallback" style={{ overflow: 'hidden' }}>
        <Img
          src={coverUrl}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            transform: 'scale(1.2)',
            filter: `blur(64px) saturate(${(1.4 * params.fluid_saturation / 100).toFixed(2)}) brightness(${(0.6 * params.fluid_brightness / 100).toFixed(2)})`,
          }}
        />
      </AbsoluteFill>
    );
  }

  return (
    <AbsoluteFill data-testid="fluid-backdrop">
      <canvas
        ref={canvasRef}
        width={Math.max(1, Math.round(width * scale))}
        height={Math.max(1, Math.round(height * scale))}
        style={{ width: '100%', height: '100%' }}
      />
    </AbsoluteFill>
  );
};
