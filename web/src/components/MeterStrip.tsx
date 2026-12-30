import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { createExternalStore } from '../state/externalStore';
import { useStudioStore } from '../state/useStudioStore';
import {
  IDLE_METER_SNAPSHOT,
  dbToSegments,
  sampleAudioMeter,
  type AudioMeterSnapshot,
} from '../utils/audioMeter';

import type { MixReading } from './SequenceMix';

const SEGMENTS = Array.from({ length: 22 }, (_, i) => i);

export function MeterStrip() {
  const { videoRef, isPlaying, activeSong, activePlaybackUrl } = useStudioStore();
  const [snap, setSnap] = useState<AudioMeterSnapshot>(IDLE_METER_SNAPSHOT);
  const [peakSegL, setPeakSegL] = useState(0);
  const [peakSegR, setPeakSegR] = useState(0);
  const [clipHold, setClipHold] = useState(false);

  const peakTimerRef = useRef<{ lAt: number; rAt: number; lVal: number; rVal: number; clipAt: number }>({
    lAt: 0,
    rAt: 0,
    lVal: 0,
    rVal: 0,
    clipAt: 0,
  });

  useEffect(() => {
    if (!isPlaying || !activePlaybackUrl) {
      setSnap(IDLE_METER_SNAPSHOT);
      setPeakSegL(0);
      setPeakSegR(0);
      setClipHold(false);
      return;
    }

    let rafId = 0;
    let lastTick = 0;
    let lastKey = '';
    const tick = () => {
      const now = performance.now();
      if (now - lastTick >= 50) {
        lastTick = now;
        const next = sampleAudioMeter(videoRef.current);
        const p = peakTimerRef.current;

        if (next.segmentsL >= p.lVal || now - p.lAt > 900) {
          p.lVal = next.segmentsL;
          p.lAt = now;
        }
        if (next.segmentsR >= p.rVal || now - p.rAt > 900) {
          p.rVal = next.segmentsR;
          p.rAt = now;
        }
        if (next.isClipping) {
          p.clipAt = now;
        }

        const nextClip = next.isClipping || now - p.clipAt < 1200;
        const lufsRound = next.active && next.hasSignal ? next.lufs.toFixed(1) : '-';
        const key = `${next.segmentsL}:${next.segmentsR}:${p.lVal}:${p.rVal}:${next.hasSignal ? 1 : 0}:${nextClip ? 1 : 0}:${lufsRound}`;
        if (key !== lastKey) {
          lastKey = key;
          setSnap(next);
          setPeakSegL(p.lVal);
          setPeakSegR(p.rVal);
          setClipHold(nextClip);
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying, activePlaybackUrl, videoRef]);

  const lufsText = snap.active && snap.hasSignal ? `${snap.lufs.toFixed(1)} LUFS` : '— LUFS';
  const normReady = Boolean(activeSong?.has_normalized);

  return <MeterDisplay
    left={snap.segmentsL}
    right={snap.segmentsR}
    peakLeft={peakSegL}
    peakRight={peakSegR}
    signal={snap.hasSignal}
    clipping={clipHold}
    status={<><span>{lufsText}</span><span className={normReady ? 'te-led green' : 'te-led off'} /><span>{normReady ? 'NORM READY' : 'RAW'}</span></>}
  />;
}

const noopSubscribe = () => () => {};
const getNullMix = () => null;

export function MixMeterStrip({ mix, mixStore }: {
  mix?: MixReading | null;
  mixStore?: ReturnType<typeof createExternalStore<MixReading | null>>;
}) {
  const storeMix = useSyncExternalStore(
    mixStore ? mixStore.subscribe : noopSubscribe,
    mixStore ? mixStore.getSnapshot : getNullMix,
  );
  const reading = mixStore ? storeMix : (mix ?? null);
  return <MeterDisplay
    left={dbToSegments(reading?.left ?? -60)}
    right={dbToSegments(reading?.right ?? -60)}
    signal={Boolean(reading && (reading.left > -60 || reading.right > -60))}
    clipping={reading?.clip ?? false}
    status={<span>{reading ? 'MIX · dBFS' : 'MIX · —'}</span>}
  />;
}

function MeterDisplay({ left, right, peakLeft = 0, peakRight = 0, signal, clipping, status }: {
  left: number;
  right: number;
  peakLeft?: number;
  peakRight?: number;
  signal: boolean;
  clipping: boolean;
  status: ReactNode;
}) {
  return (
    <div className="meter-strip" data-testid="meter-strip">
      <div className="meter-leds">
        <span className="meter-led-tag">
          <span className={signal ? 'te-led green' : 'te-led off'} />
          SIG
        </span>
        <span className="meter-led-tag">
          <span className={clipping ? 'te-led red' : 'te-led off'} />
          CLIP
        </span>
      </div>

      <div className="meter-bars" data-control-tooltip="电平刻度：−60 至 +6 dBFS">
        {([[left, peakLeft, 'L'], [right, peakRight, 'R']] as const).map(([level, peak, channel]) => (
          <div key={channel} className="meter-ch-row">
            <span className="meter-ch-label">{channel}</span>
            <div className="meter-seg-row">
              {SEGMENTS.map(idx => {
                const lit = idx < level;
                const peakMark = !lit && idx === peak - 1;
                const zone = idx >= 20 ? ' hot' : idx >= 16 ? ' mid' : '';
                return <span key={idx} className={`meter-seg${zone}${lit ? ' lit' : ''}${peakMark ? ' peak' : ''}`} />;
              })}
            </div>
          </div>
        ))}

      </div>

      <div className="meter-status">{status}</div>
    </div>
  );
}
