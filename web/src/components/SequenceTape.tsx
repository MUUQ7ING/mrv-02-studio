import { AlertTriangle, Check, Magnet } from 'lucide-react';
import { captureEditingCoordinates, editingRatio } from './workstation3d/coordinates';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ExpandedSegment } from '../../../remotion/src/utils/segments';
import { formatTrackIndex, resolveDisplayIndex } from '../../../remotion/src/utils/indexOrder';
import { getBeats, loadPreviewWaveform, type PreviewWaveform } from '../api/client';
import type { BeatMap } from '../types/studio';
import type { createExternalStore } from '../state/externalStore';
import { useSnapToBeat } from '../state/rhythmPrefs';
import { useStudioStore } from '../state/useStudioStore';
import { fmtSec, parseSec } from '../utils/time';
import { TapeWaveformDisplay, type WaveformSpan } from './TapeWaveform';

const TRACK_LANES_STORAGE_KEY = 'mrv_sequence_track_lanes';
type SequenceTrackLanes = '1T' | '2T';
type TrackLane = 'A' | 'B';

function readTrackLanes(): SequenceTrackLanes {
  try {
    const saved = window.localStorage.getItem(TRACK_LANES_STORAGE_KEY);
    if (saved === '1T' || saved === '2T') return saved;
  } catch {
    // ignore storage errors
  }
  return '1T';
}

function laneForSegmentIndex(segmentIndex: number): TrackLane {
  return segmentIndex % 2 === 0 ? 'A' : 'B';
}

const RULER_STEPS_SEC = [1, 2, 5, 10, 15, 30, 60, 120, 300] as const;

function computeRulerTicks(firstFrame: number, endFrame: number, fps: number): Array<{ frame: number; label: string }> {
  const spanSec = Math.max(0.1, (endFrame - firstFrame) / Math.max(1, fps));
  const stepSec = RULER_STEPS_SEC.find(step => spanSec / step <= 9) ?? 300;
  const startSec = Math.ceil((firstFrame / fps) / stepSec) * stepSec;
  const endSec = endFrame / fps;
  const ticks: Array<{ frame: number; label: string }> = [];
  for (let sec = startSec; sec <= endSec + 0.001; sec += stepSec) {
    const mins = Math.floor(sec / 60);
    const rem = Math.round(sec % 60);
    ticks.push({
      frame: Math.round(sec * fps),
      label: `${mins}:${String(rem).padStart(2, '0')}`,
    });
  }
  return ticks;
}

function snapOverlapToBeats(
  candidateOverlapSec: number,
  maxOverlapSec: number,
  prevSeg: TapeSegment,
  curSeg: TapeSegment,
  bmA: BeatMap | null | undefined,
  bmB: BeatMap | null | undefined,
  fps: number,
): number {
  if (!bmA || candidateOverlapSec <= 0.02) return candidateOverlapSec;
  const prevEndSrcSec = parseSec(prevSeg.clip.start) + prevSeg.durationFrames / fps;
  const curStartSrcSec = parseSec(curSeg.clip.start);

  // Use the incoming clip's first downbeat (or beat) near clip start as the alignment anchor.
  let bRefOffset = 0;
  if (bmB) {
    const firstDownbeat = (bmB.downbeats || []).find(
      t => Number.isFinite(t) && t >= curStartSrcSec - 0.02 && t <= curStartSrcSec + 2.5,
    );
    const firstBeat = (bmB.beats || []).find(
      t => Number.isFinite(t) && t >= curStartSrcSec - 0.02 && t <= curStartSrcSec + 1.5,
    );
    const anchor = firstDownbeat ?? firstBeat;
    if (anchor !== undefined) bRefOffset = Math.max(0, anchor - curStartSrcSec);
  }

  const targetASec = prevEndSrcSec - candidateOverlapSec + bRefOffset;
  const findNearest = (list: number[] | undefined, tol: number): number | null => {
    if (!Array.isArray(list) || list.length === 0) return null;
    let best: number | null = null;
    let bestDist = tol;
    for (const t of list) {
      if (!Number.isFinite(t)) continue;
      const d = Math.abs(t - targetASec);
      if (d <= bestDist) {
        bestDist = d;
        best = t;
      }
    }
    return best;
  };

  const snappedA = findNearest(bmA.downbeats, 0.18) ?? findNearest(bmA.beats, 0.12);
  if (snappedA === null) return candidateOverlapSec;
  const snappedOverlap = prevEndSrcSec + bRefOffset - snappedA;
  return Math.max(0, Math.min(maxOverlapSec, snappedOverlap));
}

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

function useSequenceWaveforms(segments: TapeSegment[], enabled: boolean) {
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
    if (!enabled || mediaSyncPending || sources === '[]') return;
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
  }, [enabled, mediaSyncPending, requestKey, sources]);

  return !mediaSyncPending && result?.key === requestKey ? result : undefined;
}

function SequenceWaveform({ segments, fps, firstFrame, endFrame, beatMaps, showBeatLines, waveforms, loading, lane }: {
  segments: TapeSegment[];
  fps: number;
  firstFrame: number;
  endFrame: number;
  beatMaps: Map<number, BeatMap | null>;
  showBeatLines: boolean;
  waveforms?: Map<number, PreviewWaveform>;
  loading: boolean;
  lane?: TrackLane;
}) {
  const spans = useMemo(() => {
    const visible: WaveformSpan[] = [];
    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (lane && laneForSegmentIndex(i) !== lane) continue;
      const waveform = waveforms?.get(segment.songIndex);
      const visSpan = lane
        ? { start: segment.start, end: segment.start + segment.durationFrames }
        : getSegmentVisualSpan(segments, i);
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
  }, [waveforms, fps, firstFrame, endFrame, segments, lane]);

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
      if (lane && laneForSegmentIndex(i) !== lane) continue;
      const bm = beatMaps.get(segment.songIndex);
      if (!bm) continue;
      const visSpan = lane
        ? { start: segment.start, end: segment.start + segment.durationFrames }
        : getSegmentVisualSpan(segments, i);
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
  }, [beatMaps, endFrame, firstFrame, fps, segments, showBeatLines, viewDuration, lane]);

  return <TapeWaveformDisplay
    spans={spans}
    duration={viewDuration}
    loading={loading}
    testId={lane ? `sequence-tape-waveform-${lane.toLowerCase()}` : 'sequence-tape-waveform'}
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

type OverlapClipDrag = {
  pointerId: number;
  segmentIndex: number;
  songIndex: number;
  clipIndex: number;
  prevSegmentIndex: number;
  anchorX: number;
  initialOverlapSec: number;
  maxOverlapSec: number;
  framesPerPixel: number;
  pointerX: (x: number, y: number) => number;
  dragging: boolean;
};

type FadeCornerDrag = {
  pointerId: number;
  segmentIndex: number;
  songIndex: number;
  clipIndex: number;
  edge: 'in' | 'out';
  anchorX: number;
  initialSec: number;
  maxSec: number;
  framesPerPixel: number;
  pointerX: (x: number, y: number) => number;
  dragging: boolean;
};

export function SequenceTape({ segments, fps, frames, positionStore, selectedIndex, focusClipRequest, onSeek, onSelectClip, onAuditionOverlap, onTrimStart, onZoomChange, transportStart, transportEnd }: {
  segments: TapeSegment[];
  fps: number;
  frames: number;
  positionStore: ReturnType<typeof createExternalStore<number>>;
  selectedIndex: number;
  focusClipRequest: number;
  onSeek: (frame: number) => void;
  onSelectClip?: (songIndex: number, clipIndex: number) => void;
  onAuditionOverlap?: (overlapStartFrame: number) => void;
  onTrimStart: () => void;
  onZoomChange?: (zoom: { factor: number; reset: () => void } | null) => void;
  transportStart?: ReactNode;
  transportEnd?: ReactNode;
}) {
  const position = useSyncExternalStore(positionStore.subscribe, positionStore.getSnapshot);
  const {
    playlist,
    alignSegmentJunction,
    setSequenceClipPoint,
    setSongAudioOverlap,
    setSongAudioFade,
    beginHistoryTransaction,
    commitHistoryTransaction,
  } = useStudioStore();
  const [snapToBeat, setSnapToBeat] = useSnapToBeat();
  const [trackLanes, setTrackLanes] = useState<SequenceTrackLanes>(readTrackLanes);
  const toggleTrackLanes = () => {
    setTrackLanes(prev => {
      const next: SequenceTrackLanes = prev === '2T' ? '1T' : '2T';
      try {
        window.localStorage.setItem(TRACK_LANES_STORAGE_KEY, next);
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };
  const beatMaps = useSequenceBeatMaps(segments);
  const waveformData = useSequenceWaveforms(segments, trackLanes === '1T');
  const trackRef = useRef<HTMLDivElement | null>(null);
  const rulerDrag = useRef<number | null>(null);
  const projectedDrag = useRef<number | null>(null);
  const trimDrag = useRef<TapeTrimDrag | null>(null);
  const overlapDrag = useRef<OverlapClipDrag | null>(null);
  const fadeDrag = useRef<FadeCornerDrag | null>(null);
  const [dragViewportLock, setDragViewportLock] = useState<{ firstFrame: number; endFrame: number } | null>(null);
  const [snapGuideFrame, setSnapGuideFrame] = useState<number | null>(null);
  const [trimPreview, setTrimPreview] = useState<{ handle: TapeTrimHandle; seconds: number } | null>(null);
  const [fadePreview, setFadePreview] = useState<{ edge: 'in' | 'out'; seconds: number; songTitle: string } | null>(null);
  const [overlapPreview, setOverlapPreview] = useState<{
    songTitle: string;
    seconds: number;
    beats: number | null;
    snapped: boolean;
  } | null>(null);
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
  const liveFirstFrame = viewWindow ? Math.max(baseFirst, Math.min(baseEnd - 1, Math.round(viewWindow.start))) : baseFirst;
  const liveEndFrame = viewWindow ? Math.max(liveFirstFrame + 1, Math.min(baseEnd, Math.round(viewWindow.end))) : baseEnd;
  // Lock px/frame scale during clip overlap drag so Track A stays pixel-stationary under the cursor.
  const firstFrame = dragViewportLock ? dragViewportLock.firstFrame : liveFirstFrame;
  const endFrame = dragViewportLock ? dragViewportLock.endFrame : liveEndFrame;
  const maxFrame = Math.max(firstFrame, endFrame - 1);
  const shownFrame = Math.max(firstFrame, Math.min(maxFrame, position));
  const frameRange = Math.max(1, maxFrame - firstFrame);
  const baseSpan = Math.max(1, baseEnd - baseFirst);
  const wheelZoom = baseSpan / Math.max(1, liveEndFrame - liveFirstFrame);
  const rulerTicks = useMemo(
    () => computeRulerTicks(firstFrame, endFrame, fps),
    [firstFrame, endFrame, fps],
  );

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
      overlapStart: number;
      overlapEnd: number;
      overlapSec: number;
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
      const hasOverlap = segA.overlapAfterFrames > 0;
      const overlapStart = hasOverlap ? segB.start : segA.next;
      const overlapEnd = hasOverlap ? segA.start + segA.durationFrames : segA.next;
      const overlapSec = hasOverlap ? segA.overlapAfterFrames / fps : 0;
      let transStart = segA.next;
      let transEnd = segA.next;
      if (hasOverlap) {
        const midpoint = overlapStart + Math.floor(segA.stepOverlapFrames / 2);
        if (segA.transitionAfterFrames > 0) {
          transStart = midpoint - Math.floor(segA.transitionAfterFrames / 2);
          transEnd = transStart + segA.transitionAfterFrames;
        } else if (segA.overlayAfterFrames > 0) {
          transStart = midpoint - Math.floor(segA.overlayAfterFrames / 2);
          transEnd = midpoint + Math.ceil(segA.overlayAfterFrames / 2);
        } else {
          transStart = midpoint;
          transEnd = midpoint;
        }
      } else if (segA.transitionAfterFrames > 0) {
        transStart = segA.next;
        transEnd = segA.next + segA.transitionAfterFrames;
      } else if (segA.overlayAfterFrames > 0) {
        transStart = segA.next - Math.floor(segA.overlayAfterFrames / 2);
        transEnd = segA.next + Math.ceil(segA.overlayAfterFrames / 2);
      }
      const spanStart = Math.min(transStart, overlapStart);
      const spanEnd = Math.max(transEnd, overlapEnd);
      const isFocusedJunction = i === selectedIndex - 1 || i === selectedIndex;
      if (!isFocusedJunction && (spanEnd < firstFrame || spanStart > endFrame)) continue;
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
        overlapStart,
        overlapEnd,
        overlapSec,
        label: `${segA.song.title} → ${segB.song.title}`,
        warning,
        aligned,
        offsetSummary,
      });
    }
    return items;
  }, [beatMaps, endFrame, firstFrame, fps, segments, selectedIndex]);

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

  const finishOverlapDrag = (commit: boolean) => {
    const drag = overlapDrag.current;
    if (!drag) return;
    overlapDrag.current = null;
    setOverlapPreview(null);
    setDragViewportLock(null);
    setSnapGuideFrame(null);
    if (drag.dragging && commit) {
      commitHistoryTransaction();
    }
  };

  const finishFadeDrag = (commit: boolean) => {
    const drag = fadeDrag.current;
    if (!drag) return;
    fadeDrag.current = null;
    setFadePreview(null);
    if (drag.dragging && commit) {
      commitHistoryTransaction();
    }
  };

  const startFadePointerDown = (
    segmentIndex: number,
    edge: 'in' | 'out',
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => {
    const track = trackRef.current;
    const segment = segments[segmentIndex];
    if (event.button !== 0 || !track || !segment || trimDrag.current || overlapDrag.current || fadeDrag.current) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const project = captureEditingCoordinates(track);
    const pointerX = (x: number, y: number) => project(x, y).x;
    const anchorX = pointerX(event.clientX, event.clientY);
    const width = Math.max(1, track.closest('[data-workstation3d]') && !document.fullscreenElement
      ? track.offsetWidth
      : track.getBoundingClientRect().width);
    const clipDurSec = segment.durationFrames / fps;
    const maxSec = Math.min(15, Math.max(0.1, Math.round(clipDurSec * 100) / 100));
    const prevSeg = segmentIndex > 0 ? segments[segmentIndex - 1] : null;
    const nextSeg = segmentIndex < segments.length - 1 ? segments[segmentIndex + 1] : null;
    const isSongBoundary = edge === 'in'
      ? segment.clipIndex === 0
      : (!nextSeg || nextSeg.songIndex !== segment.songIndex);
    const clipField = edge === 'in' ? segment.clip.audio_fade_in : segment.clip.audio_fade_out;
    const songField = isSongBoundary ? (edge === 'in' ? segment.song.audio_fade_in : segment.song.audio_fade_out) : undefined;
    const currentField = typeof clipField === 'number' ? clipField : songField;
    const fallbackOverlapSec = edge === 'in'
      ? ((prevSeg?.overlapAfterFrames ?? 0) / fps)
      : (segment.overlapAfterFrames / fps);
    const initialSec = typeof currentField === 'number'
      ? Math.min(maxSec, Math.max(0, currentField))
      : Math.min(maxSec, fallbackOverlapSec > 0 ? fallbackOverlapSec : 0.8);
    fadeDrag.current = {
      pointerId: event.pointerId,
      segmentIndex,
      songIndex: segment.songIndex,
      clipIndex: segment.clipIndex,
      edge,
      anchorX,
      initialSec,
      maxSec,
      framesPerPixel: frameRange / width,
      pointerX,
      dragging: false,
    };
  };

  const moveFadePointer = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = fadeDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaPx = drag.pointerX(event.clientX, event.clientY) - drag.anchorX;
    if (!drag.dragging) {
      if (Math.abs(deltaPx) < 3) return;
      drag.dragging = true;
      onTrimStart();
      beginHistoryTransaction();
      setHoverFrame(null);
    }
    const signedDeltaSec = ((drag.edge === 'in' ? deltaPx : -deltaPx) * drag.framesPerPixel) / fps;
    const nextSec = Math.round(Math.max(0, Math.min(drag.maxSec, drag.initialSec + signedDeltaSec)) * 100) / 100;
    setSongAudioFade(drag.songIndex, drag.edge, nextSec, drag.clipIndex);
    const seg = segments[drag.segmentIndex];
    if (seg) {
      setFadePreview({ edge: drag.edge, seconds: nextSec, songTitle: seg.song.title });
    }
  };

  const endFadePointer = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = fadeDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    finishFadeDrag(true);
  };

  const startClipPointerDown = (segmentIndex: number, event: ReactPointerEvent<HTMLDivElement>) => {
    const track = trackRef.current;
    if (event.button !== 0 || trimDrag.current || overlapDrag.current || fadeDrag.current || !track) return;
    const segment = segments[segmentIndex];
    const prevSeg = segmentIndex > 0 ? segments[segmentIndex - 1] : null;
    const canDrag = Boolean(segment && prevSeg && prevSeg.blackAfterFrames === 0);
    event.stopPropagation();
    if (!canDrag || !segment || !prevSeg) {
      if (segment) onSelectClip?.(segment.songIndex, segment.clipIndex);
      return;
    }
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const project = captureEditingCoordinates(track);
    const pointerX = (x: number, y: number) => project(x, y).x;
    const anchorX = pointerX(event.clientX, event.clientY);
    const width = Math.max(1, track.closest('[data-workstation3d]') && !document.fullscreenElement
      ? track.offsetWidth
      : track.getBoundingClientRect().width);
    const maxOverlapSec = Math.min(30, Math.floor(Math.min(prevSeg.durationFrames, segment.durationFrames) * 0.85) / fps);
    const rawOverlap = segment.clipIndex > 0 ? segment.clip.audio_overlap : segment.song.audio_overlap;
    const initialOverlapSec = typeof rawOverlap === 'number' && rawOverlap > 0
      ? Math.min(maxOverlapSec, rawOverlap)
      : 0;
    overlapDrag.current = {
      pointerId: event.pointerId,
      segmentIndex,
      songIndex: segment.songIndex,
      clipIndex: segment.clipIndex,
      prevSegmentIndex: segmentIndex - 1,
      anchorX,
      initialOverlapSec,
      maxOverlapSec,
      framesPerPixel: frameRange / width,
      pointerX,
      dragging: false,
    };
  };

  const moveClipPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = overlapDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const deltaPx = drag.pointerX(event.clientX, event.clientY) - drag.anchorX;
    if (!drag.dragging) {
      if (Math.abs(deltaPx) < 4) return;
      drag.dragging = true;
      setDragViewportLock({ firstFrame: liveFirstFrame, endFrame: liveEndFrame });
      onTrimStart();
      beginHistoryTransaction();
      setHoverFrame(null);
    }
    const deltaSec = -(deltaPx * drag.framesPerPixel) / fps;
    const rawOverlap = Math.max(0, Math.min(drag.maxOverlapSec, drag.initialOverlapSec + deltaSec));
    let nextOverlap = rawOverlap;
    const prevSeg = segments[drag.prevSegmentIndex];
    const curSeg = segments[drag.segmentIndex];
    let snapped = false;
    let guide: number | null = null;
    const snapTolSec = Math.max(0.06, (drag.framesPerPixel * 6) / fps);
    const prevEndFrame = prevSeg ? prevSeg.start + prevSeg.durationFrames : 0;
    if (!event.altKey && prevSeg && curSeg) {
      if (rawOverlap <= snapTolSec) {
        nextOverlap = 0;
        snapped = rawOverlap > 0.005;
        guide = prevEndFrame;
      } else {
        const playheadOverlapSec = (prevEndFrame - shownFrame) / fps;
        if (
          playheadOverlapSec > 0.02 &&
          playheadOverlapSec <= drag.maxOverlapSec &&
          Math.abs(rawOverlap - playheadOverlapSec) <= snapTolSec
        ) {
          nextOverlap = playheadOverlapSec;
          snapped = true;
          guide = shownFrame;
        } else if (snapToBeat && nextOverlap > 0.02) {
          nextOverlap = snapOverlapToBeats(
            nextOverlap,
            drag.maxOverlapSec,
            prevSeg,
            curSeg,
            beatMaps.get(prevSeg.songIndex),
            beatMaps.get(curSeg.songIndex),
            fps,
          );
          if (Math.abs(nextOverlap - rawOverlap) > 0.002) {
            snapped = true;
            guide = prevEndFrame - Math.round(nextOverlap * fps);
          }
        }
      }
    }
    setSnapGuideFrame(guide);
    const rounded = Math.round(nextOverlap * 100) / 100;
    setSongAudioOverlap(drag.songIndex, rounded > 0 ? rounded : null, drag.clipIndex);
    if (curSeg) {
      const prevBm = prevSeg ? beatMaps.get(prevSeg.songIndex) : null;
      const outBpm = prevSeg?.song.bpm ?? (prevBm && prevBm.bpm > 0 ? prevBm.bpm : null);
      const beats = outBpm && outBpm > 0 && rounded > 0
        ? Math.round(((rounded * outBpm) / 60) * 10) / 10
        : null;
      setOverlapPreview({ songTitle: curSeg.song.title, seconds: rounded, beats, snapped });
    }
  };

  const nudgeClipOverlap = (segmentIndex: number, nextOverlapSec: number | null) => {
    const segment = segments[segmentIndex];
    const prevSeg = segmentIndex > 0 ? segments[segmentIndex - 1] : null;
    if (!segment || !prevSeg) return;
    const maxOverlapSec = Math.min(30, Math.floor(Math.min(prevSeg.durationFrames, segment.durationFrames) * 0.85) / fps);
    const clamped = nextOverlapSec === null
      ? null
      : Math.round(Math.max(0, Math.min(maxOverlapSec, nextOverlapSec)) * 100) / 100;
    onTrimStart();
    beginHistoryTransaction();
    try {
      setSongAudioOverlap(segment.songIndex, clamped && clamped > 0 ? clamped : null, segment.clipIndex);
    } finally {
      commitHistoryTransaction();
    }
  };

  const handleClipKeyDown = (segmentIndex: number, canDrag: boolean, event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!canDrag) return;
    const segment = segments[segmentIndex];
    if (!segment) return;
    const rawOverlap = segment.clipIndex > 0 ? segment.clip.audio_overlap : segment.song.audio_overlap;
    const current = typeof rawOverlap === 'number' && rawOverlap > 0
      ? rawOverlap
      : 0;
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 0.5 : 0.1;
      const delta = event.key === 'ArrowLeft' ? step : -step;
      nudgeClipOverlap(segmentIndex, current + delta);
    } else if (event.key === '0' || event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault();
      event.stopPropagation();
      nudgeClipOverlap(segmentIndex, null);
    }
  };

  const endClipPointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = overlapDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.dragging) {
      const seg = segments[drag.segmentIndex];
      if (seg) onSelectClip?.(seg.songIndex, seg.clipIndex);
    }
    finishOverlapDrag(true);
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
        className="sequence-nle"
        data-lanes={trackLanes}
        data-testid="sequence-tape-track"
      >
        <div className="sequence-nle-corner mono" aria-hidden="true">TC</div>
        <div
          className="sequence-ruler"
          data-testid="sequence-timeline-ruler"
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            rulerDrag.current = event.pointerId;
            event.currentTarget.setPointerCapture(event.pointerId);
            const ratio = editingRatio(event.currentTarget, event, 'x');
            onSeek(firstFrame + Math.round(ratio * (maxFrame - firstFrame)));
          }}
          onPointerMove={event => {
            if (rulerDrag.current === event.pointerId) {
              const ratio = editingRatio(event.currentTarget, event, 'x');
              onSeek(firstFrame + Math.round(ratio * (maxFrame - firstFrame)));
            }
          }}
          onPointerUp={event => {
            if (rulerDrag.current === event.pointerId) {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                event.currentTarget.releasePointerCapture(event.pointerId);
              }
              rulerDrag.current = null;
            }
          }}
          onPointerCancel={() => { rulerDrag.current = null; }}
          onLostPointerCapture={() => { rulerDrag.current = null; }}
        >
          {rulerTicks.map(tick => (
            <span
              key={tick.frame}
              className="sequence-ruler-tick mono"
              style={{ left: percent(tick.frame) }}
              aria-hidden="true"
            >
              <span>{tick.label}</span>
            </span>
          ))}
          <span
            className="sequence-playhead-cap"
            style={{ left: `min(${percent(shownFrame)}, calc(100% - 2px))` }}
            aria-hidden="true"
          />
          {trackLanes === '2T' && (
            <input
              className="sequence-scrub sequence-ruler-scrub"
              type="range"
              aria-label="Sequence playhead"
              aria-valuetext={describe(shownFrame)}
              min={firstFrame}
              max={maxFrame}
              value={shownFrame}
              onChange={event => onSeek(Number(event.target.value))}
            />
          )}
        </div>

        <div className="sequence-nle-gutter mono" aria-hidden="true">
          {trackLanes === '2T' ? (
            <>
              <span className="sequence-gutter-lane" data-lane="A">A</span>
              <span className="sequence-gutter-lane" data-lane="B">B</span>
            </>
          ) : (
            <span className="sequence-gutter-lane" data-lane="M">M</span>
          )}
        </div>

        <div
          ref={trackRef}
          className="scrubber-track sequence-tape-track sequence-nle-body"
          data-lanes={trackLanes}
          onPointerMove={event => {
            if (event.pointerType === 'touch' || trimDrag.current || overlapDrag.current?.dragging || fadeDrag.current?.dragging) return;
            const ratio = editingRatio(event.currentTarget, event, 'x');
            setHoverFrame(firstFrame + Math.round(ratio * (maxFrame - firstFrame)));
          }}
          onPointerLeave={() => setHoverFrame(null)}
        >
          {trackLanes === '2T' ? (
            <div
              className="sequence-dual-lanes"
              data-testid="sequence-dual-lanes"
              onPointerDown={event => {
                if (event.button !== 0 || trimDrag.current || overlapDrag.current || fadeDrag.current) return;
                event.preventDefault();
                rulerDrag.current = event.pointerId;
                event.currentTarget.setPointerCapture(event.pointerId);
                const ratio = editingRatio(event.currentTarget, event, 'x');
                onSeek(firstFrame + Math.round(ratio * (maxFrame - firstFrame)));
              }}
              onPointerMove={event => {
                if (rulerDrag.current === event.pointerId) {
                  const ratio = editingRatio(event.currentTarget, event, 'x');
                  onSeek(firstFrame + Math.round(ratio * (maxFrame - firstFrame)));
                }
              }}
              onPointerUp={event => {
                if (rulerDrag.current === event.pointerId) {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                    event.currentTarget.releasePointerCapture(event.pointerId);
                  }
                  rulerDrag.current = null;
                }
              }}
              onPointerCancel={() => { rulerDrag.current = null; }}
              onLostPointerCapture={() => { rulerDrag.current = null; }}
            >
              {(['A', 'B'] as const).map(lane => {
                const downbeatPositions: number[] = [];
                if (wheelZoom > 1.05) {
                  for (let i = 0; i < segments.length; i++) {
                    const seg = segments[i];
                    if (laneForSegmentIndex(i) !== lane) continue;
                    const bm = beatMaps.get(seg.songIndex);
                    if (!bm?.downbeats?.length) continue;
                    const clipStart = seg.start;
                    const clipEnd = seg.start + seg.durationFrames;
                    const visStart = Math.max(firstFrame, clipStart);
                    const visEnd = Math.min(endFrame, clipEnd);
                    if (visEnd <= visStart) continue;
                    const srcStart = parseSec(seg.clip.start);
                    const lo = srcStart + (visStart - seg.start) / fps;
                    const hi = srcStart + (visEnd - seg.start) / fps;
                    for (const t of bm.downbeats) {
                      if (t >= lo - 0.015 && t <= hi + 0.015) {
                        const frame = seg.start + (t - srcStart) * fps;
                        if (frame >= firstFrame && frame <= endFrame) downbeatPositions.push(frame);
                      }
                    }
                  }
                }
                return (
                  <div
                    key={lane}
                    className="sequence-lane"
                    data-lane={lane}
                    data-testid={`sequence-lane-${lane.toLowerCase()}`}
                  >
                    {downbeatPositions.length > 0 && (
                      <div className="sequence-lane-downbeats" aria-hidden="true">
                        {downbeatPositions.map((f, idx) => (
                          <span key={idx} className="sequence-lane-downbeat-tick" style={{ left: percent(f) }} />
                        ))}
                      </div>
                    )}
                    {segments.map((segment, index) => {
                      if (laneForSegmentIndex(index) !== lane) return null;
                      const clipStart = segment.start;
                      const clipEnd = segment.start + segment.durationFrames;
                      const visStart = Math.max(firstFrame, clipStart);
                      const visEnd = Math.min(endFrame, clipEnd);
                      if (visEnd <= visStart) return null;
                      const prevSeg = index > 0 ? segments[index - 1] : null;
                      const nextSeg = index < segments.length - 1 ? segments[index + 1] : null;
                      const canDrag = Boolean(prevSeg && prevSeg.blackAfterFrames === 0);
                      const isDragging = overlapDrag.current?.dragging && overlapDrag.current.segmentIndex === index;
                      const rawOverlap = segment.clipIndex > 0 ? segment.clip.audio_overlap : segment.song.audio_overlap;
                      const overlapVal = typeof rawOverlap === 'number' && rawOverlap > 0
                        ? rawOverlap
                        : 0;
                      const visFrames = Math.max(1, visEnd - visStart);
                      const inOverlapFrames = prevSeg && prevSeg.overlapAfterFrames > 0 ? prevSeg.overlapAfterFrames : 0;
                      const outOverlapFrames = nextSeg && segment.overlapAfterFrames > 0 ? segment.overlapAfterFrames : 0;
                      const isSongStart = segment.clipIndex === 0;
                      const isSongEnd = !nextSeg || nextSeg.songIndex !== segment.songIndex;
                      const inFadeRaw = typeof segment.clip.audio_fade_in === 'number'
                        ? segment.clip.audio_fade_in
                        : (isSongStart && typeof segment.song.audio_fade_in === 'number' ? segment.song.audio_fade_in : null);
                      const outFadeRaw = typeof segment.clip.audio_fade_out === 'number'
                        ? segment.clip.audio_fade_out
                        : (isSongEnd && typeof segment.song.audio_fade_out === 'number' ? segment.song.audio_fade_out : null);
                      const inFadeFrames = inFadeRaw !== null
                        ? Math.round(inFadeRaw * fps)
                        : inOverlapFrames;
                      const outFadeFrames = outFadeRaw !== null
                        ? Math.round(outFadeRaw * fps)
                        : outOverlapFrames;
                      const inSpanFrames = Math.min(segment.durationFrames, Math.max(inOverlapFrames, inFadeFrames));
                      const outSpanFrames = Math.min(segment.durationFrames, Math.max(outOverlapFrames, outFadeFrames));
                      const inRampStart = Math.max(visStart, clipStart);
                      const inRampEnd = Math.min(visEnd, clipStart + inSpanFrames);
                      const outRampStart = Math.max(visStart, clipEnd - outSpanFrames);
                      const outRampEnd = Math.min(visEnd, clipEnd);
                      const trackNum = formatTrackIndex(
                        resolveDisplayIndex(
                          segment.songIndex,
                          playlist.songs.length,
                          playlist.index_order,
                          segment.song.display_index,
                        ),
                      );
                      const inHandle = makeHandle(index, index, 'in', clipStart);
                      const outHandle = makeHandle(index, index, 'out', clipEnd);
                      return (
                        <div
                          key={`${segment.songIndex}-${segment.clipIndex}`}
                          className={`sequence-lane-clip${canDrag ? ' is-draggable' : ''}`}
                          tabIndex={canDrag ? 0 : undefined}
                          data-lane={lane}
                          data-segment-index={index}
                          data-song-index={segment.songIndex}
                          data-selected={index === selectedIndex}
                          data-dragging={isDragging ? 'true' : 'false'}
                          data-testid={`sequence-lane-clip-${index}`}
                          data-control-tooltip={
                            canDrag
                              ? `点击选中，左右拖动调整「${segment.song.title}」重叠（当前 ${overlapVal.toFixed(2)}s）；聚焦按 ←/→ 微调 0.1s（Shift 0.5s），双击清零`
                              : `#${trackNum} ${segment.song.title} · Clip ${segment.clipIndex + 1}`
                          }
                          style={{
                            left: percent(visStart),
                            width: `${Math.max(0.2, (100 * visFrames) / frameRange)}%`,
                          }}
                          onPointerDown={event => startClipPointerDown(index, event)}
                          onPointerMove={moveClipPointer}
                          onPointerUp={endClipPointer}
                          onPointerCancel={() => finishOverlapDrag(true)}
                          onLostPointerCapture={() => finishOverlapDrag(true)}
                          onDoubleClick={event => {
                            if (!canDrag) return;
                            event.preventDefault();
                            event.stopPropagation();
                            nudgeClipOverlap(index, null);
                          }}
                          onKeyDown={event => handleClipKeyDown(index, canDrag, event)}
                        >
                          {inSpanFrames > 0 && inRampEnd > inRampStart && (
                            <span
                              className="sequence-overlap-ramp"
                              aria-hidden="true"
                              style={{
                                left: `${(100 * (inRampStart - visStart)) / visFrames}%`,
                                width: `${(100 * (inRampEnd - inRampStart)) / visFrames}%`,
                              }}
                            >
                              <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                                {inFadeFrames > 0 ? (
                                  <>
                                    <polygon
                                      points={`0,0 ${Math.min(100, Math.round((inFadeFrames / inSpanFrames) * 100))},0 0,100`}
                                      fill="rgba(0,0,0,0.3)"
                                    />
                                    <polyline
                                      points={`0,100 ${Math.min(100, Math.round((inFadeFrames / inSpanFrames) * 100))},2 100,2`}
                                      fill="none"
                                      stroke="rgba(255,255,255,0.78)"
                                      strokeWidth="1.6"
                                      vectorEffect="non-scaling-stroke"
                                    />
                                  </>
                                ) : (
                                  <line
                                    x1="0" y1="3" x2="100" y2="3"
                                    stroke="rgba(255,255,255,0.72)"
                                    strokeWidth="1.6"
                                    vectorEffect="non-scaling-stroke"
                                  />
                                )}
                              </svg>
                            </span>
                          )}
                          {outSpanFrames > 0 && outRampEnd > outRampStart && (
                            <span
                              className="sequence-overlap-ramp"
                              aria-hidden="true"
                              style={{
                                left: `${(100 * (outRampStart - visStart)) / visFrames}%`,
                                width: `${(100 * (outRampEnd - outRampStart)) / visFrames}%`,
                              }}
                            >
                              <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                                {outFadeFrames > 0 ? (
                                  <>
                                    <polygon
                                      points={`${Math.max(0, 100 - Math.round((outFadeFrames / outSpanFrames) * 100))},0 100,0 100,100`}
                                      fill="rgba(0,0,0,0.3)"
                                    />
                                    <polyline
                                      points={`0,2 ${Math.max(0, 100 - Math.round((outFadeFrames / outSpanFrames) * 100))},2 100,100`}
                                      fill="none"
                                      stroke="rgba(255,255,255,0.78)"
                                      strokeWidth="1.6"
                                      vectorEffect="non-scaling-stroke"
                                    />
                                  </>
                                ) : (
                                  <line
                                    x1="0" y1="3" x2="100" y2="3"
                                    stroke="rgba(255,255,255,0.72)"
                                    strokeWidth="1.6"
                                    vectorEffect="non-scaling-stroke"
                                  />
                                )}
                              </svg>
                            </span>
                          )}

                          {/* Per-clip left edge IN trim handle */}
                          {clipStart >= firstFrame && (
                            <button
                              type="button"
                              className="sequence-clip-edge"
                              data-edge="in"
                              data-testid={`sequence-clip-trim-${index}-in`}
                              aria-label={`裁剪 ${segment.song.title} 入点`}
                              data-control-tooltip={`拖动修剪「${segment.song.title}」入点（${fmtSec(inHandle.seconds, 3)}）`}
                              onPointerDown={event => startTrim(inHandle, event)}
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
                            />
                          )}

                          {/* Per-clip right edge OUT trim handle */}
                          {clipEnd <= endFrame && (
                            <button
                              type="button"
                              className="sequence-clip-edge"
                              data-edge="out"
                              data-testid={`sequence-clip-trim-${index}-out`}
                              aria-label={`裁剪 ${segment.song.title} 出点`}
                              data-control-tooltip={`拖动修剪「${segment.song.title}」出点（${fmtSec(outHandle.seconds, 3)}）`}
                              onPointerDown={event => startTrim(outHandle, event)}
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
                            />
                          )}

                          {/* Draggable Fade-In / Fade-Out corner handles */}
                          {index > 0 && clipStart >= firstFrame && (
                            <button
                              type="button"
                              className="sequence-fade-handle"
                              data-edge="in"
                              data-active={inFadeFrames > 0 ? 'true' : 'false'}
                              data-testid={`sequence-fade-${index}-in`}
                              aria-label={`调整 ${segment.song.title} 音频淡入`}
                              data-control-tooltip={`左右拖动调整「${segment.song.title}」淡入时长（双击恢复默认）`}
                              style={{ left: `max(6px, ${Math.min(48, (inFadeFrames / visFrames) * 100)}%)` }}
                              onPointerDown={event => startFadePointerDown(index, 'in', event)}
                              onPointerMove={moveFadePointer}
                              onPointerUp={endFadePointer}
                              onPointerCancel={() => finishFadeDrag(true)}
                              onLostPointerCapture={() => finishFadeDrag(true)}
                              onDoubleClick={event => {
                                event.preventDefault();
                                event.stopPropagation();
                                beginHistoryTransaction();
                                try {
                                  setSongAudioFade(segment.songIndex, 'in', null, segment.clipIndex);
                                } finally {
                                  commitHistoryTransaction();
                                }
                              }}
                            />
                          )}
                          {index < segments.length - 1 && clipEnd <= endFrame && (
                            <button
                              type="button"
                              className="sequence-fade-handle"
                              data-edge="out"
                              data-active={outFadeFrames > 0 ? 'true' : 'false'}
                              data-testid={`sequence-fade-${index}-out`}
                              aria-label={`调整 ${segment.song.title} 音频淡出`}
                              data-control-tooltip={`左右拖动调整「${segment.song.title}」淡出时长（双击恢复默认）`}
                              style={{ right: `max(6px, ${Math.min(48, (outFadeFrames / visFrames) * 100)}%)` }}
                              onPointerDown={event => startFadePointerDown(index, 'out', event)}
                              onPointerMove={moveFadePointer}
                              onPointerUp={endFadePointer}
                              onPointerCancel={() => finishFadeDrag(true)}
                              onLostPointerCapture={() => finishFadeDrag(true)}
                              onDoubleClick={event => {
                                event.preventDefault();
                                event.stopPropagation();
                                beginHistoryTransaction();
                                try {
                                  setSongAudioFade(segment.songIndex, 'out', null, segment.clipIndex);
                                } finally {
                                  commitHistoryTransaction();
                                }
                              }}
                            />
                          )}

                          <span className="sequence-lane-clip-label">
                            #{trackNum} {segment.song.title}{(segment.song.clips?.length ?? 0) > 1 ? ` · C${segment.clipIndex + 1}` : ''}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
              <div className="sequence-segment-marks sequence-dual-overlays">
                {visibleJunctions.map((j) => {
                  const ovStart = Math.max(firstFrame, j.overlapStart);
                  const ovEnd = Math.min(endFrame, j.overlapEnd);
                  const showOverlap = j.overlapEnd > j.overlapStart && ovEnd > ovStart;
                  const bandStart = Math.max(firstFrame, j.transStart);
                  const bandEnd = Math.min(endFrame, j.transEnd);
                  const showBand = bandEnd > bandStart;
                  const showLine = (wheelZoom > 1.05 || showOverlap) && j.frame >= firstFrame && j.frame <= endFrame;
                  return (
                    <span key={`jx-${j.index}`} className="sequence-junction-overlay">
                      {showOverlap && (
                        <span
                          className="sequence-overlap-zone"
                          data-testid={`sequence-overlap-zone-${j.index}`}
                          style={{
                            left: percent(ovStart),
                            width: `${Math.max(0.2, (100 * (ovEnd - ovStart)) / frameRange)}%`,
                          }}
                        >
                          <span className="sequence-overlap-cut" aria-hidden="true" />
                          <button
                            type="button"
                            className="sequence-overlap-tag mono"
                            data-testid={`sequence-overlap-audition-${j.index}`}
                            aria-label={`试听交接 ${j.index + 1}（重叠 ${j.overlapSec.toFixed(1)} 秒）`}
                            data-control-tooltip="点击从重叠前 1.5s 试听此交接"
                            onPointerDown={event => event.stopPropagation()}
                            onClick={event => {
                              event.stopPropagation();
                              onAuditionOverlap?.(j.overlapStart);
                            }}
                          >
                            {j.overlapSec.toFixed(1)}s
                          </button>
                        </span>
                      )}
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
            </div>
          ) : (
            <>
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
                  const ovStart = Math.max(firstFrame, j.overlapStart);
                  const ovEnd = Math.min(endFrame, j.overlapEnd);
                  const showOverlap = j.overlapEnd > j.overlapStart && ovEnd > ovStart;
                  const bandStart = Math.max(firstFrame, j.transStart);
                  const bandEnd = Math.min(endFrame, j.transEnd);
                  const showBand = bandEnd > bandStart;
                  const showLine = wheelZoom > 1.05 && j.frame >= firstFrame && j.frame <= endFrame;
                  return (
                    <span key={`jx-${j.index}`} className="sequence-junction-overlay">
                      {showOverlap && (
                        <span
                          className="sequence-overlap-zone"
                          data-testid={`sequence-overlap-zone-${j.index}`}
                          style={{
                            left: percent(ovStart),
                            width: `${Math.max(0.2, (100 * (ovEnd - ovStart)) / frameRange)}%`,
                          }}
                        />
                      )}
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
            </>
          )}
          <div className="scrubber-head" style={{ left: `min(${percent(shownFrame)}, calc(100% - 2px))` }} aria-hidden="true" />
          {snapGuideFrame !== null && snapGuideFrame >= firstFrame && snapGuideFrame <= endFrame && (
            <span
              className="sequence-snap-guide"
              data-testid="sequence-snap-guide"
              style={{ left: percent(snapGuideFrame) }}
              aria-hidden="true"
            />
          )}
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
          {fadePreview && (
            <output className="sequence-tape-hint mono" data-testid="sequence-fade-drag-hint">
              {fadePreview.edge === 'in' ? 'FADE IN' : 'FADE OUT'} {fadePreview.seconds.toFixed(2)}s
              {fadePreview.seconds === 0 ? ' (硬叠)' : ''} · {fadePreview.songTitle}
            </output>
          )}
          {overlapPreview && (
            <output className="sequence-tape-hint mono" data-testid="sequence-overlap-drag-hint">
              OVERLAP {overlapPreview.seconds > 0 ? `${overlapPreview.seconds.toFixed(2)}s` : 'OFF'}
              {overlapPreview.beats !== null ? ` · ≈ ${overlapPreview.beats} 拍` : ''}
              {overlapPreview.snapped ? ' · 节拍锁定' : ''}
              {' · '}{overlapPreview.songTitle}
            </output>
          )}
          {!trimPreview && !fadePreview && !overlapPreview && hoverFrame !== null && hoverFrame >= firstFrame && hoverFrame <= maxFrame && (
            <output className="sequence-tape-hint" aria-hidden="true">{describe(hoverFrame)}</output>
          )}
        </div>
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
                className={`te-btn te-btn-sm andeus-key sequence-junction-key mono${aligned ? ' is-aligned' : ''}`}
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
            <div className="sequence-transport-right">
              <div className="sequence-lane-controls" role="group" aria-label="Track lane view">
                <button
                  type="button"
                  className={`te-btn te-btn-sm andeus-key sequence-lanes-key mono${trackLanes === '2T' ? ' is-active' : ''}`}
                  data-testid="sequence-track-lanes-toggle"
                  data-lanes={trackLanes}
                  aria-label={trackLanes === '2T' ? '切换到单轨视图' : '切换到 A/B 双轨叠轨视图'}
                  aria-pressed={trackLanes === '2T'}
                  data-control-tooltip={trackLanes === '2T'
                    ? '当前为 A/B 双轨视图（2T）：水平拖动片段调整叠轨重叠，点击切换回单轨（1T）'
                    : '当前为单轨视图（1T）：点击切换到 A/B 双轨叠轨视图（2T）'}
                  onClick={toggleTrackLanes}
                >
                  {trackLanes}
                </button>
                {trackLanes === '2T' && (
                  <button
                    type="button"
                    className={`te-btn te-btn-sm icon-key andeus-key sequence-snap-key${snapToBeat ? ' is-active' : ''}`}
                    data-testid="sequence-beat-snap-toggle"
                    aria-label={snapToBeat ? '关闭双轨节拍吸附' : '开启双轨节拍吸附'}
                    aria-pressed={snapToBeat}
                    data-control-tooltip={snapToBeat
                      ? '双轨节拍吸附已开启：拖动片段自动对齐上一曲强拍（按住 ⌥ Option / Alt 临时禁用）'
                      : '点击开启双轨节拍吸附：拖动片段时自动对齐上一曲节拍'}
                    onClick={() => setSnapToBeat(!snapToBeat)}
                  >
                    <Magnet size={11} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                )}
              </div>
              {transportEnd}
            </div>
          </div>
        );
      })()}
    </>
  );
}
