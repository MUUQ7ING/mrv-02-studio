import { AlertTriangle, Check, Magnet } from 'lucide-react';
import { captureEditingCoordinates, editingRatio } from './workstation3d/coordinates';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ExpandedSegment } from '../../../remotion/src/utils/segments';
import { getBeats, loadPreviewWaveform, type PreviewWaveform } from '../api/client';
import type { BeatMap } from '../types/studio';
import type { createExternalStore } from '../state/externalStore';
import { useStudioStore } from '../state/useStudioStore';
import { fmtSec, parseSec } from '../utils/time';
import { TapeWaveformDisplay, type WaveformSpan } from './TapeWaveform';

type TapeSegment = ExpandedSegment & {
  start: number;
  next: number;
};

const beatMapCache = new Map<string, BeatMap | null>();

function parseCamelot(code: string | null | undefined): { num: number; mode: 'A' | 'B' } | null {
  if (!code) return null;
  const m = /^(\d{1,2})([AB])$/i.exec(code.trim());
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isInteger(num) || num < 1 || num > 12) return null;
  return { num, mode: m[2].toUpperCase() as 'A' | 'B' };
}

function areCamelotCompatible(c1: string | null | undefined, c2: string | null | undefined): boolean | null {
  const a = parseCamelot(c1);
  const b = parseCamelot(c2);
  if (!a || !b) return null;
  if (a.num === b.num) return true; // identical or relative major/minor
  if (a.mode === b.mode) {
    const dist = Math.abs(a.num - b.num);
    return dist === 1 || dist === 11;
  }
  return false;
}

function getJunctionCompatibilityWarning(
  segA: TapeSegment,
  segB: TapeSegment,
  mapA: BeatMap | null | undefined,
  mapB: BeatMap | null | undefined,
): string | null {
  if (segA.songIndex === segB.songIndex) return null;
  const reasons: string[] = [];
  const bpmA = segA.song.bpm ?? (mapA && mapA.bpm > 0 ? mapA.bpm : null);
  const bpmB = segB.song.bpm ?? (mapB && mapB.bpm > 0 ? mapB.bpm : null);
  if (bpmA && bpmB && bpmA > 0 && bpmB > 0) {
    const diffRatio = Math.abs(bpmA - bpmB) / Math.min(bpmA, bpmB);
    if (diffRatio > 0.08) {
      reasons.push(`BPM 差 ${Math.round(diffRatio * 100)}% (${Math.round(bpmA)}→${Math.round(bpmB)})`);
    }
  }
  const camA = mapA?.key?.camelot ?? null;
  const camB = mapB?.key?.camelot ?? null;
  if (areCamelotCompatible(camA, camB) === false) {
    reasons.push(`调性跳变 (${camA}→${camB})`);
  }
  return reasons.length > 0 ? reasons.join(' · ') : null;
}

function getSegmentVisualSpan(segments: TapeSegment[], index: number): { start: number; end: number } {
  const seg = segments[index];
  const prev = index > 0 ? segments[index - 1] : null;
  const start = prev && prev.blackAfterFrames === 0 && prev.revealFrame !== null
    ? prev.revealFrame
    : seg.start;
  const end = seg.blackAfterFrames === 0 && seg.revealFrame !== null
    ? seg.revealFrame
    : seg.next;
  return { start, end: Math.max(start, end) };
}

function nearestBeatOffsetMs(targetSec: number, beatMap: BeatMap | null | undefined): {
  downbeatMs: number | null;
  beatMs: number | null;
} {
  if (!beatMap) return { downbeatMs: null, beatMs: null };
  const findNearest = (list: number[] | undefined): number | null => {
    if (!Array.isArray(list) || list.length === 0) return null;
    let bestDiff = Infinity;
    for (const t of list) {
      if (!Number.isFinite(t)) continue;
      const diff = targetSec - t;
      if (Math.abs(diff) < Math.abs(bestDiff)) bestDiff = diff;
    }
    return Number.isFinite(bestDiff) ? Math.round(bestDiff * 1000) : null;
  };
  return {
    downbeatMs: findNearest(beatMap.downbeats),
    beatMs: findNearest(beatMap.beats),
  };
}

function useSequenceBeatMaps(segments: TapeSegment[]): Map<number, BeatMap | null> {
  const { mediaVersion, mediaSyncPending, beatVersion } = useStudioStore();
  const targets = useMemo(() => {
    const seen = new Map<number, string>();
    for (const { songIndex, song } of segments) {
      if (seen.has(songIndex)) continue;
      if (song.has_beat === false && !song.beat_path) continue;
      seen.set(
        songIndex,
        `${mediaVersion}:${beatVersion}:${songIndex}:${song.beat_path || ''}:${song.bpm ?? ''}:${song.beat_shift || 0}`,
      );
    }
    return JSON.stringify([...seen]);
  }, [beatVersion, mediaVersion, segments]);

  const [beatMaps, setBeatMaps] = useState<Map<number, BeatMap | null>>(() => new Map());

  useEffect(() => {
    if (mediaSyncPending || targets === '[]') return;
    const entries = JSON.parse(targets) as [number, string][];
    const initial = new Map<number, BeatMap | null>();
    const missing: [number, string][] = [];
    for (const [songIndex, cacheKey] of entries) {
      if (beatMapCache.has(cacheKey)) {
        initial.set(songIndex, beatMapCache.get(cacheKey) ?? null);
      } else {
        missing.push([songIndex, cacheKey]);
      }
    }
    setBeatMaps(initial);
    if (missing.length === 0) return;

    const controller = new AbortController();
    async function load() {
      const next = new Map(initial);
      // Leave browser connections available for the preview player's media ranges.
      const concurrency = Math.min(2, missing.length);
      let cursor = 0;
      const worker = async () => {
        while (cursor < missing.length) {
          const [songIndex, cacheKey] = missing[cursor++];
          const bm = await getBeats(songIndex, controller.signal).catch(() => null);
          if (controller.signal.aborted) return;
          beatMapCache.set(cacheKey, bm);
          next.set(songIndex, bm);
          setBeatMaps(new Map(next));
        }
      };
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
    }
    void load();
    return () => controller.abort();
  }, [mediaSyncPending, targets]);

  return beatMaps;
}

function useSequenceWaveforms(segments: TapeSegment[]) {
  const { mediaVersion, mediaSyncPending } = useStudioStore();
  const sources = useMemo(() => {
    const media = new Map<number, string>();
    for (const { songIndex, song } of segments) {
      const path = song.normalized_path || song.file_path || song.audio_path;
      if (path) media.set(songIndex, path);
    }
    return JSON.stringify([...media]);
  }, [segments]);
  const requestKey = `${mediaVersion}:${sources}`;
  const [result, setResult] = useState<{ key: string; waveforms: Map<number, PreviewWaveform>; loading: boolean }>();

  useEffect(() => {
    if (mediaSyncPending || sources === '[]') return;
    const controller = new AbortController();

    async function load() {
      const waveforms = new Map<number, PreviewWaveform>();
      const items = JSON.parse(sources) as [number, string][];
      // A waveform miss can decode a whole track on the server.
      for (const [index] of items) {
        const waveform = await loadPreviewWaveform(index, controller.signal).catch(() => null);
        if (controller.signal.aborted) return;
        if (waveform?.bins.length && waveform.duration > 0) {
          waveforms.set(index, waveform);
          setResult({ key: requestKey, waveforms: new Map(waveforms), loading: true });
        }
      }
      setResult({ key: requestKey, waveforms, loading: false });
    }

    void load();
    return () => controller.abort();
  }, [mediaSyncPending, requestKey, sources]);

  return !mediaSyncPending && result?.key === requestKey ? result : undefined;
}

function SequenceWaveform({ segments, fps, firstFrame, endFrame, beatMaps, showBeatLines, waveforms, loading }: {
  segments: TapeSegment[];
  fps: number;
  firstFrame: number;
  endFrame: number;
  beatMaps: Map<number, BeatMap | null>;
  showBeatLines: boolean;
  waveforms?: Map<number, PreviewWaveform>;
  loading: boolean;
}) {
  const spans = useMemo(() => {
    const visible: WaveformSpan[] = [];
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      const waveform = waveforms?.get(segment.songIndex);
      const visSpan = getSegmentVisualSpan(segments, i);
      const start = Math.max(firstFrame, visSpan.start);
      const end = Math.min(endFrame, visSpan.end);
      if (!waveform || end <= start) continue;
      const sourceFrame = Math.max(0, Math.round(parseSec(segment.clip.start) * fps));
      visible.push({
        start: (start - firstFrame) / fps,
        end: (end - firstFrame) / fps,
        sourceStart: (sourceFrame + start - segment.start) / fps,
        waveform,
      });
    }
    return visible;
  }, [waveforms, fps, firstFrame, endFrame, segments]);

  const viewDuration = (endFrame - firstFrame) / fps;
  const sequenceBeatMap = useMemo<BeatMap | null>(() => {
    if (!showBeatLines || viewDuration <= 0) return null;
    const beats: number[] = [];
    const downbeats: number[] = [];
    let bpmSum = 0;
    let bpmCount = 0;
    const edgeTol = 0.018; // keep beats sitting right on the revealFrame boundary
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      const bm = beatMaps.get(segment.songIndex);
      if (!bm) continue;
      const visSpan = getSegmentVisualSpan(segments, i);
      const start = Math.max(firstFrame, visSpan.start);
      const end = Math.min(endFrame, visSpan.end);
      if (end <= start) continue;
      const clipSourceStart = parseSec(segment.clip.start);
      const segSrcLo = clipSourceStart + (start - segment.start) / fps;
      const segSrcHi = clipSourceStart + (end - segment.start) / fps;
      const seqOffset = (start - firstFrame) / fps - segSrcLo;
      if (bm.bpm > 0) {
        bpmSum += bm.bpm;
        bpmCount += 1;
      }
      for (const t of bm.beats || []) {
        if (t >= segSrcLo - edgeTol && t <= segSrcHi + edgeTol) {
          const seqT = t + seqOffset;
          if (seqT >= 0 && seqT <= viewDuration) beats.push(seqT);
        }
      }
      for (const t of bm.downbeats || []) {
        if (t >= segSrcLo - edgeTol && t <= segSrcHi + edgeTol) {
          const seqT = t + seqOffset;
          if (seqT >= 0 && seqT <= viewDuration) downbeats.push(seqT);
        }
      }
    }
    if (!beats.length && !downbeats.length) return null;
    return {
      version: 1,
      source: '',
      source_mtime_ns: 0,
      source_size: 0,
      duration: viewDuration,
      bpm: bpmCount > 0 ? bpmSum / bpmCount : 120,
      bpm_confidence: 1,
      beats,
      downbeats,
      beats_per_bar: 4,
      strength: [],
      phrases: [],
      bar_energy: [],
      drops: [],
      breaks: [],
      highlights: [],
      key: null,
    };
  }, [beatMaps, endFrame, firstFrame, fps, segments, showBeatLines, viewDuration]);

  return <TapeWaveformDisplay
    spans={spans}
    duration={viewDuration}
    loading={loading}
    testId="sequence-tape-waveform"
    beatMap={sequenceBeatMap}
    showBeatLines={showBeatLines}
  />;
}

type TrimEdge = 'in' | 'out';

type TapeTrimHandle = {
  segmentIndex: number;
  junctionIndex: number;
  edge: TrimEdge;
  frame: number;
  seconds: number;
  min: number;
  max: number;
};

type TapeTrimDrag = {
  pointerId: number;
  handle: TapeTrimHandle;
  anchorX: number;
  framesPerPixel: number;
  pointerX: (x: number, y: number) => number;
};

export function SequenceTape({ segments, fps, frames, positionStore, selectedIndex, focusClipRequest, onSeek, onTrimStart, onZoomChange, transportStart, transportEnd }: {
  segments: TapeSegment[];
  fps: number;
  frames: number;
  positionStore: ReturnType<typeof createExternalStore<number>>;
  selectedIndex: number;
  focusClipRequest: number;
  onSeek: (frame: number) => void;
  onTrimStart: () => void;
  onZoomChange?: (zoom: { factor: number; reset: () => void } | null) => void;
  transportStart?: ReactNode;
  transportEnd?: ReactNode;
}) {
  const position = useSyncExternalStore(positionStore.subscribe, positionStore.getSnapshot);
  const { alignSegmentJunction, setSequenceClipPoint } = useStudioStore();
  const beatMaps = useSequenceBeatMaps(segments);
  const waveformData = useSequenceWaveforms(segments);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const projectedDrag = useRef<number | null>(null);
  const trimDrag = useRef<TapeTrimDrag | null>(null);
  const [trimPreview, setTrimPreview] = useState<{ handle: TapeTrimHandle; seconds: number } | null>(null);
  const lastFocusRequest = useRef(focusClipRequest);
  const lastSelectedIndex = useRef(selectedIndex);
  const [hoverFrame, setHoverFrame] = useState<number | null>(null);
  const [viewWindow, setViewWindow] = useState<{ start: number; end: number } | null>(null);
  const [aligning, setAligning] = useState(false);
  const selected = segments[selectedIndex];

  // Preserve zoom window when total frames shifts slightly (e.g. after clicking 对拍);
  // only clamp to [0, frames] instead of kicking the user back to 1x full view.
  useEffect(() => {
    setViewWindow(prev => {
      if (!prev || frames <= 0) return null;
      const span = Math.min(frames, Math.max(1, prev.end - prev.start));
      if (span >= frames * 0.995) return null;
      const start = Math.max(0, Math.min(frames - span, prev.start));
      return { start, end: start + span };
    });
  }, [frames]);

  // Momentary Clip Zoom button: expand active clip in TAPE (or restore full view if already focused on it)
  useLayoutEffect(() => {
    if (focusClipRequest === lastFocusRequest.current) return;
    lastFocusRequest.current = focusClipRequest;
    if (!selected) return;
    setViewWindow(prev => {
      const alreadyFocused =
        prev !== null &&
        Math.abs(prev.start - selected.start) <= 2 &&
        Math.abs(prev.end - selected.next) <= 2;
      if (alreadyFocused) return null;
      return { start: selected.start, end: selected.next };
    });
  }, [focusClipRequest, selected]);

  // Auto-follow active clip ONLY when switching to a track outside the current zoomed viewport
  // (never hijack/stretch the viewport when clicking/scrubbing within visible segments on the tape)
  useLayoutEffect(() => {
    if (selectedIndex === lastSelectedIndex.current) return;
    lastSelectedIndex.current = selectedIndex;
    if (!selected) return;
    setViewWindow(prev => {
      if (!prev) return null;
      const visibleInWindow = selected.next > prev.start && selected.start < prev.end;
      if (visibleInWindow) return prev;
      return { start: selected.start, end: selected.next };
    });
  }, [selectedIndex, selected]);

  const baseFirst = 0;
  const baseEnd = frames;
  const firstFrame = viewWindow ? Math.max(baseFirst, Math.min(baseEnd - 1, Math.round(viewWindow.start))) : baseFirst;
  const endFrame = viewWindow ? Math.max(firstFrame + 1, Math.min(baseEnd, Math.round(viewWindow.end))) : baseEnd;
  const maxFrame = Math.max(firstFrame, endFrame - 1);
  const shownFrame = Math.max(firstFrame, Math.min(maxFrame, position));
  const frameRange = Math.max(1, maxFrame - firstFrame);
  const baseSpan = Math.max(1, baseEnd - baseFirst);
  const wheelZoom = baseSpan / Math.max(1, endFrame - firstFrame);

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (baseSpan <= 1) return;
      event.preventDefault();
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.shiftKey;
      const ratio = editingRatio(el, event, 'x');
      setViewWindow(prev => {
        const curStart = prev ? prev.start : baseFirst;
        const curEnd = prev ? prev.end : baseEnd;
        const curSpan = Math.max(1, curEnd - curStart);
        if (horizontal) {
          if (curSpan >= baseSpan) return prev;
          const rawDelta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
          const width = Math.max(1, el.getBoundingClientRect().width);
          const shift = (rawDelta / width) * curSpan * 1.25;
          const nextStart = Math.max(baseFirst, Math.min(baseEnd - curSpan, curStart + shift));
          return { start: nextStart, end: nextStart + curSpan };
        }
        const factor = Math.exp(Math.max(-0.55, Math.min(0.55, event.deltaY * 0.0025)));
        const minSpan = Math.min(baseSpan, Math.max(fps * 2, Math.round(baseSpan / 80)));
        const nextSpan = Math.max(minSpan, Math.min(baseSpan, curSpan * factor));
        if (nextSpan >= baseSpan * 0.995) return null;
        const anchor = curStart + ratio * curSpan;
        const nextStart = Math.max(baseFirst, Math.min(baseEnd - nextSpan, anchor - ratio * nextSpan));
        return { start: nextStart, end: nextStart + nextSpan };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [baseEnd, baseFirst, baseSpan, fps]);

  const percent = (frame: number) => `${100 * (frame - firstFrame) / frameRange}%`;
  const describe = (frame: number) => {
    const index = segments.findIndex(segment => frame < segment.next);
    const segment = segments[index];
    if (!segment) return fmtSec(frame / fps);
    const previous = segments[index - 1];
    const transition = previous && Math.max(previous.transitionAfterFrames, previous.overlayAfterFrames);
    const inTransition = transition && frame < segment.start + transition;
    return `${fmtSec(frame / fps)} · ${segment.song.title} · Clip ${segment.clipIndex + 1}${inTransition ? ' · Transition' : ''}`;
  };

  const visibleJunctions = useMemo(() => {
    const items: Array<{
      index: number;
      frame: number;
      transStart: number;
      transEnd: number;
      label: string;
      warning: string | null;
      aligned: boolean | null;
      offsetSummary: string | null;
    }> = [];
    for (let i = 0; i < segments.length - 1; i++) {
      const segA = segments[i];
      const segB = segments[i + 1];
      if (!segA || !segB || segA.blackAfterFrames > 0) continue;
      const junctionFrame = segA.revealFrame ?? segA.next;
      let transStart = segA.next;
      let transEnd = segA.next;
      if (segA.transitionAfterFrames > 0) {
        transStart = segA.next;
        transEnd = segA.next + segA.transitionAfterFrames;
      } else if (segA.overlayAfterFrames > 0) {
        transStart = segA.next - Math.floor(segA.overlayAfterFrames / 2);
        transEnd = segA.next + Math.ceil(segA.overlayAfterFrames / 2);
      }
      const isFocusedJunction = i === selectedIndex - 1 || i === selectedIndex;
      if (!isFocusedJunction && (transEnd < firstFrame || transStart > endFrame)) continue;
      const bmA = beatMaps.get(segA.songIndex);
      const bmB = beatMaps.get(segB.songIndex);
      const srcA = parseSec(segA.clip.start) + (junctionFrame - segA.start) / fps;
      const srcB = parseSec(segB.clip.start) + (junctionFrame - segB.start) / fps;
      const offA = nearestBeatOffsetMs(srcA, bmA);
      const offB = nearestBeatOffsetMs(srcB, bmB);
      const errA = offA.downbeatMs ?? offA.beatMs;
      const errB = offB.downbeatMs ?? offB.beatMs;
      const aligned =
        errA !== null && errB !== null
          ? Math.abs(errA) <= 35 && Math.abs(errB) <= 35
          : errA !== null
            ? Math.abs(errA) <= 35
            : errB !== null
              ? Math.abs(errB) <= 35
              : null;
      const fmtMs = (ms: number) => `${ms >= 0 ? '+' : ''}${ms}ms`;
      const offsetSummary =
        errA !== null || errB !== null
          ? `强拍偏差 A:${errA !== null ? fmtMs(errA) : '—'} / B:${errB !== null ? fmtMs(errB) : '—'}`
          : null;
      const warning = getJunctionCompatibilityWarning(segA, segB, bmA, bmB);
      items.push({
        index: i,
        frame: junctionFrame,
        transStart,
        transEnd,
        label: `${segA.song.title} → ${segB.song.title}`,
        warning,
        aligned,
        offsetSummary,
      });
    }
    return items;
  }, [beatMaps, endFrame, firstFrame, fps, segments]);

  const makeHandle = (segmentIndex: number, junctionIndex: number, edge: TrimEdge, frame: number): TapeTrimHandle => {
    const segment = segments[segmentIndex];
    const previous = segments[segmentIndex - 1];
    const start = parseSec(segment.clip.start);
    const end = parseSec(segment.clip.end);
    const minFrames = Math.max(
      fps, previous?.transitionAfterFrames ?? 0, segment.transitionAfterFrames,
      Math.ceil((previous?.overlayAfterFrames ?? 0) / 2), Math.ceil(segment.overlayAfterFrames / 2),
    );
    const minDuration = Math.min(end - start, minFrames / fps);
    const sourceDuration = waveformData?.waveforms.get(segment.songIndex)?.duration ??
      beatMaps.get(segment.songIndex)?.duration ?? Infinity;
    return {
      segmentIndex, junctionIndex, edge, frame,
      seconds: edge === 'in' ? start : end,
      min: edge === 'in' ? 0 : start + minDuration,
      max: edge === 'in' ? end - minDuration : Math.max(end, sourceDuration),
    };
  };

  const clampTrim = (handle: TapeTrimHandle, deltaFrames: number) =>
    Math.min(handle.max, Math.max(handle.min, handle.seconds + deltaFrames / fps));

  const trimAtPointer = (drag: TapeTrimDrag, event: ReactPointerEvent<HTMLButtonElement>) => {
    const delta = drag.pointerX(event.clientX, event.clientY) - drag.anchorX;
    return clampTrim(drag.handle, Math.round(delta * drag.framesPerPixel));
  };

  const commitTrim = (handle: TapeTrimHandle, seconds: number) => {
    const segment = segments[handle.segmentIndex];
    if (segment) setSequenceClipPoint(segment.songIndex, segment.clipIndex, handle.edge, seconds);
  };

  const startTrim = (handle: TapeTrimHandle, event: ReactPointerEvent<HTMLButtonElement>) => {
    const track = trackRef.current;
    if (event.button !== 0 || trimDrag.current || !track) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    onTrimStart();
    const project = captureEditingCoordinates(track);
    const pointerX = (x: number, y: number) => project(x, y).x;
    const anchorX = pointerX(event.clientX, event.clientY);
    const width = Math.max(1, track.closest('[data-workstation3d]') && !document.fullscreenElement
      ? track.offsetWidth
      : track.getBoundingClientRect().width);
    let dragRange = frameRange;
    const detailedSpan = Math.round(fps * 20);
    if (frameRange > detailedSpan * 1.5) {
      const ratio = Math.max(0, Math.min(1, (handle.frame - firstFrame) / frameRange));
      const start = Math.max(0, Math.min(frames - detailedSpan, Math.round(handle.frame - ratio * detailedSpan)));
      setViewWindow({ start, end: start + detailedSpan });
      dragRange = detailedSpan - 1;
    }
    trimDrag.current = {
      pointerId: event.pointerId, handle, anchorX, framesPerPixel: dragRange / width, pointerX,
    };
    setHoverFrame(null);
    setTrimPreview({ handle, seconds: handle.seconds });
  };

  const clearTrim = () => {
    trimDrag.current = null;
    setTrimPreview(null);
  };

  const editJunctions = visibleJunctions.filter(j => (
    j.frame >= firstFrame && j.frame <= endFrame && (j.index === selectedIndex || j.index + 1 === selectedIndex)
  ));
  // Keep the captured handle mounted if the user zooms into its junction mid-drag.
  if (trimPreview && !editJunctions.some(j => j.index === trimPreview.handle.junctionIndex)) {
    const active = visibleJunctions.find(j => j.index === trimPreview.handle.junctionIndex);
    if (active) editJunctions.push(active);
  }

  const trimHandlesCrowded = editJunctions.length === 2 &&
    Math.abs(editJunctions[0].frame - editJunctions[1].frame) < frameRange * 0.1;

  const bpmBridge = useMemo(() => {
    if (selectedIndex < 0 || selectedIndex >= segments.length) return null;
    const readBpm = (idx: number): number | null => {
      const seg = segments[idx];
      if (!seg) return null;
      const bm = beatMaps.get(seg.songIndex);
      const raw = seg.song.bpm ?? (bm && bm.bpm > 0 ? bm.bpm : null);
      return raw !== null && Number.isFinite(raw) ? Math.round(raw) : null;
    };
    const curSeg = segments[selectedIndex];
    const curBm = curSeg ? beatMaps.get(curSeg.songIndex) : null;
    const prevBpm = readBpm(selectedIndex - 1);
    const curBpm = readBpm(selectedIndex);
    const nextBpm = readBpm(selectedIndex + 1);
    const curKey = curBm?.key?.camelot ?? null;
    if (prevBpm === null && curBpm === null && nextBpm === null && !curKey) return null;
    return { prevBpm, curBpm, curKey, nextBpm };
  }, [beatMaps, segments, selectedIndex]);

  const handleAlignOne = async (index: number) => {
    if (aligning) return;
    setAligning(true);
    try {
      await alignSegmentJunction(index);
    } finally {
      setAligning(false);
    }
  };

  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  useLayoutEffect(() => {
    if (wheelZoom > 1.05) {
      onZoomChangeRef.current?.({ factor: wheelZoom, reset: () => setViewWindow(null) });
    } else {
      onZoomChangeRef.current?.(null);
    }
  }, [wheelZoom]);

  return (
    <>
      <div
        ref={trackRef}
        className="scrubber-track sequence-tape-track"
        onPointerMove={event => {
          if (event.pointerType === 'touch' || trimDrag.current) return;
          const ratio = editingRatio(event.currentTarget, event, 'x');
          setHoverFrame(firstFrame + Math.round(ratio * (maxFrame - firstFrame)));
        }}
        onPointerLeave={() => setHoverFrame(null)}
      >
        <div className="sequence-segment-marks" aria-hidden="true">
          {segments.map((segment, index) => {
            const visSpan = getSegmentVisualSpan(segments, index);
            const visStart = Math.max(firstFrame, visSpan.start);
            const visEnd = Math.min(endFrame, visSpan.end);
            if (visEnd <= visStart) return null;
            return (
              <span
                key={`${segment.songIndex}-${segment.clipIndex}`}
                className="sequence-segment-mark"
                data-selected={index === selectedIndex}
                style={{ flexGrow: visEnd - visStart }}
              />
            );
          })}
          {visibleJunctions.map((j) => {
            const bandStart = Math.max(firstFrame, j.transStart);
            const bandEnd = Math.min(endFrame, j.transEnd);
            const showBand = bandEnd > bandStart;
            const showLine = wheelZoom > 1.05 && j.frame >= firstFrame && j.frame <= endFrame;
            return (
              <span key={`jx-${j.index}`} className="sequence-junction-overlay">
                {showBand && (
                  <span
                    className="sequence-transition-band"
                    style={{
                      left: percent(bandStart),
                      width: `${Math.max(0.15, (100 * (bandEnd - bandStart)) / frameRange)}%`,
                    }}
                  />
                )}
                {showLine && (
                  <span
                    className="sequence-reveal-line"
                    data-aligned={j.aligned === true ? 'true' : j.aligned === false ? 'false' : 'unknown'}
                    style={{ left: percent(j.frame) }}
                  />
                )}
              </span>
            );
          })}
        </div>
        <SequenceWaveform
          segments={segments}
          fps={fps}
          firstFrame={firstFrame}
          endFrame={endFrame}
          beatMaps={beatMaps}
          showBeatLines={wheelZoom > 1.05}
          waveforms={waveformData?.waveforms}
          loading={waveformData?.loading ?? segments.some(({ song }) => Boolean(song.normalized_path || song.file_path || song.audio_path))}
        />
        <div className="scrubber-head" style={{ left: `min(${percent(shownFrame)}, calc(100% - 2px))` }} aria-hidden="true" />
        <input
          className="sequence-scrub"
          type="range"
          aria-label="Sequence playhead"
          aria-valuetext={describe(shownFrame)}
          min={firstFrame}
          max={maxFrame}
          value={shownFrame}
          onChange={event => onSeek(Number(event.target.value))}
          onPointerDown={event => {
            if (event.button !== 0 || !event.currentTarget.closest('[data-workstation3d]')) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            projectedDrag.current = event.pointerId;
            event.currentTarget.setPointerCapture(event.pointerId);
            onSeek(firstFrame + Math.round(editingRatio(event.currentTarget, event, 'x') * (maxFrame - firstFrame)));
          }}
          onPointerMove={event => {
            if (projectedDrag.current === event.pointerId) {
              onSeek(firstFrame + Math.round(editingRatio(event.currentTarget, event, 'x') * (maxFrame - firstFrame)));
            }
          }}
          onLostPointerCapture={() => { projectedDrag.current = null; }}
        />
        {editJunctions.map(junction => (
          <div
            className="sequence-trim-bridge"
            key={junction.index}
            data-row={trimHandlesCrowded && junction.index === selectedIndex ? 'bottom' : 'top'}
            style={{ left: `clamp(12px, ${percent(junction.frame)}, calc(100% - 12px))` }}
          >
            {([
              makeHandle(junction.index, junction.index, 'out', junction.frame),
              makeHandle(junction.index + 1, junction.index, 'in', junction.frame),
            ]).map(handle => {
              const name = segments[handle.segmentIndex].song.title;
              const point = handle.edge === 'in' ? '入点' : '出点';
              const active = trimPreview?.handle.junctionIndex === handle.junctionIndex &&
                trimPreview.handle.edge === handle.edge;
              return (
                <button
                  key={handle.edge}
                  type="button"
                  className="sequence-trim-handle"
                  data-edge={handle.edge}
                  data-selected={handle.segmentIndex === selectedIndex}
                  data-dragging={active}
                  data-testid={`sequence-trim-${junction.index}-${handle.edge}`}
                  aria-label={`裁剪 ${name} ${point}`}
                  data-control-tooltip={active ? undefined : `拖动调整「${name}」的${point}（${fmtSec(handle.seconds, 3)}）。方向键移动一帧，按 Shift 移动半秒`}
                  onPointerDown={event => startTrim(handle, event)}
                  onPointerMove={event => {
                    const drag = trimDrag.current;
                    if (drag?.pointerId !== event.pointerId) return;
                    setTrimPreview({ handle: drag.handle, seconds: trimAtPointer(drag, event) });
                  }}
                  onPointerUp={event => {
                    const drag = trimDrag.current;
                    if (drag?.pointerId !== event.pointerId) return;
                    clearTrim();
                    commitTrim(drag.handle, trimAtPointer(drag, event));
                  }}
                  onLostPointerCapture={clearTrim}
                  onPointerCancel={clearTrim}
                  onKeyDown={event => {
                    if (event.key === 'Escape' && trimDrag.current) {
                      event.stopPropagation();
                      clearTrim();
                      return;
                    }
                    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                    event.preventDefault();
                    event.stopPropagation();
                    const frames = (event.shiftKey ? Math.round(fps / 2) : 1) * (event.key === 'ArrowRight' ? 1 : -1);
                    onTrimStart();
                    commitTrim(handle, clampTrim(handle, frames));
                  }}
                />
              );
            })}
          </div>
        ))}
        {trimPreview && (
          <>
            <span
              aria-hidden="true"
              className="sequence-trim-guide"
              style={{ left: `clamp(0px, ${percent(trimPreview.handle.frame + (trimPreview.seconds - trimPreview.handle.seconds) * fps)}, 100%)` }}
            />
            <output className="sequence-tape-hint mono">
              {trimPreview.handle.edge === 'in' ? 'IN' : 'OUT'} {fmtSec(trimPreview.seconds, 3)}
            </output>
          </>
        )}
        {!trimPreview && hoverFrame !== null && hoverFrame >= firstFrame && hoverFrame <= maxFrame && (
          <output className="sequence-tape-hint" aria-hidden="true">{describe(hoverFrame)}</output>
        )}
      </div>
      {(transportStart || transportEnd || segments.length > 1) && (() => {
        const incoming = selectedIndex > 0 ? visibleJunctions.find((j) => j.index === selectedIndex - 1) : undefined;
        const outgoing = selectedIndex >= 0 ? visibleJunctions.find((j) => j.index === selectedIndex) : undefined;
        const renderJunctionBtn = (
          role: 'IN' | 'OUT',
          roleZh: string,
          j: (typeof visibleJunctions)[number] | undefined,
        ) => {
          if (!j) return null;
          const aligned = j.aligned === true;
          return (
            <span className="sequence-junction-slot" key={`${role}-${j.index}`}>
              <button
                type="button"
                className={`te-btn andeus-key sequence-junction-key mono${aligned ? ' is-aligned' : ''}`}
                data-testid={`align-junction-btn-${j.index}`}
                data-aligned={aligned ? 'true' : 'false'}
                aria-label={`${roleZh}对拍`}
                data-control-tooltip={`${roleZh}交接 ${j.index + 1} ${aligned ? '已对拍' : '点击对拍'}：${j.label}${j.offsetSummary ? ` · ${j.offsetSummary}` : ''}`}
                disabled={aligning}
                onClick={() => void handleAlignOne(j.index)}
              >
                {aligned
                  ? <Check size={11} strokeWidth={2.4} aria-hidden="true" />
                  : <Magnet size={11} strokeWidth={2.2} aria-hidden="true" />}
                <span>{role}</span>
              </button>
              {j.warning && (
                <span
                  className="sequence-junction-warn"
                  data-testid={`junction-compat-warn-${j.index}`}
                  data-control-tooltip={`${roleZh}交接提示（仅供参考）：${j.warning}`}
                >
                  <AlertTriangle size={11} strokeWidth={2.2} aria-hidden="true" />
                </span>
              )}
            </span>
          );
        };
        return (
          <div className="transport-row sequence-unified-transport">
            {transportStart}
            {segments.length > 1 && (
              <div
                className="sequence-junction-bar sequence-junction-inline mono"
                data-testid="sequence-junction-bar"
                role="group"
                aria-label="Junction beat sync"
              >
                {renderJunctionBtn('IN', '入点', incoming)}
                {bpmBridge && (
                  <span
                    className="sequence-bpm-bridge"
                    data-control-tooltip="前后曲目 BPM 与当前调性衔接参考"
                  >
                    {bpmBridge.prevBpm !== null && (
                      <>
                        <span className="bridge-neighbor">{bpmBridge.prevBpm}</span>
                        <span className="bridge-arrow" aria-hidden="true">▸</span>
                      </>
                    )}
                    <span className="bridge-current">
                      {bpmBridge.curBpm !== null ? `${bpmBridge.curBpm}` : '—'}
                      {bpmBridge.curKey ? ` · ${bpmBridge.curKey}` : ''}
                    </span>
                    {bpmBridge.nextBpm !== null && (
                      <>
                        <span className="bridge-arrow" aria-hidden="true">▸</span>
                        <span className="bridge-neighbor">{bpmBridge.nextBpm}</span>
                      </>
                    )}
                  </span>
                )}
                {renderJunctionBtn('OUT', '出点', outgoing)}
              </div>
            )}
            {transportEnd}
          </div>
        );
      })()}
    </>
  );
}
