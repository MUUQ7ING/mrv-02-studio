import React, { useMemo } from 'react';
import { Audio, Sequence } from 'remotion';
import type { PlaylistConfig } from '../types';
import type { ExpandedSegment } from '../utils/segments';
import { resolveAssetUrl } from '../utils/time';

export interface TransitionSfxLayerProps {
  segments: ExpandedSegment[];
  playlist: PlaylistConfig;
  fps: number;
  mediaBaseUrl?: string;
}

/** Default SFX level: -12 dB (~0.251 linear) to sit cleanly under vocals. */
export const DEFAULT_SFX_VOLUME = 0.25;

/** Nominal durations (seconds) of the generated SFX assets in remotion/public/sfx/. */
export const SFX_DURATION_SEC = {
  whoosh: 0.7,
  riser: 2.0,
  impact: 0.8,
} as const;

interface SfxEvent {
  key: string;
  src: string;
  from: number;
  durationInFrames: number;
  startFrom?: number;
  volume: number;
}

const makeSfxVolume = (baseVolume: number, durationInFrames: number, fadeOutFrames: number) => {
  return (frame: number): number => {
    if (fadeOutFrames <= 0 || durationInFrames <= fadeOutFrames) {
      return baseVolume;
    }
    const remaining = durationInFrames - 1 - frame;
    if (remaining < fadeOutFrames) {
      const t = Math.max(0, Math.min(1, remaining / fadeOutFrames));
      return baseVolume * t;
    }
    return baseVolume;
  };
};

export const TransitionSfxLayer: React.FC<TransitionSfxLayerProps> = ({
  segments,
  playlist,
  fps,
  mediaBaseUrl,
}) => {
  const sfxMode = playlist.transition?.sfx ?? 'none';

  const events = useMemo<SfxEvent[]>(() => {
    if (sfxMode === 'none') return [];
    const safeFps = Math.max(1, fps);
    const whooshUrl = resolveAssetUrl('sfx/whoosh.m4a', mediaBaseUrl);
    const riserUrl = resolveAssetUrl('sfx/riser.m4a', mediaBaseUrl);
    const impactUrl = resolveAssetUrl('sfx/impact.m4a', mediaBaseUrl);

    const whooshFrames = Math.max(1, Math.round(SFX_DURATION_SEC.whoosh * safeFps));
    const riserAssetFrames = Math.max(1, Math.round(SFX_DURATION_SEC.riser * safeFps));
    const impactFrames = Math.max(1, Math.round(SFX_DURATION_SEC.impact * safeFps));

    const list: SfxEvent[] = [];

    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i];
      const next = segments[i + 1];
      if (!next || next.songIndex === seg.songIndex) continue;
      if (seg.blackAfterFrames > 0 || seg.revealFrame === null) continue;

      const revealFrame = Math.max(0, Math.round(seg.revealFrame));

      if (sfxMode === 'whoosh') {
        const half = Math.round(whooshFrames / 2);
        const rawFrom = revealFrame - half;
        const from = Math.max(0, rawFrom);
        const trimStart = Math.max(0, -rawFrom);
        const dur = Math.max(1, whooshFrames - trimStart);
        list.push({
          key: `whoosh-${i}-${revealFrame}`,
          src: whooshUrl,
          from,
          durationInFrames: dur,
          startFrom: trimStart > 0 ? trimStart : undefined,
          volume: DEFAULT_SFX_VOLUME,
        });
      } else if (sfxMode === 'riser_impact') {
        // Riser: starts 1 bar (4 beats) before revealFrame, ending right at revealFrame.
        const barSec =
          seg.outgoingBpm && seg.outgoingBpm > 0
            ? (4 * 60) / seg.outgoingBpm
            : SFX_DURATION_SEC.riser;
        const desiredRiserFrames = Math.max(
          1,
          Math.min(riserAssetFrames, Math.round(barSec * safeFps)),
        );
        const rawRiserFrom = revealFrame - desiredRiserFrames;
        const riserFrom = Math.max(0, rawRiserFrom);
        const riserDuration = Math.max(1, revealFrame - riserFrom);
        if (riserDuration > 0) {
          // Align the tail of the riser asset with revealFrame so the sweep peaks at impact.
          const riserStartFrom = Math.max(0, riserAssetFrames - riserDuration);
          list.push({
            key: `riser-${i}-${revealFrame}`,
            src: riserUrl,
            from: riserFrom,
            durationInFrames: riserDuration,
            startFrom: riserStartFrom > 0 ? riserStartFrom : undefined,
            volume: DEFAULT_SFX_VOLUME * 0.9,
          });
        }

        // Impact: hits right on revealFrame.
        list.push({
          key: `impact-${i}-${revealFrame}`,
          src: impactUrl,
          from: revealFrame,
          durationInFrames: impactFrames,
          volume: DEFAULT_SFX_VOLUME,
        });
      }
    }

    return list;
  }, [segments, sfxMode, fps, mediaBaseUrl]);

  if (sfxMode === 'none' || events.length === 0) {
    return null;
  }

  const fadeOutFrames = Math.max(1, Math.round(0.05 * Math.max(1, fps)));

  return (
    <>
      {events.map((ev) => (
        <Sequence
          key={ev.key}
          from={ev.from}
          durationInFrames={ev.durationInFrames}
          layout="none"
        >
          <Audio
            src={ev.src}
            startFrom={ev.startFrom}
            volume={makeSfxVolume(ev.volume, ev.durationInFrames, fadeOutFrames)}
          />
        </Sequence>
      ))}
    </>
  );
};
