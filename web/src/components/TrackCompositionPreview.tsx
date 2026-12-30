import { useShortcutActions } from '../state/shortcuts';
import { applyStagePreset, type StagePresetController, type StagePresetDraft } from '../state/useStagePresetDraft';
import { applyFxToSong, type FxPreset } from '../state/fxPreset';
import type { HudDraft } from '../state/hudPreset';
import { isPublicDemo } from '../api/publicDemo';
import { ReasonPanel } from './ReasonPanel';
import { ColumnDivider } from './ColumnDivider';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { Player, type PlayerRef } from '@remotion/player';
import { createExternalStore } from '../state/externalStore';
import { SequenceMix, type MixReading } from './SequenceMix';
import { SequenceTape } from './SequenceTape';
import { MixMeterStrip } from './MeterStrip';
import { MonitorScreen } from './MonitorScreen';
import { MonitorBeatReadout } from './RhythmStrip';
import { Magnet, RotateCcw } from 'lucide-react';
import { MonitorFullscreenKey } from './MonitorFullscreenKey';
import { IconKey } from './ui/IconKey';
import { TactileButton } from './ui/TactileButton';
import { fmtSec, formatEstimatedExportSize, parseSec } from '../utils/time';
import { expandPlaylistSegments, getIntroFrames, resolveIncomingStyle } from '../../../remotion/src/utils/segments';
import { resolveDisplayIndex } from '../../../remotion/src/utils/indexOrder';
import { CompactPreviewProvider } from '../../../remotion/src/utils/audioAnalysisContext';
import { useAvailableOverlayAssets } from '../utils/overlayAssets';
import type { PlaylistConfig } from '../../../remotion/src/types';
import type { SequenceInspectorTab, SongItem } from '../types/studio';
import { useStudioStore } from '../state/useStudioStore';
import { IntroGlobalView } from '../views/IntroGlobalView';
import { CueView } from '../views/CueView';
import { StageFxView } from '../views/StageFxView';
import type { FxScope } from './fx/FxRack';
import { Bay } from './ui/Bay';
import { PanelLegend } from './ui/PanelLegend';

function SequenceTimecode({ positionStore, fps }: {
  positionStore: ReturnType<typeof createExternalStore<number>>;
  fps: number;
}) {
  const position = useSyncExternalStore(positionStore.subscribe, positionStore.getSnapshot);
  return <>{fmtSec(position / fps)}</>;
}

export default function TrackCompositionPreview({ full = false, inspectorTab = 'clip', transportRef, initialSourceSec, initiallyPlaying = false, onPlaybackChange, onSourceTimeChange, onMix, trackDraft = null, fxScope, onFxScopeChange, fxDraft = null, songFxDraft = null, clipFxDraft = null, hudDraft = null, songHudDraft = null, onFxDraftChange, previewRequest, onPreviewApplied, stagePreset }: {
  full?: boolean;
  inspectorTab?: SequenceInspectorTab;
  stagePreset?: StagePresetController;
  previewRequest?: { frame: number };
  onPreviewApplied?: () => void;
  trackDraft?: StagePresetDraft | null;
  fxScope?: FxScope;
  onFxScopeChange?: (scope: FxScope) => void;
  fxDraft?: FxPreset | null;
  songFxDraft?: FxPreset | null;
  clipFxDraft?: FxPreset | null;
  hudDraft?: HudDraft | null;
  songHudDraft?: HudDraft | null;
  onFxDraftChange?: (preset: FxPreset | null, target?: symbol, options?: { applied?: boolean; coalesceKey?: string }) => void;
  transportRef?: RefObject<PlayerRef | null>;
  initialSourceSec?: number;
  initiallyPlaying?: boolean;
  onMix?: (mix: MixReading | null) => void;
  onPlaybackChange?: (playing: boolean) => void;
  onSourceTimeChange?: (seconds: number) => void;
}) {
  const { playlist, activeSong, activeClip, activeClipIdx, activeClips, activeIdx, activeView, selectSong, switchTrimClip, trimLoopPlaying, setClipReasonTiming, rackFilter, setRackFilter, alignAllJunctions } = useStudioStore();
  const [aligningAll, setAligningAll] = useState(false);
  const [sequenceZoom, setSequenceZoom] = useState<{ factor: number; reset: () => void } | null>(null);
  const localPlayer = useRef<PlayerRef>(null);
  const player = transportRef ?? localPlayer;
  const [positionStore] = useState(() => createExternalStore(0));
  const [playingSegmentIdx, setPlayingSegmentIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== 'undefined' && document.fullscreenElement !== null,
  );
  const [sequenceLoop, setSequenceLoop] = useState(false);
  const [focusClipRequest, setFocusClipRequest] = useState(0);
  const [mixStore] = useState(() => createExternalStore<MixReading | null>(null));
  const inspectorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onFullscreenChange = () => {
      const next = document.fullscreenElement !== null;
      setIsFullscreen(prev => (prev === next ? prev : next));
    };
    onFullscreenChange();
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  useLayoutEffect(() => {
    if (inspectorRef.current) inspectorRef.current.scrollTop = 0;
  }, [inspectorTab, activeView]);
  const draft = full ? stagePreset?.draft ?? null : trackDraft;
  const previewSong = full ? null : activeSong;
  const previewClip = full ? null : activeClip;
  const previewSongs = full ? playlist.songs : previewSong ? [previewSong] : [];
  const available = useAvailableOverlayAssets(previewSongs.flatMap(song => (song.clips ?? []).flatMap(clip =>
    (clip.overlays ?? []).flatMap(layer => layer.path ? [layer.path] : []))));
  const inputProps = useMemo(() => {
    const applyDrafts = (song: SongItem) => {
      let nextSong = song;
      if (songFxDraft || clipFxDraft) {
        if (songFxDraft) nextSong = applyFxToSong(nextSong, null, songFxDraft);
        if (clipFxDraft && nextSong.clips?.length > 1) nextSong = applyFxToSong(nextSong, activeClipIdx, clipFxDraft);
      } else if (fxDraft) {
        nextSong = applyFxToSong(nextSong, song.clips?.length > 1 && fxScope === 'clip' ? activeClipIdx : null, fxDraft);
      }
      if (songHudDraft) nextSong = { ...nextSong, hud_style: songHudDraft.params };
      return applyStagePreset(nextSong, activeClipIdx, draft);
    };
    const songs = full
      ? playlist.songs.map((song, index) => index === activeIdx ? applyDrafts(song) : song)
      : previewSong ? [applyDrafts(previewSong)] : [];
    const singleSong = full ? undefined : songs[0];
    if (singleSong) {
      let nextSingle = singleSong;
      if (resolveIncomingStyle(singleSong, playlist) === 'lyric_glow') {
        const fps = playlist.fps || 60;
        const sourceSongs = playlist.songs.map((song, index) => index === activeIdx ? singleSong : song);
        const entry = activeClipIdx === 0 ? expandPlaylistSegments({ ...playlist, songs: sourceSongs }, fps)
          .find(segment => segment.songIndex === activeIdx && segment.clipIndex === 0) : undefined;
        nextSingle = entry?.lyricGlowFrames
          ? { ...singleSong, lyric_glow_return: entry.lyricGlowFrames / fps }
          : { ...singleSong, transition_style: 'none' };
      }
      songs[0] = {
        ...nextSingle,
        display_index: resolveDisplayIndex(
          activeIdx,
          playlist.songs.length,
          playlist.index_order,
          nextSingle.display_index,
        ),
      };
    }
    const composition: PlaylistConfig = {
      ...playlist,
      hud_style: hudDraft && hudDraft.scope === 'global' ? hudDraft.params : playlist.hud_style,
      intro: full ? playlist.intro : { ...playlist.intro, enabled: false },
      outro: full ? playlist.outro : null,
      songs: songs.map(song => ({
        ...song,
        clips: (previewClip ? [song.clips?.[activeClipIdx] ?? previewClip] : song.clips).map(clip => ({
          ...clip,
          overlays: clip.overlays?.filter(layer => !layer.path || available[layer.path] === true),
        })),
        normalized_path: song.has_normalized ? song.normalized_path : '',
        file_path: song.has_file ? song.file_path : '',
        audio_path: song.has_audio ? song.audio_path : '',
        cover_path: song.has_cover ? song.cover_path : '',
        lyrics_path: song.has_lyrics ? song.lyrics_path : '',
      })),
    };
    return {
      playlist: composition,
      mediaBaseUrl: isPublicDemo ? `${import.meta.env.BASE_URL}demo` : '/api/composition-media',
    };
  }, [playlist, previewSong, previewClip, full, activeIdx, activeClipIdx, draft, fxScope, fxDraft, songFxDraft, clipFxDraft, hudDraft, songHudDraft, available]);
  const fps = playlist.fps || 60;
  const segments = useMemo(() => {
    return expandPlaylistSegments(inputProps.playlist, fps).map(segment => {
      const start = segment.startFrame;
      const next = start + segment.durationFrames - segment.stepOverlapFrames + segment.blackAfterFrames;
      return { ...segment, start, next };
    });
  }, [inputProps, fps]);
  const frames = segments.at(-1)?.next ?? 0;
  const selectedSegmentIndex = segments.findIndex(segment => segment.songIndex === activeIdx && segment.clipIndex === activeClipIdx);
  const chosen = segments[selectedSegmentIndex];
  const incomingIndex = segments.findIndex(segment => segment.songIndex === activeIdx);
  const incoming = segments[incomingIndex];
  const incomingTransition = segments[incomingIndex - 1];
  const transitionDraft = full ? draft?.transition ?? null : null;
  useLayoutEffect(() => {
    if (transitionDraft === null || !incoming || !incomingTransition || player.current?.isPlaying()) return;
    const span = Math.max(incomingTransition.transitionAfterFrames, incomingTransition.overlayAfterFrames);
    player.current?.seekTo(incoming.start + Math.floor(span / 2));
  }, [transitionDraft, incoming, incomingTransition, player]);

  const introFrames = getIntroFrames(inputProps.playlist.intro, segments[0]?.durationFrames ?? 0, fps);
  const onIntro = activeView === 'intro' && playingSegmentIdx === -1;
  const previousSegment = segments[playingSegmentIdx - 1];
  const nextSegment = segments[playingSegmentIdx + 1];
  const selectionFromPlayhead = useRef<{ songIndex: number; clipIndex: number } | null>(null);
  const timelineRef = useRef({ segments, activeIdx, activeClipIdx, activeView, rackFilter, songs: playlist.songs, introFrames, selectedStart: chosen?.start });
  timelineRef.current = { segments, activeIdx, activeClipIdx, activeView, rackFilter, songs: playlist.songs, introFrames, selectedStart: chosen?.start };

  const resolveSegmentIdx = useCallback((frame: number) => {
    const timeline = timelineRef.current;
    if (timeline.activeView === 'intro' && frame < timeline.introFrames) return -1;
    return timeline.segments.findIndex(segment => frame < segment.next);
  }, []);

  const followFrame = useCallback((frame: number, resolvedSegIdx?: number) => {
    const timeline = timelineRef.current;
    if (timeline.activeView === 'intro' && frame < timeline.introFrames) return;
    const segment = resolvedSegIdx !== undefined
      ? (resolvedSegIdx >= 0 ? timeline.segments[resolvedSegIdx] : undefined)
      : timeline.segments.find(item => frame < item.next);
    if (!segment) return;
    const { songIndex, clipIndex } = segment;
    const pending = selectionFromPlayhead.current;
    if (pending?.songIndex === songIndex && pending.clipIndex === clipIndex) return;
    if (timeline.activeView === 'song' && timeline.activeIdx === songIndex && timeline.activeClipIdx === clipIndex) return;
    selectionFromPlayhead.current = { songIndex, clipIndex };
    const song = timeline.songs[songIndex];
    if (timeline.rackFilter === 'missing' && (song?.has_file || song?.has_normalized)) {
      setRackFilter('all');
    }
    selectSong(songIndex, clipIndex);
  }, [selectSong, setRackFilter]);

  const seekSequence = (frame: number) => {
    player.current?.seekTo(frame);
    followFrame(frame);
  };

  const seekRelative = (delta: number) => {
    const instance = player.current;
    if (instance) seekSequence(Math.max(0, Math.min(frames - 1, instance.getCurrentFrame() + delta)));
  };
  const seekPrevious = () => { if (previousSegment) seekSequence(previousSegment.start); };
  const auditionOverlap = (overlapStartFrame: number) => {
    const target = Math.max(0, overlapStartFrame - Math.round(1.5 * fps));
    seekSequence(target);
    player.current?.play();
  };
  const selectClipOnTimeline = (songIndex: number, clipIndex: number) => {
    selectionFromPlayhead.current = { songIndex, clipIndex };
    selectSong(songIndex, clipIndex);
  };
  const seekNext = () => { if (nextSegment) seekSequence(onIntro ? introFrames : nextSegment.start); };

  useShortcutActions(!full || !frames ? {} : {
    play: () => player.current?.toggle(),
    back: () => seekRelative(-Math.round(fps / 2)),
    forward: () => seekRelative(Math.round(fps / 2)),
    backFast: () => seekRelative(-2 * fps),
    forwardFast: () => seekRelative(2 * fps),
    frameBack: () => seekRelative(-1),
    frameNext: () => seekRelative(1),
    clipBack: previousSegment ? seekPrevious : undefined,
    clipNext: nextSegment ? seekNext : undefined,
    jumpIn: chosen ? () => seekSequence(chosen.start) : undefined,
    jumpOut: chosen ? () => seekSequence(chosen.next - 1) : undefined,
    loop: () => setSequenceLoop(value => !value),
    zoom: activeView === 'song' && chosen ? () => setFocusClipRequest(n => n + 1) : undefined,
  });

  useLayoutEffect(() => {
    if (!full) return;
    const pending = selectionFromPlayhead.current;
    selectionFromPlayhead.current = null;
    if (activeView === 'song' && pending?.songIndex === activeIdx && pending.clipIndex === activeClipIdx) return;
    player.current?.seekTo(activeView === 'intro' ? 0 : timelineRef.current.selectedStart ?? 0);
  }, [full, activeIdx, activeClipIdx, activeView, player]);
  useEffect(() => {
    const instance = player.current;
    if (!instance || !onPlaybackChange) return;
    const play = () => onPlaybackChange(true);
    const pause = () => onPlaybackChange(false);
    onPlaybackChange(instance.isPlaying());
    instance.addEventListener('play', play);
    instance.addEventListener('pause', pause);
    instance.addEventListener('ended', pause);
    return () => {
      instance.removeEventListener('play', play);
      instance.removeEventListener('pause', pause);
      instance.removeEventListener('ended', pause);
    };
  }, [player, onPlaybackChange, activeIdx, activeClipIdx, activeSong?.has_file, activeSong?.has_normalized, activeSong?.has_audio]);

  const sourceStart = parseSec(activeClip?.start);
  useEffect(() => {
    const instance = player.current;
    if (!instance || !onSourceTimeChange) return;
    let lastReportedSec = Number.NaN;
    const sync = () => {
      const nextSec = sourceStart + instance.getCurrentFrame() / fps;
      if (nextSec === lastReportedSec) return;
      lastReportedSec = nextSec;
      onSourceTimeChange(nextSec);
    };
    sync();
    instance.addEventListener('frameupdate', sync);
    instance.addEventListener('seeked', sync);
    return () => {
      instance.removeEventListener('frameupdate', sync);
      instance.removeEventListener('seeked', sync);
    };
  }, [player, onSourceTimeChange, sourceStart, fps, activeIdx, activeClipIdx,
    activeSong?.has_file, activeSong?.has_normalized, activeSong?.has_audio]);

  useEffect(() => {
    const instance = player.current;
    if (!full || !instance) return;
    let lastFrame = -1;
    const sync = (force = false) => {
      const frame = instance.getCurrentFrame();
      if (!force && frame === lastFrame) return;
      lastFrame = frame;
      positionStore.set(frame);
      const segIdx = resolveSegmentIdx(frame);
      setPlayingSegmentIdx(prev => (prev === segIdx ? prev : segIdx));
      if (instance.isPlaying()) followFrame(frame, segIdx);
    };
    const onFrameUpdate = () => sync(false);
    const onSeeked = () => sync(true);
    const play = () => setPlaying(prev => (prev ? prev : true));
    const pause = () => setPlaying(prev => (prev ? false : prev));
    sync(true);
    instance.addEventListener('frameupdate', onFrameUpdate);
    instance.addEventListener('seeked', onSeeked);
    instance.addEventListener('play', play);
    instance.addEventListener('pause', pause);
    instance.addEventListener('ended', pause);
    return () => {
      instance.removeEventListener('frameupdate', onFrameUpdate);
      instance.removeEventListener('seeked', onSeeked);
      instance.removeEventListener('play', play);
      instance.removeEventListener('pause', pause);
      instance.removeEventListener('ended', pause);
    };
  }, [followFrame, full, player, positionStore, resolveSegmentIdx]);

  useLayoutEffect(() => {
    if (!previewRequest || !player.current) return;
    const frame = Math.min(Math.max(0, frames - 1), previewRequest.frame);
    player.current.pause();
    player.current.seekTo(frame);
    positionStore.set(frame);
    const segIdx = resolveSegmentIdx(frame);
    setPlayingSegmentIdx(prev => (prev === segIdx ? prev : segIdx));
    onPreviewApplied?.();
  }, [frames, onPreviewApplied, player, positionStore, previewRequest, resolveSegmentIdx]);

  const width = playlist.resolution?.width || 1920;
  const height = playlist.resolution?.height || 1080;

  const initialFrame = !full && initialSourceSec !== undefined
    ? Math.max(0, Math.min(Math.max(1, frames) - 1, Math.round((initialSourceSec - sourceStart) * fps)))
    : 0;
  const mixCallback = full ? mixStore.set : onMix;
  const playerInputProps = useMemo(
    () => ({ ...inputProps, onMix: mixCallback }),
    [inputProps, mixCallback],
  );
  const canPreview = full || Boolean(activeClip?.overlays?.length) || (isPublicDemo && (activeSong?.cover_url || activeSong?.cover_path || activeSong?.has_audio)) ||
    activeSong?.has_file || activeSong?.has_normalized || activeSong?.has_audio || activeSong?.has_cover || Boolean(activeSong?.cover_url);
  const preview = canPreview ? (
    <CompactPreviewProvider value={!isFullscreen}>
      <Player
        ref={player}
        key={full ? 'full' : `${activeIdx}-${activeClipIdx}`}
        component={SequenceMix}
        inputProps={playerInputProps}
        durationInFrames={Math.max(1, frames)}
        initialFrame={initialFrame}
        autoPlay={initiallyPlaying}
        compositionWidth={width}
        compositionHeight={height}
        fps={fps}
        // Audio-only/cover stages + TransitionSeries premount + AudioTransitionLayer
        // can briefly mount >5 Html5Audio tags simultaneously across song junctions.
        numberOfSharedAudioTags={16}
        // Sequence seeks pause and resume playback. Keep the Web Audio clock
        // running so the media elements cannot get ahead while it restarts.
        _experimentalKeepAudioContextAlive={full}
        controls={!full && !transportRef}
        clickToPlay={!full && !transportRef}
        spaceKeyToPlayOrPause={!full && !transportRef}
        loop={full ? sequenceLoop : Boolean(transportRef && trimLoopPlaying)}
        style={{ width: full || transportRef ? `min(100%, calc(100cqh * ${width / height}))` : '100%', aspectRatio: width / height }}
      />
    </CompactPreviewProvider>
  ) : <span>添加本地素材后可预览效果。</span>;

  if (!full) return transportRef ? preview : <Bay title="FX Preview">{preview}</Bay>;

  return (
    <div className="deck-body full-edit sequence-review">
      <div className="sequence-monitor">
        <div className="monitor-module-header">
          <h2 className="print-legend">Monitor</h2>
          <div className="monitor-controls">
            {segments.length > 1 && (
              <>
                <TactileButton
                  className="icon-key"
                  data-testid="align-all-junctions-btn"
                  aria-label="全部交接对拍"
                  title="将所有交接点对齐到前后两首歌的强拍（单次可撤销）"
                  disabled={aligningAll}
                  onClick={async () => {
                    if (aligningAll) return;
                    setAligningAll(true);
                    try {
                      await alignAllJunctions();
                    } finally {
                      setAligningAll(false);
                    }
                  }}
                >
                  <Magnet size={16} strokeWidth={2} aria-hidden="true" />
                </TactileButton>
                <span className="monitor-controls-divider" aria-hidden="true" />
              </>
            )}
            <MonitorFullscreenKey target=".sequence-monitor" />
          </div>
        </div>
        <MonitorScreen
          currentTime={<SequenceTimecode positionStore={positionStore} fps={fps} />}
          duration={fmtSec(frames / fps)}
          label={activeView === 'song' && chosen ? `SEQUENCE · Clip ${selectedSegmentIndex + 1}/${segments.length}` : 'SEQUENCE'}
          telemetry={(
            <span className="monitor-telemetry-group">
              <span className="monitor-media-telemetry mono" data-testid="monitor-sequence-telemetry">
                <span>{(playlist.songs || []).length} {(playlist.songs || []).length === 1 ? 'TRACK' : 'TRACKS'}</span>
                <span>· {fps} FPS</span>
                <span data-control-tooltip="预计导出 MP4 大小，实际大小取决于画面内容" data-testid="export-size-estimate">
                  · ≈ {formatEstimatedExportSize(playlist)}
                </span>
              </span>
              {activeView === 'song' ? <MonitorBeatReadout /> : null}
            </span>
          )}
          zoomReset={sequenceZoom ? (
            <button
              type="button"
              className="monitor-zoom-reset mono"
              data-testid="sequence-tape-zoom-reset"
              data-control-tooltip="点击恢复 1× 全览（滚轮缩放，Shift+滚轮平移）"
              onClick={sequenceZoom.reset}
            >
              <span>{sequenceZoom.factor.toFixed(1)}x</span>
              <RotateCcw size={10} strokeWidth={2} aria-hidden="true" />
            </button>
          ) : undefined}
          aspectRatio={width / height}
          meter={<MixMeterStrip mixStore={mixStore} />}
          onTogglePlayback={() => player.current?.toggle()}
        >
          {preview}
        </MonitorScreen>
        <div className="scrubber-box sequence-transport" role="group" aria-label="Sequence playback">
          <SequenceTape
            segments={segments}
            fps={fps}
            frames={frames}
            positionStore={positionStore}
            selectedIndex={activeView === 'song' ? selectedSegmentIndex : -1}
            focusClipRequest={focusClipRequest}
            onSeek={seekSequence}
            onSelectClip={selectClipOnTimeline}
            onAuditionOverlap={auditionOverlap}
            onTrimStart={() => player.current?.pause()}
            onZoomChange={setSequenceZoom}
            transportStart={(
              <div className="transport-btns">
                <IconKey
                  icon={playing ? 'pause' : 'play'}
                  label={playing ? '暂停序列播放' : '播放完整序列'}
                  data-testid="transport-play"
                  onClick={event => player.current?.toggle(event)}
                />
                <IconKey
                  icon="repeat"
                  data-testid="transport-loop"
                  label={sequenceLoop ? '关闭序列循环' : '开启序列循环'}
                  active={sequenceLoop}
                  aria-pressed={sequenceLoop}
                  onClick={() => setSequenceLoop(!sequenceLoop)}
                />
              </div>
            )}
            transportEnd={(
              <div className="transport-btns sequence-clip-transport" role="group" aria-label="Clip navigation">
                <IconKey
                  icon="jump-in"
                  label="跳到上一个片段"
                  disabled={!previousSegment}
                  onClick={seekPrevious}
                />
                <IconKey
                  icon="jump-out"
                  label="跳到下一个片段"
                  disabled={!nextSegment}
                  onClick={seekNext}
                />
                {activeView === 'song' && chosen && (
                  <IconKey
                    icon="zoom-in"
                    label="放大聚焦当前选中片段"
                    onClick={() => setFocusClipRequest(n => n + 1)}
                  />
                )}
              </div>
            )}
          />
        </div>
      </div>

      <div className="full-inspector" data-testid="sequence-review-inspector">
        <ColumnDivider side="sequence" />
        <div className="song-inspector" ref={inspectorRef}>
          {activeView === 'intro' ? (
            <IntroGlobalView embedded onPreview={frame => player.current?.seekTo(frame)} />
          ) : inspectorTab === 'stage' ? (
            <StageFxView
              embedded
              draft={draft}
              onDraftChange={stagePreset?.onDraftChange}
              onSequencePreview={frame => {
                player.current?.pause();
                player.current?.seekTo(frame);
              }}
              fxScope={fxScope}
              onFxScopeChange={onFxScopeChange}
              fxDraft={fxDraft}
              onFxDraftChange={onFxDraftChange}
            />
          ) : inspectorTab === 'cue' ? (
            <CueView
              draft={draft}
              onDraftChange={stagePreset?.onDraftChange}
              onSequencePreview={frame => {
                player.current?.pause();
                player.current?.seekTo(frame);
              }}
            />
          ) : chosen ? (
            <div className="sequence-clip-editor">
              <Bay
                title={<PanelLegend label="当前片段" legend={`Clip ${activeClipIdx + 1} / ${activeClips.length}`} />}
                className="sequence-clip"
                testId="selected-sequence-clip"
                right={activeClips.length > 1 && (
                  <select
                    className="te-select sequence-clip-selector"
                    aria-label="Selected clip"
                    value={activeClipIdx}
                    onChange={event => switchTrimClip(Number(event.target.value))}
                  >
                    {activeClips.map((clip, index) => (
                      <option key={index} value={index}>#{index + 1} · {fmtSec(parseSec(clip.start))}–{fmtSec(parseSec(clip.end))}</option>
                    ))}
                  </select>
                )}
              >
                <strong>{chosen.song.title}</strong>
                <dl className="sequence-clip-times">
                  <div><dt>Sequence</dt><dd>{fmtSec(chosen.start / fps)}–{fmtSec((chosen.start + chosen.durationFrames) / fps)}</dd></div>
                  <div><dt>Source</dt><dd>{chosen.clip.start}–{chosen.clip.end}</dd></div>
                </dl>
              </Bay>
              <ReasonPanel
                bilingual={false}
                getClipTime={() => Math.max(0, (positionStore.getSnapshot() - chosen.start) / fps)}
                onStamp={index => {
                  const current = player.current?.getCurrentFrame() ?? chosen.start;
                  const clipFrame = Math.max(0, Math.min(chosen.durationFrames - 1, current - chosen.start));
                  setClipReasonTiming(index, Math.round(clipFrame / fps * 10) / 10);
                }}
              />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
