import { useEffect, useMemo, useRef, useState } from 'react';
import { loadPreviewWaveform, type PreviewWaveform } from '../api/client';
import type { BeatMap } from '../types/studio';

interface TapeWaveformProps {
  index: number;
  mediaUrl: string;
  duration: number;
  beatMap?: BeatMap | null;
  viewStart?: number;
  viewEnd?: number;
  /** When set, beat/downbeat lines render only inside this [start, end] clip range (and only when zoomed in). */
  beatClipRange?: { start: number; end: number } | null;
  showBeatLines?: boolean;
  onWaveformDuration?: (duration: number) => void;
}

export interface WaveformSpan {
  start: number;
  end: number;
  sourceStart: number;
  waveform: PreviewWaveform;
}

export function TapeWaveformDisplay({
  spans,
  duration,
  loading,
  testId,
  beatMap,
  beatOffsetSec = 0,
  beatClipRange = null,
  showBeatLines = true,
}: {
  spans: WaveformSpan[];
  duration: number;
  loading: boolean;
  testId: string;
  beatMap?: BeatMap | null;
  beatOffsetSec?: number;
  beatClipRange?: { start: number; end: number } | null;
  showBeatLines?: boolean;
}) {
  const bounds = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ columns: 0, widthPx: 0 });
  const { columns, widthPx } = size;

  useEffect(() => {
    const element = bounds.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      const widthPx = entry.contentRect.width;
      setSize({ columns: Math.max(1, Math.floor(widthPx / 1.5)), widthPx });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const drawing = useMemo(() => {
    if (!columns || duration <= 0 || !spans.length) return null;
    const step = duration / columns;
    const samples = Array.from({ length: columns }, () => ({ min: 1, max: -1, energy: 0, rmsTime: 0 }));
    let peakMax = 0;
    for (const { start, end, sourceStart, waveform } of spans) {
      const binSize = waveform.bin_seconds;
      if (!(binSize > 0)) continue;
      const from = Math.max(0, Math.floor(start / step));
      const to = Math.min(columns, Math.ceil(end / step));
      for (let column = from; column < to; column += 1) {
        const low = sourceStart + Math.max(0, column * step - start);
        const high = Math.min(waveform.duration, sourceStart + Math.min(end - start, (column + 1) * step - start));
        const first = Math.max(0, Math.floor(low / binSize));
        const last = Math.min(waveform.bins.length, Math.ceil(high / binSize));
        const sample = samples[column];
        for (let bin = first; bin < last; bin += 1) {
          const overlap = Math.min(high, (bin + 1) * binSize) - Math.max(low, bin * binSize);
          if (overlap <= 0) continue;
          const [min, max, rms] = waveform.bins[bin];
          sample.min = Math.min(sample.min, min);
          sample.max = Math.max(sample.max, max);
          if (rms !== null) {
            sample.energy += rms * rms * overlap;
            sample.rmsTime += overlap;
          }
        }
        if (sample.max >= sample.min) {
          const absPeak = Math.max(Math.abs(sample.max), Math.abs(sample.min));
          if (absPeak > peakMax) peakMax = absPeak;
        }
      }
    }

    // Auto-normalize to visible peak (floor 0.08 so silence doesn't amplify noise)
    const gain = 18.5 / Math.max(0.08, peakMax);
    const rmsNormDenom = Math.max(0.08, peakMax);

    const peaks: string[] = [];
    const rms: string[] = [];
    const gaps: string[] = [];
    samples.forEach((sample, column) => {
      const x = ((column + 0.5) * 1000 / columns).toFixed(2);
      if (sample.max < sample.min) {
        gaps.push(`M${x},20V21`);
        return;
      }
      const topY = Math.max(1.2, 20 - sample.max * gain);
      const botY = Math.min(38.8, 20 - sample.min * gain);
      peaks.push(`M${x},${topY.toFixed(2)}V${botY.toFixed(2)}`);
      if (sample.rmsTime) {
        const rawRms = Math.sqrt(sample.energy / sample.rmsTime);
        const shaped = Math.pow(Math.min(1, rawRms / rmsNormDenom), 1.35);
        const level = Math.max(0.4, shaped * 17.5);
        rms.push(`M${x},${(20 - level).toFixed(2)}V${(20 + level).toFixed(2)}`);
      }
    });
    return peaks.length ? { peaks: peaks.join(' '), rms: rms.join(' '), gaps: gaps.join(' ') } : null;
  }, [spans, columns, duration]);

  const beatGrid = useMemo(() => {
    if (!beatMap || duration <= 0 || widthPx <= 0) return null;
    const beats = Array.isArray(beatMap.beats) ? beatMap.beats : [];
    const downbeats = Array.isArray(beatMap.downbeats) ? beatMap.downbeats : [];
    const phrases = Array.isArray(beatMap.phrases) ? beatMap.phrases : [];
    const highlights = Array.isArray(beatMap.highlights) ? beatMap.highlights : [];
    const drops = highlights.length > 0
      ? highlights.map(h => h.start)
      : (Array.isArray(beatMap.drops) ? beatMap.drops : []);
    if (!beats.length && !downbeats.length && !phrases.length && !drops.length) return null;

    const secPerBeat = beatMap.bpm > 0
      ? 60 / beatMap.bpm
      : beats.length >= 2
        ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1)
        : 0;
    const pxPerBeat = secPerBeat > 0 ? (secPerBeat / duration) * widthPx : 0;
    const pxPerBar = pxPerBeat * (beatMap.beats_per_bar || 4);
    const clipLo = beatClipRange ? beatClipRange.start : -Infinity;
    const clipHi = beatClipRange ? beatClipRange.end : Infinity;
    const drawLines = showBeatLines && pxPerBar >= 8;
    const showRegularBeats = drawLines && pxPerBeat >= 6;

    const downbeatKeys = new Set(downbeats.map(t => Math.round(t * 100)));
    const beatHalfW = Math.max(1.2, (2.2 / widthPx) * 1000);
    const downbeatHalfW = Math.max(1.8, (3.4 / widthPx) * 1000);

    const regularPaths: string[] = [];
    if (showRegularBeats) {
      for (const t of beats) {
        if (t < clipLo || t > clipHi) continue;
        const rel = t - beatOffsetSec;
        if (rel < 0 || rel > duration) continue;
        const key = Math.round(t * 100);
        if (downbeatKeys.has(key) || downbeatKeys.has(key - 1) || downbeatKeys.has(key + 1)) continue;
        const x = (rel / duration) * 1000;
        regularPaths.push(`M${(x - beatHalfW).toFixed(2)},40L${(x + beatHalfW).toFixed(2)},40L${x.toFixed(2)},36.2Z`);
      }
    }

    const downbeatPaths: string[] = [];
    if (drawLines) {
      for (const t of downbeats) {
        if (t < clipLo || t > clipHi) continue;
        const rel = t - beatOffsetSec;
        if (rel < 0 || rel > duration) continue;
        const x = (rel / duration) * 1000;
        downbeatPaths.push(`M${(x - downbeatHalfW).toFixed(2)},40L${(x + downbeatHalfW).toFixed(2)},40L${x.toFixed(2)},34.2Z`);
      }
    }

    const phraseBands: Array<{ x: number; width: number; alt: boolean }> = [];

    const halfW = Math.max(1.5, (3.5 / widthPx) * 1000);
    const dropPaths: string[] = [];
    for (const t of drops) {
      const rel = t - beatOffsetSec;
      if (rel < 0 || rel > duration) continue;
      const x = (rel / duration) * 1000;
      dropPaths.push(`M${(x - halfW).toFixed(2)},0L${(x + halfW).toFixed(2)},0L${x.toFixed(2)},5.5Z`);
    }

    if (!regularPaths.length && !downbeatPaths.length && !phraseBands.length && !dropPaths.length) {
      return null;
    }

    return {
      beats: regularPaths.join(' '),
      downbeats: downbeatPaths.join(' '),
      phraseBands,
      drops: dropPaths.join(' '),
    };
  }, [beatClipRange, beatMap, beatOffsetSec, duration, showBeatLines, widthPx]);

  const state = drawing ? 'ready' : loading ? 'loading' : 'empty';
  return (
    <div className="tape-waveform" ref={bounds} data-testid={testId} data-state={state} aria-hidden="true">
      {drawing ? (
        <svg viewBox="0 0 1000 40" preserveAspectRatio="none">
          {beatGrid && (
            <g className="tape-beat-grid" data-testid="tape-beat-grid">
              {beatGrid.phraseBands.map((band, i) => (
                <rect
                  key={i}
                  className={band.alt ? 'beat-grid-phrase alt' : 'beat-grid-phrase'}
                  x={band.x}
                  y={0}
                  width={band.width}
                  height={40}
                />
              ))}
              {beatGrid.beats && <path className="beat-grid-beats" d={beatGrid.beats} />}
              {beatGrid.downbeats && <path className="beat-grid-downbeats" d={beatGrid.downbeats} />}
              {beatGrid.drops && <path className="beat-grid-drops" d={beatGrid.drops} />}
            </g>
          )}
          <path className="tape-waveform-peaks" d={drawing.peaks} />
          <path d={drawing.rms} />
          <path className="tape-waveform-gaps" d={drawing.gaps} />
        </svg>
      ) : (
        <>
          {beatGrid && (
            <svg className="tape-beat-grid-overlay" viewBox="0 0 1000 40" preserveAspectRatio="none" data-testid="tape-beat-grid">
              {beatGrid.phraseBands.map((band, i) => (
                <rect
                  key={i}
                  className={band.alt ? 'beat-grid-phrase alt' : 'beat-grid-phrase'}
                  x={band.x}
                  y={0}
                  width={band.width}
                  height={40}
                />
              ))}
              {beatGrid.beats && <path className="beat-grid-beats" d={beatGrid.beats} />}
              {beatGrid.downbeats && <path className="beat-grid-downbeats" d={beatGrid.downbeats} />}
              {beatGrid.drops && <path className="beat-grid-drops" d={beatGrid.drops} />}
            </svg>
          )}
          <span>{loading ? 'Reading audio…' : 'No waveform'}</span>
        </>
      )}
    </div>
  );
}

export function TapeWaveform({
  index,
  mediaUrl,
  duration,
  beatMap,
  viewStart,
  viewEnd,
  beatClipRange,
  showBeatLines = true,
  onWaveformDuration,
}: TapeWaveformProps) {
  const [result, setResult] = useState<{ key: string; waveform: PreviewWaveform | null }>();
  const onWaveformDurationRef = useRef(onWaveformDuration);
  onWaveformDurationRef.current = onWaveformDuration;
  const key = `${index}:${mediaUrl}`;
  const current = result?.key === key ? result : undefined;
  const effectiveDuration = duration > 0 ? duration : (current?.waveform?.duration ?? 0);
  const winStart = viewStart !== undefined ? Math.max(0, viewStart) : 0;
  const winEnd = viewEnd !== undefined && duration > 0
    ? Math.max(winStart + 0.1, viewEnd)
    : effectiveDuration;
  const winDuration = Math.max(0, winEnd - winStart);

  useEffect(() => {
    if (!mediaUrl) return;
    const controller = new AbortController();
    loadPreviewWaveform(index, controller.signal)
      .catch(() => null)
      .then(waveform => {
        if (!controller.signal.aborted) {
          setResult({ key, waveform });
          if (waveform && waveform.duration > 0) {
            onWaveformDurationRef.current?.(waveform.duration);
          }
        }
      });
    return () => controller.abort();
  }, [index, key, mediaUrl]);

  const spans = useMemo(() => {
    if (!current?.waveform?.bins.length || winDuration <= 0) return [];
    const availEnd = Math.min(winEnd, current.waveform.duration);
    if (availEnd <= winStart) return [];
    return [{ start: 0, end: availEnd - winStart, sourceStart: winStart, waveform: current.waveform }];
  }, [current, winDuration, winEnd, winStart]);

  return (
    <TapeWaveformDisplay
      spans={spans}
      duration={winDuration}
      loading={Boolean(mediaUrl && !current)}
      testId="tape-waveform"
      beatMap={beatMap}
      beatOffsetSec={winStart}
      beatClipRange={beatClipRange}
      showBeatLines={showBeatLines}
    />
  );
}
