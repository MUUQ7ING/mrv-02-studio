import { RefreshCw, WandSparkles } from 'lucide-react';
import { isPublicDemo } from '../api/publicDemo';
import { useShortcutActions } from '../state/shortcuts';
import { PanelLegend } from './ui/PanelLegend';
import { IconKey } from './ui/IconKey';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePlaybackTime, useStudioStore } from '../state/useStudioStore';
import { fmtSec } from '../utils/time';
import { LyricSourceActions } from './LyricSource';
import { RotaryKnob } from './ui/RotaryKnob';
import { TactileButton } from './ui/TactileButton';
import { useWheelSteps } from './ui/useWheelSteps';
import { revealInScroller } from './workstation3d/coordinates';
import './lyrics-panel.css';

const MIN_VISIBLE_LYRICS = 4;

export function LyricsPanel({ onPreviewSeek }: { onPreviewSeek?: (seconds: number) => void }) {
  const {
    activeSong,
    lyricsLines,
    loadingLyrics,
    seekTo,
    nudgeLyricsOffset,
    resetLyricsOffset,
    alignLyricToCurrent,
    refetchLyrics,
    syncLyricsToMv,
    syncingLyricsMv,
  } = useStudioStore();
  const trimCurrentSec = usePlaybackTime();

  const viewportRef = useRef<HTMLDivElement>(null);
  const focusedRow = useRef<HTMLDivElement>(null);
  const [manualFocusIdx, setManualFocusIdx] = useState<number | null>(null);
  const [visibleLyrics, setVisibleLyrics] = useState(MIN_VISIBLE_LYRICS);

  const hasTranslation = lyricsLines.some((ln) => Boolean(ln.trans));
  useLayoutEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const rowHeight = hasTranslation ? 48 : 34;
    const compute = () => {
      const h = el.clientHeight;
      if (h > 0) {
        setVisibleLyrics(Math.max(MIN_VISIBLE_LYRICS, Math.floor((h - 4) / rowHeight)));
      }
    };
    compute();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(compute);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasTranslation]);

  const offset = Number(activeSong?.lyrics_offset) || 0;
  const activeLyricIdx = lyricsLines.findIndex((line, idx) => {
    const start = (line.time || 0) + offset;
    const end = idx + 1 < lyricsLines.length ? (lyricsLines[idx + 1].time || 0) + offset : start + 6;
    return trimCurrentSec >= start && trimCurrentSec < end;
  });
  const offsetStr = `${offset >= 0 ? '+' : ''}${offset.toFixed(1)}s`;

  const maxIdx = Math.max(0, lyricsLines.length - 1);
  const autoFocusIdx = activeLyricIdx >= 0 ? activeLyricIdx : 0;
  const focusIdx = Math.max(0, Math.min(maxIdx, manualFocusIdx ?? autoFocusIdx));

  const firstVisible = Math.max(
    0,
    Math.min(focusIdx - Math.max(1, Math.floor(visibleLyrics / 3)), lyricsLines.length - visibleLyrics),
  );
  const alignIndex = manualFocusIdx ?? activeLyricIdx;
  useEffect(() => {
    setManualFocusIdx(null);
  }, [activeLyricIdx, activeSong?.title, lyricsLines.length]);

  useLayoutEffect(() => {
    if (viewportRef.current && focusedRow.current) {
      revealInScroller(viewportRef.current, focusedRow.current, 'y');
    }
  }, [focusIdx, firstVisible, lyricsLines.length]);

  useWheelSteps(viewportRef, lyricsLines.length > 1, step => {
    setManualFocusIdx(prev => Math.max(0, Math.min(maxIdx, (prev ?? autoFocusIdx) + step)));
  }, `${activeSong?.title}:${activeLyricIdx}:${lyricsLines.length}`);

  useShortcutActions({
    lyricEarlier: () => nudgeLyricsOffset(-0.2),
    lyricLater: () => nudgeLyricsOffset(0.2),
    lyricReset: resetLyricsOffset,
    lyricAlign: alignIndex >= 0 && lyricsLines[alignIndex] ? () => alignLyricToCurrent(lyricsLines[alignIndex]) : undefined,
  });

  return (
    <section className="panel-box lyrics-col" aria-label="Lyrics" data-testid="lyrics-panel">
      <div className="panel-head lyrics-head">
        <PanelLegend label="歌词" legend="Lyrics" printLegend />
        <div className="lyrics-head-actions" data-testid="lyrics-source-actions">
          <span className="lyrics-source-label">来源</span>
          <LyricSourceActions />
        </div>
      </div>
      <div ref={viewportRef} className="lyrics-scroll">
        {loadingLyrics ? (
          <div className="lyrics-skeleton-list" role="status" aria-label="正在加载歌词">
            <div className="lyrics-skeleton-row"><span className="lyrics-skeleton-time" /><span className="lyrics-skeleton-line w-70" /></div>
            <div className="lyrics-skeleton-row"><span className="lyrics-skeleton-time" /><span className="lyrics-skeleton-line w-90" /></div>
            <div className="lyrics-skeleton-row"><span className="lyrics-skeleton-time" /><span className="lyrics-skeleton-line w-55" /></div>
          </div>
        ) : lyricsLines.length === 0 ? (
          <div className="lyrics-empty">
            <span>NO LYRICS LOADED</span>
            {!isPublicDemo && (
              <TactileButton
                size="xs"
                data-testid="lyrics-empty-fetch-btn"
                onClick={() => void refetchLyrics()}
              >
                拉取歌词
              </TactileButton>
            )}
          </div>
        ) : (
          lyricsLines.slice(firstVisible, firstVisible + visibleLyrics).map((ln, index) => {
            const lIdx = firstVisible + index;
            const isActive = lIdx === activeLyricIdx;
            const isFocused = lIdx === manualFocusIdx;
            const showAlign = lIdx === focusIdx;
            const origText = ln.orig || ln.text || '';
            return (
              <div
                key={lIdx}
                ref={showAlign ? focusedRow : undefined}
                data-testid={`lyric-row-${lIdx}`}
                data-lyric-idx={lIdx}
                data-active={isActive ? 'true' : 'false'}
                className={isActive || isFocused ? 'lyric-row active' : 'lyric-row'}
                onClick={() => {
                  setManualFocusIdx(null);
                  (onPreviewSeek ?? seekTo)(Math.max(0, (ln.time || 0) + offset));
                }}
              >
                <button
                  type="button"
                  className="lyric-time lyric-seek"
                  aria-label={`Seek to lyric at ${fmtSec(ln.time || 0)}`}
                >
                  {fmtSec(ln.time || 0)}
                </button>
                <div className="lyric-text">
                  <div className="lyric-orig">{origText}</div>
                  {ln.trans ? <div className="lyric-trans">{ln.trans}</div> : null}
                </div>
                {showAlign && (
                  <IconKey
                    icon="align"
                    label="将高亮歌词对齐到当前播放位置"
                    data-testid="lyrics-align-btn"
                    size="xs"
                    onClick={event => {
                      event.stopPropagation();
                      alignLyricToCurrent(ln);
                    }}
                  />
                )}
              </div>
            );
          })
        )}
      </div>
      <div className="lyrics-foot">
        <div className="lyric-offset-bay">
          <PanelLegend label="偏移" legend="Offset" printLegend />
          <div className="lyrics-toolbar">
            <span className="lyrics-offset-val" data-testid="lyrics-offset-readout">{offsetStr}</span>
            <RotaryKnob
              compact
              hideValue
              label="Lyrics offset"
              tone="green"
              min={-Math.max(5, Math.ceil(Math.abs(offset)))}
              max={Math.max(5, Math.ceil(Math.abs(offset)))}
              step={0.1}
              unit="s"
              value={offset}
              defaultValue={0}
              onChange={value => nudgeLyricsOffset(value - offset)}
            />
            <TactileButton
              size="xs"
              data-testid="lyrics-offset-minus"
              aria-label="歌词提前 0.2 秒"
              title="歌词提前 0.2 秒 (-0.2s)"
              onClick={() => nudgeLyricsOffset(-0.2)}
            >
              −
            </TactileButton>
            <TactileButton
              size="xs"
              data-testid="lyrics-offset-plus"
              aria-label="歌词延后 0.2 秒"
              title="歌词延后 0.2 秒 (+0.2s)"
              onClick={() => nudgeLyricsOffset(0.2)}
            >
              +
            </TactileButton>
            <TactileButton
              size="xs"
              data-testid="lyrics-offset-reset"
              aria-label="重置歌词偏移为 0 秒"
              title="重置歌词偏移为 0 秒"
              onClick={() => resetLyricsOffset()}
            >
              0
            </TactileButton>
            {lyricsLines.length > 0 && (
              <TactileButton
                size="xs"
                data-testid="lyrics-sync-mv-btn"
                aria-label={syncingLyricsMv ? 'MV 歌词自动对齐中' : 'MV 歌词自动对齐'}
                title={syncingLyricsMv ? '对齐中…' : '自动对齐 MV 与歌词（DTW 音轨比对）'}
                disabled={syncingLyricsMv || loadingLyrics}
                onClick={() => void syncLyricsToMv()}
              >
                {syncingLyricsMv ? (
                  <RefreshCw size={12} strokeWidth={2} className="beat-spin" aria-hidden="true" />
                ) : (
                  <WandSparkles size={12} strokeWidth={2} aria-hidden="true" />
                )}
              </TactileButton>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
