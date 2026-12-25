import { ChevronDown, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useStudioStore } from '../state/useStudioStore';
import type { SongClip } from '../types/studio';
import { fmtSec, getEffectiveClips } from '../utils/time';
import { TactileButton } from './ui/TactileButton';
import './rhythm-strip.css';

export function MonitorBeatReadout() {
  const { activeSong, activeBeatMap } = useStudioStore();
  if (!activeSong) return null;
  const detectedBpm = activeBeatMap && activeBeatMap.bpm > 0 ? activeBeatMap.bpm : null;
  const effectiveBpm = activeSong.bpm ?? detectedBpm;
  const keyInfo = activeBeatMap?.key?.camelot ? activeBeatMap.key : null;
  const halfBeatActive = Math.abs(activeSong.beat_shift || 0) >= 0.25;
  if (!effectiveBpm && !keyInfo) return null;
  const tooltipParts: string[] = [];
  if (effectiveBpm) {
    const conf = activeBeatMap && activeBeatMap.bpm > 0 && Number.isFinite(activeBeatMap.bpm_confidence)
      ? ` · 置信度 ${Math.round(Math.max(0, Math.min(1, activeBeatMap.bpm_confidence)) * 100)}%`
      : '';
    tooltipParts.push(`节拍 ${effectiveBpm.toFixed(1)} BPM${halfBeatActive ? ' (+0.5 偏移)' : ''}${conf}`);
  }
  if (keyInfo) {
    tooltipParts.push(`调性 ${keyInfo.camelot} (${keyInfo.tonic} ${keyInfo.mode})`);
  }
  return (
    <span
      className="monitor-beat-readout mono"
      data-testid="monitor-beat-readout"
      data-control-tooltip={tooltipParts.join(' · ')}
    >
      {halfBeatActive && <span className="beat-pill-dot" aria-hidden="true" />}
      {effectiveBpm ? <span>{effectiveBpm.toFixed(1)} BPM</span> : null}
      {effectiveBpm && keyInfo ? <span className="monitor-beat-sep" aria-hidden="true">·</span> : null}
      {keyInfo ? <span className="monitor-beat-key" data-testid="beat-key-badge">{keyInfo.camelot}</span> : null}
    </span>
  );
}

export function RhythmControls({ onApplied }: { onApplied?: () => void } = {}) {
  const {
    activeSong,
    activeBeatMap,
    analyzingBeats,
    beginHistoryTransaction,
    commitHistoryTransaction,
    updateActiveSongField,
    reanalyzeBeats,
    switchTrimClip,
  } = useStudioStore();

  if (!activeSong) return null;

  const detectedBpm = activeBeatMap && activeBeatMap.bpm > 0 ? activeBeatMap.bpm : null;
  const effectiveBpm = activeSong.bpm ?? detectedBpm;
  const confidencePct =
    activeBeatMap && activeBeatMap.bpm > 0 && Number.isFinite(activeBeatMap.bpm_confidence)
      ? Math.round(Math.max(0, Math.min(1, activeBeatMap.bpm_confidence)) * 100)
      : null;
  const halfBeatActive = Math.abs(activeSong.beat_shift || 0) >= 0.25;

  const scaleBpm = (factor: number) => {
    if (!effectiveBpm) return;
    const next = Math.round(effectiveBpm * factor * 10) / 10;
    if (next < 40 || next > 240) return;
    updateActiveSongField('bpm', next);
    void reanalyzeBeats({ bpm: next, beat_shift: activeSong.beat_shift || 0 });
  };

  const toggleHalfBeat = () => {
    const nextShift = halfBeatActive ? 0 : 0.5;
    updateActiveSongField('beat_shift', nextShift);
    const keepBpm =
      typeof activeSong.bpm === 'number' &&
      detectedBpm !== null &&
      Math.abs(activeSong.bpm - detectedBpm) > 0.25
        ? activeSong.bpm
        : null;
    void reanalyzeBeats({ bpm: keepBpm, beat_shift: nextShift });
  };

  const applyManualBpm = () => {
    const manualBpm = activeSong.bpm;
    const validBpm = typeof manualBpm === 'number' && manualBpm >= 40 && manualBpm <= 240 ? manualBpm : null;
    void reanalyzeBeats({ bpm: validBpm, beat_shift: activeSong.beat_shift || 0 });
  };

  const triggerReanalyze = () => {
    updateActiveSongField('bpm', null);
    void reanalyzeBeats({ bpm: null, beat_shift: activeSong.beat_shift || 0 });
  };

  const rawHighlights = activeBeatMap?.highlights ?? [];
  const topHighlightScore = rawHighlights.reduce((best, h) => Math.max(best, h.score), -1);
  const highlights = [...rawHighlights].sort((a, b) => a.start - b.start);

  const handleHighlightSelect = (rawValue: string) => {
    if (!rawValue) return;
    const addAsNewClip = rawValue.startsWith('add:');
    const idx = Number(addAsNewClip ? rawValue.slice(4) : rawValue);
    const picked = Number.isInteger(idx) ? highlights[idx] : undefined;
    if (!picked || !Number.isFinite(picked.start) || !Number.isFinite(picked.end) || picked.end <= picked.start) {
      return;
    }

    if (addAsNewClip) {
      const currentClips = getEffectiveClips(activeSong);
      const nextClips: SongClip[] = [
        ...currentClips,
        {
          start: fmtSec(picked.start),
          end: fmtSec(picked.end),
          reason: '',
          reason_mode: 'auto',
          reason_timings: [],
        },
      ];
      beginHistoryTransaction();
      try {
        updateActiveSongField('clips', nextClips);
      } finally {
        commitHistoryTransaction();
      }
      switchTrimClip(nextClips.length - 1);
      onApplied?.();
      return;
    }

    beginHistoryTransaction();
    try {
      updateActiveSongField('start', fmtSec(picked.start));
      updateActiveSongField('end', fmtSec(picked.end));
    } finally {
      commitHistoryTransaction();
    }
    onApplied?.();
  };

  return (
    <div className="rhythm-inline-panel" data-testid="beat-meta-row">
      <div className="beat-popover-row">
        <label className="beat-popover-bpm" title="输入自定义 BPM 后按回车重新分析">
          <span className="fx-block-title">BPM</span>
          <input
            type="number"
            className="te-input mono rhythm-bpm-input"
            data-testid="meta-bpm-input"
            min={40}
            max={240}
            step={0.1}
            value={activeSong.bpm ?? ''}
            placeholder={detectedBpm ? detectedBpm.toFixed(1) : 'AUTO'}
            onChange={(e) => {
              const raw = e.target.value.trim();
              if (!raw) {
                updateActiveSongField('bpm', null);
                return;
              }
              const parsed = Number(raw);
              if (Number.isFinite(parsed)) {
                updateActiveSongField('bpm', parsed);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                applyManualBpm();
              }
            }}
          />
        </label>
        {confidencePct !== null && (
          <span className="rhythm-confidence mono" data-testid="beat-confidence" data-control-tooltip="BPM 检测置信度">
            {confidencePct}%
          </span>
        )}
        <div className="rhythm-actions">
          <TactileButton
            size="xs"
            className="rhythm-btn"
            data-testid="beat-half-btn"
            title="半速 (÷2)"
            disabled={analyzingBeats || !effectiveBpm || effectiveBpm / 2 < 40}
            onClick={() => scaleBpm(0.5)}
          >
            ÷2
          </TactileButton>
          <TactileButton
            size="xs"
            className="rhythm-btn"
            data-testid="beat-double-btn"
            title="倍速 (×2)"
            disabled={analyzingBeats || !effectiveBpm || effectiveBpm * 2 > 240}
            onClick={() => scaleBpm(2)}
          >
            ×2
          </TactileButton>
          <TactileButton
            size="xs"
            className="rhythm-btn"
            data-testid="beat-shift-btn"
            title="半拍偏移 (+0.5)"
            active={halfBeatActive}
            aria-pressed={halfBeatActive}
            disabled={analyzingBeats}
            onClick={toggleHalfBeat}
          >
            +0.5
          </TactileButton>
          <TactileButton
            size="xs"
            className="rhythm-btn rhythm-btn-icon"
            data-testid="beat-reanalyze-btn"
            aria-label="重新分析节拍网格"
            title="重新分析当前曲目的节拍、强拍与高潮片段"
            disabled={analyzingBeats}
            onClick={triggerReanalyze}
          >
            <RefreshCw size={11} strokeWidth={2} className={analyzingBeats ? 'rhythm-spin' : undefined} aria-hidden="true" />
          </TactileButton>
        </div>
      </div>

      {highlights.length > 0 && (
        <div className="beat-popover-row beat-popover-hook" data-testid="beat-highlights-row">
          <span className="fx-block-title">HOOK</span>
          <select
            className="te-input mono rhythm-hook-select"
            data-testid="beat-highlights-select"
            aria-label="高潮建议片段"
            value=""
            onChange={(e) => handleHighlightSelect(e.target.value)}
          >
            <option value="" disabled>
              选择高潮片段 ({highlights.length})…
            </option>
            <optgroup label="应用到当前片段">
              {highlights.map((h, i) => {
                const isBest = rawHighlights.length > 1 && h.score === topHighlightScore;
                return (
                  <option key={`apply-${h.start}-${h.end}-${i}`} value={String(i)}>
                    #{i + 1} {fmtSec(h.start)}–{fmtSec(h.end)} ({Math.round(h.end - h.start)}s · {Math.round(Math.max(0, Math.min(1, h.score)) * 100)}%{isBest ? ' ★' : ''})
                  </option>
                );
              })}
            </optgroup>
            <optgroup label="作为新片段添加">
              {highlights.map((h, i) => {
                const isBest = rawHighlights.length > 1 && h.score === topHighlightScore;
                return (
                  <option key={`add-${h.start}-${h.end}-${i}`} value={`add:${i}`}>
                    + #{i + 1} {fmtSec(h.start)}–{fmtSec(h.end)} ({Math.round(h.end - h.start)}s{isBest ? ' ★' : ''})
                  </option>
                );
              })}
            </optgroup>
          </select>
        </div>
      )}
    </div>
  );
}

export interface BeatTelemetryTriggerProps {
  className?: string;
}

export function BeatTelemetryTrigger({ className }: BeatTelemetryTriggerProps = {}) {
  const {
    activeSong,
    activeBeatMap,
    analyzingBeats,
    beginHistoryTransaction,
    commitHistoryTransaction,
    updateActiveSongField,
    reanalyzeBeats,
    switchTrimClip,
  } = useStudioStore();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!activeSong) return null;

  const detectedBpm = activeBeatMap && activeBeatMap.bpm > 0 ? activeBeatMap.bpm : null;
  const hasBeatMap = detectedBpm !== null;
  const effectiveBpm = activeSong.bpm ?? detectedBpm;
  const confidencePct =
    activeBeatMap && activeBeatMap.bpm > 0 && Number.isFinite(activeBeatMap.bpm_confidence)
      ? Math.round(Math.max(0, Math.min(1, activeBeatMap.bpm_confidence)) * 100)
      : null;
  const halfBeatActive = Math.abs(activeSong.beat_shift || 0) >= 0.25;
  const keyInfo = activeBeatMap?.key?.camelot ? activeBeatMap.key : null;

  const scaleBpm = (factor: number) => {
    if (!effectiveBpm) return;
    const next = Math.round(effectiveBpm * factor * 10) / 10;
    if (next < 40 || next > 240) return;
    updateActiveSongField('bpm', next);
    void reanalyzeBeats({ bpm: next, beat_shift: activeSong.beat_shift || 0 });
  };

  const toggleHalfBeat = () => {
    const nextShift = halfBeatActive ? 0 : 0.5;
    updateActiveSongField('beat_shift', nextShift);
    const keepBpm =
      typeof activeSong.bpm === 'number' &&
      detectedBpm !== null &&
      Math.abs(activeSong.bpm - detectedBpm) > 0.25
        ? activeSong.bpm
        : null;
    void reanalyzeBeats({ bpm: keepBpm, beat_shift: nextShift });
  };

  const applyManualBpm = () => {
    const manualBpm = activeSong.bpm;
    const validBpm = typeof manualBpm === 'number' && manualBpm >= 40 && manualBpm <= 240 ? manualBpm : null;
    void reanalyzeBeats({ bpm: validBpm, beat_shift: activeSong.beat_shift || 0 });
  };

  const triggerReanalyze = () => {
    updateActiveSongField('bpm', null);
    void reanalyzeBeats({ bpm: null, beat_shift: activeSong.beat_shift || 0 });
  };

  const rawHighlights = activeBeatMap?.highlights ?? [];
  const topHighlightScore = rawHighlights.reduce((best, h) => Math.max(best, h.score), -1);
  const highlights = [...rawHighlights].sort((a, b) => a.start - b.start);

  const handleHighlightSelect = (rawValue: string) => {
    if (!rawValue) return;
    const addAsNewClip = rawValue.startsWith('add:');
    const idx = Number(addAsNewClip ? rawValue.slice(4) : rawValue);
    const picked = Number.isInteger(idx) ? highlights[idx] : undefined;
    if (!picked || !Number.isFinite(picked.start) || !Number.isFinite(picked.end) || picked.end <= picked.start) {
      return;
    }

    if (addAsNewClip) {
      const currentClips = getEffectiveClips(activeSong);
      const nextClips: SongClip[] = [
        ...currentClips,
        {
          start: fmtSec(picked.start),
          end: fmtSec(picked.end),
          reason: '',
          reason_mode: 'auto',
          reason_timings: [],
        },
      ];
      beginHistoryTransaction();
      try {
        updateActiveSongField('clips', nextClips);
      } finally {
        commitHistoryTransaction();
      }
      switchTrimClip(nextClips.length - 1);
      setOpen(false);
      return;
    }

    beginHistoryTransaction();
    try {
      updateActiveSongField('start', fmtSec(picked.start));
      updateActiveSongField('end', fmtSec(picked.end));
    } finally {
      commitHistoryTransaction();
    }
    setOpen(false);
  };

  const wrapClass = className ? `beat-telemetry-wrap ${className}` : 'beat-telemetry-wrap';

  if (!hasBeatMap && activeSong.bpm === null) {
    return (
      <div className={wrapClass} ref={rootRef} data-testid="rhythm-strip">
        <TactileButton
          size="xs"
          className="beat-pill-analyze"
          data-testid="beat-reanalyze-btn"
          aria-label="分析当前曲目节拍"
          title={analyzingBeats ? '正在分析节拍与强拍…' : '分析当前曲目的节拍、强拍与高潮段落'}
          disabled={analyzingBeats}
          onClick={triggerReanalyze}
        >
          <RefreshCw size={11} strokeWidth={2} className={analyzingBeats ? 'rhythm-spin' : undefined} aria-hidden="true" />
          <span>BPM</span>
        </TactileButton>
      </div>
    );
  }

  return (
    <div className={wrapClass} ref={rootRef} data-testid="rhythm-strip">
      <button
        type="button"
        className={open ? 'beat-pill-trigger mono open' : 'beat-pill-trigger mono'}
        data-testid="beat-popover-trigger"
        aria-expanded={open}
        aria-label="节拍校准与高潮建议"
        data-control-tooltip="点击校准 BPM、半拍偏移与选择高潮片段"
        onClick={() => setOpen((prev) => !prev)}
      >
        {halfBeatActive && <span className="beat-pill-dot" aria-hidden="true" />}
        <span>{effectiveBpm ? `${effectiveBpm.toFixed(1)} BPM` : 'BPM'}</span>
        {keyInfo && (
          <span
            className="beat-pill-key"
            data-testid="beat-key-badge"
            data-control-tooltip={`调性：${keyInfo.tonic} ${keyInfo.mode} (${Math.round(keyInfo.confidence * 100)}%)`}
          >
            {keyInfo.camelot}
          </span>
        )}
        <ChevronDown size={11} strokeWidth={2} className={open ? 'beat-pill-chevron open' : 'beat-pill-chevron'} aria-hidden="true" />
      </button>

      {open && (
        <div
          className="beat-popover"
          data-testid="beat-meta-row"
          role="dialog"
          aria-label="BPM 校准与高潮建议"
        >
          <div className="beat-popover-row">
            <label className="beat-popover-bpm" title="BPM（按回车重新分析）">
              <span className="print-legend">BPM</span>
              <input
                type="number"
                className="te-input mono rhythm-bpm-input"
                data-testid="meta-bpm-input"
                min={40}
                max={240}
                step={0.1}
                value={activeSong.bpm ?? ''}
                placeholder={detectedBpm ? detectedBpm.toFixed(1) : 'AUTO'}
                onChange={(e) => {
                  const raw = e.target.value.trim();
                  if (!raw) {
                    updateActiveSongField('bpm', null);
                    return;
                  }
                  const parsed = Number(raw);
                  if (Number.isFinite(parsed)) {
                    updateActiveSongField('bpm', parsed);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    applyManualBpm();
                  }
                }}
              />
            </label>
            {confidencePct !== null && (
              <span className="rhythm-confidence mono" data-testid="beat-confidence" title="BPM 置信度">
                {confidencePct}%
              </span>
            )}
            <div className="rhythm-actions">
              <TactileButton
                size="xs"
                className="rhythm-btn"
                data-testid="beat-half-btn"
                title="半速 (÷2)"
                disabled={analyzingBeats || !effectiveBpm || effectiveBpm / 2 < 40}
                onClick={() => scaleBpm(0.5)}
              >
                ÷2
              </TactileButton>
              <TactileButton
                size="xs"
                className="rhythm-btn"
                data-testid="beat-double-btn"
                title="倍速 (×2)"
                disabled={analyzingBeats || !effectiveBpm || effectiveBpm * 2 > 240}
                onClick={() => scaleBpm(2)}
              >
                ×2
              </TactileButton>
              <TactileButton
                size="xs"
                className="rhythm-btn"
                data-testid="beat-shift-btn"
                title="半拍偏移 (+0.5)"
                active={halfBeatActive}
                aria-pressed={halfBeatActive}
                disabled={analyzingBeats}
                onClick={toggleHalfBeat}
              >
                +0.5
              </TactileButton>
              <TactileButton
                size="xs"
                className="rhythm-btn rhythm-btn-icon"
                data-testid="beat-reanalyze-btn"
                aria-label="重新分析节拍网格"
                title="重新分析节拍网格"
                disabled={analyzingBeats}
                onClick={triggerReanalyze}
              >
                <RefreshCw size={11} strokeWidth={2} className={analyzingBeats ? 'rhythm-spin' : undefined} aria-hidden="true" />
              </TactileButton>
            </div>
          </div>

          {highlights.length > 0 && (
            <div className="beat-popover-row beat-popover-hook" data-testid="beat-highlights-row">
              <span className="print-legend">HOOK</span>
              <select
                className="te-input mono rhythm-hook-select"
                data-testid="beat-highlights-select"
                aria-label="高潮建议片段"
                value=""
                onChange={(e) => handleHighlightSelect(e.target.value)}
              >
                <option value="" disabled>
                  选择高潮片段 ({highlights.length})…
                </option>
                <optgroup label="应用到当前片段">
                  {highlights.map((h, i) => {
                    const isBest = rawHighlights.length > 1 && h.score === topHighlightScore;
                    return (
                      <option key={`apply-${h.start}-${h.end}-${i}`} value={String(i)}>
                        #{i + 1} {fmtSec(h.start)}–{fmtSec(h.end)} ({Math.round(h.end - h.start)}s · {Math.round(Math.max(0, Math.min(1, h.score)) * 100)}%{isBest ? ' ★' : ''})
                      </option>
                    );
                  })}
                </optgroup>
                <optgroup label="作为新片段添加">
                  {highlights.map((h, i) => {
                    const isBest = rawHighlights.length > 1 && h.score === topHighlightScore;
                    return (
                      <option key={`add-${h.start}-${h.end}-${i}`} value={`add:${i}`}>
                        + #{i + 1} {fmtSec(h.start)}–{fmtSec(h.end)} ({Math.round(h.end - h.start)}s{isBest ? ' ★' : ''})
                      </option>
                    );
                  })}
                </optgroup>
              </select>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export const RhythmStrip = BeatTelemetryTrigger;
