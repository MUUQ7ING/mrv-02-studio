import { useEffect, useState } from 'react';
import { Crosshair, Magnet, RotateCcw, WandSparkles } from 'lucide-react';
import { PREVIEW_PREROLL_SECONDS, resolveAudioTransitionMode } from '../../../remotion/src/utils/audioTransitions';
import { audioTransitionFrames } from '../../../remotion/src/utils/beatAlign';
import * as api from '../api/client';
import { EntryCueControls } from '../components/OverlayControls';
import { RhythmControls } from '../components/RhythmStrip';
import { Bay } from '../components/ui/Bay';
import { PanelLegend } from '../components/ui/PanelLegend';
import { PresetEncoder } from '../components/ui/PresetEncoder';
import { TactileButton } from '../components/ui/TactileButton';
import { usePlaylistSegments } from '../state/usePlaylistSegments';
import type { StagePresetController, StagePresetDraft } from '../state/useStagePresetDraft';
import { useStudioStore } from '../state/useStudioStore';
import { AUDIO_TRANSITION_OPTIONS, getAudioTransitionOptions, getVideoTransitionOptions, TRANSITION_OPTIONS, type AudioTransitionStyle } from '../types/studio';
import './cue-view.css';

export interface CueViewProps {
  draft?: StagePresetDraft | null;
  onDraftChange?: StagePresetController['onDraftChange'];
  onPointerApply?: () => void;
  onSequencePreview?: (frame: number) => void;
}

export function CueView({
  draft = null,
  onDraftChange,
  onPointerApply,
  onSequencePreview,
}: CueViewProps) {
  const {
    activeSong,
    activeSongToken,
    activeIdx,
    activeClipIdx,
    playlist,
    updateActiveSongField,
    setSongAudioOverlap,
    alignSegmentJunction,
    savePlaylist,
    notify,
    notifyError,
  } = useStudioStore();
  const [aligning, setAligning] = useState<'in' | 'out' | null>(null);
  const [renderingAudioTx, setRenderingAudioTx] = useState(false);
  const [audioDraft, setAudioDraft] = useState<{
    song: symbol | null;
    original: AudioTransitionStyle;
    value: AudioTransitionStyle;
  }>();
  useEffect(() => setAudioDraft(undefined), [activeSongToken]);

  const fps = playlist.fps || 60;
  const segments = usePlaylistSegments(fps);

  if (!activeSong) return null;

  const transitionStyle = activeSong.transition_style || 'inherit';
  const txActive = transitionStyle !== 'inherit';
  const pendingTransition = draft?.transition;

  const globalStyleValue = playlist.transition?.video_style || 'cross_dissolve';
  const globalStyleLabel =
    TRANSITION_OPTIONS.find(opt => opt.value === globalStyleValue)?.label ?? globalStyleValue;

  const entryIndex = segments.findIndex(segment => segment.songIndex === activeIdx);
  const currentSegIdx = (() => {
    const exact = segments.findIndex(
      segment => segment.songIndex === activeIdx && segment.clipIndex === activeClipIdx,
    );
    return exact >= 0 ? exact : entryIndex;
  })();
  const currentSeg = currentSegIdx >= 0 ? segments[currentSegIdx] : undefined;
  const previous = currentSegIdx > 0 ? segments[currentSegIdx - 1] : undefined;
  const nextSeg = currentSegIdx >= 0 && currentSegIdx + 1 < segments.length ? segments[currentSegIdx + 1] : undefined;
  const canPreviewTransition = entryIndex > 0 || Boolean(segments[entryIndex]?.lyricGlowFrames);

  const alignInDisabledReason = currentSegIdx <= 0
    ? '首个片段无上一段可对拍'
    : previous && previous.blackAfterFrames > 0
      ? '黑场间隔开启时无需对拍'
      : undefined;
  const alignOutDisabledReason = !nextSeg
    ? '末尾片段无下一段可对拍'
    : currentSeg && currentSeg.blackAfterFrames > 0
      ? '黑场间隔开启时无需对拍'
      : undefined;
  const alignInDisabled = Boolean(alignInDisabledReason) || aligning !== null;
  const alignOutDisabled = Boolean(alignOutDisabledReason) || aligning !== null;

  const previewTransition = () => {
    const entrySeg = segments[entryIndex];
    const entryFrame = entrySeg ? entrySeg.startFrame : 0;
    const prevEntry = entryIndex > 0 ? segments[entryIndex - 1] : undefined;
    const leadIn = prevEntry ? Math.max(
      Math.round(fps * PREVIEW_PREROLL_SECONDS),
      Math.ceil(prevEntry.overlayAfterFrames / 2 + fps / 3),
      audioTransitionFrames(playlist, prevEntry.song, fps) + Math.ceil(fps / 3),
    ) : 0;
    onSequencePreview?.(Math.max(0, entryFrame - leadIn));
  };

  const applyTransition = (value: string) => {
    updateActiveSongField('transition_style', value);
    onDraftChange?.('transition');
  };

  const handleAlignPrev = async () => {
    if (alignInDisabled || currentSegIdx <= 0) return;
    setAligning('in');
    try {
      await alignSegmentJunction(currentSegIdx - 1);
    } finally {
      setAligning(null);
    }
  };

  const handleAlignNext = async () => {
    if (alignOutDisabled || currentSegIdx < 0 || !nextSeg) return;
    setAligning('out');
    try {
      await alignSegmentJunction(currentSegIdx);
    } finally {
      setAligning(null);
    }
  };

  const audioTransition: AudioTransitionStyle = activeSong.audio_transition || 'inherit';
  const pendingAudio = audioDraft?.song === activeSongToken && audioDraft.original === audioTransition
    ? audioDraft.value
    : undefined;
  const globalAudioStyle = playlist.transition?.audio_style || 'equal_power';
  const inheritedAudioStyle = globalAudioStyle === 'equal_power' && playlist.transition?.bass_swap
    ? 'bass_swap'
    : globalAudioStyle;
  const globalAudioLabel =
    AUDIO_TRANSITION_OPTIONS.find(opt => opt.value === inheritedAudioStyle)?.label ?? inheritedAudioStyle;
  const resolvedAudioMode = resolveAudioTransitionMode(audioTransition, globalAudioStyle, {
    outBpm: previous?.song.bpm ?? null,
    inBpm: activeSong.bpm ?? null,
    legacyBassSwap: Boolean(playlist.transition?.bass_swap),
  });
  const resolvedAudioShort =
    AUDIO_TRANSITION_OPTIONS.find(opt => opt.value === resolvedAudioMode)?.short ?? resolvedAudioMode.toUpperCase();
  const effectiveRequestedAudio = audioTransition === 'inherit' ? globalAudioStyle : audioTransition;
  const audioStatusTag =
    effectiveRequestedAudio === 'auto'
      ? `AUTO → ${resolvedAudioShort}`
      : audioTransition === 'inherit'
        ? 'INHERIT'
        : resolvedAudioShort;

  const handleRenderAudioTx = async () => {
    if (renderingAudioTx) return;
    setRenderingAudioTx(true);
    try {
      await savePlaylist({ silent: true });
      const res = await api.renderAudioTransitions(false);
      notify(`音频过渡已就绪（新渲染 ${res.rendered}，缓存 ${res.cached}）`, 'success');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '音频过渡渲染失败');
    } finally {
      setRenderingAudioTx(false);
    }
  };

  return (
    <div className="cue-view" data-testid="cue-view">
      <Bay
        title={<PanelLegend label="节拍与高潮" legend="Rhythm & Hook" />}
        testId="rhythm-bay"
      >
        <RhythmControls />
      </Bay>
      <EntryCueControls
        onPreview={onSequencePreview}
        transitionSlot={
          <>
            <PresetEncoder
              label="TRANSITION"
              tone="blue"
              status={txActive ? 'CUSTOM' : 'INHERIT'}
              options={[
                { value: 'inherit', label: `跟随全局：${globalStyleLabel}` },
                ...getVideoTransitionOptions(transitionStyle),
              ]}
              value={transitionStyle}
              preview={draft?.transition}
              testId="fx-transition-select"
              onBrowse={value =>
                onDraftChange?.('transition', value === transitionStyle ? undefined : value)
              }
              onConfirm={(value, source) => {
                applyTransition(value);
                if (source === 'pointer') onPointerApply?.();
              }}
              onCancel={() => onDraftChange?.('transition')}
            />
            <div className="cue-transition-actions">
              <TactileButton
                size="xs"
                data-testid="cue-align-prev-btn"
                data-disabled-reason={alignInDisabledReason}
                disabled={alignInDisabled}
                aria-label="入点对拍到上一片段"
                title={alignInDisabledReason ?? `入点对拍：将「${previous?.song.title ?? '上一片段'} → ${activeSong.title}」交接对齐强拍（可撤销）`}
                onClick={() => void handleAlignPrev()}
              >
                <Magnet size={12} strokeWidth={2} aria-hidden="true" />
                <span>SYNC IN</span>
              </TactileButton>
              <TactileButton
                size="xs"
                data-testid="cue-align-next-btn"
                data-disabled-reason={alignOutDisabledReason}
                disabled={alignOutDisabled}
                aria-label="出点对拍到下一片段"
                title={alignOutDisabledReason ?? `出点对拍：将「${activeSong.title} → ${nextSeg?.song.title ?? '下一片段'}」交接对齐强拍（可撤销）`}
                onClick={() => void handleAlignNext()}
              >
                <Magnet size={12} strokeWidth={2} aria-hidden="true" />
                <span>SYNC OUT</span>
              </TactileButton>
              {canPreviewTransition && onSequencePreview && (
                <TactileButton
                  size="xs"
                  data-testid="cue-preview-transition-btn"
                  disabled={pendingTransition !== undefined}
                  onClick={previewTransition}
                  aria-label="定位到入场转场"
                  title={pendingTransition === undefined ? '跳转到当前曲目的入场转场位置预览' : '确认转场或保存后可定位'}
                >
                  <Crosshair size={12} strokeWidth={2} aria-hidden="true" />
                  <span>CUE</span>
                </TactileButton>
              )}
            </div>
            <div className="cue-audio-block">
              <PresetEncoder<AudioTransitionStyle>
                label="AUDIO MIX"
                tone="blue"
                status={audioStatusTag}
                options={[
                  { value: 'inherit', label: `跟随全局：${globalAudioLabel}` },
                  ...getAudioTransitionOptions(audioTransition).map(({ value, label, legacy }) => ({
                    value,
                    label: legacy ? `${label} · 旧设置` : label,
                  })),
                ]}
                value={audioTransition}
                preview={pendingAudio}
                testId="cue-audio-transition-select"
                onBrowse={value => setAudioDraft(value === audioTransition ? undefined : {
                  song: activeSongToken, original: audioTransition, value,
                })}
                onConfirm={value => {
                  updateActiveSongField('audio_transition', value);
                  setAudioDraft(undefined);
                }}
                onCancel={() => setAudioDraft(undefined)}
                action={(
                  <TactileButton
                    size="xs"
                    className="icon-key"
                    data-testid="cue-render-audio-tx-btn"
                    disabled={renderingAudioTx || pendingAudio !== undefined || (playlist.songs || []).length < 2}
                    aria-label="预渲染 DSP 音频过渡"
                    title={pendingAudio === undefined
                      ? '预渲染当前项目的音乐转场，用于实时预览'
                      : '确认音频过渡后可预渲染'}
                    onClick={() => void handleRenderAudioTx()}
                  >
                    <WandSparkles size={12} strokeWidth={2} aria-hidden="true" />
                  </TactileButton>
                )}
              />
            </div>
            {(() => {
              const overlapSec = typeof activeSong.audio_overlap === 'number' && activeSong.audio_overlap > 0
                ? activeSong.audio_overlap
                : 0;
              const overlapDisabledReason = activeIdx === 0
                ? '首曲无上一曲可叠轨重叠'
                : activeSong.incoming_black && activeSong.incoming_black.duration > 0
                  ? '黑场间隔开启时无法叠轨重叠'
                  : undefined;
              const overlapDisabled = Boolean(overlapDisabledReason);
              return (
                <div className="cue-overlap-block" data-testid="cue-overlap-block">
                  <div className="cue-overlap-head">
                    <span className="fx-block-title">OVERLAP</span>
                    <span className="te-tag mono">
                      {overlapSec > 0 ? `${overlapSec.toFixed(2)}s` : 'OFF'}
                    </span>
                  </div>
                  <div className="cue-overlap-controls">
                    <input
                      key={`${activeIdx}-${overlapSec}`}
                      type="number"
                      className="te-input mono cue-overlap-input"
                      data-testid="cue-audio-overlap-input"
                      aria-label="叠轨重叠时长（秒）"
                      data-control-tooltip={overlapDisabledReason ?? '设置当前曲目提前切入上一曲的重叠时长（秒），0 表示首尾衔接'}
                      min={0}
                      max={30}
                      step={0.1}
                      disabled={overlapDisabled}
                      defaultValue={overlapSec}
                      onBlur={event => {
                        const raw = event.currentTarget.valueAsNumber;
                        if (Number.isFinite(raw) && raw >= 0 && raw <= 30) {
                          setSongAudioOverlap(activeIdx, raw > 0 ? raw : null);
                        } else {
                          event.currentTarget.value = String(overlapSec);
                        }
                      }}
                      onKeyDown={event => {
                        if (event.key === 'Enter') event.currentTarget.blur();
                      }}
                    />
                    <span className="cue-overlap-unit mono">SEC</span>
                    <TactileButton
                      size="xs"
                      className="icon-key"
                      data-testid="cue-audio-overlap-reset"
                      disabled={overlapDisabled || overlapSec <= 0}
                      aria-label="重置叠轨重叠时长"
                      title={overlapDisabledReason ?? '清除叠轨重叠时长，恢复首尾衔接'}
                      onClick={() => setSongAudioOverlap(activeIdx, null)}
                    >
                      <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
                    </TactileButton>
                  </div>
                </div>
              );
            })()}
          </>
        }
      />
    </div>
  );
}
