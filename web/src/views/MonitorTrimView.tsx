import { editingRatio, revealInScroller } from '../components/workstation3d/coordinates';
import { useShortcutActions } from '../state/shortcuts';
import type { StagePresetController, StagePresetKind } from '../state/useStagePresetDraft';
import type { FxScope } from '../components/fx/FxRack';
import type { FxPreset } from '../state/fxPreset';
import type { HudDraft } from '../state/hudPreset';
import { Check, Film, Music2, RotateCcw, X } from 'lucide-react';
import { IconKey } from '../components/ui/IconKey';
import { isPublicDemo } from '../api/publicDemo';
import { SourceMatrixView } from './SourceMatrixView';
import { StageFxView } from './StageFxView';
import { CueView } from './CueView';
import { MonitorBeatReadout } from '../components/RhythmStrip';
import { ColumnDivider } from '../components/ColumnDivider';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ClipOverlayControls } from '../components/OverlayControls';
import { LyricsPanel } from '../components/LyricsPanel';
import { MonitorFullscreenKey } from '../components/MonitorFullscreenKey';
import { MonitorScreen } from '../components/MonitorScreen';
import type { MixReading } from '../components/SequenceMix';
import { MeterStrip, MixMeterStrip } from '../components/MeterStrip';
import { ReasonPanel } from '../components/ReasonPanel';
import { TapeScrubber } from '../components/TapeScrubber';
import type { PlayerRef } from '@remotion/player';
import { SafeImage } from '../components/ui/SafeImage';
import { TactileButton } from '../components/ui/TactileButton';
import { createExternalStore } from '../state/externalStore';
import { usePlaybackTime, useStudioStore } from '../state/useStudioStore';
import { releaseMeterGraph } from '../utils/audioMeter';
import { coverSrc, fmtSec, parseSec } from '../utils/time';

const TrackCompositionPreview = lazy(() => import('../components/TrackCompositionPreview'));
const lyricsSplitKey = 'mrv_side_split';
const minLyricsSplit = 28;
const maxLyricsSplit = 72;
const clampLyricsSplit = (value: number) => Math.max(minLyricsSplit, Math.min(maxLyricsSplit, value));

function MonitorPlaybackTime() {
  const trimCurrentSec = usePlaybackTime();
  return <>{fmtSec(trimCurrentSec)}</>;
}

export function MonitorTrimView({
  fxScope = 'track',
  onFxScopeChange,
  fxDraft,
  songFxDraft = null,
  clipFxDraft = null,
  hudDraft = null,
  songHudDraft = null,
  onFxDraftChange,
  onSequencePreview,
  stagePreset,
}: {
  fxScope?: FxScope;
  onFxScopeChange?: (scope: FxScope) => void;
  fxDraft: FxPreset | null;
  songFxDraft?: FxPreset | null;
  clipFxDraft?: FxPreset | null;
  hudDraft?: HudDraft | null;
  songHudDraft?: HudDraft | null;
  onFxDraftChange: (preset: FxPreset | null, target?: symbol, options?: { applied?: boolean; coalesceKey?: string }) => void;
  onSequencePreview: (frame: number) => void;
  stagePreset: StagePresetController;
}) {
  const {
    activeIdx,
    activeTab,
    activeSong,
    activeClips,
    activeClipIdx,
    activeClip,
    fxSelection,
    applyFxPreset,
    isSaving,
    playlist,
    playback,
    seekTo,
    togglePlay,
    setTrimPoint,
    trimLoopPlaying,
    setTrimLoopPlaying,
    onFxTimeUpdate,
    activeMediaUrl,
    activeAudioUrl,
    activePlaybackUrl,
    setActiveTab,
    trimTotalSec,
    videoRef,
    switchTrimClip,
    addTrimClip,
    removeTrimClip,
    onVideoLoaded,
    onVideoTimeUpdate,
    onVideoPlayState,
  } = useStudioStore();

  const [showEffect, setShowEffect] = useState(isPublicDemo);
  const [tapeZoom, setTapeZoom] = useState<{ factor: number; reset: () => void } | null>(null);
  const [applyingDraft, setApplyingDraft] = useState(false);
  const handleApplyFxDraft = async () => {
    if (!fxDraft || !fxSelection || applyingDraft || isSaving) return;
    setApplyingDraft(true);
    try {
      const scopedSelection = fxScope === 'clip' && fxSelection.clip
        ? fxSelection
        : { song: fxSelection.song, clip: null };
      const ok = await applyFxPreset(scopedSelection, fxDraft);
      if (ok) onFxDraftChange(null, undefined, { applied: true });
    } finally {
      setApplyingDraft(false);
    }
  };
  const [overlayPreview, setOverlayPreview] = useState<{ frame: number }>();
  const previewOverlay = (frame: number) => {
    videoRef.current?.pause();
    fxInitialPlayingRef.current = false;
    setShowEffect(true);
    setOverlayPreview({ frame });
  };
  const [effectPlaying, setEffectPlaying] = useState(false);
  const [effectMixStore] = useState(() => createExternalStore<MixReading | null>(null));
  const monitorStageRef = useRef<HTMLDivElement>(null);
  const effectPlayer = useRef<PlayerRef>(null);
  const fxInitialSecRef = useRef<number | undefined>(undefined);
  const fxInitialPlayingRef = useRef(false);
  const pendingSourceSecRef = useRef<number | null>(null);
  const clipListRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const list = clipListRef.current;
    const selectedClip = list?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (!list || !selectedClip) return;
    revealInScroller(list, selectedClip, 'x');
  }, [activeIdx, activeClipIdx, activeClips.length]);

  useEffect(() => {
    fxInitialSecRef.current = undefined;
    fxInitialPlayingRef.current = false;
  }, [activeIdx, activeClipIdx]);

  useLayoutEffect(() => {
    if (!showEffect && pendingSourceSecRef.current !== null) {
      const target = pendingSourceSecRef.current;
      pendingSourceSecRef.current = null;
      seekTo(target);
    }
  }, [showEffect, seekTo]);

  const seekEffect = (seconds: number) => {
    const player = effectPlayer.current;
    if (!player) return;
    const fps = playlist.fps || 60;
    const start = parseSec(activeClip?.start);
    const frames = Math.max(fps, Math.round((parseSec(activeClip?.end) - start) * fps));
    player.seekTo(Math.max(0, Math.min(frames - 1, Math.round((seconds - start) * fps))));
  };

  const inspectorRef = useRef<HTMLDivElement>(null);
  const lyricsCopyRef = useRef<HTMLDivElement>(null);
  const [lyricsSplit, setLyricsSplit] = useState(() => {
    try {
      const stored = Number.parseFloat(localStorage.getItem(lyricsSplitKey) ?? '');
      if (Number.isFinite(stored)) return clampLyricsSplit(stored);
    } catch {
    }
    return 50;
  });

  const resizeLyricsCopy = (value: number) => {
    const next = clampLyricsSplit(value);
    setLyricsSplit(next);
    try {
      localStorage.setItem(lyricsSplitKey, String(next));
    } catch {
    }
  };

  useLayoutEffect(() => {
    if (inspectorRef.current) inspectorRef.current.scrollTop = 0;
  }, [activeTab]);

  const bindMediaRef = useCallback(
    (el: HTMLMediaElement | null) => {
      videoRef.current = el;
    },
    [videoRef],
  );

  useEffect(() => {
    const el = videoRef.current;
    return () => {
      releaseMeterGraph(el);
    };
  }, [activePlaybackUrl, videoRef]);

  const openEffectPreview = useCallback(() => {
    const video = videoRef.current;
    const exactSec = video && Number.isFinite(video.currentTime) ? video.currentTime : playback.getSnapshot();
    fxInitialPlayingRef.current = Boolean(video && !video.paused);
    video?.pause();
    fxInitialSecRef.current = exactSec;
    setEffectPlaying(false);
    setShowEffect(true);
  }, [playback, videoRef]);
  const lastFxDraft = useRef<FxPreset | null>(null);
  const lastHudDraft = useRef<HudDraft | null>(null);
  const lastSongHudDraft = useRef<HudDraft | null>(null);
  useLayoutEffect(() => {
    const fxChanged = Boolean(fxDraft && fxDraft !== lastFxDraft.current);
    const hudChanged = Boolean(hudDraft && hudDraft !== lastHudDraft.current);
    const songHudChanged = Boolean(songHudDraft && songHudDraft !== lastSongHudDraft.current);
    if ((fxChanged || hudChanged || songHudChanged) && !showEffect) openEffectPreview();
    lastFxDraft.current = fxDraft;
    lastHudDraft.current = hudDraft;
    lastSongHudDraft.current = songHudDraft;
  }, [fxDraft, hudDraft, songHudDraft, openEffectPreview, showEffect]);
  const onEffectPlaybackChange = useCallback((playing: boolean) => {
    if (playing) fxInitialPlayingRef.current = false;
    setEffectPlaying(playing);
  }, []);

  const sourcePosition = () => {
    if (showEffect) {
      const player = effectPlayer.current;
      return player ? parseSec(activeClip?.start) + player.getCurrentFrame() / (playlist.fps || 60) : playback.getSnapshot();
    }
    return videoRef.current?.currentTime ?? playback.getSnapshot();
  };

  const toggleEffectPreview = () => {
    if (!showEffect) {
      openEffectPreview();
      return;
    }
    const exactSec = sourcePosition();
    effectPlayer.current?.pause();
    pendingSourceSecRef.current = exactSec;
    seekTo(exactSec);
    setEffectPlaying(false);
    setShowEffect(false);
  };

  const togglePlayback = () => {
    if (showEffect) effectPlayer.current?.toggle();
    else togglePlay();
  };
  const seek = showEffect ? seekEffect : seekTo;
  const hasPlayback = showEffect || Boolean(activePlaybackUrl);
  const move = (delta: number) => seek(sourcePosition() + delta);
  const frameSeconds = 1 / (playlist.fps || 60);
  const pulse = (id: string) => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const button = document.getElementById(id);
    if (!button || button.getAnimations().length) return;
    const press = getComputedStyle(button).getPropertyValue('--light-key-travel').trim() || 'translateY(2px)';
    button.animate([{ transform: press }, { transform: 'translate(0, 0)' }], { duration: 120, easing: 'ease-out' });
  };
  const mark = (point: 'in' | 'out') => {
    setTrimPoint(point, sourcePosition());
    pulse(`trim-set-${point}-key`);
  };
  const playShortcut = hasPlayback ? () => {
    togglePlayback();
    pulse('transport-play-key');
  } : undefined;
  useShortcutActions({
    play: playShortcut,
    playTrack: playShortcut,
    back: hasPlayback ? () => move(-0.5) : undefined,
    forward: hasPlayback ? () => move(0.5) : undefined,
    backFast: hasPlayback ? () => move(-2) : undefined,
    forwardFast: hasPlayback ? () => move(2) : undefined,
    frameBack: hasPlayback ? () => move(-frameSeconds) : undefined,
    frameNext: hasPlayback ? () => move(frameSeconds) : undefined,
    clipBack: activeClipIdx > 0 ? () => switchTrimClip(activeClipIdx - 1) : undefined,
    clipNext: activeClipIdx + 1 < activeClips.length ? () => switchTrimClip(activeClipIdx + 1) : undefined,
    markIn: hasPlayback ? () => mark('in') : undefined,
    markOut: hasPlayback ? () => mark('out') : undefined,
    jumpIn: hasPlayback ? () => seek(parseSec(activeClip?.start)) : undefined,
    jumpOut: hasPlayback ? () => seek(parseSec(activeClip?.end)) : undefined,
    loop: () => setTrimLoopPlaying(!trimLoopPlaying),
    preview: toggleEffectPreview,
    addClip: addTrimClip,
  });

  const browseStagePreset = (kind: StagePresetKind, value?: string) => {
    stagePreset.onDraftChange(kind, value);
    if (kind === 'visual' && value !== undefined && !showEffect) openEffectPreview();
  };
  const focusMonitor = () => monitorStageRef.current?.focus({ preventScroll: true });

  return (
    <div className="deck-body fill-mode">
      <div className="trim-grid track-editor-grid">
        <section className="monitor-col" aria-label="Monitor and trim">
          <div className="monitor-module-header">
            <div className="monitor-header-left">
              <h2 className="print-legend">Monitor</h2>
            </div>
            <div className="monitor-controls">
              <div className="clip-strip">
                <div className="clip-list" ref={clipListRef}>
                  {activeClips.map((clip, cIdx) => (
                    <TactileButton customLayout
                      key={cIdx}
                      type="button"
                      data-testid={`clip-pill-${cIdx}`}
                      aria-label={`切换到片段 ${cIdx + 1} (${clip.start}–${clip.end})`}
                      title={`片段 ${cIdx + 1} · ${clip.start}–${clip.end}`}
                      active={cIdx === activeClipIdx}
                      aria-pressed={cIdx === activeClipIdx}
                      className={cIdx === activeClipIdx ? 'clip-pill active' : 'clip-pill'}
                      onClick={() => switchTrimClip(cIdx)}
                    >
                      <Film size={13} strokeWidth={2} aria-hidden="true" />
                      <span className="mono">{cIdx + 1}</span>
                    </TactileButton>
                  ))}
                </div>
                <IconKey icon="plus" label="新增截取片段" data-testid="add-clip-btn" onClick={() => addTrimClip()} />
                {activeClips.length > 1 && (
                  <IconKey
                    icon="trash"
                    label="删除当前片段"
                    variant="danger"
                    data-testid="del-clip-btn"
                    onClick={() => removeTrimClip(activeClipIdx)}
                  />
                )}
              </div>
              <span className="monitor-controls-divider" aria-hidden="true" />
              <TactileButton
                className="icon-key"
                aria-label={showEffect ? '切回原素材预览' : '切换到 FX 特效预览'}
                title={showEffect ? '切回原素材预览' : '切换到 FX 特效实时预览'}
                data-testid="monitor-fx-btn"
                active={showEffect}
                aria-pressed={showEffect}
                onClick={event => {
                  toggleEffectPreview();
                  if (event.detail > 0) focusMonitor();
                }}
              >
                FX
              </TactileButton>
              <MonitorFullscreenKey target=".monitor-col" />
            </div>
          </div>

          <MonitorScreen
            stageRef={monitorStageRef}
            currentTime={<MonitorPlaybackTime />}
            duration={trimTotalSec > 0 ? fmtSec(trimTotalSec) : '—'}
            label={`${showEffect ? 'FX' : activeMediaUrl ? 'SOURCE' : activeAudioUrl ? 'AUDIO' : 'SOURCE'} · Clip ${activeClipIdx + 1}/${activeClips.length}`}
            telemetry={(
              <span className="monitor-telemetry-group">
                <span className="monitor-media-telemetry mono" data-testid="monitor-media-telemetry">
                  <span>
                    {activeSong?.has_file && activeSong?.file_size_mb
                      ? `${activeSong.file_size_mb}MB`
                      : activeSong?.has_audio
                        ? (activeSong.audio_size_mb
                          ? `${activeSong.audio_size_mb}MB · ${isPublicDemo ? 'CC0 AUDIO' : 'AUDIO'}`
                          : 'AUDIO ONLY')
                        : 'NO MEDIA'}
                  </span>
                  {activeSong?.has_normalized || (isPublicDemo && activeSong?.has_audio) ? <span>· -14 LUFS</span> : null}
                  {activeClips.length > 1 ? <span>· {activeClips.length} CLIPS</span> : null}
                </span>
                <MonitorBeatReadout />
              </span>
            )}
            zoomReset={tapeZoom ? (
              <button
                type="button"
                className="monitor-zoom-reset mono"
                data-testid="track-tape-zoom-reset"
                data-control-tooltip="点击恢复 1× 全曲视图（滚轮缩放，Shift+滚轮平移）"
                onClick={tapeZoom.reset}
              >
                <span>{tapeZoom.factor.toFixed(1)}x</span>
                <RotateCcw size={10} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : undefined}
            draftBanner={fxDraft ? (
              <span className="monitor-draft-banner" data-testid="monitor-draft-banner">
                <span className="monitor-draft-badge">PREVIEW · UNSAVED</span>
                <button
                  type="button"
                  className="monitor-draft-btn apply"
                  data-testid="monitor-draft-apply"
                  aria-label="应用 FX 预览改动"
                  data-control-tooltip="应用当前 FX 预览改动"
                  disabled={applyingDraft || isSaving}
                  onClick={() => void handleApplyFxDraft()}
                >
                  <Check size={12} strokeWidth={2.2} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="monitor-draft-btn discard"
                  data-testid="monitor-draft-discard"
                  aria-label="放弃 FX 预览改动"
                  data-control-tooltip="放弃当前 FX 预览改动"
                  disabled={applyingDraft || isSaving}
                  onClick={() => onFxDraftChange(null)}
                >
                  <X size={12} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </span>
            ) : undefined}
            meter={showEffect ? <MixMeterStrip mixStore={effectMixStore} /> : <MeterStrip />}
            onTogglePlayback={togglePlayback}
          >
            <div className="monitor-picture" hidden={showEffect}>
              {activeMediaUrl ? (
                <video
                  key={activeMediaUrl}
                  ref={bindMediaRef}
                  data-testid="monitor-video"
                  src={activeMediaUrl}
                  playsInline
                  preload="metadata"
                  onLoadedMetadata={() => onVideoLoaded()}
                  onTimeUpdate={() => onVideoTimeUpdate()}
                  onPlay={() => onVideoPlayState(true)}
                  onPause={() => onVideoPlayState(false)}
                  onEnded={() => onVideoPlayState(false)}
                />
              ) : activeAudioUrl ? (
                <div className="screen-empty screen-audio-only" data-testid="monitor-audio-stage">
                  <SafeImage
                    src={coverSrc(activeSong)}
                    alt={activeSong?.title || ''}
                    className="screen-empty-cover screen-audio-cover"
                    fallback={
                      <div className="screen-audio-placeholder" aria-hidden="true">
                        <Music2 size={28} strokeWidth={1.75} />
                      </div>
                    }
                  />
                  <div className="screen-audio-meta">
                    <div className="mono screen-audio-badge">AUDIO ONLY · TRACK {activeIdx + 1}</div>
                    {activeSong?.title && (
                      <div className="screen-audio-title">{activeSong.title}</div>
                    )}
                    {activeSong?.artist && (
                      <div className="screen-audio-artist">{activeSong.artist}</div>
                    )}
                  </div>
                  {!isPublicDemo && (
                    <TactileButton
                      size="xs"
                      className="screen-empty-action"
                      data-testid="screen-empty-source-btn"
                      title="前往素材页检索 MV 或合成 1080P 封面视频"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveTab('source');
                      }}
                    >
                      去素材页检索 MV
                    </TactileButton>
                  )}
                  <audio
                    key={activeAudioUrl}
                    ref={bindMediaRef}
                    data-testid="monitor-audio"
                    src={activeAudioUrl}
                    preload="metadata"
                    onLoadedMetadata={() => onVideoLoaded()}
                    onTimeUpdate={() => onVideoTimeUpdate()}
                    onPlay={() => onVideoPlayState(true)}
                    onPause={() => onVideoPlayState(false)}
                    onEnded={() => onVideoPlayState(false)}
                  />
                </div>
              ) : (
                <div className="screen-empty">
                  <SafeImage
                    src={coverSrc(activeSong)}
                    alt={activeSong?.title || ''}
                    className="screen-empty-cover"
                    fallback={null}
                  />
                  <div className="mono">{isPublicDemo ? 'CC0 AUDIO STAGE · CLICK FX TO PLAY' : `NO VIDEO SIGNAL FOR TRACK ${activeIdx + 1}`}</div>
                  {!isPublicDemo && (
                    <TactileButton
                      size="xs"
                      className="screen-empty-action"
                      data-testid="screen-empty-source-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveTab('source');
                      }}
                    >
                      去素材页检索 MV
                    </TactileButton>
                  )}
                </div>
              )}
            </div>
            {showEffect && (
              <div className="song-effect-preview">
                <Suspense fallback={<p>Loading FX preview…</p>}>
                  <TrackCompositionPreview
                    transportRef={effectPlayer}
                    previewRequest={overlayPreview}
                    onPreviewApplied={() => setOverlayPreview(undefined)}
                    trackDraft={stagePreset.draft}
                    fxDraft={fxDraft}
                    songFxDraft={songFxDraft}
                    clipFxDraft={clipFxDraft}
                    hudDraft={hudDraft}
                    songHudDraft={songHudDraft}
                    initialSourceSec={fxInitialSecRef.current}
                    initiallyPlaying={fxInitialPlayingRef.current}
                    onPlaybackChange={onEffectPlaybackChange}
                    onSourceTimeChange={onFxTimeUpdate}
                    onMix={effectMixStore.set}
                  />
                </Suspense>
              </div>
            )}
          </MonitorScreen>
          <TapeScrubber
            previewTransport={showEffect ? { playing: effectPlaying, toggle: togglePlayback, seek: seekEffect, currentTime: sourcePosition } : undefined}
            onZoomChange={setTapeZoom}
          />
        </section>

        <div className="side-stack">
          <ColumnDivider side="editor" />
          <div className="song-inspector track-inspector" ref={inspectorRef}>
            {activeTab === 'overlays' ? (
              <ClipOverlayControls
                key={`${playlist.project_id}:${activeSong?.song_id}:${activeClipIdx}`}
                onSeekClipSec={clipSec => {
                  const targetSourceSec = parseSec(activeClip?.start) + clipSec;
                  if (showEffect) seekEffect(targetSourceSec);
                  else seekTo(targetSourceSec);
                }}
                onPreview={previewOverlay}
              />
            ) : activeTab === 'source' ? (
              <SourceMatrixView />
            ) : activeTab === 'stage' ? (
              <StageFxView embedded draft={stagePreset.draft} onDraftChange={browseStagePreset} onPointerApply={focusMonitor}
                onModifierApply={() => { if (!showEffect) openEffectPreview(); }}
                fxScope={fxScope} onFxScopeChange={onFxScopeChange}
                fxDraft={fxDraft} onFxDraftChange={onFxDraftChange} onSequencePreview={onSequencePreview} />
            ) : activeTab === 'cue' ? (
              <CueView
                draft={stagePreset.draft}
                onDraftChange={browseStagePreset}
                onPointerApply={focusMonitor}
                onSequencePreview={onSequencePreview}
              />
            ) : (
              <div
                ref={lyricsCopyRef}
                className="lyrics-copy-stack"
                style={{ '--lyrics-share': `${lyricsSplit}fr`, '--copy-share': `${100 - lyricsSplit}fr` } as CSSProperties}
              >
                <LyricsPanel onPreviewSeek={showEffect ? seekEffect : undefined} />
                <div
                  className="side-splitter"
                  data-testid="side-splitter"
                  role="separator"
                  tabIndex={0}
                  aria-label="调整歌词和文案区高度"
                  aria-orientation="horizontal"
                  aria-valuemin={minLyricsSplit}
                  aria-valuemax={maxLyricsSplit}
                  aria-valuenow={Math.round(lyricsSplit)}
                  onPointerDown={event => {
                    if (event.button !== 0) return;
                    event.preventDefault();
                    event.currentTarget.setPointerCapture(event.pointerId);
                  }}
                  onPointerMove={event => {
                    if (lyricsCopyRef.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
                      resizeLyricsCopy(editingRatio(lyricsCopyRef.current, event, 'y') * 100);
                    }
                  }}
                  onDoubleClick={() => resizeLyricsCopy(50)}
                  onKeyDown={event => {
                    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown' && event.key !== 'Home') return;
                    event.preventDefault();
                    event.stopPropagation();
                    resizeLyricsCopy(event.key === 'Home' ? 50 : lyricsSplit + (event.key === 'ArrowUp' ? -4 : 4));
                  }}
                />
                <ReasonPanel />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
