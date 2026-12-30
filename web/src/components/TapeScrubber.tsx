import { Magnet } from 'lucide-react';
import { editingRatio } from './workstation3d/coordinates';
import { shortcutAria, useShortcuts } from '../state/shortcuts';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { snapTimeToBeat } from '../../../remotion/src/utils/beatAlign';
import { useSnapToBeat } from '../state/rhythmPrefs';
import { usePlaybackTime, useStudioStore } from '../state/useStudioStore';
import { computeTimeRulerTicks, fmtSec, parseSec } from '../utils/time';
import { IconKey } from './ui/IconKey';
import { TapeWaveform } from './TapeWaveform';
import { TactileButton } from './ui/TactileButton';

function ScrubberPlayhead({ winStart, winSpan }: { winStart: number; winSpan: number }) {
  const trimCurrentSec = usePlaybackTime();
  const pct = Math.max(0, Math.min(100, ((trimCurrentSec - winStart) / winSpan) * 100));
  return <div className="scrubber-head" style={{ left: `${pct}%` }} />;
}

function ScrubberPlayheadCap({ winStart, winSpan }: { winStart: number; winSpan: number }) {
  const trimCurrentSec = usePlaybackTime();
  const pct = Math.max(0, Math.min(100, ((trimCurrentSec - winStart) / winSpan) * 100));
  return (
    <span
      className="sequence-playhead-cap"
      style={{ left: `min(${pct}%, calc(100% - 2px))` }}
      aria-hidden="true"
    />
  );
}

export function TapeScrubber({
  previewTransport,
  onZoomChange,
}: {
  previewTransport?: { playing: boolean; toggle: () => void; seek: (seconds: number) => void; currentTime: () => number };
  onZoomChange?: (zoom: { factor: number; reset: () => void } | null) => void;
}) {
  const {
    activeClip,
    activeIdx,
    activePlaybackUrl,
    activeBeatMap,
    trimTotalSec,
    setFallbackDuration,
    isPlaying,
    trimLoopPlaying,
    setTrimLoopPlaying,
    togglePlay,
    seekTo,
    setTrimPoint,
    nudgeTrim,
    setScrubPoint,
    beginHistoryTransaction,
    commitHistoryTransaction,
  } = useStudioStore();
  const { binding } = useShortcuts();
  const [snapToBeat, setSnapToBeat] = useSnapToBeat();
  const hasBeatMap = Boolean(activeBeatMap && activeBeatMap.bpm > 0);

  const seek = previewTransport?.seek ?? seekTo;
  const playing = previewTransport?.playing ?? isPlaying;
  const trackRef = useRef<HTMLDivElement | null>(null);
  const rulerDrag = useRef<number | null>(null);
  const projectedDrag = useRef<number | null>(null);
  const draggingHandleRef = useRef<'in' | 'out' | null>(null);
  const [draggingHandle, setDraggingHandle] = useState<'in' | 'out' | null>(null);
  const [viewWindow, setViewWindow] = useState<{ start: number; end: number } | null>(null);

  const startSec = parseSec(activeClip?.start);
  const endSec = parseSec(activeClip?.end);
  const total = trimTotalSec > 0 ? trimTotalSec : Math.max(endSec, 1);

  useEffect(() => {
    setViewWindow(null);
  }, [activeIdx, activePlaybackUrl]);

  const winStart = viewWindow ? Math.max(0, Math.min(total - 0.5, viewWindow.start)) : 0;
  const winEnd = viewWindow ? Math.max(winStart + 0.5, Math.min(total, viewWindow.end)) : total;
  const winSpan = Math.max(0.5, winEnd - winStart);
  const zoomFactor = total / winSpan;
  const rulerTicks = useMemo(() => computeTimeRulerTicks(winStart, winEnd), [winStart, winEnd]);

  const toPct = (sec: number) => ((sec - winStart) / winSpan) * 100;
  const leftRawPct = toPct(startSec);
  const rightRawPct = toPct(endSec);
  const leftPct = Math.max(0, Math.min(100, leftRawPct));
  const rightPct = Math.max(leftPct, Math.min(100, rightRawPct));
  const inVisible = leftRawPct >= -1 && leftRawPct <= 101;
  const outVisible = rightRawPct >= -1 && rightRawPct <= 101;
  const rangeVisible = rightRawPct > 0 && leftRawPct < 100;

  const toggleClipZoom = () => {
    if (total <= 2) return;
    const clipLen = Math.max(1, endSec - startSec);
    const pad = Math.min(total * 0.08, Math.max(1.5, clipLen * 0.1));
    const targetStart = Math.max(0, startSec - pad);
    const targetEnd = Math.min(total, endSec + pad);
    if (targetEnd - targetStart >= total * 0.96) {
      setViewWindow(null);
      return;
    }
    setViewWindow(prev => {
      const alreadyFocused =
        prev !== null &&
        Math.abs(prev.start - targetStart) <= 0.4 &&
        Math.abs(prev.end - targetEnd) <= 0.4;
      return alreadyFocused ? null : { start: targetStart, end: targetEnd };
    });
  };

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (total <= 1) return;
      event.preventDefault();
      const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.shiftKey;
      const ratio = editingRatio(el, event, 'x');
      setViewWindow(prev => {
        const curStart = prev ? prev.start : 0;
        const curEnd = prev ? prev.end : total;
        const curSpan = Math.max(0.5, curEnd - curStart);
        if (horizontal) {
          if (curSpan >= total) return prev;
          const rawDelta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
          const width = Math.max(1, el.getBoundingClientRect().width);
          const shift = (rawDelta / width) * curSpan * 1.25;
          const nextStart = Math.max(0, Math.min(total - curSpan, curStart + shift));
          return { start: nextStart, end: nextStart + curSpan };
        }
        const factor = Math.exp(Math.max(-0.55, Math.min(0.55, event.deltaY * 0.0025)));
        const minSpan = Math.min(total, Math.max(2, total / 60));
        const nextSpan = Math.max(minSpan, Math.min(total, curSpan * factor));
        if (nextSpan >= total * 0.995) return null;
        const anchor = curStart + ratio * curSpan;
        const nextStart = Math.max(0, Math.min(total - nextSpan, anchor - ratio * nextSpan));
        return { start: nextStart, end: nextStart + nextSpan };
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [total]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const handle = draggingHandleRef.current;
      const track = trackRef.current;
      if (!handle || !track) return;
      const ratio = editingRatio(track, e, 'x');
      const rawSec = winStart + ratio * winSpan;
      const shouldSnap = Boolean(activeBeatMap) && (snapToBeat ? !e.altKey : e.altKey);
      const sec = shouldSnap && activeBeatMap
        ? snapTimeToBeat(rawSec, activeBeatMap)
        : Math.round(rawSec * 10) / 10;
      setScrubPoint(handle, sec);
    };
    const onUp = () => {
      if (!draggingHandleRef.current) return;
      draggingHandleRef.current = null;
      setDraggingHandle(null);
      commitHistoryTransaction();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [activeBeatMap, commitHistoryTransaction, setScrubPoint, snapToBeat, winSpan, winStart]);

  useEffect(() => () => {
    if (draggingHandleRef.current) {
      draggingHandleRef.current = null;
      commitHistoryTransaction();
    }
  }, [commitHistoryTransaction]);

  const onTrackClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!trackRef.current) return;
    seek(winStart + editingRatio(trackRef.current, e, 'x') * winSpan);
  };

  const onZoomChangeRef = useRef(onZoomChange);
  onZoomChangeRef.current = onZoomChange;
  useLayoutEffect(() => {
    if (zoomFactor > 1.05) {
      onZoomChangeRef.current?.({ factor: zoomFactor, reset: () => setViewWindow(null) });
    } else {
      onZoomChangeRef.current?.(null);
    }
  }, [zoomFactor]);

  return (
    <div className="scrubber-box" data-testid="tape-scrubber">
      <div className="sequence-nle tape-nle" data-testid="tape-nle-timeline">
        <div className="sequence-nle-corner mono" aria-hidden="true">TC</div>
        <div
          className="sequence-ruler"
          data-testid="tape-timeline-ruler"
          onPointerDown={event => {
            if (event.button !== 0) return;
            event.preventDefault();
            rulerDrag.current = event.pointerId;
            event.currentTarget.setPointerCapture(event.pointerId);
            seek(winStart + editingRatio(event.currentTarget, event, 'x') * winSpan);
          }}
          onPointerMove={event => {
            if (rulerDrag.current === event.pointerId) {
              seek(winStart + editingRatio(event.currentTarget, event, 'x') * winSpan);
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
              key={tick.seconds}
              className="sequence-ruler-tick mono"
              style={{ left: `${toPct(tick.seconds)}%` }}
              aria-hidden="true"
            >
              <span>{tick.label}</span>
            </span>
          ))}
          <ScrubberPlayheadCap winStart={winStart} winSpan={winSpan} />
        </div>
        <div className="sequence-nle-gutter mono" aria-hidden="true">
          <span className="sequence-gutter-lane" data-lane="M">M</span>
        </div>
        <div
          ref={trackRef}
          className="scrubber-track sequence-nle-body"
          onClick={onTrackClick}
          onPointerDown={event => {
            if (event.button !== 0 || !event.currentTarget.closest('[data-workstation3d]') ||
                (event.target as Element).closest('.scrubber-handle')) return;
            projectedDrag.current = event.pointerId;
            event.currentTarget.setPointerCapture(event.pointerId);
            seek(winStart + editingRatio(event.currentTarget, event, 'x') * winSpan);
          }}
          onPointerMove={event => {
            if (projectedDrag.current === event.pointerId) seek(winStart + editingRatio(event.currentTarget, event, 'x') * winSpan);
          }}
          onLostPointerCapture={() => { projectedDrag.current = null; }}
        >
          <TapeWaveform
            index={activeIdx}
            mediaUrl={activePlaybackUrl}
            duration={trimTotalSec}
            beatMap={activeBeatMap}
            viewStart={winStart}
            viewEnd={winEnd}
            beatClipRange={endSec > startSec ? { start: startSec, end: endSec } : null}
            showBeatLines={zoomFactor > 1.05}
            onWaveformDuration={setFallbackDuration}
          />
          {rangeVisible && (
            <div
              className="scrubber-range"
              style={{ left: `${leftPct}%`, width: `${Math.max(0.8, rightPct - leftPct)}%` }}
            />
          )}
          <ScrubberPlayhead winStart={winStart} winSpan={winSpan} />
          {inVisible && (
            <div
              className="scrubber-handle in"
              data-testid="scrubber-handle-in"
              data-dragging={draggingHandle === 'in' ? 'true' : 'false'}
              aria-label="拖动调整入点"
              data-control-tooltip={
                activeBeatMap
                  ? snapToBeat
                    ? '拖动调整入点（已开启强拍吸附 · 按住 ⌥ Option / Alt 临时关闭）'
                    : '拖动调整入点（自由拖动 · 按住 ⌥ Option / Alt 临时开启吸附）'
                  : '拖动调整入点'
              }
              style={{ left: `clamp(8px, ${leftPct}%, 100%)` }}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!draggingHandleRef.current) beginHistoryTransaction();
                draggingHandleRef.current = 'in';
                setDraggingHandle('in');
              }}
            />
          )}
          {outVisible && (
            <div
              className="scrubber-handle out"
              data-testid="scrubber-handle-out"
              data-dragging={draggingHandle === 'out' ? 'true' : 'false'}
              aria-label="拖动调整出点"
              data-control-tooltip={
                activeBeatMap
                  ? snapToBeat
                    ? '拖动调整出点（已开启强拍吸附 · 按住 ⌥ Option / Alt 临时关闭）'
                    : '拖动调整出点（自由拖动 · 按住 ⌥ Option / Alt 临时开启吸附）'
                  : '拖动调整出点'
              }
              style={{ left: `clamp(0px, ${rightPct}%, calc(100% - 8px))` }}
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (!draggingHandleRef.current) beginHistoryTransaction();
                draggingHandleRef.current = 'out';
                setDraggingHandle('out');
              }}
            />
          )}
        </div>
      </div>

      <div className="transport-row">
        <div className="transport-btns">
          <IconKey
            icon={playing ? 'pause' : 'play'}
            label={playing ? '暂停播放' : '播放试听'}
            id="transport-play-key"
            data-testid="transport-play"
            aria-keyshortcuts={shortcutAria(binding('play'))}
            onClick={previewTransport?.toggle ?? (() => togglePlay())}
          />
          <IconKey
            icon="repeat"
            label={trimLoopPlaying ? '关闭片段循环播放' : '开启片段循环播放'}
            active={trimLoopPlaying}
            aria-pressed={trimLoopPlaying}
            data-testid="transport-loop"
            onClick={() => setTrimLoopPlaying(!trimLoopPlaying)}
          />
          <IconKey
            icon="zoom-in"
            label="放大聚焦当前截取片段"
            data-testid="transport-zoom"
            onClick={toggleClipZoom}
          />
          <TactileButton
            className="icon-key"
            active={snapToBeat && hasBeatMap}
            aria-pressed={snapToBeat && hasBeatMap}
            disabled={!hasBeatMap}
            data-testid="beat-snap-toggle"
            aria-label={snapToBeat ? '关闭强拍吸附' : '开启强拍吸附'}
            title={
              !hasBeatMap
                ? '暂无节拍地图，无法吸附'
                : snapToBeat
                  ? '强拍吸附：已开启（拖动 I/O 时按住 ⌥ Option / Alt 临时关闭）'
                  : '强拍吸附：已关闭（拖动 I/O 时按住 ⌥ Option / Alt 临时开启）'
            }
            onClick={() => setSnapToBeat(!snapToBeat)}
          >
            <Magnet size={15} strokeWidth={2} aria-hidden="true" />
          </TactileButton>
        </div>

        <div className="tape-points" role="group" aria-label="Trim points">
          {(['in', 'out'] as const).map(point => {
            const isIn = point === 'in';
            return (
              <div className="io-box" data-testid={`io-${point}-box`} key={point}>
                <div className="io-top">
                  <span className="io-label print-legend">{isIn ? 'IN' : 'OUT'}</span>
                  <button
                    type="button"
                    className="io-readout"
                    aria-label={isIn ? '跳到入点' : '跳到出点'}
                    data-control-tooltip={`${isIn ? '点击跳到入点' : '点击跳到出点'} · 滚轮/方向键微调 0.1s (Shift 1s)`}
                    data-testid={isIn ? 'transport-jump-in' : 'transport-jump-out'}
                    onClick={() => seek(isIn ? startSec : endSec)}
                    onWheel={event => {
                      if (event.deltaY === 0) return;
                      event.preventDefault();
                      const dir = event.deltaY < 0 ? 1 : -1;
                      nudgeTrim(point, dir * (event.shiftKey ? 1 : 0.1));
                    }}
                    onKeyDown={event => {
                      const dir =
                        event.key === 'ArrowRight' || event.key === 'ArrowUp'
                          ? 1
                          : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
                            ? -1
                            : 0;
                      if (!dir) return;
                      event.preventDefault();
                      event.stopPropagation();
                      nudgeTrim(point, dir * (event.shiftKey ? 1 : 0.1));
                    }}
                  >
                    {fmtSec(isIn ? startSec : endSec)}
                  </button>
                </div>
                <div className="io-btns">
                  <TactileButton
                    id={`trim-set-${point}-key`}
                    className="trim-set-key"
                    size="xs"
                    aria-label={isIn ? '设为当前入点' : '设为当前出点'}
                    title={isIn ? '设为当前入点 (I)' : '设为当前出点 (O)'}
                    aria-keyshortcuts={shortcutAria(binding(isIn ? 'markIn' : 'markOut'))}
                    onClick={() => setTrimPoint(point, previewTransport?.currentTime())}
                  >
                    {isIn ? 'I' : 'O'}
                  </TactileButton>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
