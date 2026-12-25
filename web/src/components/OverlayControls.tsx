import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { getClipOverlaySpan, type ExpandedSegment } from '../../../remotion/src/utils/segments';
import { getSongDurationSecs } from '../../../remotion/src/utils/clipTime';
import { uploadOverlayAsset } from '../api/client';
import { isPublicDemo } from '../api/publicDemo';
import { usePlaylistSegments } from '../state/usePlaylistSegments';
import { usePlaybackTime, useStudioStore } from '../state/useStudioStore';
import type { ClipOverlay } from '../types/generated';
import { useAvailableOverlayAssets } from '../utils/overlayAssets';
import { parseSec, splitReasonParagraphs, syncTimingsArray } from '../utils/time';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Eye,
  Film,
  Sparkles,
} from 'lucide-react';
import { Bay } from './ui/Bay';
import { Icon } from './ui/Icon';
import { IconKey } from './ui/IconKey';
import { PanelLegend } from './ui/PanelLegend';
import { Segmented } from './ui/Segmented';
import { Switch } from './ui/Switch';
import { TactileButton } from './ui/TactileButton';
import type { ReactNode } from 'react';
import './overlay-controls.css';

function NumberField({ label, value, set, min = 0, max, step = 0.1 }: {
  label: string; value: number; set: (value: number) => void; min?: number; max?: number; step?: number;
}) {
  return (
    <label className="overlay-field">
      {label}
      <input key={value} className="te-input mono" type="number" defaultValue={value} min={min} max={max} step={step}
        onBlur={event => {
          const input = event.currentTarget;
          const next = input.valueAsNumber;
          if (Number.isFinite(next) && next >= min && (max === undefined || next <= max)) set(next);
          input.value = String(value);
        }}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      />
    </label>
  );
}

function PreviewButton({ frame, onPreview }: { frame?: number; onPreview?: (frame: number) => void }) {
  return (
    <TactileButton
      className="icon-key"
      size="xs"
      aria-label="预览此处"
      title="预览此处"
      disabled={frame === undefined || !onPreview}
      onClick={() => {
        if (frame !== undefined) onPreview?.(frame);
      }}
    >
      <Eye size={14} strokeWidth={2} aria-hidden="true" />
    </TactileButton>
  );
}

function visibleFrame(span: { from: number; to: number }, fps: number) {
  return span.from + Math.min(Math.floor((span.to - span.from - 1) / 2), Math.round(fps * 0.35));
}

function globalFrame(segments: ExpandedSegment[], index: number, localFrame: number) {
  return segments.slice(0, index).reduce((frame, segment) => frame + segment.durationFrames - segment.transitionAfterFrames + segment.blackAfterFrames, localFrame);
}

export function OutroControls({ onPreview }: { onPreview?: (frame: number) => void }) {
  const { playlist, updateOutro } = useStudioStore();
  const outro = playlist.outro ?? { enabled: false, text: '', duration: 5, clear_tail: 2 };
  const segments = usePlaylistSegments(playlist.fps);
  const effect = segments.at(-1)?.outro;
  return (
    <Bay title="结尾文案" right={<PreviewButton frame={effect && globalFrame(segments, segments.length - 1, visibleFrame(effect, playlist.fps))} onPreview={onPreview} />}>
      <div className="overlay-fields">
        <div className="switch-row">
          <span>启用结尾文案</span>
          <Switch checked={outro.enabled} onChange={enabled => updateOutro({ enabled })} label="启用结尾文案" />
        </div>
        {outro.enabled && <>
          <label className="overlay-field">结尾文案（用空行分页）
            <textarea className="te-textarea" rows={4} value={outro.text} onChange={event => updateOutro({ text: event.target.value })} />
          </label>
          <div className="overlay-grid">
            <NumberField label="文案时长（秒）" value={outro.duration} min={0.1} set={duration => updateOutro({ duration })} />
            <NumberField label="清晰尾段（秒）" value={outro.clear_tail} set={clear_tail => updateOutro({ clear_tail })} />
          </div>
          {outro.text.trim() && !effect && <small role="status">最后一个片段没有可用的结尾文案时段。</small>}
        </>}
      </div>
    </Bay>
  );
}

export function EntryCueControls({
  transitionSlot,
  onPreview,
}: {
  transitionSlot?: ReactNode;
  onPreview?: (frame: number) => void;
}) {
  const { playlist, activeSong, activeIdx, updateActiveSongField } = useStudioStore();
  const segments = usePlaylistSegments(playlist.fps);
  if (!activeSong) return null;

  const warning = activeSong.incoming_warning;
  const black = activeSong.incoming_black;

  const warningIndex = segments.findIndex((segment, i) => segment.warning && segments[i + 1]?.songIndex === activeIdx);
  const warningEffect = segments[warningIndex]?.warning;
  const warningPreviewFrame = warningEffect
    ? globalFrame(segments, warningIndex, visibleFrame(warningEffect, playlist.fps))
    : undefined;

  const blackPrevIndex = segments.findIndex((segment, i) => segment.blackAfterFrames > 0 && segments[i + 1]?.songIndex === activeIdx);
  const blackPreviewFrame = blackPrevIndex >= 0
    ? globalFrame(
        segments,
        blackPrevIndex,
        segments[blackPrevIndex].durationFrames + Math.floor(segments[blackPrevIndex].blackAfterFrames / 2),
      )
    : undefined;

  const globalAudio = Math.max(0, playlist.transition?.audio_duration ?? 0.8);
  const hasCustomFade = typeof activeSong.audio_fade_in === 'number' || typeof activeSong.audio_fade_out === 'number';
  const fadeIn = typeof activeSong.audio_fade_in === 'number' ? activeSong.audio_fade_in : globalAudio;
  const fadeOut = typeof activeSong.audio_fade_out === 'number' ? activeSong.audio_fade_out : globalAudio;

  const wakeLabelMap: Record<string, string> = {
    none: '直接',
    eye_open: '睁眼',
    flash_wake: '闪白',
    light_rise: '晨光',
  };

  return (
    <Bay title={<PanelLegend label="切入与衔接" legend="Entry & Cue" />} testId="entry-cue-bay">
      <div className="cue-stack">
        {transitionSlot && <div className="cue-transition-slot">{transitionSlot}</div>}

        <div className={black ? 'cue-row active' : 'cue-row'} data-testid="cue-row-black">
          <div className="cue-row-head">
            <span className={black ? 'te-led accent' : 'te-led off'} aria-hidden="true" />
            <span className="cue-row-title">Black Interlude</span>
            <span className="cue-row-meta mono">
              {black ? `${black.duration}s · ${wakeLabelMap[black.wake_style ?? 'none'] ?? '直接'}` : 'OFF'}
            </span>
            {black && <PreviewButton frame={blackPreviewFrame} onPreview={onPreview} />}
            <Switch
              checked={Boolean(black)}
              label="Enable Black Interlude"
              onChange={enabled => updateActiveSongField('incoming_black', enabled ? { duration: 2.0, fade: 0.5, text: '', wake_style: 'none' } : null)}
            />
          </div>
          {black && (
            <div className="cue-row-body overlay-fields">
              <div className="overlay-grid">
                <NumberField
                  label="Duration (s)"
                  min={0.1}
                  max={30}
                  value={black.duration}
                  set={duration => updateActiveSongField('incoming_black', { ...black, duration })}
                />
                <NumberField
                  label="Fade (s)"
                  min={0}
                  max={5}
                  value={black.fade}
                  set={fade => updateActiveSongField('incoming_black', { ...black, fade })}
                />
              </div>
              <label className="overlay-field">Wake
                <select
                  className="te-select"
                  aria-label="Wake"
                  value={black.wake_style ?? 'none'}
                  onChange={event => updateActiveSongField('incoming_black', {
                    ...black,
                    wake_style: event.target.value as 'none' | 'eye_open' | 'flash_wake' | 'light_rise',
                  })}
                >
                  <option value="none">无</option>
                  <option value="eye_open">睁眼</option>
                  <option value="flash_wake">闪白</option>
                  <option value="light_rise">晨光</option>
                </select>
              </label>
              <label className="overlay-field">Interlude Copy
                <textarea
                  className="te-textarea"
                  rows={2}
                  placeholder="Blank for black pause · empty line to paginate"
                  value={black.text ?? ''}
                  onChange={event => updateActiveSongField('incoming_black', { ...black, text: event.target.value })}
                />
              </label>
              {activeIdx === 0 && <small role="status">Skipped on Track 1</small>}
            </div>
          )}
        </div>

        <div className={warning ? 'cue-row active' : 'cue-row'} data-testid="cue-row-warning">
          <div className="cue-row-head">
            <span className={warning ? 'te-led accent' : 'te-led off'} aria-hidden="true" />
            <span className="cue-row-title">Cue Warning</span>
            <span className="cue-row-meta mono">
              {warning ? `${warning.duration}s · ${warning.style === 'center' ? 'Center' : 'Corner'}` : 'OFF'}
            </span>
            {warning && <PreviewButton frame={warningPreviewFrame} onPreview={onPreview} />}
            <Switch
              checked={Boolean(warning)}
              label="Enable Cue Warning"
              onChange={enabled => updateActiveSongField('incoming_warning', enabled
                ? { text: '前方高能', duration: 1.5, style: 'corner' } : null)}
            />
          </div>
          {warning && (
            <div className="cue-row-body overlay-fields">
              <label className="overlay-field">Warning Copy
                <input
                  className="te-input"
                  maxLength={120}
                  value={warning.text}
                  onChange={event => updateActiveSongField('incoming_warning', { ...warning, text: event.target.value })}
                />
              </label>
              <div className="overlay-grid">
                <NumberField
                  label="Duration (s)"
                  min={0.1}
                  value={warning.duration}
                  set={duration => updateActiveSongField('incoming_warning', { ...warning, duration })}
                />
                <label className="overlay-field">Style
                  <select
                    className="te-select"
                    aria-label="Warning Style"
                    value={warning.style}
                    onChange={event => updateActiveSongField('incoming_warning', {
                      ...warning,
                      style: event.target.value === 'center' ? 'center' : 'corner',
                    })}
                  >
                    <option value="corner">Corner</option>
                    <option value="center">Center</option>
                  </select>
                </label>
              </div>
              {activeIdx === 0 && <small role="status">Skipped on Track 1</small>}
              {activeIdx > 0 && warning.text.trim() && !warningEffect && <small role="status">No room on prev track</small>}
            </div>
          )}
        </div>

        <div className={hasCustomFade ? 'cue-row active' : 'cue-row'} data-testid="cue-row-fade">
          <div className="cue-row-head">
            <span className={hasCustomFade ? 'te-led accent' : 'te-led off'} aria-hidden="true" />
            <span className="cue-row-title">Audio Fade</span>
            <span className="cue-row-meta mono">
              {hasCustomFade ? `IN ${fadeIn}s / OUT ${fadeOut}s` : `Global ${globalAudio}s`}
            </span>
            <Switch
              checked={hasCustomFade}
              label="Enable Custom Audio Fade"
              onChange={enabled => {
                if (enabled) {
                  updateActiveSongField('audio_fade_in', globalAudio);
                  updateActiveSongField('audio_fade_out', globalAudio);
                } else {
                  updateActiveSongField('audio_fade_in', null);
                  updateActiveSongField('audio_fade_out', null);
                }
              }}
            />
          </div>
          {hasCustomFade && (
            <div className="cue-row-body overlay-fields">
              <div className="overlay-grid">
                <NumberField
                  label="Fade In (s)"
                  min={0}
                  max={15}
                  step={0.1}
                  value={fadeIn}
                  set={value => updateActiveSongField('audio_fade_in', value)}
                />
                <NumberField
                  label="Fade Out (s)"
                  min={0}
                  max={15}
                  step={0.1}
                  value={fadeOut}
                  set={value => updateActiveSongField('audio_fade_out', value)}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </Bay>
  );
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

export function ClipOverlayControls({
  clipCurrentSec,
  onSeekClipSec,
  onPreview,
}: {
  clipCurrentSec?: number;
  onSeekClipSec?: (clipSec: number) => void;
  onPreview: (frame: number) => void;
}) {
  const { activeClip, playlist, updateClipOverlays, beginHistoryTransaction, commitHistoryTransaction } = useStudioStore();
  const trimCurrentSec = usePlaybackTime();
  const resolvedClipSec = clipCurrentSec ?? Math.max(0, trimCurrentSec - parseSec(activeClip?.start));
  const fps = playlist.fps || 60;
  const duration = activeClip ? getSongDurationSecs(activeClip.start, activeClip.end) : 0;
  const frames = Math.max(fps, Math.round(duration * fps));
  const clipDuration = Math.max(0.1, frames / fps);
  const playheadSec = Math.max(0, Math.min(clipDuration, resolvedClipSec));
  const layers = activeClip?.overlays ?? [];
  const available = useAvailableOverlayAssets(layers.flatMap(layer => layer.path ? [layer.path] : []));
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [loading, setLoading] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const dragRef = useRef<{
    pointerId: number;
    mode: 'scrub' | 'move' | 'start' | 'end';
    index: number;
    trackLeft: number;
    trackWidth: number;
    originClientX: number;
    originStart: number;
    originEnd: number;
  } | null>(null);

  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const safeSelectedIdx = layers.length > 0 ? Math.min(selectedIdx, layers.length - 1) : -1;

  const seekSec = (sec: number, openFx = false) => {
    const clamped = round2(Math.max(0, Math.min(clipDuration, sec)));
    onSeekClipSec?.(clamped);
    if (openFx) {
      const targetFrame = Math.max(0, Math.min(frames - 1, Math.round(clamped * fps)));
      onPreview(targetFrame);
    }
  };

  const change = (index: number, patch: Partial<ClipOverlay>) => {
    updateClipOverlays(current => current.map((layer, i) => i === index ? { ...layer, ...patch } : layer));
  };

  const move = (index: number, offset: number) => {
    updateClipOverlays(current => {
      const next = [...current];
      [next[index], next[index + offset]] = [next[index + offset], next[index]];
      return next;
    });
    setSelectedIdx(index + offset);
  };

  const defaultRangeAtPlayhead = (spanSec = 3) => {
    const start = round2(Math.min(playheadSec, Math.max(0, clipDuration - 0.5)));
    const end = round2(Math.min(clipDuration, Math.max(start + 0.2, start + spanSec)));
    return { start, end };
  };

  const addBlur = () => {
    const range = defaultRangeAtPlayhead(3);
    const nextIndex = layers.length;
    updateClipOverlays(current => [...current, { kind: 'blur', ...range, blur: 32 }]);
    setSelectedIdx(nextIndex);
  };

  const addFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (!list.length) return;
    setLoading(true);
    setError('');
    try {
      const uploaded: ClipOverlay[] = [];
      const base = defaultRangeAtPlayhead(3);
      for (let i = 0; i < list.length; i++) {
        const file = list[i];
        const asset = await uploadOverlayAsset(file);
        const offsetX = list.length > 1 ? ((i % 3) - 1) * 18 : 0;
        const offsetY = list.length > 1 ? (Math.floor(i / 3) % 2 === 0 ? -12 : 12) : 0;
        uploaded.push({
          ...asset,
          label: file.name.slice(0, 255),
          start: base.start,
          end: base.end,
          ...(list.length > 1 ? { x: Math.max(15, Math.min(85, 50 + offsetX)), y: Math.max(18, Math.min(82, 50 + offsetY)), width: 35 } : {}),
        });
      }
      if (alive.current && uploaded.length) {
        const nextIndex = layers.length + uploaded.length - 1;
        updateClipOverlays(current => [...current, ...uploaded]);
        setSelectedIdx(nextIndex);
      }
    } catch (failure) {
      if (alive.current) setError(failure instanceof Error ? failure.message : '上传失败');
    } finally {
      if (alive.current) setLoading(false);
    }
  };

  const stampIn = (index: number) => {
    const layer = layers[index];
    if (!layer) return;
    const nextStart = round2(Math.max(0, Math.min(clipDuration - 0.05, playheadSec)));
    const nextEnd = nextStart >= layer.end - 0.05
      ? round2(Math.min(clipDuration, nextStart + Math.max(0.5, layer.end - layer.start)))
      : layer.end;
    change(index, { start: nextStart, end: Math.max(nextStart + 0.05, nextEnd) });
  };

  const stampOut = (index: number) => {
    const layer = layers[index];
    if (!layer) return;
    const nextEnd = round2(Math.max(0.05, Math.min(clipDuration, playheadSec)));
    const nextStart = nextEnd <= layer.start + 0.05
      ? round2(Math.max(0, nextEnd - Math.max(0.5, layer.end - layer.start)))
      : layer.start;
    change(index, { start: Math.min(nextEnd - 0.05, nextStart), end: nextEnd });
  };

  const startDrag = (
    event: ReactPointerEvent<HTMLElement>,
    mode: 'scrub' | 'move' | 'start' | 'end',
    index: number,
  ) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const trackEl = (event.currentTarget.closest('[data-overlay-track]') as HTMLElement | null) ?? event.currentTarget;
    const rect = trackEl.getBoundingClientRect();
    if (rect.width <= 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const layer = index >= 0 ? layers[index] : undefined;
    if (index >= 0) setSelectedIdx(index);
    if (mode !== 'scrub') {
      beginHistoryTransaction();
    }
    dragRef.current = {
      pointerId: event.pointerId,
      mode,
      index,
      trackLeft: rect.left,
      trackWidth: rect.width,
      originClientX: event.clientX,
      originStart: layer?.start ?? 0,
      originEnd: layer?.end ?? clipDuration,
    };
    if (mode === 'scrub') {
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
      seekSec(ratio * clipDuration, true);
    }
  };

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - drag.trackLeft) / drag.trackWidth));
    if (drag.mode === 'scrub') {
      seekSec(ratio * clipDuration, true);
      return;
    }
    const deltaSec = ((event.clientX - drag.originClientX) / drag.trackWidth) * clipDuration;
    if (drag.mode === 'start') {
      const nextStart = round2(Math.max(0, Math.min(drag.originEnd - 0.05, drag.originStart + deltaSec)));
      change(drag.index, { start: nextStart });
      seekSec(nextStart, true);
    } else if (drag.mode === 'end') {
      const nextEnd = round2(Math.max(drag.originStart + 0.05, Math.min(clipDuration, drag.originEnd + deltaSec)));
      change(drag.index, { end: nextEnd });
      seekSec(Math.max(0, nextEnd - 0.04), true);
    } else if (drag.mode === 'move') {
      const spanLen = drag.originEnd - drag.originStart;
      const nextStart = round2(Math.max(0, Math.min(clipDuration - spanLen, drag.originStart + deltaSec)));
      const nextEnd = round2(Math.min(clipDuration, nextStart + spanLen));
      change(drag.index, { start: nextStart, end: nextEnd });
      seekSec(nextStart, true);
    }
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragRef.current = null;
    if (drag.mode !== 'scrub') {
      commitHistoryTransaction();
    }
  };

  const selectedLayer = safeSelectedIdx >= 0 ? layers[safeSelectedIdx] : null;
  const selectedSpan = selectedLayer ? getClipOverlaySpan(selectedLayer, frames, fps) : null;
  const selectedMissing = Boolean(selectedLayer?.path && available[selectedLayer.path] === false);
  const playheadPct = Math.max(0, Math.min(100, (playheadSec / clipDuration) * 100));
  const frameStep = 1 / fps;

  return (
    <Bay
      title="Overlays"
      right={(
        <div className="overlay-actions">
          <IconKey icon="blend" label="添加背景模糊遮罩" size="xs" onClick={addBlur} />
          {!isPublicDemo && (
            <>
              <IconKey
                icon="upload"
                label="上传图片 / GIF / MP4 叠加素材"
                size="xs"
                disabled={loading}
                onClick={() => uploadInputRef.current?.click()}
              />
              <input
                ref={uploadInputRef}
                type="file"
                className="overlay-upload-input"
                aria-label="上传叠加素材"
                accept=".png,.jpg,.jpeg,.webp,.gif,.mp4"
                multiple
                disabled={loading}
                onChange={event => {
                  if (event.target.files?.length) void addFiles(event.target.files);
                  event.target.value = '';
                }}
              />
            </>
          )}
        </div>
      )}
    >
      <div className="overlay-fields">
        {loading && <small role="status">正在上传素材…</small>}
        {error && <small role="alert">{error}</small>}

        <div className="overlay-playhead-bar" data-testid="overlay-playhead-bar">
          <span className="mono overlay-playhead-readout">
            {playheadSec.toFixed(2)}s / {clipDuration.toFixed(1)}s
          </span>
          <div className="overlay-nudge-group">
            <TactileButton className="icon-key" size="xs" title="后退 0.1 秒" aria-label="后退 0.1 秒" onClick={() => seekSec(playheadSec - 0.1, true)}>
              <ChevronsLeft size={14} strokeWidth={2} aria-hidden="true" />
            </TactileButton>
            <TactileButton className="icon-key" size="xs" title="后退 1 帧" aria-label="后退 1 帧" onClick={() => seekSec(playheadSec - frameStep, true)}>
              <ChevronLeft size={14} strokeWidth={2} aria-hidden="true" />
            </TactileButton>
            <TactileButton className="icon-key" size="xs" title="前进 1 帧" aria-label="前进 1 帧" onClick={() => seekSec(playheadSec + frameStep, true)}>
              <ChevronRight size={14} strokeWidth={2} aria-hidden="true" />
            </TactileButton>
            <TactileButton className="icon-key" size="xs" title="前进 0.1 秒" aria-label="前进 0.1 秒" onClick={() => seekSec(playheadSec + 0.1, true)}>
              <ChevronsRight size={14} strokeWidth={2} aria-hidden="true" />
            </TactileButton>
          </div>
        </div>

        <div className="overlay-timeline" data-testid="overlay-timeline">
          <div className="overlay-ruler-row">
            <span className="overlay-lane-label mono">TIME</span>
            <div
              className="overlay-ruler"
              data-overlay-track="ruler"
              data-testid="overlay-timeline-ruler"
              onPointerDown={e => startDrag(e, 'scrub', -1)}
              onPointerMove={moveDrag}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              {[0, 0.25, 0.5, 0.75, 1].map(t => (
                <span key={t} className="overlay-tick mono" style={{ left: `${t * 100}%` }}>
                  {(clipDuration * t).toFixed(t === 0 ? 0 : 1)}s
                </span>
              ))}
              <span className="overlay-playhead-head" style={{ left: `${playheadPct}%` }} />
            </div>
          </div>

          <div className="overlay-lanes">
            {layers.length === 0 ? (
              <div className="overlay-empty mono">NO OVERLAYS</div>
            ) : (
              layers.map((layer, index) => {
                const leftPct = Math.max(0, Math.min(100, (layer.start / clipDuration) * 100));
                const rightPct = Math.max(leftPct + 1, Math.min(100, (layer.end / clipDuration) * 100));
                const widthPct = Math.max(2, rightPct - leftPct);
                const isSelected = index === safeSelectedIdx;
                return (
                  <div
                    key={index}
                    className={`overlay-lane${isSelected ? ' selected' : ''}`}
                    data-testid={`overlay-lane-${index}`}
                    onClick={() => setSelectedIdx(index)}
                  >
                    <button
                      type="button"
                      className="overlay-lane-label"
                      title={layer.kind === 'blur' ? '背景模糊' : layer.label || layer.kind}
                      onClick={() => setSelectedIdx(index)}
                    >
                      <span className="overlay-lane-kind-icon" aria-hidden="true">
                        {layer.kind === 'blur' ? <Icon name="blend" size={11} />
                          : layer.kind === 'image' ? <Icon name="image" size={11} />
                          : layer.kind === 'gif' ? <Sparkles size={11} strokeWidth={2} />
                          : <Film size={11} strokeWidth={2} />}
                      </span>
                      <span className="mono">#{index + 1}</span>
                    </button>
                    <div
                      className="overlay-track"
                      data-overlay-track="lane"
                      onPointerDown={e => startDrag(e, 'scrub', -1)}
                      onPointerMove={moveDrag}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    >
                      <span className="overlay-playhead-line" style={{ left: `${playheadPct}%` }} />
                      <div
                        className={`overlay-bar overlay-bar-${layer.kind === 'blur' ? 'blur' : 'media'}${isSelected ? ' selected' : ''}`}
                        data-testid={`overlay-bar-${index}`}
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                        onPointerDown={e => startDrag(e, 'move', index)}
                        onPointerMove={moveDrag}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                      >
                        <span
                          className="overlay-handle overlay-handle-start"
                          data-testid={`overlay-handle-start-${index}`}
                          title="拖动调整入点"
                          onPointerDown={e => startDrag(e, 'start', index)}
                          onPointerMove={moveDrag}
                          onPointerUp={endDrag}
                          onPointerCancel={endDrag}
                        />
                        <span className="overlay-bar-text mono">
                          {layer.start.toFixed(1)}–{layer.end.toFixed(1)}s
                        </span>
                        <span
                          className="overlay-handle overlay-handle-end"
                          data-testid={`overlay-handle-end-${index}`}
                          title="拖动调整出点"
                          onPointerDown={e => startDrag(e, 'end', index)}
                          onPointerMove={moveDrag}
                          onPointerUp={endDrag}
                          onPointerCancel={endDrag}
                        />
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {selectedLayer && safeSelectedIdx >= 0 && (
          <fieldset
            className="overlay-layer overlay-fields"
            key={safeSelectedIdx}
            aria-label={`${safeSelectedIdx + 1} · ${selectedLayer.kind === 'blur' ? '背景模糊' : selectedLayer.label || selectedLayer.kind}`}
          >
            <legend title={selectedLayer.label || undefined}>
              #{safeSelectedIdx + 1} · {selectedLayer.kind === 'blur' ? 'Blur' : selectedLayer.kind === 'image' ? 'Image' : selectedLayer.kind === 'gif' ? 'GIF' : 'Video'}
            </legend>
            <div className="overlay-actions">
              <TactileButton
                className="icon-key mono"
                size="xs"
                aria-label="设为入点 IN"
                title="设为入点 IN"
                data-testid="overlay-stamp-in"
                onClick={() => stampIn(safeSelectedIdx)}
              >
                I
              </TactileButton>
              <TactileButton
                className="icon-key mono"
                size="xs"
                aria-label="设为出点 OUT"
                title="设为出点 OUT"
                data-testid="overlay-stamp-out"
                onClick={() => stampOut(safeSelectedIdx)}
              >
                O
              </TactileButton>
              <PreviewButton frame={selectedSpan && !selectedMissing ? visibleFrame(selectedSpan, fps) : undefined} onPreview={onPreview} />
            </div>
            <div className="overlay-grid">
              <NumberField label="Start (s)" value={selectedLayer.start} step={0.01} max={selectedLayer.end - 0.01} set={start => change(safeSelectedIdx, { start })} />
              <NumberField label="End (s)" value={selectedLayer.end} step={0.01} min={selectedLayer.start + 0.01} set={end => change(safeSelectedIdx, { end })} />
            </div>
            {selectedLayer.kind === 'blur'
              ? (() => {
                const blurText = selectedLayer.text ?? '';
                const blurParagraphs = splitReasonParagraphs(blurText);
                const blurTextMode = selectedLayer.text_mode === 'manual' ? 'manual' : 'auto';
                const blurDuration = Math.max(0.5, round2(selectedLayer.end - selectedLayer.start));
                const blurTimings = blurTextMode === 'manual' && blurParagraphs.length > 0
                  ? syncTimingsArray(selectedLayer.text_timings ?? [], blurParagraphs.length, blurDuration)
                  : [];
                const setBlurTextMode = (mode: 'auto' | 'manual') => {
                  const nextTimings = mode === 'manual' && blurParagraphs.length > 0
                    ? syncTimingsArray(selectedLayer.text_timings ?? [], blurParagraphs.length, blurDuration)
                    : selectedLayer.text_timings;
                  change(safeSelectedIdx, { text_mode: mode, text_timings: nextTimings });
                };
                const setBlurTextTiming = (pIdx: number, seconds: number) => {
                  const next = [...blurTimings];
                  next[pIdx] = round2(Math.max(0, Math.min(blurDuration, Number.isFinite(seconds) ? seconds : 0)));
                  change(safeSelectedIdx, { text_mode: 'manual', text_timings: next });
                };
                const stampBlurTextTiming = (pIdx: number) => {
                  const rel = round2(Math.max(0, Math.min(blurDuration, playheadSec - selectedLayer.start)));
                  setBlurTextTiming(pIdx, rel);
                };
                return <>
                  <NumberField label="Blur" value={selectedLayer.blur ?? 32} min={0} max={64} step={1} set={blur => change(safeSelectedIdx, { blur })} />
                  <div className="switch-row">
                    <span>Blur Copy</span>
                    <Segmented
                      value={blurTextMode}
                      onChange={setBlurTextMode}
                      options={[
                        { value: 'auto', label: 'AUTO', tooltip: '自动均分各段模糊文案时间', testId: 'blur-text-mode-auto' },
                        { value: 'manual', label: 'MANUAL', tooltip: '手动为每段模糊文案打点时间', testId: 'blur-text-mode-manual' },
                      ]}
                    />
                  </div>
                  <textarea
                    className="te-textarea"
                    rows={3}
                    aria-label="Blur Copy"
                    placeholder="Centered copy · empty line to paginate"
                    value={blurText}
                    onChange={event => {
                      const nextText = event.target.value;
                      const nextCount = splitReasonParagraphs(nextText).length;
                      const nextTimings = blurTextMode === 'manual' && nextCount > 0
                        ? syncTimingsArray(selectedLayer.text_timings ?? [], nextCount, blurDuration)
                        : selectedLayer.text_timings;
                      change(safeSelectedIdx, { text: nextText, text_timings: nextTimings });
                    }}
                  />
                  {blurTextMode === 'manual' && blurParagraphs.length > 0 && (
                    <div className="timing-list" data-testid="blur-text-timing-list">
                      {blurParagraphs.map((paragraph, pIdx) => (
                        <div key={pIdx} className="timing-row" data-testid={`blur-timing-row-${pIdx}`}>
                          <span className="mono">P{pIdx + 1}</span>
                          <span className="timing-snippet">{paragraph}</span>
                          <input
                            type="number"
                            step="0.1"
                            min="0"
                            max={blurDuration}
                            className="te-input mono"
                            value={blurTimings[pIdx] ?? 0}
                            onChange={e => setBlurTextTiming(pIdx, parseFloat(e.target.value) || 0)}
                          />
                          <IconKey
                            icon="stamp"
                            label="设为当前播放头"
                            size="xs"
                            onClick={() => stampBlurTextTiming(pIdx)}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </>;
              })()
              : <>
                <div className="switch-row"><span>Fill Frame</span>
                  <Switch checked={Boolean(selectedLayer.full)} label="Fill Frame" onChange={full => change(safeSelectedIdx, { full })} />
                </div>
                {!selectedLayer.full && <div className="overlay-grid">
                  <NumberField label="X (%)" value={selectedLayer.x ?? 50} max={100} step={1} set={x => change(safeSelectedIdx, { x })} />
                  <NumberField label="Y (%)" value={selectedLayer.y ?? 50} max={100} step={1} set={y => change(safeSelectedIdx, { y })} />
                  <NumberField label="W (%)" value={selectedLayer.width ?? 45} min={1} max={100} step={1} set={width => change(safeSelectedIdx, { width })} />
                </div>}
              </>}
            {!selectedSpan && <small role="status">Outside clip range</small>}
            {selectedMissing && <small role="alert">Missing asset</small>}
            <div className="overlay-actions">
              <TactileButton className="icon-key" size="xs" aria-label="后移" title="后移" disabled={safeSelectedIdx === 0} onClick={() => move(safeSelectedIdx, -1)}>
                <ArrowUp size={14} strokeWidth={2} aria-hidden="true" />
              </TactileButton>
              <TactileButton className="icon-key" size="xs" aria-label="前移" title="前移" disabled={safeSelectedIdx === layers.length - 1} onClick={() => move(safeSelectedIdx, 1)}>
                <ArrowDown size={14} strokeWidth={2} aria-hidden="true" />
              </TactileButton>
              <IconKey
                icon="trash"
                label="移除"
                variant="danger"
                size="xs"
                onClick={() => {
                  updateClipOverlays(current => current.filter((_, i) => i !== safeSelectedIdx));
                  setSelectedIdx(Math.max(0, safeSelectedIdx - 1));
                }}
              />
            </div>
          </fieldset>
        )}
      </div>
    </Bay>
  );
}
