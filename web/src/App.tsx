import { createPortal } from 'react-dom';
import { ShortcutProvider, useShortcutActions } from './state/shortcuts';
import { externalAdaptersEnabled } from './api/client';
import { isPublicDemo } from './api/publicDemo';
import { BatchTools } from './components/BatchDrawer';
import { ConsoleDrawer, ConsoleToggle } from './components/ConsoleDrawer';
import { DemoSceneBar } from './components/DemoSceneBar';
import { DirectorTraceDrawer, type DirectorDrawerTab } from './components/DirectorTraceDrawer';
import { WorkbenchProject } from './components/ProjectSelector';
import { WorkbenchBackdrop } from './components/WorkbenchBackdrop';
import { WorkstationResize } from './components/WorkstationResize';
import { WorkstationPrintStrip } from './components/WorkstationPrintStrip';
import type { FxScope } from './components/fx/FxRack';
import type { FxEdit, FxPreset } from './state/fxPreset';
import type { SequenceInspectorTab, VisualModifierId } from './types/studio';
import { EditorSaveContext } from './state/editorSave';
import type { HudDraft, HudScope } from './state/hudPreset';
import { useStagePresetDraft } from './state/useStagePresetDraft';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ColumnDivider } from './components/ColumnDivider';
import { CommandPalette } from './components/CommandPalette';
import { BackdropSettings } from './components/BackdropSettings';
import { ShortcutSettings } from './components/ShortcutSettings';
import { DeckHistoryControls } from './components/DeckEditControls';
import { Topbar } from './components/Topbar';
import { TrackRack } from './components/TrackRack';
import { IconKey } from './components/ui/IconKey';
import { Segmented } from './components/ui/Segmented';
import { Toast } from './components/ui/Toast';
import { ControlTooltip } from './components/ui/ControlTooltip';
import { EdgeCompanionDock } from './components/ui/EdgeCompanionDock';
import { StudioProvider, useHistoryState, useStudioStatus, useStudioStore } from './state/useStudioStore';
import { useUnifiedHistory } from './state/useCompanionHistory';
import { formatSongDuration } from './utils/time';
import { formatTrackIndex, resolveDisplayIndex } from '../../remotion/src/utils/indexOrder';
import { EmptyStateView } from './views/EmptyStateView';
import { IntroGlobalView } from './views/IntroGlobalView';
import { MonitorTrimView } from './views/MonitorTrimView';

function WorkstationChunkFailure({ onFailure }: { onFailure: () => void }) {
  useEffect(onFailure, [onFailure]);
  return <></>;
}

const WorkstationViewport = lazy(() => import('./components/workstation3d/WorkstationViewport')
  .catch(() => ({ default: WorkstationChunkFailure })));
const desktopViewport = '(min-width: 1100px) and (min-height: 700px) and (pointer: fine)';

const TrackCompositionPreview = lazy(() => import('./components/TrackCompositionPreview'));
const HudCompanion = lazy(() => import('./components/HudCompanion').then((m) => ({ default: m.HudCompanion })));
const FxCompanion = lazy(() => import('./components/FxCompanion').then((m) => ({ default: m.FxCompanion })));
const NeteaseImportModal = lazy(() => import('./components/modals/NeteaseImportModal').then((m) => ({ default: m.NeteaseImportModal })));
const BiliAuthModal = lazy(() => import('./components/modals/BiliAuthModal').then((m) => ({ default: m.BiliAuthModal })));
const AgentConfigModal = lazy(() => import('./components/modals/AgentConfigModal').then((m) => ({ default: m.AgentConfigModal })));

const COMPANION_PIN_KEY = 'mrv_fx_companion_pinned';
const HUD_PIN_KEY = 'mrv_hud_companion_pinned';

function readCompanionPinned() {
  try {
    return localStorage.getItem(COMPANION_PIN_KEY) === 'true';
  } catch {
    return false;
  }
}

function readHudPinned() {
  try {
    return localStorage.getItem(HUD_PIN_KEY) === 'true';
  } catch {
    return false;
  }
}

function StudioShell({ shellRef, projected, view, desktop, viewError, onToggleView, onReset3d, companionPinned, hudPinned, onCloseCompanion, onCloseHud, onToggleCompanion, onToggleHud, paletteOpen, onOpenPalette, onClosePalette, focusModifier }: {
  shellRef: RefObject<HTMLDivElement | null>;
  projected: boolean;
  view: 'flat' | 'loading' | 'projected';
  desktop: boolean;
  viewError: boolean;
  onToggleView: () => void;
  onReset3d: () => void;
  companionPinned: boolean;
  hudPinned: boolean;
  onCloseCompanion: () => void;
  onCloseHud: () => void;
  onToggleCompanion: () => void;
  onToggleHud: () => void;
  paletteOpen: boolean;
  onOpenPalette: () => void;
  onClosePalette: () => void;
  focusModifier?: { id: VisualModifierId; nonce: number } | null;
}) {
  const [sequencePreview, setSequencePreview] = useState<{ frame: number }>();
  const previewSequence = (frame: number) => {
    setSequencePreview({ frame });
    setFullEdit(true);
  };
  const [fxDrafts, setFxDrafts] = useState(() => new Map<symbol, FxEdit>());
  const [fxScopeOverride, setFxScopeOverride] = useState<{ key: string; value: FxScope } | null>(null);
  const [hudScope, setHudScopeState] = useState<HudScope>(() => {
    try {
      return window.localStorage.getItem('mrv_hud_scope') === 'song' ? 'song' : 'global';
    } catch {
      return 'global';
    }
  });
  const setHudScope = useCallback((next: HudScope) => {
    setHudScopeState(next);
    try {
      window.localStorage.setItem('mrv_hud_scope', next);
    } catch {
      // ignore storage failures
    }
  }, []);
  const [hudDrafts, setHudDrafts] = useState(() => new Map<symbol | null, HudDraft>());
  const {
    hydrated,
    playlist,
    activeView,
    activeIdx,
    fullEdit,
    setFullEdit,
    activeTab,
    setActiveTab,
    sequenceInspectorTab,
    setSequenceInspectorTab,
    activeSong,
    activeSongToken,
    activeClip,
    activeClipIdx,
    activeClips,
    fxSelection,
    commitEditorDrafts,
    toast,
    dismissToast,
    retrySave,
    savePlaylist,
    undo: playlistUndo,
    redo: playlistRedo,
    beginHistoryTransaction,
    commitHistoryTransaction,

    stepTrack,
    showTools,
    setShowTools,
    showLogs,
    setShowLogs,
    showNeteaseModal,
    showBiliModal,
    showAgentModal,
  } = useStudioStore();
  const [showDirectorDrawer, setShowDirectorDrawer] = useState(false);
  const [directorWorkflow, setDirectorWorkflow] = useState<DirectorDrawerTab>('playlist_director');

  const historyState = useHistoryState();
  const fxDraftsRef = useRef(fxDrafts);
  fxDraftsRef.current = fxDrafts;
  const hudDraftsRef = useRef(hudDrafts);
  hudDraftsRef.current = hudDrafts;

  const {
    canUndo,
    canRedo,
    undo,
    redo,
    recordDraftChange,
    pruneDraftHistory,
    beginDraftTransaction,
    commitDraftTransaction,
  } = useUnifiedHistory({
    historyState,
    playlistUndo,
    playlistRedo,
    fxDrafts,
    hudDrafts,
    setFxDrafts,
    setHudDrafts,
  });

  // Group continuous pointer drags on sliders/knobs into a single undo transaction (press -> release).
  useEffect(() => {
    let activeDrag = false;
    const endDrag = () => {
      if (!activeDrag) return;
      activeDrag = false;
      commitDraftTransaction();
      commitHistoryTransaction();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || activeDrag) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('[role="slider"], input[type="range"]')) return;
      activeDrag = true;
      beginDraftTransaction();
      beginHistoryTransaction();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', endDrag, true);
    window.addEventListener('pointercancel', endDrag, true);
    return () => {
      endDrag();
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', endDrag, true);
      window.removeEventListener('pointercancel', endDrag, true);
    };
  }, [beginDraftTransaction, beginHistoryTransaction, commitDraftTransaction, commitHistoryTransaction]);

  const songs = playlist.songs || [];
  const sequenceEdit = fullEdit && songs.length > 0;
  const stagePreset = useStagePresetDraft(fxSelection);
  const editingTrack = activeView === 'song' && activeSong;
  const multiClip = activeClips.length > 1;
  const clipHasAnyOverride = Boolean(
    multiClip && activeClip && (
      activeClip.visual_effect != null ||
      activeClip.visual_modifiers != null ||
      activeClip.visual_params != null
    ),
  );
  const fxScopeKey = `${activeSong?.song_id ?? activeIdx}:${activeClipIdx}:${multiClip ? 'multi' : 'single'}`;
  const defaultFxScope: FxScope = multiClip && clipHasAnyOverride ? 'clip' : 'track';
  const fxScope: FxScope = multiClip
    ? (fxScopeOverride?.key === fxScopeKey ? fxScopeOverride.value : defaultFxScope)
    : 'track';
  const setFxScope = useCallback((next: FxScope) => {
    setFxScopeOverride({ key: fxScopeKey, value: next });
  }, [fxScopeKey]);
  const effectiveFxSelection = useMemo(
    () => (fxSelection
      ? { song: fxSelection.song, clip: fxScope === 'clip' ? fxSelection.clip : null }
      : null),
    [fxSelection, fxScope],
  );
  const fxTarget = effectiveFxSelection?.clip ?? effectiveFxSelection?.song;
  const fxDraft = fxTarget ? fxDrafts.get(fxTarget)?.preset ?? null : null;
  const songFxDraft = fxSelection?.song ? fxDrafts.get(fxSelection.song)?.preset ?? null : null;
  const clipFxDraft = fxSelection?.clip ? fxDrafts.get(fxSelection.clip)?.preset ?? null : null;
  const setFxDraft = useCallback((
    preset: FxPreset | null,
    target = fxTarget,
    options?: { applied?: boolean; coalesceKey?: string },
  ) => {
    if (!target) return;
    const current = fxDraftsRef.current;
    const selection = current.get(target)?.selection ?? (
      target === fxTarget
        ? effectiveFxSelection
        : fxSelection && target === fxSelection.clip
          ? fxSelection
          : fxSelection && target === fxSelection.song
            ? { song: fxSelection.song, clip: null }
            : null
    );
    if ((!preset && !current.has(target)) || (preset && !selection)) {
      if (options?.applied) pruneDraftHistory('fx:');
      return;
    }
    const next = new Map(current);
    if (preset && selection) next.set(target, { selection, preset });
    else next.delete(target);
    fxDraftsRef.current = next;
    setFxDrafts(next);
    if (options?.applied) {
      pruneDraftHistory('fx:');
    } else {
      const key = options?.coalesceKey ? `fx:${String(target)}:${options.coalesceKey}` : undefined;
      recordDraftChange(current, hudDraftsRef.current, next, hudDraftsRef.current, key);
    }
  }, [effectiveFxSelection, fxSelection, fxTarget, pruneDraftHistory, recordDraftChange]);
  const globalHudDraft = hudDrafts.get(null) ?? null;
  const songHudDraft = activeSongToken ? hudDrafts.get(activeSongToken) ?? null : null;
  const hudDraftKey = hudScope === 'song' && activeSongToken ? activeSongToken : null;
  const hudDraft = hudDrafts.get(hudDraftKey) ?? null;
  const setHudDraft = useCallback((
    draft: HudDraft | null,
    options?: { applied?: boolean; coalesceKey?: string; targetScope?: HudScope; targetSongToken?: symbol | null },
  ) => {
    const current = hudDraftsRef.current;
    const next = new Map(current);
    let changed = false;
    if (draft) {
      next.set(draft.songToken, draft);
      changed = true;
    } else {
      if (current.has(hudDraftKey)) {
        next.delete(hudDraftKey);
        changed = true;
      }
      if (options?.targetScope !== undefined) {
        const targetKey = options.targetScope === 'song' && options.targetSongToken ? options.targetSongToken : null;
        if (next.has(targetKey)) {
          next.delete(targetKey);
          changed = true;
        }
      }
    }
    if (!changed) {
      if (options?.applied) pruneDraftHistory('hud:');
      return;
    }
    hudDraftsRef.current = next;
    setHudDrafts(next);
    if (options?.applied) {
      pruneDraftHistory('hud:');
    } else {
      const key = options?.coalesceKey ? `hud:${hudDraftKey ? 'song' : 'global'}:${options.coalesceKey}` : undefined;
      recordDraftChange(fxDraftsRef.current, current, fxDraftsRef.current, next, key);
    }
  }, [hudDraftKey, pruneDraftHistory, recordDraftChange]);
  const flushEditorDrafts = useCallback(() => {
    if (!fxDrafts.size && !hudDrafts.size && !stagePreset.edits.length) return;
    commitEditorDrafts({ fx: [...fxDrafts.values()], hud: [...hudDrafts.values()], stage: stagePreset.edits });
    setFxDrafts(current => {
      const next = new Map([...current].filter(([key, value]) => fxDrafts.get(key) !== value));
      fxDraftsRef.current = next;
      return next;
    });
    setHudDrafts(current => {
      const next = new Map([...current].filter(([key, value]) => hudDrafts.get(key) !== value));
      hudDraftsRef.current = next;
      return next;
    });
    pruneDraftHistory();
    stagePreset.clearSaved(stagePreset.edits);
  }, [commitEditorDrafts, fxDrafts, hudDrafts, pruneDraftHistory, stagePreset.clearSaved, stagePreset.edits]);
  const saveEditor = useCallback((options?: { silent?: boolean; successMessage?: string }) => {
    flushEditorDrafts();
    return savePlaylist(options);
  }, [flushEditorDrafts, savePlaylist]);

  useShortcutActions(!hydrated ? {} : {
    palette: () => onOpenPalette(),
    save: () => void saveEditor(editingTrack && activeTab === 'trim'
      ? { successMessage: '定剪分段、文案与歌词偏移已保存' } : undefined),
    undo: canUndo ? undo : undefined,
    redo: canRedo ? redo : undefined,
    mode: songs.length ? () => setFullEdit(next => !next) : undefined,
    trackBack: () => stepTrack(-1),
    trackNext: () => stepTrack(1),
    sourceTab: sequenceEdit
      ? (activeView !== 'intro' ? () => setSequenceInspectorTab('clip') : undefined)
      : (editingTrack ? () => setActiveTab('source') : undefined),
    lyricsTab: sequenceEdit
      ? (activeView !== 'intro' ? () => setSequenceInspectorTab('stage') : undefined)
      : (editingTrack ? () => setActiveTab('trim') : undefined),
    fxTab: sequenceEdit
      ? (activeView !== 'intro' ? () => setSequenceInspectorTab('cue') : undefined)
      : (editingTrack ? () => setActiveTab('stage') : undefined),
    cueTab: editingTrack && !sequenceEdit ? () => setActiveTab('cue') : undefined,
    overlaysTab: editingTrack && !sequenceEdit ? () => setActiveTab('overlays') : undefined,
  });

  const modalOpen = showNeteaseModal || (externalAdaptersEnabled && showBiliModal) || showAgentModal;
  const modals = modalOpen ? (
    <Suspense fallback={null}>
      {showNeteaseModal && <NeteaseImportModal />}
      {externalAdaptersEnabled && showBiliModal && <BiliAuthModal />}
      {showAgentModal && <AgentConfigModal />}
    </Suspense>
  ) : null;

  const hasDrafts = Boolean(fxDrafts.size || hudDrafts.size || stagePreset.edits.length);
  const editorSaveValue = useMemo(() => ({
    hasDrafts,
    flush: flushEditorDrafts,
    save: saveEditor,
    canUndo,
    canRedo,
    undo,
    redo,
  }), [hasDrafts, flushEditorDrafts, saveEditor, canUndo, canRedo, undo, redo]);

  const [hudCollapseNonce, setHudCollapseNonce] = useState(0);
  const [fxCollapseNonce, setFxCollapseNonce] = useState(0);
  const handleCloseHud = useCallback(() => {
    onCloseHud();
    setHudCollapseNonce(n => n + 1);
  }, [onCloseHud]);
  const handleCloseCompanion = useCallback(() => {
    onCloseCompanion();
    setFxCollapseNonce(n => n + 1);
  }, [onCloseCompanion]);

  const controlsLayerRef = useRef<HTMLDivElement>(null);
  const toastLayerRef = useRef<HTMLDivElement>(null);
  const drawerSlotRef = useRef<HTMLDivElement>(null);
  const [renderedToast, setRenderedToast] = useState(toast);
  const [islandWidth, setIslandWidth] = useState<number | null>(null);
  const [islandHeight, setIslandHeight] = useState<number>(36);
  const [islandReady, setIslandReady] = useState(false);
  const drawerOpen = showTools || showLogs || showDirectorDrawer;

  useEffect(() => {
    if (!showDirectorDrawer) return;
    const onKeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowDirectorDrawer(false);
    };
    window.addEventListener('keydown', onKeydown);
    return () => window.removeEventListener('keydown', onKeydown);
  }, [showDirectorDrawer]);

  useEffect(() => {
    if (showTools || showLogs) setShowDirectorDrawer(false);
  }, [showTools, showLogs]);

  // Retain toast content briefly during exit so it blurs & scales out smoothly as the island morphs back.
  useEffect(() => {
    if (toast) {
      setRenderedToast(toast);
      return;
    }
    const timer = window.setTimeout(() => setRenderedToast(null), 240);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Measure active layer width & expanded drawer height (ResizeObserver + useLayoutEffect)
  // for Apple-style Dynamic Island width + height spring morphing.
  useLayoutEffect(() => {
    const controlsEl = controlsLayerRef.current;
    const toastEl = toastLayerRef.current;
    const drawerEl = drawerSlotRef.current;
    const activeBarEl = toast && !drawerOpen ? toastEl : controlsEl;
    if (!activeBarEl) return;

    const measure = () => {
      const maxW = Math.max(200, window.innerWidth - 20);
      const controlsW = controlsEl ? Math.ceil(controlsEl.scrollWidth + 16) : 0;
      const barW = toast && !drawerOpen && toastEl
        ? Math.ceil(toastEl.scrollWidth + 24)
        : controlsW;
      const drawerMinW = showDirectorDrawer ? 560 : showLogs ? 500 : showTools ? 480 : 0;
      const nextW = Math.min(maxW, Math.max(barW, drawerOpen ? drawerMinW : 0));
      setIslandWidth(prev => (prev === nextW ? prev : nextW));

      if (!drawerOpen || !drawerEl) {
        setIslandHeight(prev => (prev === 36 ? prev : 36));
      } else {
        const maxH = Math.max(200, window.innerHeight - 28);
        const contentH = drawerEl.scrollHeight;
        const nextH = contentH > 0 ? Math.min(maxH, Math.ceil(36 + contentH)) : 36;
        setIslandHeight(prev => (prev === nextH ? prev : nextH));
      }
    };

    measure();
    const ro = new ResizeObserver(measure);
    if (controlsEl) ro.observe(controlsEl);
    if (toastEl) ro.observe(toastEl);
    if (drawerEl) ro.observe(drawerEl);
    const mo = drawerEl ? new MutationObserver(measure) : null;
    if (mo && drawerEl) {
      mo.observe(drawerEl, { childList: true, subtree: true });
    }
    window.addEventListener('resize', measure);
    if (!islandReady) {
      const raf = requestAnimationFrame(() => setIslandReady(true));
      return () => {
        cancelAnimationFrame(raf);
        ro.disconnect();
        mo?.disconnect();
        window.removeEventListener('resize', measure);
      };
    }
    return () => {
      ro.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [toast, renderedToast, drawerOpen, showTools, showLogs, showDirectorDrawer, view, desktop, viewError, hudPinned, companionPinned, islandReady]);

  const activeToast = toast ?? renderedToast;

  const topDynamicIsland = (
    <div className="workbench-island-stage">
      <section
        className="workbench-top-controls"
        data-testid="workbench-top-controls"
        data-view-mode={view === 'flat' ? '2d' : '3d'}
        data-toast-active={toast ? 'true' : 'false'}
        data-toast-tone={activeToast ? (activeToast.kind === 'error' ? 'error' : 'info') : undefined}
        data-drawer-open={drawerOpen ? 'true' : 'false'}
        data-morph-ready={islandReady ? 'true' : undefined}
        style={{
          ...(islandWidth ? { width: `${islandWidth}px` } : undefined),
          height: `${islandHeight}px`,
        }}
        aria-label="Workbench controls"
      >
        <div className="island-bar-row">
          <div
            ref={controlsLayerRef}
            className="island-controls-layer"
            data-active={toast ? 'false' : 'true'}
            aria-hidden={Boolean(toast) || undefined}
          >
          <WorkbenchProject />
          <div className="workbench-actions">
            <DemoSceneBar
              traceOpen={showDirectorDrawer}
              fullEdit={fullEdit}
              view={view}
              desktop={desktop}
              onOpenDirector={() => {
                setShowTools(false);
                setShowLogs(false);
                setDirectorWorkflow('playlist_director');
                setShowDirectorDrawer(prev => !prev);
              }}
              onOpenBeatSync={() => {
                setShowDirectorDrawer(false);
                setShowTools(false);
                setShowLogs(false);
                if (view !== 'flat') onToggleView();
                setFullEdit(true);
              }}
              onToggle3dOrFx={() => {
                setShowDirectorDrawer(false);
                if (desktop) {
                  onToggleView();
                } else {
                  onToggleCompanion();
                }
              }}
            />
            <WorkbenchTasks
              directorOpen={showDirectorDrawer}
              onToggleDirector={() => {
                setShowTools(false);
                setShowLogs(false);
                setDirectorWorkflow('playlist_director');
                setShowDirectorDrawer(prev => !prev);
              }}
            />
            {viewError && <span className="workstation-view-status" role="status">3D 暂不可用，已返回二维。</span>}
            <div className="workbench-control-group workbench-island" role="group" aria-label="View">
              {view === 'flat' && (
                <>
                  <button
                    type="button"
                    className="workbench-top-btn"
                    data-testid="hud-companion-toggle"
                    aria-label={hudPinned ? '取消固定 HUD 样式副机' : '固定展开 HUD 样式副机'}
                    data-control-tooltip={hudPinned ? '取消固定 HUD 副机（改为靠左自动弹出）' : '固定展开左侧 HUD 样式副机'}
                    aria-pressed={hudPinned}
                    onClick={onToggleHud}
                  >
                    <span className="workbench-btn-led" aria-hidden="true" />
                    HUD
                  </button>
                  <button
                    type="button"
                    className="workbench-top-btn"
                    data-testid="fx-companion-toggle"
                    aria-label={companionPinned ? '取消固定 FX 特效副机' : '固定展开 FX 特效副机'}
                    data-control-tooltip={companionPinned ? '取消固定 FX 副机（改为靠右自动弹出）' : '固定展开右侧 FX 特效副机'}
                    aria-pressed={companionPinned}
                    onClick={onToggleCompanion}
                  >
                    <span className="workbench-btn-led" aria-hidden="true" />
                    FX
                  </button>
                </>
              )}
              {desktop && (
                <button
                  type="button"
                  className="workstation-view-switch"
                  data-testid="workstation-view-switch"
                  aria-label={view === 'flat' ? '进入 3D 工作台' : '返回 2D 工作台'}
                  data-control-tooltip={view === 'flat' ? '切换到 3D 工作台视角' : '返回 2D 平面视角'}
                  aria-pressed={view === 'projected'}
                  onClick={onToggleView}
                >
                  <span className="workbench-btn-led" aria-hidden="true" />
                  {view === 'flat' ? '3D' : '2D'}
                </button>
              )}
              {view !== 'flat' && (
                <button
                  className="workstation-front"
                  type="button"
                  data-testid="workstation-front"
                  aria-label="重置到正面视角"
                  data-control-tooltip="重置 3D 视角到正面"
                  onClick={onReset3d}
                >
                  FRONT
                </button>
              )}
            </div>
            <WorkbenchPreferences onOpenPalette={onOpenPalette} />
          </div>
        </div>
        {activeToast && (
          <div
            ref={toastLayerRef}
            className="island-toast-layer"
            data-active={toast ? 'true' : 'false'}
          >
            <Toast
              message={activeToast.message}
              tone={activeToast.kind === 'error' ? 'error' : 'info'}
              actionLabel={activeToast.showRetry ? '重试保存' : activeToast.showUndo && canUndo ? '撤销' : undefined}
              actionTestId={activeToast.showRetry ? 'save-retry-btn' : activeToast.showUndo ? 'toast-undo-btn' : undefined}
              onAction={activeToast.showRetry
                ? () => { flushEditorDrafts(); void retrySave(); }
                : activeToast.showUndo && canUndo
                  ? () => { undo(); dismissToast(); void saveEditor({ silent: true }); }
                  : undefined}
              onDismiss={dismissToast}
            />
          </div>
        )}
        </div>
        <div id="workbench-island-drawer-slot" ref={drawerSlotRef} className="island-drawer-slot" />
        <DirectorTraceDrawer
          open={showDirectorDrawer}
          workflow={directorWorkflow}
          onWorkflowChange={setDirectorWorkflow}
          onClose={() => setShowDirectorDrawer(false)}
        />
      </section>
    </div>
  );

  if (!hydrated) {
    return (
      <EditorSaveContext.Provider value={editorSaveValue}>
        {topDynamicIsland}
        <div className="fx-workbench" data-hud-visible="false" data-companion-visible="false">
          <div key="workstation-shell" ref={shellRef} className="shell" />
        </div>
      </EditorSaveContext.Provider>
    );
  }

  const workstation = (
    <div key="workstation-shell" ref={shellRef} className="shell">
      <Topbar fullEdit={fullEdit} onFullEditChange={setFullEdit} />

      <div className="workspace">
        <TrackRack followSelection={sequenceEdit} />
        <ColumnDivider side="rack" />

        <main className="deck">
          <div className="deck-bar deck-command-bar">
            {(sequenceEdit || editingTrack) && (
              <div className="deck-bar-left">
                <div className="deck-id">
                  <span className="deck-index">
                    {editingTrack
                      ? formatTrackIndex(resolveDisplayIndex(activeIdx, playlist.songs.length, playlist.index_order, activeSong.display_index))
                      : '00'}
                  </span>
                  <div className="deck-title-wrap">
                    <div className="deck-title" data-testid="deck-title" title={editingTrack ? activeSong.title : undefined}>
                      {editingTrack ? activeSong.title || '未命名曲目' : '开场与全局'}
                    </div>
                    {editingTrack && (
                      <div className="deck-sub" title={activeSong.artist || undefined}>
                        {activeSong.artist || '未知歌手'} · {formatSongDuration(activeSong)}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div className="deck-edit-controls" role="group" aria-label="Edit controls">
              {sequenceEdit ? (
                activeView !== 'intro' && (
                  <Segmented<SequenceInspectorTab>
                    className="sequence-inspector-tabs deck-panel-tabs"
                    value={sequenceInspectorTab}
                    onChange={setSequenceInspectorTab}
                    options={[
                      { value: 'clip', label: 'Clip & Copy', icon: 'file-text', testId: 'sequence-tab-clip', tooltip: '片段与推荐文案' },
                      { value: 'stage', label: 'Stage & FX', icon: 'sparkles', testId: 'sequence-tab-stage', tooltip: '舞台与特效' },
                      { value: 'cue', label: 'Entry & Cue', icon: 'arrow-left-right', testId: 'sequence-tab-cue', tooltip: '入场转场与衔接' },
                    ]}
                  />
                )
              ) : editingTrack ? (
                <Segmented
                  className="track-panel-tabs deck-panel-tabs"
                  value={activeTab}
                  onChange={setActiveTab}
                  options={[
                    { value: 'source', label: 'Source', icon: 'folder', tooltip: '素材与曲目来源', testId: 'tab-source' },
                    { value: 'trim', label: 'Lyrics & Copy', icon: 'file-text', tooltip: '歌词与推荐文案', testId: 'tab-trim' },
                    { value: 'stage', label: 'Stage & FX', icon: 'sparkles', tooltip: '画面舞台与 FX 特效', testId: 'tab-stage' },
                    { value: 'cue', label: 'Entry & Cue', icon: 'arrow-left-right', tooltip: '入场转场与衔接', testId: 'tab-cue' },
                    { value: 'overlays', label: 'Overlays', icon: 'layers', tooltip: '叠加素材与背景模糊', testId: 'tab-overlays' },
                  ]}
                />
              ) : null}
              <DeckHistoryControls />
            </div>
          </div>
          {sequenceEdit ? (
            <Suspense fallback={<p>Loading sequence preview…</p>}><TrackCompositionPreview full inspectorTab={sequenceInspectorTab} stagePreset={stagePreset} previewRequest={sequencePreview} onPreviewApplied={() => setSequencePreview(undefined)} fxScope={fxScope} onFxScopeChange={setFxScope} fxDraft={fxDraft} songFxDraft={songFxDraft} clipFxDraft={clipFxDraft} hudDraft={globalHudDraft} songHudDraft={songHudDraft} onFxDraftChange={setFxDraft} /></Suspense>
          ) : songs.length === 0 && activeView !== 'intro' ? (
            <EmptyStateView />
          ) : activeView === 'intro' ? (
            <IntroGlobalView onPreview={previewSequence} />
          ) : activeSong ? <MonitorTrimView stagePreset={stagePreset} onSequencePreview={previewSequence} fxScope={fxScope} onFxScopeChange={setFxScope} fxDraft={fxDraft} songFxDraft={songFxDraft} clipFxDraft={clipFxDraft} hudDraft={globalHudDraft} songHudDraft={songHudDraft} onFxDraftChange={setFxDraft} /> : null}
        </main>
      </div>

      <WorkstationPrintStrip />
      <WorkstationResize />
      {projected
        ? modalOpen && createPortal(<div className="shell workstation-modal-host">{modals}</div>, document.getElementById('root')!)
        : modals}
    </div>
  );

  return (
    <EditorSaveContext.Provider value={editorSaveValue}>
    {topDynamicIsland}
    <div className="fx-workbench" data-hud-visible={hudPinned && !projected} data-companion-visible={companionPinned && !projected}>
      {workstation}
      <EdgeCompanionDock
        side="left"
        label="HUD"
        tooltip={hudPinned ? '取消固定 HUD 样式副机' : '靠边弹出 / 点击固定 HUD 样式副机'}
        pinned={hudPinned}
        hidden={projected}
        collapseNonce={hudCollapseNonce}
        hasActiveSignal={Boolean(hudDraft)}
        testId="hud-edge-dock"
        onPinToggle={onToggleHud}
      >
        <Suspense fallback={null}>
          <HudCompanion
            hidden={projected}
            scope={hudScope}
            onScopeChange={setHudScope}
            draft={hudDraft}
            onDraft={setHudDraft}
            pinned={hudPinned}
            onTogglePin={onToggleHud}
            onClose={handleCloseHud}
          />
        </Suspense>
      </EdgeCompanionDock>
      <EdgeCompanionDock
        side="right"
        label="FX"
        tooltip={companionPinned ? '取消固定 FX 特效副机' : '靠边弹出 / 点击固定 FX 特效副机'}
        pinned={companionPinned}
        hidden={projected}
        collapseNonce={fxCollapseNonce}
        hasActiveSignal={Boolean(fxDraft)}
        testId="fx-edge-dock"
        onPinToggle={onToggleCompanion}
      >
        <Suspense fallback={null}>
          <FxCompanion
            onSequencePreview={previewSequence}
            hidden={projected}
            scope={fxScope}
            onScopeChange={setFxScope}
            draft={fxDraft}
            onDraft={setFxDraft}
            pinned={companionPinned}
            onTogglePin={onToggleCompanion}
            onClose={handleCloseCompanion}
            focusModifier={focusModifier}
          />
        </Suspense>
      </EdgeCompanionDock>
    </div>
    <CommandPalette
      open={paletteOpen}
      onClose={onClosePalette}
      canUndo={canUndo}
      canRedo={canRedo}
      onUndo={undo}
      onRedo={redo}
      hudOpen={hudPinned && !projected}
      fxOpen={companionPinned && !projected}
      onToggleHud={onToggleHud}
      onToggleFx={onToggleCompanion}
      onOpenDirector={() => {
        setShowTools(false);
        setShowLogs(false);
        setDirectorWorkflow('playlist_director');
        setShowDirectorDrawer(true);
      }}
    />
    </EditorSaveContext.Provider>
  );
}

function WorkbenchTasks({
  directorOpen,
  onToggleDirector,
}: {
  directorOpen: boolean;
  onToggleDirector: () => void;
}) {
  const status = useStudioStatus();
  const { setShowLogs, setShowTools } = useStudioStore();
  const active = status.is_rendering || status.is_downloading;
  const progress = Math.max(0, Math.min(100, Math.round(status.progress_percent || 0)));

  return (
    <div className="workbench-control-group workbench-island" role="group" aria-label="Tasks">
      {!isPublicDemo && (
        <>
          <button
            type="button"
            className="workbench-top-btn"
            data-testid="director-drawer-toggle"
            aria-pressed={directorOpen}
            aria-label="打开 AI Director 智能编排与审批抽屉"
            data-control-tooltip="打开 AI Director 智能编排、QA 核验与 HITL 审批抽屉"
            onClick={onToggleDirector}
          >
            <span className="workbench-btn-led" aria-hidden="true" />
            DIRECTOR
          </button>
          <BatchTools onOpenDirector={onToggleDirector} />
        </>
      )}
      <ConsoleToggle />
      <ConsoleDrawer />
      {active && (
        <button
          type="button"
          className="workbench-task-progress"
          role="progressbar"
          aria-label={status.is_rendering ? 'Export progress' : 'Download progress'}
          aria-valuenow={progress}
          data-control-tooltip="查看实时任务日志与进度"
          onClick={() => {
            setShowTools(false);
            setShowLogs(true);
          }}
        >
          <span className={status.is_rendering ? 'te-led accent pulse' : 'te-led amber pulse'} aria-hidden="true" />
          <span>{progress}%</span>
        </button>
      )}
    </div>
  );
}

function WorkbenchPreferences({ onOpenPalette }: { onOpenPalette: () => void }) {
  const { theme, toggleTheme } = useStudioStore();

  return (
    <div className="workbench-control-group workbench-island" role="group" aria-label="Preferences">
      <button
        type="button"
        className="workbench-cmd-trigger"
        aria-label="打开指令面板"
        data-control-tooltip="打开指令面板 (⌘ / Ctrl + K)"
        data-testid="command-palette-trigger"
        onClick={onOpenPalette}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <kbd className="workbench-kbd">⌘K</kbd>
      </button>
      <IconKey
        size="xs"
        icon={theme === 'light' ? 'moon' : 'sun'}
        label={theme === 'light' ? '切换到深色主题' : '切换到浅色主题'}
        data-testid="theme-toggle"
        onClick={toggleTheme}
      />
      <BackdropSettings />
      <ShortcutSettings />
    </div>
  );
}

export function App() {
  const shellRef = useRef<HTMLDivElement>(null);
  const reset3dRef = useRef<() => void>(() => {});
  const [desktop, setDesktop] = useState(() => window.matchMedia(desktopViewport).matches);
  const [view, setView] = useState<'flat' | 'loading' | 'projected'>('flat');
  const [companionPinned, setCompanionPinned] = useState(readCompanionPinned);
  const [hudPinned, setHudPinned] = useState(readHudPinned);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [error, setError] = useState(false);
  const onReady = useCallback(() => setView('projected'), []);
  const onFailure = useCallback(() => {
    setError(true);
    setView('flat');
  }, []);
  const setCompanionVisible = useCallback((next: boolean) => {
    setCompanionPinned(next);
    try {
      localStorage.setItem(COMPANION_PIN_KEY, String(next));
    } catch {
      return;
    }
  }, []);
  const setHudVisible = useCallback((next: boolean) => {
    setHudPinned(next);
    try {
      localStorage.setItem(HUD_PIN_KEY, String(next));
    } catch {
      return;
    }
  }, []);
  const [focusModifier, setFocusModifier] = useState<{ id: VisualModifierId; nonce: number } | null>(null);
  useEffect(() => {
    const query = window.matchMedia(desktopViewport);
    const onResize = () => {
      setDesktop(query.matches);
      if (!query.matches) setView('flat');
    };
    const onFullscreen = () => {
      if (document.fullscreenElement) setView('flat');
    };
    const onOpenFxCompanion = (event: Event) => {
      setCompanionVisible(true);
      const modifierId = (event as CustomEvent<{ modifierId?: VisualModifierId }>).detail?.modifierId;
      if (modifierId) setFocusModifier({ id: modifierId, nonce: Date.now() });
    };
    window.addEventListener('mrv:open-fx-companion', onOpenFxCompanion);
    query.addEventListener('change', onResize);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      window.removeEventListener('mrv:open-fx-companion', onOpenFxCompanion);
      query.removeEventListener('change', onResize);
      document.removeEventListener('fullscreenchange', onFullscreen);
    };
  }, [setCompanionVisible]);

  return (
    <StudioProvider>
      <ShortcutProvider>
        <WorkbenchBackdrop shellRef={shellRef} viewMode={view} />
        <StudioShell
          shellRef={shellRef}
          projected={view === 'projected'}
          view={view}
          desktop={desktop}
          viewError={error}
          onToggleView={() => {
            setError(false);
            setView(view === 'flat' ? 'loading' : 'flat');
          }}
          onReset3d={() => reset3dRef.current()}
          companionPinned={view === 'flat' && companionPinned}
          hudPinned={view === 'flat' && hudPinned}
          onCloseCompanion={() => setCompanionVisible(false)}
          onCloseHud={() => setHudVisible(false)}
          onToggleCompanion={() => setCompanionVisible(!companionPinned)}
          onToggleHud={() => setHudVisible(!hudPinned)}
          paletteOpen={paletteOpen}
          onOpenPalette={() => setPaletteOpen(true)}
          onClosePalette={() => setPaletteOpen(false)}
          focusModifier={focusModifier}
        />
        <ControlTooltip />
        {view !== 'flat' && (
          <Suspense fallback={<span className="workstation-view-status" role="status">正在载入 3D…</span>}>
            <WorkstationViewport shellRef={shellRef} onReady={onReady} onFailure={onFailure} resetRef={reset3dRef} />
          </Suspense>
        )}
      </ShortcutProvider>
    </StudioProvider>
  );
}

export default App;
