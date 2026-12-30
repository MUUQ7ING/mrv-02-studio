import { diffPlaylist, equalPlaylistValue, rebasePlaylist, type PlaylistChanges } from './playlistChanges';
import { createCandidateStore } from './candidateStore';
import { createExternalStore } from './externalStore';
import { createHistoryStore, type HistoryState, type HistoryStore } from './historyStore';
import { demoAssetUrl, isPublicDemo } from '../api/publicDemo';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  type RefObject,
} from 'react';
import {
  aiPrepareAllApi,
  aiPrepareSingleApi,
  analyzeBeats,
  analyzeVisualsApi,
  cancelRemotionApi,
  clearLogsApi,
  downloadAllApi,
  downloadSingleApi,
  externalAdaptersEnabled,
  fetchAgentConfigApi,
  fetchBiliStatusApi,
  fetchCoverVideoStatusApi,
  fetchLyricsApi,
  fetchPlaylistApi,
  generateBiliQrApi,
  getBeats,
  importLocalLyricsApi,
  importNeteaseApi,
  logoutBiliApi,
  openRemotionStudioApi,
  pollBiliQrApi,
  refetchLyricsApi,
  renderCoverVideoApi,
  syncLyricsToMvApi,
  renderRemotionApi,
  runPreprocessApi,
  saveAgentConfigApi,
  savePlaylistApi,
  sanitizePlaylistForSave,
  scoutCandidatesApi,
  searchCandidatesApi,
  uploadMediaApi,
} from '../api/client';
import {
  type ActiveView,
  type AgentConfig,
  type AgentProviderMode,
  type AgentStylePreference,
  type BeatMap,
  type BiliStatus,
  type CandidateItem,
  type CoverVideoStatus,
  type HudStyleParams,
  type CandidatePlatform,
  type EffectiveSourceMode,
  type IndexOrder,
  type IntroBgMode,
  type LyricLine,
  type MediaSourceMode,
  type MusicSongMatch,
  type MusicSearchProvider,
  type PlaylistConfig,
  type RackFilter,
  type ReasonMode,
  type SaveState,
  type SequenceInspectorTab,
  type SongClip,
  type SongItem,
  type StatusState,
  type ThemeMode,
  type ToastState,
  type WorkspaceTab,
} from '../types/studio';
import {
  applyClipsToSong,
  computeAutoIntroDuration,
  computeTotalPlaylistDurationStr,
  fmtSec,
  getEffectiveClips,
  getClipToken,
  parseSec,
  splitReasonParagraphs,
  syncTimingsArray,
  transferClipToken,
} from '../utils/time';
import type { HudDraft, HudScope } from './hudPreset';
import { applyStagePreset, type StageEdit } from './useStagePresetDraft';
import { cleanHudParams } from '../../../remotion/src/utils/hudStyle';
import { alignJunction } from '../../../remotion/src/utils/beatAlign';
import { expandPlaylistSegments } from '../../../remotion/src/utils/segments';
import { applyFxToSong, stageSelection, type FxEdit, type FxPreset, type FxSelection } from './fxPreset';
import { getDirectVideoUrl, songSearchQuery, UNKNOWN_ARTIST, UNTITLED_SONG } from '../utils/songSearch';

function rackSongStorageKey(projectId: unknown) {
  return `mrv_rack_song:${projectId ?? 'default'}`;
}

function workspaceStorageKey(projectId: unknown) {
  return `mrv_workspace_view:${projectId ?? 'default'}`;
}

const EMPTY_PLAYLIST: PlaylistConfig = {
  output_sequence_name: '',
  fps: 60,
  index_order: 'asc',
  resolution: { width: 1920, height: 1080 },
  intro: {
    enabled: false,
    text: '',
    auto_duration: true,
    duration: 8,
    bg_mode: 'blur_first_song',
    bg_image: '',
  },
  transition: {
    video_style: 'cross_dissolve',
    video_duration: 0.6,
    audio_duration: 0.8,
    video_beats: null,
    audio_beats: null,
    bass_swap: false,
    audio_style: 'equal_power',
    sfx: 'none',
  },
  songs: [],
};

const EMPTY_STATUS: StatusState = {
  is_downloading: false,
  is_rendering: false,
  queue_count: 0,
  current_song: '',
  logs: [],
  progress_percent: 0,
};

function createEmptySong(): SongItem {
  return {
    song_id: Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join(''),
    title: UNTITLED_SONG,
    artist: UNKNOWN_ARTIST,
    album: '',
    netease_id: '',
    youtube_url: '',
    media_source: 'auto',
    start: '0:00',
    end: '0:30',
    clips: [],
    file_path: '',
    audio_path: '',
    normalized_path: '',
    cover_url: '',
    cover_path: '',
    reason: '',
    reason_mode: 'auto',
    reason_timings: [],
    transition_style: 'inherit',
    audio_transition: 'inherit',
    visual_effect: 'auto',
    visual_modifiers: [],
    display_index: null,
    lyrics_path: '',
    lyrics_offset: 0,
    lyrics_enabled: true,
    beat_path: '',
    bpm: null,
    beat_shift: 0,
    palette: null,
    shadow_boost: 'auto',
    detected_bright: {},
  };
}

function getEffectiveSourceMode(song: SongItem | null): EffectiveSourceMode {
  if (!song) return 'video_url';
  if (song.media_source === 'netease_cover') return 'netease_cover';
  if (song.media_source === 'local') return 'local';
  if (song.media_source === 'auto' && song.file_path && song.file_path.includes('_local.')) {
    return 'local';
  }
  return 'video_url';
}

function matchSongsByPriority(
  sourceSongs: SongItem[],
  targetSongs: SongItem[],
): Array<SongItem | null> {
  const matches: Array<SongItem | null> = new Array(sourceSongs.length).fill(null);
  const used = new Set<SongItem>();
  const bySongId = new Map(targetSongs.map(song => [song.song_id, song]));

  for (let idx = 0; idx < sourceSongs.length; idx++) {
    const id = sourceSongs[idx].song_id;
    const match = id ? bySongId.get(id) : undefined;
    if (match) {
      matches[idx] = match;
      used.add(match);
    }
  }

  for (let idx = 0; idx < sourceSongs.length; idx++) {
    const src = sourceSongs[idx];
    if (matches[idx] || src.song_id || !src.netease_id) continue;
    const byId = targetSongs.find(
      (s) => !used.has(s) && s.netease_id && s.netease_id === src.netease_id,
    );
    if (byId) {
      matches[idx] = byId;
      used.add(byId);
    }
  }

  for (let idx = 0; idx < sourceSongs.length; idx++) {
    if (matches[idx] || sourceSongs[idx].song_id) continue;
    const src = sourceSongs[idx];
    const sameIdx = targetSongs[idx];
    if (
      sameIdx &&
      !used.has(sameIdx) &&
      sameIdx.title === src.title &&
      sameIdx.artist === src.artist
    ) {
      matches[idx] = sameIdx;
      used.add(sameIdx);
    }
  }

  for (let idx = 0; idx < sourceSongs.length; idx++) {
    if (matches[idx] || sourceSongs[idx].song_id) continue;
    const src = sourceSongs[idx];
    const byTitle = targetSongs.find(
      (s) => !used.has(s) && s.title === src.title && s.artist === src.artist,
    );
    if (byTitle) {
      matches[idx] = byTitle;
      used.add(byTitle);
    }
  }

  for (let idx = 0; idx < sourceSongs.length; idx++) {
    if (matches[idx] || sourceSongs[idx].song_id) continue;
    const sameIdx = targetSongs[idx];
    if (sameIdx && !used.has(sameIdx)) {
      matches[idx] = sameIdx;
      used.add(sameIdx);
    }
  }

  return matches;
}

const songTokenMap = new WeakMap<SongItem, symbol>();

function getSongToken(song: SongItem): symbol {
  let tok = songTokenMap.get(song);
  if (!tok) {
    tok = Symbol('song');
    songTokenMap.set(song, tok);
  }
  return tok;
}

function transferSongToken(fromSong: SongItem, toSong: SongItem): SongItem {
  if (fromSong !== toSong) {
    const tok = getSongToken(fromSong);
    songTokenMap.set(toSong, tok);
  }
  return toSong;
}

function findSongIndexByToken(songs: SongItem[], token: symbol): number {
  return songs.findIndex((s) => getSongToken(s) === token);
}

function editSongByToken(current: PlaylistConfig, selection: FxSelection,
  update: (song: SongItem, clipIndex: number | null) => SongItem): PlaylistConfig | null {
  const index = findSongIndexByToken(current.songs, selection.song);
  const song = current.songs[index];
  if (!song) return null;
  const clipIndex = selection.clip === null ? null : song.clips.findIndex(clip => getClipToken(clip) === selection.clip);
  if (clipIndex === -1) return null;
  const songs = [...current.songs];
  songs[index] = transferSongToken(song, update(song, clipIndex));
  return { ...current, songs };
}

function patchHud(current: PlaylistConfig, scope: HudScope, style: HudStyleParams | undefined, token: symbol | null) {
  if (scope === 'global') return { ...current, hud_style: style };
  return token === null ? null : editSongByToken(current, { song: token, clip: null }, song => ({ ...song, hud_style: style }));
}

function transferMatchedTokens(
  prevSongs: SongItem[],
  nextSongs: SongItem[],
): Map<number, number> {
  const matches = matchSongsByPriority(prevSongs, nextSongs);
  const nextIndexBySong = new Map<SongItem, number>();
  nextSongs.forEach((song, idx) => {
    nextIndexBySong.set(song, idx);
  });
  const indexMap = new Map<number, number>();
  prevSongs.forEach((prevSong, idx) => {
    const matched = matches[idx];
    if (matched) {
      transferSongToken(prevSong, matched);
      const prevClips = prevSong.clips || [];
      const nextClips = matched.clips || [];
      for (let c = 0; c < Math.min(prevClips.length, nextClips.length); c++) {
        transferClipToken(prevClips[c], nextClips[c]);
      }
      const nextIdx = nextIndexBySong.get(matched);
      if (nextIdx !== undefined) {
        indexMap.set(idx, nextIdx);
      }
    }
  });
  return indexMap;
}

function remapIndexRecordByIndexMap<T>(
  rec: Record<number, T>,
  indexMap: Map<number, number>,
): Record<number, T> {
  const next: Record<number, T> = {};
  for (const [rawKey, val] of Object.entries(rec)) {
    const k = Number(rawKey);
    if (!Number.isInteger(k)) continue;
    const mapped = indexMap.get(k);
    if (mapped !== undefined) {
      next[mapped] = val;
    }
  }
  return next;
}

function remapIndexRecordOnDelete<T>(
  rec: Record<number, T>,
  deletedIdx: number,
): Record<number, T> {
  const next: Record<number, T> = {};
  for (const [rawKey, val] of Object.entries(rec)) {
    const k = Number(rawKey);
    if (!Number.isInteger(k) || k === deletedIdx) continue;
    next[k > deletedIdx ? k - 1 : k] = val;
  }
  return next;
}

function remapIndexRecordOnReorder<T>(
  rec: Record<number, T>,
  fromIdx: number,
  toIdx: number,
): Record<number, T> {
  const next: Record<number, T> = {};
  for (const [rawKey, val] of Object.entries(rec)) {
    const k = Number(rawKey);
    if (!Number.isInteger(k)) continue;
    let mapped = k;
    if (k === fromIdx) mapped = toIdx;
    else if (fromIdx < toIdx && k > fromIdx && k <= toIdx) mapped = k - 1;
    else if (fromIdx > toIdx && k >= toIdx && k < fromIdx) mapped = k + 1;
    next[mapped] = val;
  }
  return next;
}

export interface StudioStoreContextValue {
  hydrated: boolean;
  theme: ThemeMode;
  toggleTheme: () => void;
  playlist: PlaylistConfig;
  statusStore: ReturnType<typeof createExternalStore<StatusState>>;
  historyStore: HistoryStore;
  dirty: boolean;
  saveState: SaveState;
  saveError: string | null;
  isSaving: boolean;
  openingStudio: boolean;
  rackFilter: RackFilter;
  setRackFilter: (f: RackFilter) => void;
  activeView: ActiveView;
  activeIdx: number;
  fullEdit: boolean;
  setFullEdit: Dispatch<SetStateAction<boolean>>;
  activeTab: WorkspaceTab;
  setActiveTab: (t: WorkspaceTab) => void;
  sequenceInspectorTab: SequenceInspectorTab;
  setSequenceInspectorTab: (tab: SequenceInspectorTab) => void;
  activeClipIdx: number;
  fxSelection: FxSelection | null;
  activeSongToken: symbol | null;
  mediaVersion: number;
  beatVersion: number;
  mediaSyncPending: boolean;
  filteredSongs: Array<{ song: SongItem; idx: number }>;
  activeSong: SongItem | null;
  activeClips: SongClip[];
  activeClip: SongClip | null;
  activeMediaUrl: string;
  activeAudioUrl: string;
  activePlaybackUrl: string;
  activeSourceMode: EffectiveSourceMode;
  totalDurationStr: string;
  readyCount: number;
  missingCount: number;
  introPageCount: number;
  playback: ReturnType<typeof createExternalStore<number>>;
  trimTotalSec: number;
  isPlaying: boolean;
  trimLoopPlaying: boolean;
  setTrimLoopPlaying: (v: boolean) => void;
  lyricsLines: LyricLine[];
  loadingLyrics: boolean;
  activeBeatMap: BeatMap | null;
  analyzingBeats: boolean;
  showLogs: boolean;
  setShowLogs: (v: boolean | ((prev: boolean) => boolean)) => void;
  showTools: boolean;
  setShowTools: (v: boolean | ((prev: boolean) => boolean)) => void;
  toast: ToastState | null;
  dismissToast: () => void;
  notify: (message: string, kind?: 'info' | 'success') => void;
  notifyError: (message: string, opts?: { persistent?: boolean; showRetry?: boolean }) => void;
  videoRef: RefObject<HTMLMediaElement | null>;
  selectSong: (idx: number, clipIdx?: number) => void;
  selectIntro: () => void;
  stepTrack: (delta: number) => void;
  setSequenceName: (name: string) => void;
  savePlaylist: (opts?: { silent?: boolean; successMessage?: string }) => Promise<boolean>;
  retrySave: () => Promise<boolean>;
  undo: () => void;
  redo: () => void;
  beginHistoryTransaction: () => void;
  commitHistoryTransaction: () => void;
  addEmptySong: () => Promise<void>;
  deleteSong: (idx: number) => Promise<void>;
  reorderSongs: (fromIdx: number, toIdx: number) => Promise<void>;
  switchTrimClip: (cIdx: number) => void;
  addTrimClip: () => void;
  removeTrimClip: (cIdx: number) => void;
  setTrimPoint: (which: 'in' | 'out', seconds?: number) => void;
  nudgeTrim: (which: 'in' | 'out', delta: number) => void;
  setScrubPoint: (which: 'in' | 'out', sec: number) => void;
  setSequenceClipPoint: (songIndex: number, clipIndex: number, edge: 'in' | 'out', seconds: number) => void;
  setSongAudioOverlap: (songIndex: number, overlapSec: number | null, clipIndex?: number) => void;
  setSongAudioFade: (songIndex: number, edge: 'in' | 'out', seconds: number | null, clipIndex?: number) => void;
  setClipReason: (text: string) => void;
  setClipReasonMode: (mode: ReasonMode) => void;
  setClipReasonTiming: (pIdx: number, val: number) => void;
  stampClipReasonTiming: (pIdx: number) => void;
  onVideoLoaded: () => void;
  setFallbackDuration: (sec: number) => void;
  onVideoTimeUpdate: () => void;
  onFxTimeUpdate: (seconds: number) => void;
  onVideoPlayState: (playing: boolean) => void;
  togglePlay: () => void;
  seekTo: (sec: number) => void;
  seekBy: (delta: number) => void;
  nudgeLyricsOffset: (delta: number) => void;
  resetLyricsOffset: () => void;
  alignLyricToCurrent: (ln: LyricLine) => void;
  refetchLyrics: () => Promise<void>;
  importLocalLyrics: (file: File) => Promise<void>;
  syncLyricsToMv: () => Promise<void>;
  syncingLyricsMv: boolean;
  reanalyzeBeats: (opts?: { bpm?: number | null; beat_shift?: number }) => Promise<BeatMap | null>;
  alignSegmentJunction: (junctionSegmentIndex: number) => Promise<boolean>;
  alignAllJunctions: () => Promise<number>;
  updateActiveSongField: <K extends keyof SongItem>(key: K, value: SongItem[K]) => void;
  bindMusicSong: (provider: MusicSearchProvider, match: MusicSongMatch, expectedSong: SongItem) => Promise<boolean>;
  setClipVisualEffect: (value: string) => void;
  commitEditorDrafts: (drafts: { fx: FxEdit[]; hud: HudDraft[]; stage: StageEdit[] }) => void;
  applyFxPreset: (selection: FxSelection, preset: FxPreset | null) => Promise<boolean>;
  applyHudStyle: (scope: HudScope, style: HudStyleParams | null, songToken?: symbol | null) => Promise<boolean>;
  toggleVisualModifier: (modId: string) => Promise<void>;
  updateIntroField: (
    patch: Partial<PlaylistConfig['intro']>,
    opts?: { recalc?: boolean },
  ) => void;
  setIntroBgMode: (mode: IntroBgMode) => void;
  setIndexOrder: (order: IndexOrder) => void;
  updateGlobalTransition: (patch: Partial<PlaylistConfig['transition']>) => void;
  updateOutro: (patch: Partial<NonNullable<PlaylistConfig['outro']>>) => void;
  updateClipOverlays: (update: (layers: NonNullable<SongClip['overlays']>) => NonNullable<SongClip['overlays']>) => void;
  candidateStore: ReturnType<typeof createCandidateStore>;
  setCustomQuery: (q: string) => void;
  sourceGalleryOpen: boolean;
  setSourceGalleryOpen: (v: boolean) => void;
  openCandidateGallery: () => void;
  setPlatform: (p: CandidatePlatform) => void;
  searchCandidates: (idx?: number) => Promise<void>;
  scoutCandidates: (idx?: number) => Promise<void>;
  showCandidateGallery: boolean;
  sourceCanPlayVideo: boolean;
  setSourceMode: (mode: MediaSourceMode) => Promise<void>;
  adoptCandidate: (cand: Pick<CandidateItem, 'url'>, autoDownload?: boolean, quality?: string) => Promise<void>;
  uploadingLocal: boolean;
  uploadLocalFile: (file: File) => Promise<void>;
  downloadSingle: (idx?: number, candidateUrl?: string, quality?: string) => Promise<boolean>;
  downloadAll: () => Promise<void>;
  runPreprocess: () => Promise<void>;
  analyzeAllVisuals: () => Promise<void>;
  openRemotionStudio: () => Promise<string | undefined>;
  renderRemotionVideo: () => Promise<void>;
  cancelRemotionRender: () => Promise<void>;
  clearLogs: () => Promise<void>;
  showNeteaseModal: boolean;
  setShowNeteaseModal: (v: boolean) => void;
  importingNetease: boolean;
  importNetease: (url: string, limit: number, append: boolean) => Promise<boolean>;
  biliUser: BiliStatus;
  showBiliModal: boolean;
  biliQrLoading: boolean;
  biliQrUrl: string;
  biliQrMessage: string;
  openBiliModal: () => Promise<void>;
  closeBiliModal: () => void;
  generateBiliQr: () => Promise<void>;
  logoutBili: () => Promise<void>;
  coverVideoStatus: CoverVideoStatus;
  renderCoverVideo: (idx: number, mode?: 'video' | 'audio') => Promise<void>;
  getPlaylistRevision: () => string | undefined;
  reloadPlaylist: () => Promise<void>;
  applyPlaylistPatch: (
    changes: PlaylistChanges,
    successMessage?: string,
    options?: { alreadySavedRevision?: string },
  ) => void;
  showAgentModal: boolean;
  setShowAgentModal: (v: boolean) => void;
  agentCfg: AgentConfig;
  savingAgentCfg: boolean;
  openAgentModal: () => Promise<void>;
  saveAgentCfg: (payload: {
    provider_mode?: AgentProviderMode;
    base_url?: string;
    api_key?: string;
    clear_api_key?: boolean;
    model?: string;
    vision_enabled?: boolean;
    style_preference?: AgentStylePreference;
  }) => Promise<boolean>;
  aiPrepareSingle: (
    idx?: number,
    quality?: string,
    overwriteMv?: boolean,
    overwriteClips?: boolean,
  ) => Promise<boolean>;
  aiPrepareAll: (
    quality?: string,
    overwriteMv?: boolean,
    overwriteClips?: boolean,
  ) => Promise<void>;
}

const StudioStoreContext = createContext<StudioStoreContextValue | null>(null);

export function StudioProvider({ children }: { children: ReactNode }) {
  const initialTheme: ThemeMode =
    typeof window !== 'undefined' && localStorage.getItem('mrv_theme') === 'dark'
      ? 'dark'
      : 'light';

  const [theme, setTheme] = useState<ThemeMode>(initialTheme);
  const [hydrated, setHydrated] = useState(false);
  const [playlist, setPlaylist] = useState<PlaylistConfig>(EMPTY_PLAYLIST);
  const [statusStore] = useState(() => createExternalStore<StatusState>(EMPTY_STATUS));
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [saveError, setSaveError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [openingStudio, setOpeningStudio] = useState(false);

  const [rackFilter, setRackFilter] = useState<RackFilter>('all');
  const [activeView, setActiveView] = useState<ActiveView>('song');
  const [activeIdx, setActiveIdx] = useState(0);
  const [fullEdit, setFullEdit] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('trim');
  const [sequenceInspectorTab, setSequenceInspectorTab] = useState<SequenceInspectorTab>('clip');
  const [activeClipIdx, setActiveClipIdx] = useState(0);
  const [mediaVersion, setMediaVersion] = useState(() => Date.now());
  const [mediaSyncPending, setMediaSyncPending] = useState(false);

  const [playback] = useState(() => createExternalStore(0));
  const { getSnapshot: getPlaybackTime, set: setTrimCurrentSec } = playback;
  const [trimTotalSec, setTrimTotalSec] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [trimLoopPlaying, setTrimLoopPlaying] = useState(false);

  const [lyricsLines, setLyricsLines] = useState<LyricLine[]>([]);
  const [loadingLyrics, setLoadingLyrics] = useState(false);
  const [beatMapState, setBeatMapState] = useState<{ key: string; map: BeatMap | null }>({ key: '', map: null });
  const [analyzingBeats, setAnalyzingBeats] = useState(false);
  const [beatVersion, setBeatVersion] = useState(0);
  const [syncingLyricsMv, setSyncingLyricsMv] = useState(false);
  const beatMapCacheRef = useRef<Map<string, BeatMap | null>>(new Map());

  const [showLogs, setShowLogs] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);

  const [candidateStore] = useState(createCandidateStore);
  const [historyStore] = useState(createHistoryStore);
  const [sourceGalleryOpen, setSourceGalleryOpen] = useState(false);
  const [uploadingLocal, setUploadingLocal] = useState(false);

  const [showNeteaseModal, setShowNeteaseModal] = useState(false);
  const [importingNetease, setImportingNetease] = useState(false);

  const [biliUser, setBiliUser] = useState<BiliStatus>({
    logged_in: false,
    uname: '',
    is_vip: false,
    vip_label: '',
  });
  const [showBiliModal, setShowBiliModal] = useState(false);
  const [biliQrLoading, setBiliQrLoading] = useState(false);
  const [biliQrUrl, setBiliQrUrl] = useState('');
  const [biliQrMessage, setBiliQrMessage] = useState('请使用手机 B 站 App 扫码登录');

  const [coverVideoStatus, setCoverVideoStatus] = useState<CoverVideoStatus>({
    provider: 'local',
    external_configured: false,
  });

  const [showAgentModal, setShowAgentModal] = useState(false);
  const [agentCfg, setAgentCfg] = useState<AgentConfig>({
    configured: false,
    provider_mode: 'api',
    api_only: true,
    base_url: 'https://api.openai.com/v1',
    api_key_masked: '',
    model: 'gpt-4o-mini',
    vision_enabled: true,
    style_preference: 'official_first',
  });
  const [savingAgentCfg, setSavingAgentCfg] = useState(false);

  const videoRef = useRef<HTMLMediaElement | null>(null);
  const playlistRef = useRef(playlist);
  const savedPlaylistRef = useRef<PlaylistConfig | null>(null);
  const playlistRevisionRef = useRef<string | undefined>(undefined);
  const dirtyRef = useRef(dirty);
  const saveEpochRef = useRef(0);
  const wasBusyRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);
  const biliPollTimerRef = useRef<number | null>(null);
  const biliQrEpochRef = useRef(0);
  const biliModalOpenRef = useRef(false);
  const saveChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const activeIdxRef = useRef(activeIdx);
  const activeViewRef = useRef(activeView);
  const activeTabRef = useRef(activeTab);
  const autoSearchedTokensRef = useRef<Set<symbol>>(new Set());
  const searchEpochByTokenRef = useRef<Map<symbol, number>>(new Map());
  const lyricsEpochRef = useRef(0);
  const pendingLyricsReloadRef = useRef(false);
  const agentEpochRef = useRef(0);
  const mediaSyncEpochRef = useRef(0);
  const committedMediaSyncEpochRef = useRef(0);

  playlistRef.current = playlist;
  dirtyRef.current = dirty;
  activeIdxRef.current = activeIdx;
  activeViewRef.current = activeView;
  activeTabRef.current = activeTab;

  const commitPlaylist = useCallback((next: PlaylistConfig, markDirty = true, recordHistory = markDirty) => {
    playlistRef.current = next;
    setPlaylist(next);
    if (recordHistory) {
      historyStore.pushSnapshot(next);
    } else {
      historyStore.replacePresent(next);
    }
    if (markDirty) {
      saveEpochRef.current += 1;
      dirtyRef.current = true;
      setDirty(true);
      setSaveState('dirty');
      setSaveError(null);
    }
  }, [historyStore]);

  const clearToastTimer = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
  }, []);

  const dismissToast = useCallback(() => {
    clearToastTimer();
    setToast(null);
  }, [clearToastTimer]);

  const notify = useCallback(
    (message: string, kind: 'info' | 'success' = 'info', opts?: { showUndo?: boolean }) => {
      clearToastTimer();
      const showUndo = Boolean(opts?.showUndo);
      setToast({ message, kind, persistent: false, showRetry: false, showUndo });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
      }, showUndo ? 6000 : 3000);
    },
    [clearToastTimer],
  );

  const notifyError = useCallback(
    (message: string, opts?: { persistent?: boolean; showRetry?: boolean }) => {
      clearToastTimer();
      const persistent = Boolean(opts?.persistent);
      setToast({
        message,
        kind: 'error',
        persistent,
        showRetry: Boolean(opts?.showRetry),
      });
      if (!persistent) {
        toastTimerRef.current = window.setTimeout(() => {
          setToast(null);
        }, 3600);
      }
    },
    [clearToastTimer],
  );

  const toggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: ThemeMode = prev === 'light' ? 'dark' : 'light';
      document.documentElement.setAttribute('data-theme', next);
      localStorage.setItem('mrv_theme', next);
      return next;
    });
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('mrv_theme', theme);
  }, [theme]);

  const loadLyrics = useCallback(async (idx: number) => {
    const epoch = (lyricsEpochRef.current += 1);
    const targetSong = (playlistRef.current.songs || [])[idx];
    if (idx < 0 || !targetSong) {
      setLyricsLines([]);
      setLoadingLyrics(false);
      return;
    }
    const songToken = getSongToken(targetSong);
    setLoadingLyrics(true);
    try {
      const data = await fetchLyricsApi(idx);
      const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
      if (
        lyricsEpochRef.current === epoch &&
        currentIdx >= 0 &&
        activeIdxRef.current === currentIdx
      ) {
        setLyricsLines(data.lines || []);
      }
    } catch {
      const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
      if (
        lyricsEpochRef.current === epoch &&
        currentIdx >= 0 &&
        activeIdxRef.current === currentIdx
      ) {
        setLyricsLines([]);
      }
    } finally {
      if (lyricsEpochRef.current === epoch) {
        setLoadingLyrics(false);
      }
    }
  }, []);

  const remapCandidateCaches = useCallback((indexMap: Map<number, number>) => {
    candidateStore.remap((record) => remapIndexRecordByIndexMap(record, indexMap));
  }, [candidateStore]);

  const fetchPlaylist = useCallback(
    async (mode: 'preserve' | 'reset' | 'restore' = 'preserve') => {
      const preserveIndex = mode === 'preserve';
      try {
        const data = await fetchPlaylistApi();
        const rev = (data as PlaylistConfig & { revision?: unknown }).revision;
        playlistRevisionRef.current = typeof rev === 'string' && rev ? rev : undefined;
        savedPlaylistRef.current = sanitizePlaylistForSave(data);
        const prevIdx = activeIdxRef.current;
        let indexMap: Map<number, number> | null = null;
        if (preserveIndex) {
          indexMap = transferMatchedTokens(
            playlistRef.current.songs || [],
            data.songs || [],
          );
          remapCandidateCaches(indexMap);
        }
        const prevProjectId = playlistRef.current.project_id ?? 'default';
        const nextProjectId = data.project_id ?? 'default';
        const projectChanged = prevProjectId !== nextProjectId;
        playlistRef.current = data;
        setPlaylist(data);
        if (!preserveIndex || projectChanged) {
          historyStore.clear();
          historyStore.pushSnapshot(data);
        } else {
          historyStore.replacePresent(data);
        }
        dirtyRef.current = false;
        setDirty(false);
        setSaveState('saved');
        setSaveError(null);
        committedMediaSyncEpochRef.current = mediaSyncEpochRef.current;
        setMediaSyncPending(false);
        if (!preserveIndex) {
          pendingLyricsReloadRef.current = false;
          setMediaVersion(Date.now());
          candidateStore.clear();
          autoSearchedTokensRef.current.clear();
          searchEpochByTokenRef.current.clear();
        }
        if (mode === 'restore') {
          try {
            const workspace = JSON.parse(sessionStorage.getItem(workspaceStorageKey(data.project_id)) ?? 'null');
            setFullEdit(workspace?.mode === 'sequence');
            const tab: unknown = workspace?.tab;
            if (tab === 'trim' || tab === 'copy') setActiveTab('trim');
            else if (tab === 'source' || tab === 'stage' || tab === 'cue' || tab === 'overlays') setActiveTab(tab);
            else setActiveTab('trim');
            const sequenceTab: unknown = workspace?.sequenceTab;
            setSequenceInspectorTab(sequenceTab === 'stage' || sequenceTab === 'cue' ? sequenceTab : 'clip');
          } catch {
          }
        }
        const len = (data.songs || []).length;
        let nextIdx = -1;
        if (len > 0) {
          if (!preserveIndex) {
            nextIdx = 0;
            if (mode === 'restore') {
              try {
                const previousSong = sessionStorage.getItem(rackSongStorageKey(data.project_id));
                const remembered = data.songs.findIndex(song => song.song_id === previousSong);
                if (remembered >= 0) nextIdx = remembered;
              } catch {
              }
            }
          } else {
            const mapped = indexMap?.get(prevIdx);
            if (mapped !== undefined && mapped >= 0 && mapped < len) {
              nextIdx = mapped;
            } else if (prevIdx >= 0) {
              nextIdx = Math.min(prevIdx, len - 1);
            } else {
              nextIdx = 0;
            }
          }
        }
        activeIdxRef.current = nextIdx;
        setActiveIdx(nextIdx);
        setActiveClipIdx(0);
        setIsPlaying(false);
        setTrimCurrentSec(0);
        setTrimTotalSec(0);
        setSourceGalleryOpen(false);

        pendingLyricsReloadRef.current = false;
        if (nextIdx >= 0) {
          loadLyrics(nextIdx);
        } else {
          lyricsEpochRef.current += 1;
          setLyricsLines([]);
          setLoadingLyrics(false);
        }
      } finally {
        setHydrated(true);
      }
    },
    [historyStore, loadLyrics, remapCandidateCaches],
  );

  const executeSave = useCallback(
    async (opts?: {
      silent?: boolean;
      successMessage?: string;
      overridePlaylist?: PlaylistConfig;
      cleanupRemoved?: boolean;
      reportError?: boolean;
    }): Promise<boolean> => {
      const epoch = saveEpochRef.current;
      const syncEpochAtStart = mediaSyncEpochRef.current;
      const snapshot = opts?.overridePlaylist ?? playlistRef.current;
      setIsSaving(true);
      try {
        const saved = savedPlaylistRef.current;
        if (!saved) throw new Error('歌单仍在加载，请稍后重试');
        const cleaned = sanitizePlaylistForSave(snapshot);
        const res = await savePlaylistApi(snapshot, {
          cleanupRemoved: opts?.cleanupRemoved,
          changes: isPublicDemo ? undefined : diffPlaylist(saved, cleaned),
        });
        savedPlaylistRef.current = cleaned;
        if (typeof res?.revision === 'string' && res.revision) {
          playlistRevisionRef.current = res.revision;
        }
        const deletedCount = Array.isArray(res?.deleted_files) ? res.deleted_files.length : 0;
        if (syncEpochAtStart > committedMediaSyncEpochRef.current) {
          committedMediaSyncEpochRef.current = syncEpochAtStart;
          setMediaVersion(Date.now());
        }
        if (mediaSyncEpochRef.current === committedMediaSyncEpochRef.current) {
          setMediaSyncPending(false);
          if (pendingLyricsReloadRef.current) {
            pendingLyricsReloadRef.current = false;
            if (activeIdxRef.current >= 0) {
              void loadLyrics(activeIdxRef.current);
            }
          }
        }
        if (saveEpochRef.current === epoch) {
          dirtyRef.current = false;
          setDirty(false);
          setSaveState('saved');
          setSaveError(null);
          if (!opts?.silent) {
            const baseMsg = opts?.successMessage || '配置已保存';
            notify(
              deletedCount > 0 ? `${baseMsg}（已清理 ${deletedCount} 个本地文件）` : baseMsg,
              'success',
            );
          } else {
            setToast((prev) => (prev?.showRetry ? null : prev));
          }
        } else {
          dirtyRef.current = true;
          setDirty(true);
          setSaveState('dirty');
        }
        return true;
      } catch (err) {
        if (opts?.reportError === false) return false;
        const msg = err instanceof Error ? err.message : '保存失败，请检查服务或磁盘状态';
        dirtyRef.current = true;
        setDirty(true);
        setSaveState('error');
        setSaveError(msg);
        notifyError(`保存失败: ${msg}`, { persistent: true, showRetry: true });
        return false;
      } finally {
        setIsSaving(false);
      }
    },
    [loadLyrics, notify, notifyError],
  );

  const savePlaylist = useCallback(
    async (opts?: {
      silent?: boolean;
      successMessage?: string;
      cleanupRemoved?: boolean;
    }): Promise<boolean> => {
      const nextPromise = saveChainRef.current.then(
        () => executeSave(opts),
        () => executeSave(opts),
      );
      saveChainRef.current = nextPromise;
      return nextPromise;
    },
    [executeSave],
  );

  const applyHistorySnapshot = useCallback((restored: PlaylistConfig | null) => {
    if (!restored) return;
    const prev = playlistRef.current;
    const prevSongs = prev.songs || [];
    const nextSongs = restored.songs || [];
    const indexMap = transferMatchedTokens(prevSongs, nextSongs);
    const songsChanged =
      nextSongs.length !== prevSongs.length ||
      nextSongs.some((song, idx) => song.song_id !== prevSongs[idx]?.song_id);
    if (songsChanged) {
      remapCandidateCaches(indexMap);
      mediaSyncEpochRef.current += 1;
      setMediaSyncPending(true);
    }
    playlistRef.current = restored;
    setPlaylist(restored);
    const saved = savedPlaylistRef.current;
    const matchesSaved =
      Boolean(saved) &&
      mediaSyncEpochRef.current === committedMediaSyncEpochRef.current &&
      equalPlaylistValue(saved, sanitizePlaylistForSave(restored));
    if (matchesSaved) {
      dirtyRef.current = false;
      setDirty(false);
      setSaveState('saved');
      setSaveError(null);
    } else {
      saveEpochRef.current += 1;
      dirtyRef.current = true;
      setDirty(true);
      setSaveState('dirty');
      setSaveError(null);
    }
    const prevIdx = activeIdxRef.current;
    let nextIdx = prevIdx;
    if (nextSongs.length === 0) {
      nextIdx = -1;
    } else if (songsChanged) {
      const mapped = indexMap.get(prevIdx);
      if (mapped !== undefined && mapped >= 0 && mapped < nextSongs.length) {
        nextIdx = mapped;
      } else {
        nextIdx = Math.max(0, Math.min(prevIdx, nextSongs.length - 1));
      }
    } else if (nextIdx >= nextSongs.length) {
      nextIdx = nextSongs.length - 1;
    }
    if (nextIdx !== prevIdx) {
      activeIdxRef.current = nextIdx;
      setActiveIdx(nextIdx);
      setActiveClipIdx(0);
      setIsPlaying(false);
      setTrimCurrentSec(0);
      setTrimTotalSec(0);
      setSourceGalleryOpen(false);
      if (nextIdx >= 0) {
        if (songsChanged) {
          lyricsEpochRef.current += 1;
          setLyricsLines([]);
          setLoadingLyrics(false);
          pendingLyricsReloadRef.current = true;
        } else {
          void loadLyrics(nextIdx);
        }
      } else {
        lyricsEpochRef.current += 1;
        setLyricsLines([]);
        setLoadingLyrics(false);
      }
    } else if (nextIdx >= 0) {
      const clips = getEffectiveClips(nextSongs[nextIdx]);
      setActiveClipIdx((cur) => (clips.length === 0 ? 0 : Math.max(0, Math.min(cur, clips.length - 1))));
    }
  }, [loadLyrics, remapCandidateCaches, setTrimCurrentSec]);

  const undo = useCallback(() => {
    applyHistorySnapshot(historyStore.undo());
  }, [applyHistorySnapshot, historyStore]);

  const redo = useCallback(() => {
    applyHistorySnapshot(historyStore.redo());
  }, [applyHistorySnapshot, historyStore]);

  const beginHistoryTransaction = useCallback(() => {
    historyStore.beginTransaction();
  }, [historyStore]);

  const commitHistoryTransaction = useCallback(() => {
    historyStore.commitTransaction();
  }, [historyStore]);

  const retrySave = useCallback(async () => {
    const hadPendingMediaSync = mediaSyncEpochRef.current > committedMediaSyncEpochRef.current;
    const hadPendingLyricsReload = pendingLyricsReloadRef.current;
    const ok = await savePlaylist({ silent: false, successMessage: '重试保存成功' });
    if (
      ok &&
      hadPendingMediaSync &&
      !hadPendingLyricsReload &&
      mediaSyncEpochRef.current === committedMediaSyncEpochRef.current &&
      activeIdxRef.current >= 0
    ) {
      loadLyrics(activeIdxRef.current);
    }
    return ok;
  }, [loadLyrics, savePlaylist]);

  const isSongMediaReady = useCallback(
    (s: SongItem) => Boolean(s.has_file || s.has_normalized || (isPublicDemo && s.has_audio)),
    [],
  );

  const filteredSongs = useMemo(() => {
    const list = (playlist.songs || []).map((song, idx) => ({ song, idx }));
    if (rackFilter === 'missing') {
      return list.filter(({ song }) => !isSongMediaReady(song));
    }
    return list;
  }, [isSongMediaReady, playlist.songs, rackFilter]);

  const activeSong = useMemo(() => {
    if (activeView !== 'song') return null;
    const list = playlist.songs || [];
    if (activeIdx < 0 || activeIdx >= list.length) return null;
    return list[activeIdx];
  }, [activeView, activeIdx, playlist.songs]);

  const activeSongId = activeSong?.song_id;
  const projectId = playlist.project_id;
  useLayoutEffect(() => {
    if (!hydrated || !activeSongId) return;
    try {
      sessionStorage.setItem(rackSongStorageKey(projectId), activeSongId);
    } catch {
    }
  }, [activeSongId, hydrated, projectId]);

  useLayoutEffect(() => {
    if (!hydrated) return;
    try {
      sessionStorage.setItem(workspaceStorageKey(projectId), JSON.stringify({
        mode: fullEdit ? 'sequence' : 'track',
        tab: activeTab,
        sequenceTab: sequenceInspectorTab,
      }));
    } catch {
    }
  }, [activeTab, fullEdit, hydrated, projectId, sequenceInspectorTab]);

  const activeClips = useMemo(() => getEffectiveClips(activeSong), [activeSong]);

  const clampedClipIdx = useMemo(() => {
    if (activeClips.length === 0) return 0;
    return Math.max(0, Math.min(activeClipIdx, activeClips.length - 1));
  }, [activeClipIdx, activeClips.length]);

  const activeClip = activeClips[clampedClipIdx] || null;
  const activeSongToken = activeSong ? getSongToken(activeSong) : null;
  const hasActiveClip = Boolean(activeClip);
  const activeClipToken = activeClip && activeClips.length > 1 ? getClipToken(activeClip) : null;
  const fxSelection = useMemo<FxSelection | null>(
    () => (activeSongToken && hasActiveClip ? { song: activeSongToken, clip: activeClipToken } : null),
    [activeSongToken, hasActiveClip, activeClipToken],
  );

  const activeMediaUrl = useMemo(() => {
    if (mediaSyncPending || !activeSong) {
      return '';
    }
    if (isPublicDemo) {
      return activeSong.file_path ? demoAssetUrl(activeSong.file_path) : '';
    }
    if (!activeSong.has_file && !activeSong.has_normalized) {
      return '';
    }
    return `/api/media/${activeIdx}?v=${mediaVersion}`;
  }, [mediaSyncPending, activeSong, activeIdx, mediaVersion]);

  const activeAudioUrl = useMemo(() => {
    if (mediaSyncPending || !activeSong || !activeSong.has_audio) {
      return '';
    }
    if (isPublicDemo) {
      return demoAssetUrl(activeSong.audio_path);
    }
    return `/api/audio/${activeIdx}?v=${mediaVersion}`;
  }, [mediaSyncPending, activeSong, activeIdx, mediaVersion]);

  const activePlaybackUrl = activeMediaUrl || activeAudioUrl;

  const activeSourceMode = useMemo(() => getEffectiveSourceMode(activeSong), [activeSong]);

  const totalDurationStr = useMemo(
    () => computeTotalPlaylistDurationStr(playlist),
    [playlist],
  );

  const readyCount = useMemo(
    () => (playlist.songs || []).filter(isSongMediaReady).length,
    [isSongMediaReady, playlist.songs],
  );

  const missingCount = useMemo(
    () => (playlist.songs || []).filter((s) => !isSongMediaReady(s)).length,
    [isSongMediaReady, playlist.songs],
  );

  const introPageCount = useMemo(
    () => Math.max(1, splitReasonParagraphs(playlist.intro?.text).length),
    [playlist.intro?.text],
  );

  const selectSong = useCallback(
    (idx: number, clipIdx?: number) => {
      if (activeViewRef.current === 'song' && activeIdxRef.current === idx) {
        if (clipIdx !== undefined) setActiveClipIdx(clipIdx);
        return;
      }
      setActiveView('song');
      activeViewRef.current = 'song';
      setActiveIdx(idx);
      activeIdxRef.current = idx;
      setActiveClipIdx(clipIdx ?? 0);
      setIsPlaying(false);
      setTrimCurrentSec(0);
      setTrimTotalSec(0);
      setSourceGalleryOpen(false);

      if (mediaSyncEpochRef.current > committedMediaSyncEpochRef.current) {
        lyricsEpochRef.current += 1;
        setLyricsLines([]);
        setLoadingLyrics(false);
        pendingLyricsReloadRef.current = true;
      } else {
        pendingLyricsReloadRef.current = false;
        loadLyrics(idx);
      }
    },
    [loadLyrics],
  );

  const selectIntro = useCallback(() => {
    pendingLyricsReloadRef.current = false;
    setActiveView('intro');
    activeViewRef.current = 'intro';
    setIsPlaying(false);
  }, []);

  const stepTrack = useCallback(
    (delta: number) => {
      if (!filteredSongs.length) return;
      if (activeViewRef.current !== 'song') {
        selectSong(filteredSongs[0].idx);
        return;
      }
      const pos = filteredSongs.findIndex((item) => item.idx === activeIdxRef.current);
      const nextPos = Math.max(0, Math.min(filteredSongs.length - 1, (pos < 0 ? 0 : pos) + delta));
      selectSong(filteredSongs[nextPos].idx);
    },
    [filteredSongs, selectSong],
  );

  const setSequenceName = useCallback(
    (name: string) => {
      commitPlaylist({ ...playlistRef.current, output_sequence_name: name }, true);
    },
    [commitPlaylist],
  );

  const updateSongAt = useCallback(
    (idx: number, updater: (song: SongItem) => SongItem, markDirty = true): PlaylistConfig | null => {
      const songs = playlistRef.current.songs || [];
      if (idx < 0 || idx >= songs.length) return null;
      const nextSongs = songs.map((s, i) => (i === idx ? transferSongToken(s, updater(s)) : s));
      const next: PlaylistConfig = { ...playlistRef.current, songs: nextSongs };
      commitPlaylist(next, markDirty);
      return next;
    },
    [commitPlaylist],
  );

  const updateActiveClip = useCallback(
    (updater: (clip: SongClip, allClips: SongClip[]) => SongClip) => {
      const idx = activeIdxRef.current;
      return updateSongAt(idx, (song) => {
        const clips = getEffectiveClips(song);
        const cIdx = Math.max(0, Math.min(activeClipIdx, clips.length - 1));
        const updated = clips.map((c, i) => (i === cIdx ? transferClipToken(c, updater(c, clips)) : c));
        return applyClipsToSong(song, updated);
      });
    },
    [activeClipIdx, updateSongAt],
  );

  const seekTo = useCallback(
    (sec: number) => {
      const v = videoRef.current;
      const maxDur = trimTotalSec > 0 ? trimTotalSec : 99999;
      const target = Math.max(0, Math.min(maxDur, sec));
      setTrimCurrentSec(target);
      if (v) v.currentTime = target;
    },
    [trimTotalSec],
  );

  const seekBy = useCallback(
    (delta: number) => {
      const cur = videoRef.current ? videoRef.current.currentTime : getPlaybackTime();
      seekTo(cur + delta);
    },
    [getPlaybackTime, seekTo],
  );

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, []);

  const switchTrimClip = useCallback(
    (cIdx: number) => {
      if (cIdx === clampedClipIdx) return;
      setActiveClipIdx(cIdx);
      const nextClip = activeClips[cIdx];
      if (nextClip && videoRef.current && trimTotalSec > 0) {
        const startSec = parseSec(nextClip.start);
        videoRef.current.currentTime = Math.min(trimTotalSec, startSec);
        setTrimCurrentSec(videoRef.current.currentTime);
      }
    },
    [activeClips, clampedClipIdx, trimTotalSec],
  );

  const addTrimClip = useCallback(() => {
    const idx = activeIdxRef.current;
    const song = playlistRef.current.songs[idx];
    if (!song) return;
    const clips = getEffectiveClips(song);
    const cur = clips[Math.max(0, Math.min(activeClipIdx, clips.length - 1))];
    const prevEnd = parseSec(cur?.end);
    const newStart = Math.min(trimTotalSec || prevEnd + 10, prevEnd + 5);
    const newEnd = Math.min(trimTotalSec || newStart + 20, newStart + 20);
    const nextClips: SongClip[] = [
      ...clips,
      {
        start: fmtSec(newStart),
        end: fmtSec(Math.max(newStart + 3, newEnd)),
        reason: '',
        reason_mode: 'auto',
        reason_timings: [],
      },
    ];
    updateSongAt(idx, (s) => applyClipsToSong(s, nextClips));
    setActiveClipIdx(nextClips.length - 1);
  }, [activeClipIdx, trimTotalSec, updateSongAt]);

  const removeTrimClip = useCallback(
    (cIdx: number) => {
      const idx = activeIdxRef.current;
      const song = playlistRef.current.songs[idx];
      if (!song) return;
      const clips = getEffectiveClips(song);
      if (clips.length <= 1) return;
      const nextClips = clips.filter((_, i) => i !== cIdx);
      updateSongAt(idx, (s) => applyClipsToSong(s, nextClips));
      setActiveClipIdx(Math.max(0, Math.min(cIdx, nextClips.length - 1)));
    },
    [updateSongAt],
  );

  const setTrimPoint = useCallback(
    (which: 'in' | 'out', seconds?: number) => {
      const durRaw =
        videoRef.current && Number.isFinite(videoRef.current.duration)
          ? videoRef.current.duration
          : trimTotalSec;
      const hasDur = Number.isFinite(durRaw) && durRaw > 0;
      const maxDur = hasDur ? Math.max(0.1, Math.round(durRaw * 10) / 10) : Infinity;
      const cur = seconds ?? (videoRef.current ? videoRef.current.currentTime : getPlaybackTime());
      const rawRounded = Math.max(0, Math.round((Number.isFinite(cur) ? cur : 0) * 10) / 10);
      const rounded = hasDur ? Math.min(maxDur, rawRounded) : rawRounded;
      updateActiveClip((clip) => {
        let start = Math.max(0, parseSec(clip.start));
        let end = Math.max(0, parseSec(clip.end));
        if (which === 'in') {
          const maxStart = hasDur ? Math.max(0, Math.round((maxDur - 0.5) * 10) / 10) : Infinity;
          start = Math.min(rounded, maxStart);
          if (hasDur) {
            end = Math.min(maxDur, end);
          }
          if (end <= start) {
            const nextEnd = Math.round((start + 0.5) * 10) / 10;
            end = hasDur ? Math.min(maxDur, nextEnd) : nextEnd;
          }
        } else {
          if (rounded <= start) {
            const fallbackEnd = Math.round(Math.max(0.5, start + 0.5) * 10) / 10;
            end = hasDur ? Math.min(maxDur, fallbackEnd) : fallbackEnd;
            if (end <= start) {
              start = Math.max(0, Math.round((end - 0.5) * 10) / 10);
            }
          } else {
            end = hasDur ? Math.min(maxDur, rounded) : rounded;
          }
        }
        return { ...clip, start: fmtSec(start), end: fmtSec(end) };
      });
    },
    [getPlaybackTime, trimTotalSec, updateActiveClip],
  );

  const nudgeTrim = useCallback(
    (which: 'in' | 'out', delta: number) => {
      let targetSeek = 0;
      updateActiveClip((clip) => {
        let start = parseSec(clip.start);
        let end = parseSec(clip.end);
        if (which === 'in') {
          const maxStart = Math.max(0, Math.round((end - 0.1) * 10) / 10);
          start = Math.min(maxStart, Math.max(0, Math.round((start + delta) * 10) / 10));
          if (end <= start) {
            end = Math.round((start + 0.1) * 10) / 10;
          }
          targetSeek = start;
        } else {
          const minEnd = Math.round((start + 0.1) * 10) / 10;
          end = Math.max(minEnd, Math.round((end + delta) * 10) / 10);
          targetSeek = end;
        }
        return { ...clip, start: fmtSec(start), end: fmtSec(end) };
      });
      seekTo(targetSeek);
    },
    [seekTo, updateActiveClip],
  );

  const formatClipSec = useCallback((sec: number): string => {
    if (!Number.isFinite(sec)) return '0:00.0';
    const clamped = Math.max(0, sec);
    if (Math.abs(clamped * 10 - Math.round(clamped * 10)) <= 1e-3) {
      return fmtSec(clamped);
    }
    const ms = Math.round(clamped * 1000);
    const m = Math.floor(ms / 60000);
    const rem = ((ms % 60000) / 1000).toFixed(3).replace(/0+$/, '');
    const padded = parseFloat(rem) < 10 ? `0${rem}` : rem;
    return `${m}:${padded}`;
  }, []);

  const setSequenceClipPoint = useCallback((
    songIndex: number, clipIndex: number, edge: 'in' | 'out', seconds: number,
  ) => {
    const song = playlistRef.current.songs[songIndex];
    if (!song || !Number.isFinite(seconds) || seconds < 0) return;
    const clips = getEffectiveClips(song);
    const clip = clips[clipIndex];
    const field = edge === 'in' ? 'start' : 'end';
    if (!clip || Math.abs(parseSec(clip[field]) - seconds) < 0.0005) return;
    if (edge === 'in' ? seconds >= parseSec(clip.end) : seconds <= parseSec(clip.start)) return;
    const updated = clips.map((item, index) => index === clipIndex
      ? transferClipToken(item, { ...item, [field]: formatClipSec(seconds) })
      : item);
    updateSongAt(songIndex, current => applyClipsToSong(current, updated));
  }, [formatClipSec, updateSongAt]);

  const setSongAudioOverlap = useCallback((
    songIndex: number, overlapSec: number | null, clipIndex?: number,
  ) => {
    const song = playlistRef.current.songs[songIndex];
    if (!song) return;
    const normalized = overlapSec !== null && Number.isFinite(overlapSec) && overlapSec > 0.005
      ? Math.round(Math.min(30, overlapSec) * 100) / 100
      : null;
    if (clipIndex !== undefined && clipIndex > 0) {
      const clips = getEffectiveClips(song);
      if (clipIndex >= clips.length) return;
      const prevClip = typeof clips[clipIndex].audio_overlap === 'number' && clips[clipIndex].audio_overlap > 0.005
        ? Math.round(clips[clipIndex].audio_overlap * 100) / 100
        : null;
      if (prevClip === normalized) return;
      const updated = clips.map((item, i) => (i === clipIndex ? { ...item, audio_overlap: normalized } : item));
      updateSongAt(songIndex, current => applyClipsToSong(current, updated));
      return;
    }
    const prev = typeof song.audio_overlap === 'number' && song.audio_overlap > 0.005
      ? Math.round(song.audio_overlap * 100) / 100
      : null;
    if (prev === normalized) return;
    updateSongAt(songIndex, current => ({ ...current, audio_overlap: normalized }));
  }, [updateSongAt]);

  const setSongAudioFade = useCallback((
    songIndex: number, edge: 'in' | 'out', seconds: number | null, clipIndex?: number,
  ) => {
    const song = playlistRef.current.songs[songIndex];
    if (!song) return;
    const field = edge === 'in' ? 'audio_fade_in' : 'audio_fade_out';
    const normalized = seconds !== null && Number.isFinite(seconds)
      ? Math.round(Math.max(0, Math.min(15, seconds)) * 100) / 100
      : null;
    const clips = getEffectiveClips(song);
    if (clipIndex !== undefined && clips.length > 1 && clipIndex < clips.length) {
      const prevClip = typeof clips[clipIndex][field] === 'number'
        ? Math.round((clips[clipIndex][field] as number) * 100) / 100
        : null;
      if (prevClip === normalized) return;
      const updated = clips.map((item, i) => (i === clipIndex ? { ...item, [field]: normalized } : item));
      updateSongAt(songIndex, current => applyClipsToSong(current, updated));
      return;
    }
    const prev = typeof song[field] === 'number' ? Math.round(song[field] * 100) / 100 : null;
    if (prev === normalized) return;
    updateSongAt(songIndex, current => ({ ...current, [field]: normalized }));
  }, [updateSongAt]);

  const setScrubPoint = useCallback(
    (which: 'in' | 'out', sec: number) => {
      let targetSeek = sec;
      updateActiveClip((clip) => {
        let start = parseSec(clip.start);
        let end = parseSec(clip.end);
        if (which === 'in') {
          start = Math.min(sec, Math.max(0, end - 0.5));
          targetSeek = start;
        } else {
          end = Math.max(sec, start + 0.5);
          targetSeek = end;
        }
        return { ...clip, start: formatClipSec(start), end: formatClipSec(end) };
      });
      seekTo(targetSeek);
    },
    [formatClipSec, seekTo, updateActiveClip],
  );

  const setClipReason = useCallback(
    (text: string) => {
      updateActiveClip((clip) => {
        const count = splitReasonParagraphs(text).length;
        const dur = Math.max(4, parseSec(clip.end) - parseSec(clip.start));
        const nextTimings =
          clip.reason_mode === 'manual'
            ? syncTimingsArray(clip.reason_timings, count, dur)
            : clip.reason_timings;
        return { ...clip, reason: text, reason_timings: nextTimings };
      });
    },
    [updateActiveClip],
  );

  const setClipReasonMode = useCallback(
    (mode: ReasonMode) => {
      updateActiveClip((clip) => {
        const count = splitReasonParagraphs(clip.reason).length;
        const dur = Math.max(4, parseSec(clip.end) - parseSec(clip.start));
        const nextTimings =
          mode === 'manual'
            ? syncTimingsArray(clip.reason_timings, count, dur)
            : clip.reason_timings;
        return { ...clip, reason_mode: mode, reason_timings: nextTimings };
      });
    },
    [updateActiveClip],
  );

  const setClipReasonTiming = useCallback(
    (pIdx: number, val: number) => {
      updateActiveClip((clip) => {
        const count = splitReasonParagraphs(clip.reason).length;
        const dur = Math.max(4, parseSec(clip.end) - parseSec(clip.start));
        const nextTimings = syncTimingsArray(clip.reason_timings, count, dur);
        nextTimings[pIdx] = Number.isFinite(val) ? val : 0;
        return { ...clip, reason_timings: nextTimings };
      });
    },
    [updateActiveClip],
  );

  const stampClipReasonTiming = useCallback(
    (pIdx: number) => {
      updateActiveClip((clip) => {
        const count = splitReasonParagraphs(clip.reason).length;
        const dur = Math.max(4, parseSec(clip.end) - parseSec(clip.start));
        const nextTimings = syncTimingsArray(clip.reason_timings, count, dur);
        const rel = Math.max(0, Math.round((getPlaybackTime() - parseSec(clip.start)) * 10) / 10);
        nextTimings[pIdx] = rel;
        return { ...clip, reason_timings: nextTimings };
      });
    },
    [getPlaybackTime, updateActiveClip],
  );

  const onVideoLoaded = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    setTrimTotalSec(dur);
    if (v.closest('[hidden]')) return;
    const clipStart = activeClip ? parseSec(activeClip.start) : 0;
    if (dur > 0 && clipStart < dur) {
      v.currentTime = clipStart;
      setTrimCurrentSec(clipStart);
    } else {
      setTrimCurrentSec(v.currentTime || 0);
    }
  }, [activeClip]);

  const setFallbackDuration = useCallback((sec: number) => {
    if (!Number.isFinite(sec) || sec <= 0) return;
    setTrimTotalSec((prev) => (prev > 0 ? prev : sec));
  }, []);

  const onVideoTimeUpdate = useCallback(() => {
    const v = videoRef.current;
    if (!v || v.closest('[hidden]')) return;
    setTrimCurrentSec(v.currentTime);
    if (trimLoopPlaying && activeClip) {
      const startSec = parseSec(activeClip.start);
      const endSec = parseSec(activeClip.end);
      if (endSec > startSec && v.currentTime >= endSec) {
        v.currentTime = startSec;
      }
    }
  }, [activeClip, trimLoopPlaying]);

  const onVideoPlayState = useCallback((playing: boolean) => {
    setIsPlaying(playing);
  }, []);

  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    const tick = () => {
      onVideoTimeUpdate();
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, onVideoTimeUpdate]);

  const nudgeLyricsOffset = useCallback(
    (delta: number) => {
      updateSongAt(activeIdxRef.current, (song) => ({
        ...song,
        lyrics_offset: Math.round(((Number(song.lyrics_offset) || 0) + delta) * 10) / 10,
      }));
    },
    [updateSongAt],
  );

  const resetLyricsOffset = useCallback(() => {
    updateSongAt(activeIdxRef.current, (song) => ({
      ...song,
      lyrics_offset: 0,
    }));
  }, [updateSongAt]);

  const alignLyricToCurrent = useCallback(
    (ln: LyricLine) => {
      const video = videoRef.current;
      const cur = video && !video.closest('[hidden]') ? video.currentTime : getPlaybackTime();
      const offset = Math.round((cur - (ln.time || 0)) * 10) / 10;
      updateSongAt(activeIdxRef.current, (song) => ({
        ...song,
        lyrics_offset: offset,
      }));
      notify(`歌词偏移已对齐: ${offset >= 0 ? '+' : ''}${offset.toFixed(1)}s`);
    },
    [getPlaybackTime, notify, updateSongAt],
  );

  const syncLyrics = useCallback(async (file?: File) => {
    const idx = activeIdxRef.current;
    const targetSong = (playlistRef.current.songs || [])[idx];
    if (idx < 0 || !targetSong) return;
    const projectId = String(playlistRef.current.project_id ?? 'default');
    if (file && !targetSong.song_id) {
      notifyError('请先保存曲目，再导入歌词');
      return;
    }
    const songToken = getSongToken(targetSong);
    const epoch = (lyricsEpochRef.current += 1);
    setLoadingLyrics(true);
    const runFetch = async () => {
      try {
        if (mediaSyncEpochRef.current > committedMediaSyncEpochRef.current &&
            !await executeSave({ silent: true })) return;
        const syncedIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        const boundSong = playlistRef.current.songs[syncedIdx];
        if (!boundSong || String(playlistRef.current.project_id ?? 'default') !== projectId ||
            (!file && (boundSong.netease_id !== targetSong.netease_id ||
              boundSong.qq_music_id !== targetSong.qq_music_id))) return;
        const data = file
          ? await importLocalLyricsApi(projectId, targetSong.song_id!, file)
          : await refetchLyricsApi(syncedIdx);
        const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        const currentSong = playlistRef.current.songs[currentIdx];
        if (!currentSong || String(playlistRef.current.project_id ?? 'default') !== projectId ||
            (!file && (currentSong.netease_id !== boundSong.netease_id ||
              currentSong.qq_music_id !== boundSong.qq_music_id))) return;
        if (!data.lines?.length) {
          notify('未获取到逐词歌词或带时间戳的普通 LRC');
          return;
        }
        const { lyrics_path } = data;
        if (lyrics_path) {
          const saved = savedPlaylistRef.current;
          if (file && saved && String(saved.project_id ?? 'default') === projectId) {
            savedPlaylistRef.current = {
              ...saved,
              songs: saved.songs.map(song => song.song_id === targetSong.song_id ? { ...song, lyrics_path } : song),
            };
          }
          updateSongAt(currentIdx, song => ({
            ...song,
            lyrics_path,
            has_lyrics: true,
            netease_id: song.netease_id || data.netease_id || '',
          }), false);
        }
        if (activeIdxRef.current === currentIdx) {
          lyricsEpochRef.current += 1;
          setLyricsLines(data.lines);
          setLoadingLyrics(false);
        }
        const timing = data.has_word_timing ? '逐词歌词' : '普通 LRC 歌词';
        notify(`已${file ? '导入' : '下载'} ${data.lines.length} 句${timing}`, 'success');
      } catch (err) {
        notifyError(file ? (err instanceof Error ? err.message : '本地歌词导入失败') : '歌词拉取失败');
      } finally {
        if (lyricsEpochRef.current === epoch) {
          setLoadingLyrics(false);
        }
      }
    };
    const queued = saveChainRef.current.then(runFetch, runFetch);
    saveChainRef.current = queued;
    await queued;
  }, [executeSave, notify, notifyError, updateSongAt]);

  const refetchLyrics = useCallback(() => syncLyrics(), [syncLyrics]);

  const syncLyricsToMv = useCallback(async () => {
    const idx = activeIdxRef.current;
    if (idx < 0 || activeViewRef.current !== 'song') return;
    const runSync = async () => {
      const currentIdx = activeIdxRef.current;
      if (currentIdx < 0) return;
      const saved = await executeSave();
      if (!saved) return;
      setSyncingLyricsMv(true);
      try {
        const res = await syncLyricsToMvApi(currentIdx);
        updateSongAt(
          currentIdx,
          (song) => ({
            ...song,
            lyrics_offset: res.lyrics_offset,
            ...(res.audio_path ? { audio_path: res.audio_path, has_audio: true } : {}),
          }),
          false,
        );
        if (activeIdxRef.current === currentIdx && Array.isArray(res.lines)) {
          lyricsEpochRef.current += 1;
          setLyricsLines(res.lines);
        }
        if (res.mode === 'warp') {
          notify(`MV 歌词已逐句 DTW 重对齐（非线性剪辑，std ${res.std.toFixed(2)}s）`, 'success');
        } else {
          const sign = res.lyrics_offset >= 0 ? '+' : '';
          notify(`MV 歌词已自动校准偏移 ${sign}${res.lyrics_offset.toFixed(2)}s`, 'success');
        }
      } catch (err) {
        notifyError(err instanceof Error ? err.message : 'MV 歌词自动对齐失败');
      } finally {
        setSyncingLyricsMv(false);
      }
    };
    const queued = saveChainRef.current.then(runSync, runSync);
    saveChainRef.current = queued;
    await queued;
  }, [executeSave, notify, notifyError, updateSongAt]);

  const activeBeatKey = useMemo(() => {
    if (activeView !== 'song' || !activeSong || activeIdx < 0) return '';
    const projectId = String(playlist.project_id ?? 'default');
    const songKey = activeSong.song_id || String(activeIdx);
    return `${projectId}:${songKey}:${activeSong.beat_path || ''}:${activeSong.has_beat ? 1 : 0}:${activeSong.bpm ?? ''}:${activeSong.beat_shift || 0}:${beatVersion}`;
  }, [activeIdx, activeSong, activeView, beatVersion, playlist.project_id]);

  const activeBeatMap = activeBeatKey && beatMapState.key === activeBeatKey ? beatMapState.map : null;

  useEffect(() => {
    if (!activeBeatKey || !activeSong || activeIdx < 0) return;
    if (!activeSong.has_beat && !activeSong.beat_path) {
      setBeatMapState({ key: activeBeatKey, map: null });
      return;
    }
    if (beatMapCacheRef.current.has(activeBeatKey)) {
      setBeatMapState({ key: activeBeatKey, map: beatMapCacheRef.current.get(activeBeatKey) ?? null });
      return;
    }
    const controller = new AbortController();
    getBeats(activeIdx, controller.signal)
      .then((map) => {
        if (controller.signal.aborted) return;
        beatMapCacheRef.current.set(activeBeatKey, map);
        setBeatMapState({ key: activeBeatKey, map });
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setBeatMapState({ key: activeBeatKey, map: null });
      });
    return () => controller.abort();
  }, [activeBeatKey, activeIdx, activeSong]);

  const reanalyzeBeats = useCallback(async (opts?: { bpm?: number | null; beat_shift?: number }): Promise<BeatMap | null> => {
    const idx = activeIdxRef.current;
    const targetSong = (playlistRef.current.songs || [])[idx];
    if (idx < 0 || !targetSong) return null;
    const projectId = String(playlistRef.current.project_id ?? 'default');
    const songToken = getSongToken(targetSong);
    setAnalyzingBeats(true);
    let result: BeatMap | null = null;
    const runAnalyze = async () => {
      try {
        if (mediaSyncEpochRef.current > committedMediaSyncEpochRef.current &&
            !await executeSave({ silent: true })) return;
        const syncedIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        const boundSong = playlistRef.current.songs[syncedIdx];
        if (!boundSong || String(playlistRef.current.project_id ?? 'default') !== projectId) return;
        const data = await analyzeBeats(syncedIdx, opts);
        result = data;
        const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        const currentSong = playlistRef.current.songs[currentIdx];
        if (!currentSong || String(playlistRef.current.project_id ?? 'default') !== projectId) return;
        const nextBpm = opts?.bpm !== undefined ? opts.bpm : (data.bpm > 0 ? data.bpm : currentSong.bpm ?? null);
        const nextShift = opts?.beat_shift !== undefined ? opts.beat_shift : (currentSong.beat_shift || 0);
        const nextHasBeat = data.beats.length > 0 || Boolean(currentSong.has_beat);
        const saved = savedPlaylistRef.current;
        if (saved && String(saved.project_id ?? 'default') === projectId) {
          savedPlaylistRef.current = {
            ...saved,
            songs: saved.songs.map((song, sIdx) => (
              (currentSong.song_id ? song.song_id === currentSong.song_id : sIdx === currentIdx)
                ? { ...song, bpm: nextBpm, beat_shift: nextShift }
                : song
            )),
          };
        }
        updateSongAt(currentIdx, song => ({
          ...song,
          bpm: nextBpm,
          beat_shift: nextShift,
          has_beat: nextHasBeat,
        }), false);
        beatMapCacheRef.current.clear();
        setBeatVersion(v => {
          const nextVersion = v + 1;
          const songKey = currentSong.song_id || String(currentIdx);
          const nextKey = `${projectId}:${songKey}:${currentSong.beat_path || ''}:${nextHasBeat ? 1 : 0}:${nextBpm ?? ''}:${nextShift}:${nextVersion}`;
          beatMapCacheRef.current.set(nextKey, data);
          if (activeIdxRef.current === currentIdx) {
            setBeatMapState({ key: nextKey, map: data });
          }
          return nextVersion;
        });
        if (data.bpm > 0) {
          notify(`节拍分析完成 · ${data.bpm.toFixed(1)} BPM`, 'success');
        } else {
          notify('节拍分析完成', 'success');
        }
      } catch (err) {
        notifyError(err instanceof Error ? err.message : '节拍分析失败');
      } finally {
        setAnalyzingBeats(false);
      }
    };
    const queued = saveChainRef.current.then(runAnalyze, runAnalyze);
    saveChainRef.current = queued;
    await queued;
    return result;
  }, [executeSave, notify, notifyError, updateSongAt]);

  const loadSongBeatMap = useCallback(async (songIndex: number): Promise<BeatMap | null> => {
    const current = playlistRef.current;
    const song = (current.songs || [])[songIndex];
    if (!song || (!song.has_beat && !song.beat_path)) return null;
    const projectId = String(current.project_id ?? 'default');
    const songKey = song.song_id || String(songIndex);
    const cacheKey = `${projectId}:${songKey}:${song.beat_path || ''}:${song.has_beat ? 1 : 0}:${song.bpm ?? ''}:${song.beat_shift || 0}:${beatVersion}`;
    if (beatMapCacheRef.current.has(cacheKey)) {
      return beatMapCacheRef.current.get(cacheKey) ?? null;
    }
    try {
      const map = await getBeats(songIndex);
      beatMapCacheRef.current.set(cacheKey, map);
      return map;
    } catch {
      return null;
    }
  }, [beatVersion]);

  const alignSegmentJunction = useCallback(async (junctionSegmentIndex: number): Promise<boolean> => {
    const current = playlistRef.current;
    const fps = current.fps || 60;
    const segments = expandPlaylistSegments(current, fps);
    const segA = segments[junctionSegmentIndex];
    const segB = segments[junctionSegmentIndex + 1];
    if (!segA || !segB || segA.blackAfterFrames > 0) return false;

    const [beatMapA, beatMapB] = await Promise.all([
      loadSongBeatMap(segA.songIndex),
      segB.songIndex === segA.songIndex ? loadSongBeatMap(segA.songIndex) : loadSongBeatMap(segB.songIndex),
    ]);
    if (!beatMapA && !beatMapB) {
      notify('当前交接曲目暂无节拍地图');
      return false;
    }

    const latest = playlistRef.current;
    const songs = latest.songs || [];
    const songA = songs[segA.songIndex];
    const songB = songs[segB.songIndex];
    if (!songA || !songB) return false;

    const clipsA = getEffectiveClips(songA);
    const clipsB = segB.songIndex === segA.songIndex ? clipsA : getEffectiveClips(songB);
    const clipA = clipsA[segA.clipIndex];
    const clipB = clipsB[segB.clipIndex];
    if (!clipA || !clipB) return false;

    const style = segA.overlayAfterFrames > 0 ? segA.overlayAfterStyle : segA.transitionAfterStyle;
    const { aEnd, bStart } = alignJunction(
      clipA,
      clipB,
      beatMapA,
      beatMapB,
      style,
      segA.transitionAfterFrames,
      fps,
    );

    const prevAEnd = parseSec(clipA.end);
    const prevBStart = parseSec(clipB.start);
    const nextAEnd = formatClipSec(aEnd);
    const nextBStart = formatClipSec(bStart);
    if (clipA.end === nextAEnd && clipB.start === nextBStart) {
      notify('该交接点已对齐强拍');
      return true;
    }

    const nextSongs = songs.map((song, idx) => {
      if (idx === segA.songIndex && idx === segB.songIndex) {
        const updated = clipsA.map((c, cIdx) => {
          if (cIdx === segA.clipIndex) return transferClipToken(c, { ...c, end: nextAEnd });
          if (cIdx === segB.clipIndex) return transferClipToken(c, { ...c, start: nextBStart });
          return c;
        });
        return transferSongToken(song, applyClipsToSong(song, updated));
      }
      if (idx === segA.songIndex) {
        const updated = clipsA.map((c, cIdx) =>
          cIdx === segA.clipIndex ? transferClipToken(c, { ...c, end: nextAEnd }) : c,
        );
        return transferSongToken(song, applyClipsToSong(song, updated));
      }
      if (idx === segB.songIndex) {
        const updated = clipsB.map((c, cIdx) =>
          cIdx === segB.clipIndex ? transferClipToken(c, { ...c, start: nextBStart }) : c,
        );
        return transferSongToken(song, applyClipsToSong(song, updated));
      }
      return song;
    });

    const fmtDelta = (d: number) => `${d >= 0 ? '+' : ''}${d.toFixed(2)}s`;
    commitPlaylist({ ...latest, songs: nextSongs }, true);
    notify(
      `已对拍：${songA.title} → ${songB.title}（A尾 ${fmtDelta(aEnd - prevAEnd)} · B头 ${fmtDelta(bStart - prevBStart)}）`,
      'success',
    );
    return true;
  }, [commitPlaylist, formatClipSec, loadSongBeatMap, notify]);

  const alignAllJunctions = useCallback(async (): Promise<number> => {
    const initial = playlistRef.current;
    const fps = initial.fps || 60;
    const segments = expandPlaylistSegments(initial, fps);
    if (segments.length < 2) return 0;

    const uniqueSongIndices = Array.from(new Set(segments.map((s) => s.songIndex)));
    const loadedMaps = await Promise.all(
      uniqueSongIndices.map(async (songIdx) => [songIdx, await loadSongBeatMap(songIdx)] as const),
    );
    const beatMaps = new Map<number, BeatMap | null>(loadedMaps);

    const latest = playlistRef.current;
    const songs = latest.songs || [];
    const clipsBySong = new Map<number, SongClip[]>();
    const getSongClips = (songIdx: number): SongClip[] => {
      let list = clipsBySong.get(songIdx);
      if (!list) {
        list = getEffectiveClips(songs[songIdx]);
        clipsBySong.set(songIdx, list);
      }
      return list;
    };

    let alignedCount = 0;
    let changed = false;

    for (let i = 0; i < segments.length - 1; i++) {
      const segA = segments[i];
      const segB = segments[i + 1];
      if (!segA || !segB || segA.blackAfterFrames > 0) continue;
      const beatMapA = beatMaps.get(segA.songIndex) ?? null;
      const beatMapB = beatMaps.get(segB.songIndex) ?? null;
      if (!beatMapA && !beatMapB) continue;

      const clipsA = getSongClips(segA.songIndex);
      const clipsB = getSongClips(segB.songIndex);
      const clipA = clipsA[segA.clipIndex];
      const clipB = clipsB[segB.clipIndex];
      if (!clipA || !clipB) continue;

      const style = segA.overlayAfterFrames > 0 ? segA.overlayAfterStyle : segA.transitionAfterStyle;
      const { aEnd, bStart } = alignJunction(
        clipA,
        clipB,
        beatMapA,
        beatMapB,
        style,
        segA.transitionAfterFrames,
        fps,
      );

      const nextAEnd = formatClipSec(aEnd);
      const nextBStart = formatClipSec(bStart);
      alignedCount += 1;
      if (clipA.end !== nextAEnd) {
        clipsA[segA.clipIndex] = transferClipToken(clipA, { ...clipA, end: nextAEnd });
        changed = true;
      }
      if (clipB.start !== nextBStart) {
        clipsB[segB.clipIndex] = transferClipToken(clipB, { ...clipB, start: nextBStart });
        changed = true;
      }
    }

    if (alignedCount === 0) {
      notify('没有可对拍的交接（请先确保曲目已生成节拍地图）');
      return 0;
    }

    if (changed) {
      const nextSongs = songs.map((song, idx) => {
        const updatedClips = clipsBySong.get(idx);
        return updatedClips ? transferSongToken(song, applyClipsToSong(song, updatedClips)) : song;
      });
      historyStore.beginTransaction();
      commitPlaylist({ ...latest, songs: nextSongs }, true);
      historyStore.commitTransaction();
    }

    notify(`已完成 ${alignedCount} 处交接对拍`, 'success');
    return alignedCount;
  }, [commitPlaylist, formatClipSec, historyStore, loadSongBeatMap, notify]);

  const updateActiveSongField = useCallback(
    <K extends keyof SongItem>(key: K, value: SongItem[K]) => {
      if (key === 'start' || key === 'end') {
        updateActiveClip((clip) => ({ ...clip, [key]: value }));
        return;
      }
      updateSongAt(activeIdxRef.current, (song) => ({ ...song, [key]: value }));
    },
    [updateActiveClip, updateSongAt],
  );

  const bindMusicSong = useCallback(async (provider: MusicSearchProvider, match: MusicSongMatch, expectedSong: SongItem) => {
    const idx = activeIdxRef.current;
    const song = playlistRef.current.songs[idx];
    if (activeViewRef.current !== 'song' || !song || getSongToken(song) !== getSongToken(expectedSong)) return false;

    if (!songSearchQuery(song)) autoSearchedTokensRef.current.add(getSongToken(song));
    mediaSyncEpochRef.current += 1;
    const sameBinding = provider === 'qq_music'
      ? song.qq_music_id === match.id
      : !song.qq_music_id && song.netease_id === match.id;
    if (!sameBinding) {
      lyricsEpochRef.current += 1;
      pendingLyricsReloadRef.current = true;
      setLyricsLines([]);
      setLoadingLyrics(false);
    }
    updateSongAt(idx, current => ({
      ...current,
      netease_id: provider === 'netease' ? match.id : sameBinding ? current.netease_id : '',
      qq_music_id: provider === 'qq_music' ? match.id : undefined,
      title: match.title,
      artist: match.artist,
      album: match.album,
      cover_url: match.cover_url || (sameBinding ? current.cover_url : ''),
      cover_path: sameBinding ? current.cover_path : '',
      has_cover: sameBinding && current.has_cover,
      ...(!sameBinding ? {
        audio_path: '',
        audio_size_mb: 0,
        lyrics_path: '',
        has_audio: false,
        has_lyrics: false,
      } : {}),
    }));
    return savePlaylist({ successMessage: '已绑定歌曲' });
  }, [savePlaylist, updateSongAt]);

  const setClipVisualEffect = useCallback((value: string) => {
    updateSongAt(activeIdxRef.current, song => applyStagePreset(song, clampedClipIdx, { visual: value }));
  }, [clampedClipIdx, updateSongAt]);

  const commitEditorDrafts = useCallback((drafts: { fx: FxEdit[]; hud: HudDraft[]; stage: StageEdit[] }) => {
    const apply = () => {
      const current = playlistRef.current;
      let next = current;
      for (const edit of drafts.hud) {
        next = patchHud(next, edit.scope, cleanHudParams(edit.params), edit.songToken) ?? next;
      }
      for (const edit of drafts.fx) {
        next = editSongByToken(next, edit.selection, (song, clipIndex) => applyFxToSong(song, clipIndex, edit.preset)) ?? next;
      }
      for (const edit of drafts.stage) {
        next = editSongByToken(next, edit.selection,
          (song, clipIndex) => applyStagePreset(song, clipIndex ?? 0, { [edit.kind]: edit.value })) ?? next;
      }
      if (next !== current) commitPlaylist(next, true);
    };
    saveChainRef.current = saveChainRef.current.then(apply, apply);
  }, [commitPlaylist]);

  const applyFxPreset = useCallback((selection: FxSelection, preset: FxPreset | null) => {
    const patchTarget = (current: PlaylistConfig) =>
      editSongByToken(current, selection, (song, clipIndex) => applyFxToSong(song, clipIndex, preset));
    const save = async () => {
      const current = playlistRef.current;
      const next = patchTarget(current);
      if (!next || !await executeSave({ overridePlaylist: next, successMessage: 'FX 参数已应用', reportError: false })) return false;
      const committed = playlistRef.current === current ? next : patchTarget(playlistRef.current);
      if (committed) commitPlaylist(committed, false, true);
      return true;
    };
    const queued = saveChainRef.current.then(save, save);
    saveChainRef.current = queued;
    return queued;
  }, [commitPlaylist, executeSave]);

  const applyHudStyle = useCallback((scope: HudScope, style: HudStyleParams | null, songToken?: symbol | null) => {
    const cleaned = style ? cleanHudParams(style) : null;
    const normalized = cleaned && Object.keys(cleaned).length > 0 ? cleaned : undefined;
    const patchTarget = (current: PlaylistConfig) => patchHud(current, scope, normalized, songToken ?? null);
    const successMessage =
      scope === 'global'
        ? normalized
          ? '全局卡片样式已应用'
          : '全局卡片样式已恢复默认'
        : normalized
          ? '单曲卡片样式已应用'
          : '已恢复继承全局样式';
    const save = async () => {
      const current = playlistRef.current;
      const next = patchTarget(current);
      if (!next || !await executeSave({ overridePlaylist: next, successMessage, reportError: false })) return false;
      const committed = playlistRef.current === current ? next : patchTarget(playlistRef.current);
      if (committed) commitPlaylist(committed, false, true);
      return true;
    };
    const queued = saveChainRef.current.then(save, save);
    saveChainRef.current = queued;
    return queued;
  }, [commitPlaylist, executeSave]);

  const toggleVisualModifier = useCallback(async (modId: string) => {
    const toggle = (effect: string, mods: string[]) => {
      const selection = stageSelection(effect, mods);
      return {
        visual_effect: selection.visual_effect,
        visual_modifiers: selection.visual_modifiers.includes(modId)
          ? selection.visual_modifiers.filter(mod => mod !== modId) : [...selection.visual_modifiers, modId],
      };
    };
    const next = activeClips.length > 1
      ? updateActiveClip(clip => {
          const before = clip.visual_effect ?? activeSong?.visual_effect ?? 'mv';
          const updated = toggle(before, clip.visual_modifiers ?? activeSong?.visual_modifiers ?? []);
          return {
            ...clip, ...updated,
            visual_effect: before === updated.visual_effect || (!clip.visual_effect && !stageSelection(before).visual_modifiers.length)
              ? clip.visual_effect : updated.visual_effect,
          };
        })
      : updateSongAt(activeIdxRef.current, song => ({ ...song, ...toggle(song.visual_effect, song.visual_modifiers) }));
    if (next) await savePlaylist({ silent: true });
  }, [activeClips.length, activeSong?.visual_effect, activeSong?.visual_modifiers, savePlaylist, updateActiveClip, updateSongAt]);

  const updateIntroField = useCallback(
    (patch: Partial<PlaylistConfig['intro']>, opts?: { recalc?: boolean }) => {
      const prevIntro = playlistRef.current.intro;
      const nextIntro = { ...prevIntro, ...patch };
      if (opts?.recalc && nextIntro.auto_duration !== false) {
        nextIntro.duration = computeAutoIntroDuration(nextIntro.text);
      }
      commitPlaylist({ ...playlistRef.current, intro: nextIntro }, true);
    },
    [commitPlaylist],
  );

  const setIntroBgMode = useCallback(
    (mode: IntroBgMode) => {
      updateIntroField({ bg_mode: mode });
    },
    [updateIntroField],
  );

  const setIndexOrder = useCallback(
    (order: IndexOrder) => {
      commitPlaylist({ ...playlistRef.current, index_order: order }, true);
    },
    [commitPlaylist],
  );

  const updateGlobalTransition = useCallback(
    (patch: Partial<PlaylistConfig['transition']>) => {
      commitPlaylist(
        {
          ...playlistRef.current,
          transition: { ...playlistRef.current.transition, ...patch },
        },
        true,
      );
    },
    [commitPlaylist],
  );

  const updateClipOverlays = useCallback((update: (layers: NonNullable<SongClip['overlays']>) => NonNullable<SongClip['overlays']>) => {
    updateActiveClip(clip => ({ ...clip, overlays: update(clip.overlays ?? []) }));
  }, [updateActiveClip]);

  const updateOutro = useCallback((patch: Partial<NonNullable<PlaylistConfig['outro']>>) => {
    const current = playlistRef.current;
    const outro = current.outro ?? { enabled: false, text: '', duration: 5, clear_tail: 2 };
    commitPlaylist({ ...current, outro: { ...outro, ...patch } }, true);
  }, [commitPlaylist]);

  const addEmptySong = useCallback(async () => {
    mediaSyncEpochRef.current += 1;
    const nextSongs = [...(playlistRef.current.songs || []), createEmptySong()];
    const nextPl = { ...playlistRef.current, songs: nextSongs };
    commitPlaylist(nextPl, true);
    setRackFilter('all');
    const newIdx = nextSongs.length - 1;
    setActiveView('song');
    activeViewRef.current = 'song';
    setActiveIdx(newIdx);
    activeIdxRef.current = newIdx;
    setActiveClipIdx(0);
    setActiveTab('stage');
    activeTabRef.current = 'stage';
    setIsPlaying(false);
    setTrimCurrentSec(0);
    setTrimTotalSec(0);
    setSourceGalleryOpen(false);

    lyricsEpochRef.current += 1;
    setLyricsLines([]);
    setLoadingLyrics(false);
    pendingLyricsReloadRef.current = false;
    const ok = await savePlaylist({ silent: true });
    if (ok) {
      notify('已新增曲目');
    }
  }, [commitPlaylist, notify, savePlaylist]);

  const deleteSong = useCallback(
    async (idx: number) => {
      const songs = playlistRef.current.songs || [];
      const target = songs[idx];
      if (!target) return;
      const deletedTitle = target.title || `Track ${idx + 1}`;
      const deletedToken = songTokenMap.get(target);
      if (deletedToken) {
        autoSearchedTokensRef.current.delete(deletedToken);
        searchEpochByTokenRef.current.delete(deletedToken);
      }
      mediaSyncEpochRef.current += 1;
      setMediaSyncPending(true);
      const prevActive = activeIdxRef.current;
      const nextSongs = songs.filter((_, i) => i !== idx);
      const nextPl = { ...playlistRef.current, songs: nextSongs };
      commitPlaylist(nextPl, true);
      candidateStore.remap((record) => remapIndexRecordOnDelete(record, idx));
      let nextIdx = -1;
      if (nextSongs.length > 0) {
        if (idx < prevActive) nextIdx = prevActive - 1;
        else if (prevActive >= nextSongs.length) nextIdx = nextSongs.length - 1;
        else nextIdx = prevActive;
      }
      setActiveIdx(nextIdx);
      activeIdxRef.current = nextIdx;
      setActiveClipIdx(0);
      setIsPlaying(false);
      setTrimCurrentSec(0);
      setTrimTotalSec(0);
      setSourceGalleryOpen(false);

      if (idx <= prevActive || nextIdx < 0) {
        lyricsEpochRef.current += 1;
        setLyricsLines([]);
        setLoadingLyrics(false);
        pendingLyricsReloadRef.current = nextIdx >= 0;
      }
      notify(`已移除「${deletedTitle}」`, 'info', { showUndo: true });
      const ok = await savePlaylist({
        silent: true,
        cleanupRemoved: false,
      });
      if (ok) {
        if (
          nextIdx >= 0 &&
          pendingLyricsReloadRef.current &&
          mediaSyncEpochRef.current === committedMediaSyncEpochRef.current
        ) {
          pendingLyricsReloadRef.current = false;
          loadLyrics(nextIdx);
        }
      }
    },
    [commitPlaylist, loadLyrics, notify, savePlaylist],
  );

  const reorderSongs = useCallback(
    async (fromIdx: number, toIdx: number) => {
      if (fromIdx === toIdx) return;
      const nextSongs = [...(playlistRef.current.songs || [])];
      if (fromIdx < 0 || fromIdx >= nextSongs.length || toIdx < 0 || toIdx >= nextSongs.length) {
        return;
      }
      mediaSyncEpochRef.current += 1;
      setMediaSyncPending(true);
      setIsPlaying(false);
      const [moved] = nextSongs.splice(fromIdx, 1);
      nextSongs.splice(toIdx, 0, moved);
      let nextActive = activeIdxRef.current;
      if (nextActive === fromIdx) nextActive = toIdx;
      else if (fromIdx < nextActive && toIdx >= nextActive) nextActive -= 1;
      else if (fromIdx > nextActive && toIdx <= nextActive) nextActive += 1;
      const nextPl = { ...playlistRef.current, songs: nextSongs };
      commitPlaylist(nextPl, true);
      candidateStore.remap((record) => remapIndexRecordOnReorder(record, fromIdx, toIdx));
      setActiveIdx(nextActive);
      activeIdxRef.current = nextActive;
      const ok = await savePlaylist({ silent: true });
      if (ok) notify('曲目顺序已更新');
    },
    [commitPlaylist, notify, savePlaylist],
  );

  const setCustomQuery = useCallback((q: string) => {
    const idx = activeIdxRef.current;
    candidateStore.setEntry('queries', idx, q);
  }, [candidateStore]);

  const searchCandidates = useCallback(
    async (idx = activeIdxRef.current) => {
      const song = (playlistRef.current.songs || [])[idx];
      if (!song) return;
      const query = (candidateStore.getSnapshot().queries[idx] ?? songSearchQuery(song)).trim();
      if (!query || getDirectVideoUrl(query)) return;
      const songToken = getSongToken(song);
      autoSearchedTokensRef.current.add(songToken);
      const epoch = (searchEpochByTokenRef.current.get(songToken) || 0) + 1;
      searchEpochByTokenRef.current.set(songToken, epoch);
      setSourceGalleryOpen(true);
      const platform = candidateStore.getSnapshot().platforms[idx] || 'all';
      candidateStore.setEntry('queries', idx, query);
      candidateStore.setEntry('loading', idx, true);
      try {
        const data = await searchCandidatesApi(query, platform, 12);
        const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        if (currentIdx >= 0 && searchEpochByTokenRef.current.get(songToken) === epoch) {
          candidateStore.setEntry('candidates', currentIdx, data.candidates || []);
        }
      } catch {
        const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        if (currentIdx >= 0 && searchEpochByTokenRef.current.get(songToken) === epoch) {
          notifyError('候选检索失败');
        }
      } finally {
        const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        if (currentIdx >= 0 && searchEpochByTokenRef.current.get(songToken) === epoch) {
          candidateStore.setEntry('loading', currentIdx, false);
        }
      }
    },
    [candidateStore, notifyError],
  );

  const scoutCandidates = useCallback(
    async (idx = activeIdxRef.current) => {
      const song = (playlistRef.current.songs || [])[idx];
      if (!song) return;
      const rawQuery = (candidateStore.getSnapshot().queries[idx] ?? '').trim();
      const customQuery = getDirectVideoUrl(rawQuery) ? '' : rawQuery;
      const songToken = getSongToken(song);
      autoSearchedTokensRef.current.add(songToken);
      const epoch = (searchEpochByTokenRef.current.get(songToken) || 0) + 1;
      searchEpochByTokenRef.current.set(songToken, epoch);
      setSourceGalleryOpen(true);
      const platform = candidateStore.getSnapshot().platforms[idx] || 'all';
      candidateStore.setEntry('loading', idx, true);
      try {
        const data = await scoutCandidatesApi({
          index: idx,
          title: song.title,
          artist: song.artist,
          query: customQuery,
          platform,
          limit: 10,
        });
        const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        if (currentIdx >= 0 && searchEpochByTokenRef.current.get(songToken) === epoch) {
          candidateStore.setEntry('candidates', currentIdx, data.candidates || []);
          const modeLabel =
            data.mode?.startsWith('cli_')
              ? `本地订阅 CLI (${data.mode.replace('cli_', '').replace('_vlm', ' 视觉总览')}) 核验完成`
              : data.mode === 'agent_vlm'
                ? 'VLM 导播总览图视觉核验完成'
                : data.mode === 'agent_llm'
                  ? 'LLM 智能排序完成'
                  : '快照动态度与规则核验完成';
          notify(`AI 寻片：${modeLabel}`, 'success');
        }
      } catch (err) {
        const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        if (currentIdx >= 0 && searchEpochByTokenRef.current.get(songToken) === epoch) {
          notifyError(err instanceof Error ? err.message : 'AI 寻片失败');
        }
      } finally {
        const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
        if (currentIdx >= 0 && searchEpochByTokenRef.current.get(songToken) === epoch) {
          candidateStore.setEntry('loading', currentIdx, false);
        }
      }
    },
    [candidateStore, notify, notifyError],
  );

  const openCandidateGallery = useCallback(() => {
    setSourceGalleryOpen(true);
    const idx = activeIdxRef.current;
    if (
      idx >= 0 &&
      candidateStore.getSnapshot().candidates[idx] === undefined &&
      !candidateStore.getSnapshot().loading[idx]
    ) {
      searchCandidates(idx);
    }
  }, [candidateStore, searchCandidates]);

  const setPlatform = useCallback((platform: CandidatePlatform) => {
    const idx = activeIdxRef.current;
    if (!playlistRef.current.songs[idx]) return;
    candidateStore.setEntry('platforms', idx, platform);
    setSourceGalleryOpen(true);
    void searchCandidates(idx);
  }, [candidateStore, searchCandidates]);

  const showCandidateGallery = useMemo(() => {
    if (!activeSong || activeSourceMode !== 'video_url') return false;
    if (sourceGalleryOpen) return true;
    return !activeSong.youtube_url && !activeSong.has_file;
  }, [activeSong, activeSourceMode, sourceGalleryOpen]);

  const sourceCanPlayVideo = useMemo(() => {
    if (!activeSong || !activeMediaUrl) return false;
    const downloadedUrl = activeSong.media_by_source?.video_url?.source_url;
    return activeSourceMode !== 'video_url' || downloadedUrl == null || downloadedUrl === activeSong.youtube_url;
  }, [activeMediaUrl, activeSong, activeSourceMode]);

  const setSourceMode = useCallback(
    async (mode: MediaSourceMode) => {
      if (mode !== 'video_url') setSourceGalleryOpen(false);
      setIsPlaying(false);
      mediaSyncEpochRef.current += 1;
      setMediaSyncPending(true);
      const next = updateSongAt(activeIdxRef.current, (song) => {
        const asset = song.media_by_source?.[mode];
        return {
          ...song,
          media_source: mode,
          file_path: asset?.file_path || '',
          normalized_path: asset?.normalized_path || '',
          has_file: Boolean(asset?.file_path),
          has_normalized: Boolean(asset?.normalized_path),
        };
      });
      setMediaVersion(Date.now());
      if (next) {
        await savePlaylist({ silent: true });
      }
    },
    [savePlaylist, updateSongAt],
  );

  const downloadSingle = useCallback(
    async (idx = activeIdxRef.current, candidateUrl?: string, quality = '1080') => {
      if (idx < 0) return false;
      const playlistAtRequest = playlistRef.current;
      const song = playlistAtRequest.songs[idx];
      if (!song) return false;
      const token = getSongToken(song);
      const ok = await savePlaylist({ silent: true });
      if (!ok) return false;
      const current = playlistRef.current;
      const currentIdx = findSongIndexByToken(current.songs, token);
      if (currentIdx < 0 || current.project_id !== playlistAtRequest.project_id) return false;

      try {
        const data = await downloadSingleApi(currentIdx, true, quality, candidateUrl);
        notify(data.message || '已加入下载队列');
        return true;
      } catch (err) {
        notifyError(err instanceof Error ? err.message : '启动失败');
        return false;
      }
    },
    [notify, notifyError, savePlaylist],
  );

  const downloadAll = useCallback(async () => {
    setShowTools(false);
    const ok = await savePlaylist({ silent: true });
    if (!ok) return;
    try {
      await downloadAllApi(false, '1080');
      notify('已启动全量分流下载');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '已有任务在进行中');
    }
  }, [notify, notifyError, savePlaylist]);

  const adoptCandidate = useCallback(
    async (cand: Pick<CandidateItem, 'url'>, autoDownload = false, quality = '1080') => {
      const idx = activeIdxRef.current;
      const prevSong = playlistRef.current.songs[idx];
      if (!prevSong) return;
      setSourceGalleryOpen(false);
      const next = updateSongAt(idx, song => ({
        ...song,
        youtube_url: cand.url,
        media_source: 'video_url',
      }));
      if (!next) return;
      const ok = await savePlaylist({ silent: true });
      if (!ok) return;
      if (autoDownload) {
        await downloadSingle(idx, undefined, quality);
      } else {
        notify('已保存视频链接');
      }
    },
    [downloadSingle, notify, savePlaylist, updateSongAt],
  );

  const uploadLocalFile = useCallback(
    async (file: File) => {
      const idx = activeIdxRef.current;
      const targetSong = (playlistRef.current.songs || [])[idx];
      if (!file || idx < 0 || !targetSong) return;
      const songToken = getSongToken(targetSong);
      setUploadingLocal(true);
      setIsSaving(true);
      if (dirtyRef.current) {
        setSaveState('dirty');
      }
      const runUpload = async () => {
        try {
          while (mediaSyncEpochRef.current > committedMediaSyncEpochRef.current) {
            const synced = await executeSave({ silent: true });
            if (!synced) return;
            setIsSaving(true);
          }
          const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
          if (currentIdx < 0) return;
          const res = await uploadMediaApi(currentIdx, file);
          setMediaVersion(Date.now());
          if (!dirtyRef.current) {
            await fetchPlaylist();
            notify(`已导入本地视频: ${file.name}`);
          } else {
            const postUploadIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
            if (postUploadIdx < 0) return;
            const next = updateSongAt(
              postUploadIdx,
              (song) => ({
                ...song,
                media_by_source: {
                  ...song.media_by_source,
                  local: { file_path: res.file_path, normalized_path: '' },
                },
                file_path: res.file_path,
                normalized_path: '',
                media_source: 'local',
                has_file: true,
                has_normalized: false,
              }),
              true,
            );
            if (next) {
              const ok = await executeSave({ silent: true });
              if (ok) {
                notify(`已导入本地视频: ${file.name}`);
              }
            }
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : '本地视频导入失败';
          if (dirtyRef.current) {
            setSaveState('error');
            setSaveError(msg);
            notifyError(msg, { persistent: true, showRetry: true });
          } else {
            setSaveState('saved');
            notifyError(msg);
          }
        } finally {
          setUploadingLocal(false);
          setIsSaving(false);
        }
      };
      const queued = saveChainRef.current.then(runUpload, runUpload);
      saveChainRef.current = queued;
      await queued;
    },
    [executeSave, fetchPlaylist, notify, notifyError, updateSongAt],
  );

  const runPreprocess = useCallback(async () => {
    setShowTools(false);
    if (mediaSyncEpochRef.current > committedMediaSyncEpochRef.current) {
      const ok = await savePlaylist({ silent: true });
      if (!ok) return;
    }
    try {
      await runPreprocessApi(false);
      notify('已启动素材预处理');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '已有任务在进行中');
    }
  }, [notify, notifyError, savePlaylist]);

  const analyzeAllVisuals = useCallback(async () => {
    setShowTools(false);
    if (mediaSyncEpochRef.current > committedMediaSyncEpochRef.current) {
      const ok = await savePlaylist({ silent: true });
      if (!ok) return;
    }
    try {
      await analyzeVisualsApi();
      notify('已启动视觉分析与双语歌词');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '已有任务在进行中');
    }
  }, [notify, notifyError, savePlaylist]);

  const syncPlaylist = useCallback(async (taskFinished = false) => {
    const refresh = async () => {
      const saved = savedPlaylistRef.current;
      if (!saved) return;
      try {
        const remote = await fetchPlaylistApi();
        if (savedPlaylistRef.current !== saved ||
            (remote.project_id ?? 'default') !== (saved.project_id ?? 'default')) return;
        const local = playlistRef.current;
        const changes = diffPlaylist(saved, sanitizePlaylistForSave(local));
        const next = rebasePlaylist(changes, local, remote);
        if (!next) return;
        savedPlaylistRef.current = sanitizePlaylistForSave(remote);
        const prevIdx = activeIdxRef.current;
        const prevSong = local.songs[prevIdx];
        const indexMap = transferMatchedTokens(local.songs, next.songs);
        const nextIdx = indexMap.get(prevIdx) ?? Math.min(Math.max(prevIdx, 0), next.songs.length - 1);
        const nextSong = next.songs[nextIdx];
        const sameSong = indexMap.get(prevIdx) === nextIdx && Boolean(prevSong && nextSong);
        if (next.songs.some((song, idx) => song.song_id !== local.songs[idx]?.song_id) ||
            next.songs.length !== local.songs.length) remapCandidateCaches(indexMap);
        if (!equalPlaylistValue(local, next)) commitPlaylist(next, false);
        activeIdxRef.current = nextIdx;
        setActiveIdx(nextIdx);
        if (!sameSong) {
          setActiveClipIdx(0);
          setTrimCurrentSec(0);
          setTrimTotalSec(0);
          setSourceGalleryOpen(false);
        }
        if (taskFinished || !sameSong || prevIdx !== nextIdx || prevSong?.file_path !== nextSong?.file_path ||
            prevSong?.normalized_path !== nextSong?.normalized_path) {
          setMediaVersion(Date.now());
          setIsPlaying(false);
        }
        if (nextIdx >= 0) {
          if (taskFinished || !sameSong || prevIdx !== nextIdx || prevSong?.lyrics_path !== nextSong?.lyrics_path) {
            void loadLyrics(nextIdx);
          }
        } else if (prevIdx >= 0) {
          lyricsEpochRef.current += 1;
          setLyricsLines([]);
          setLoadingLyrics(false);
        }
      } catch {
      }
    };
    const queued = saveChainRef.current.then(refresh, refresh);
    saveChainRef.current = queued;
    await queued;
  }, [commitPlaylist, loadLyrics, remapCandidateCaches]);

  const applyStatus = useCallback((data: StatusState) => {
    statusStore.set(data);
    const isBusy = Boolean(data.is_downloading || data.is_rendering);
    const finished = wasBusyRef.current && !isBusy;
    wasBusyRef.current = isBusy;
    if (finished) void syncPlaylist(true);
  }, [statusStore, syncPlaylist]);

  const openRemotionStudio = useCallback(async () => {
    dismissToast();
    const ok = await savePlaylist({ silent: true });
    if (!ok) return;
    setOpeningStudio(true);
    try {
      const data = await openRemotionStudioApi();
      if (!data.url) throw new Error('Remotion Studio 未返回访问地址');
      notify('Remotion Studio 已就绪');
      return data.url;
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '启动 Studio 失败');
    } finally {
      setOpeningStudio(false);
    }
  }, [dismissToast, notify, notifyError, savePlaylist]);

  const renderRemotionVideo = useCallback(async () => {
    dismissToast();
    const ok = await savePlaylist({ silent: true });
    if (!ok) return;
    try {
      await renderRemotionApi(playlistRef.current.output_sequence_name || null);
      setShowLogs(true);
      notify('已启动 Remotion 1080p60 渲染');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '已有任务在进行中');
    }
  }, [dismissToast, notify, notifyError, savePlaylist]);

  const cancelRemotionRender = useCallback(async () => {
    dismissToast();
    try {
      const data = await cancelRemotionApi();
      notify(data.message || '已发送停止信号');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '停止失败');
    }
  }, [dismissToast, notify, notifyError]);

  const clearLogs = useCallback(async () => {
    try {
      await clearLogsApi();
      statusStore.set({ ...statusStore.getSnapshot(), logs: [] });
    } catch {
    }
  }, [statusStore]);

  const importNetease = useCallback(
    async (url: string, limit: number, append: boolean): Promise<boolean> => {
      const trimmed = url.trim();
      if (!trimmed) return false;
      setImportingNetease(true);
      try {
        const data = await importNeteaseApi(trimmed, limit, append);
        setShowNeteaseModal(false);
        await fetchPlaylist('reset');
        if ((playlistRef.current.songs || []).length > 0) {
          setActiveView('song');
          activeViewRef.current = 'song';
        }
        notify(`已导入 ${data.count} 首歌曲`);
        return true;
      } catch (err) {
        notifyError(err instanceof Error ? err.message : '导入失败');
        return false;
      } finally {
        setImportingNetease(false);
      }
    },
    [fetchPlaylist, notify, notifyError],
  );

  const stopBiliPoll = useCallback(() => {
    biliQrEpochRef.current += 1;
    if (biliPollTimerRef.current !== null) {
      window.clearInterval(biliPollTimerRef.current);
      biliPollTimerRef.current = null;
    }
  }, []);

  const fetchBiliStatus = useCallback(async () => {
    try {
      const data = await fetchBiliStatusApi();
      setBiliUser(data);
      return data;
    } catch {
      return null;
    }
  }, []);

  const generateBiliQr = useCallback(async () => {
    stopBiliPoll();
    const epoch = biliQrEpochRef.current;
    if (!biliModalOpenRef.current) return;
    setBiliQrLoading(true);
    setBiliQrUrl('');
    setBiliQrMessage('正在生成二维码...');
    try {
      const data = await generateBiliQrApi();
      if (biliQrEpochRef.current !== epoch || !biliModalOpenRef.current) return;
      setBiliQrUrl(data.url);
      setBiliQrMessage('请使用手机 B 站 App 扫码');
      const qrKey = data.qrcode_key;
      biliPollTimerRef.current = window.setInterval(async () => {
        if (biliQrEpochRef.current !== epoch || !biliModalOpenRef.current) {
          stopBiliPoll();
          return;
        }
        try {
          const pData = await pollBiliQrApi(qrKey);
          if (biliQrEpochRef.current !== epoch || !biliModalOpenRef.current) return;
          if (pData.status === 'scanned') {
            setBiliQrMessage('已扫码，请在手机端确认');
          } else if (pData.status === 'success') {
            stopBiliPoll();
            setBiliQrMessage('登录成功');
            await fetchBiliStatus();
            notify('B站登录成功');
          } else if (pData.status === 'expired') {
            stopBiliPoll();
            setBiliQrMessage('二维码已过期，请刷新');
          }
        } catch {
        }
      }, 2000);
    } catch (err) {
      if (biliQrEpochRef.current !== epoch || !biliModalOpenRef.current) return;
      setBiliQrMessage(err instanceof Error ? err.message : '生成失败');
    } finally {
      if (biliQrEpochRef.current === epoch) {
        setBiliQrLoading(false);
      }
    }
  }, [fetchBiliStatus, notify, stopBiliPoll]);

  const openBiliModal = useCallback(async () => {
    setShowTools(false);
    biliModalOpenRef.current = true;
    setShowBiliModal(true);
    const st = await fetchBiliStatus();
    if (!biliModalOpenRef.current) return;
    if (!st?.logged_in) {
      generateBiliQr();
    }
  }, [fetchBiliStatus, generateBiliQr]);

  const closeBiliModal = useCallback(() => {
    biliModalOpenRef.current = false;
    stopBiliPoll();
    setBiliQrLoading(false);
    setShowBiliModal(false);
  }, [stopBiliPoll]);

  const logoutBili = useCallback(async () => {
    try {
      await logoutBiliApi();
      await fetchBiliStatus();
      generateBiliQr();
      notify('已退出 B 站登录');
    } catch {
    }
  }, [fetchBiliStatus, generateBiliQr, notify]);

  const fetchCoverVideoStatus = useCallback(async () => {
    try {
      const data = await fetchCoverVideoStatusApi();
      setCoverVideoStatus(data);
    } catch {
      return;
    }
  }, []);

  const renderCoverVideo = useCallback(
    async (idx: number, mode: 'video' | 'audio' = 'video') => {
      const targetSong = (playlistRef.current.songs || [])[idx];
      if (idx < 0 || !targetSong) return;
      const songToken = getSongToken(targetSong);
      if (mediaSyncEpochRef.current > committedMediaSyncEpochRef.current) {
        const ok = await savePlaylist({ silent: true });
        if (!ok) return;
      }
      const currentIdx = findSongIndexByToken(playlistRef.current.songs || [], songToken);
      if (currentIdx < 0) return;
      try {
        const data = await renderCoverVideoApi(currentIdx, mode, mode === 'video');
        notify(data.message || '已加入封面合成队列');
      } catch (err) {
        notifyError(err instanceof Error ? err.message : '启动封面合成失败');
      }
    },
    [notify, notifyError, savePlaylist],
  );

  const getPlaylistRevision = useCallback(() => playlistRevisionRef.current, []);

  const reloadPlaylist = useCallback(async () => {
    await fetchPlaylist('preserve');
  }, [fetchPlaylist]);

  const applyPlaylistPatch = useCallback(
    (
      changes: PlaylistChanges,
      successMessage?: string,
      options?: { alreadySavedRevision?: string },
    ) => {
      const current = playlistRef.current;
      const songsById = new Map((current.songs || []).map(song => [song.song_id ?? '', song]));
      const nextOrder = changes.order?.length
        ? changes.order.filter(id => songsById.has(id))
        : (current.songs || []).map(song => song.song_id ?? '');
      const remaining = (current.songs || [])
        .map(song => song.song_id ?? '')
        .filter(id => !nextOrder.includes(id));
      const finalOrder = [...nextOrder, ...remaining];
      const nextSongs = finalOrder
        .map(id => songsById.get(id))
        .filter((song): song is SongItem => Boolean(song))
        .map(song => {
          const patch = song.song_id ? changes.songs?.[song.song_id] : undefined;
          return patch ? ({ ...song, ...patch } as SongItem) : song;
        });
      const nextPlaylist: PlaylistConfig = {
        ...current,
        ...(changes.fields as Partial<PlaylistConfig>),
        songs: nextSongs,
      };
      if (options?.alreadySavedRevision) {
        playlistRevisionRef.current = options.alreadySavedRevision;
        savedPlaylistRef.current = sanitizePlaylistForSave(nextPlaylist);
        commitPlaylist(nextPlaylist, false, true);
        setDirty(false);
        setSaveState('saved');
      } else {
        commitPlaylist(nextPlaylist, true, true);
        if (isPublicDemo) {
          void savePlaylistApi(nextPlaylist).catch(() => {});
        }
      }
      if (successMessage) {
        notify(successMessage, 'success', { showUndo: true });
      }
    },
    [commitPlaylist, notify],
  );

  const fetchAgentCfg = useCallback(async () => {
    try {
      const data = await fetchAgentConfigApi();
      setAgentCfg(data);
    } catch {
      return;
    }
  }, []);

  const updateShowAgentModal = useCallback((v: boolean) => {
    if (!v) {
      agentEpochRef.current += 1;
    }
    setShowAgentModal(v);
  }, []);

  const openAgentModal = useCallback(async () => {
    setShowTools(false);
    const epoch = (agentEpochRef.current += 1);
    await fetchAgentCfg();
    if (agentEpochRef.current !== epoch) return;
    setShowAgentModal(true);
  }, [fetchAgentCfg]);

  const saveAgentCfg = useCallback(
    async (payload: {
      provider_mode?: AgentProviderMode;
      base_url?: string;
      api_key?: string;
      clear_api_key?: boolean;
      model?: string;
      vision_enabled?: boolean;
      style_preference?: AgentStylePreference;
    }): Promise<boolean> => {
      setSavingAgentCfg(true);
      try {
        const data = await saveAgentConfigApi(payload);
        setAgentCfg(data);
        notify('AI 寻片引擎配置已保存', 'success');
        return true;
      } catch (err) {
        notifyError(err instanceof Error ? err.message : '保存失败');
        return false;
      } finally {
        setSavingAgentCfg(false);
      }
    },
    [notify, notifyError],
  );

  const aiPrepareSingle = useCallback(
    async (idx = activeIdxRef.current, quality = '1080', overwriteMv = false, overwriteClips = false) => {
      if (idx < 0) return false;
      const playlistAtRequest = playlistRef.current;
      const song = playlistAtRequest.songs[idx];
      if (!song) return false;
      const token = getSongToken(song);
      const ok = await savePlaylist({ silent: true });
      if (!ok) return false;
      const current = playlistRef.current;
      const currentIdx = findSongIndexByToken(current.songs, token);
      if (currentIdx < 0 || current.project_id !== playlistAtRequest.project_id) return false;
      try {
        const data = await aiPrepareSingleApi(currentIdx, quality, overwriteMv, overwriteClips);
        notify(data.message || '已加入 AI 备料队列');
        return true;
      } catch (err) {
        notifyError(err instanceof Error ? err.message : '启动 AI 备料失败');
        return false;
      }
    },
    [notify, notifyError, savePlaylist],
  );

  const aiPrepareAll = useCallback(
    async (quality = '1080', overwriteMv = false, overwriteClips = false) => {
      setShowTools(false);
      setShowAgentModal(false);
      const ok = await savePlaylist({ silent: true });
      if (!ok) return;
      try {
        await aiPrepareAllApi(quality, overwriteMv, overwriteClips);
        notify('已启动全歌单 AI 一键智能备料');
      } catch (err) {
        notifyError(err instanceof Error ? err.message : '已有任务在进行中');
      }
    },
    [notify, notifyError, savePlaylist],
  );

  useEffect(() => {
    if (
      !fullEdit &&
      activeView === 'song' &&
      activeTab === 'source' &&
      activeIdx >= 0 &&
      activeSourceMode === 'video_url' &&
      activeSong &&
      songSearchQuery(activeSong) &&
      !activeSong.youtube_url &&
      !activeSong.has_file
    ) {
      const songToken = getSongToken(activeSong);
      if (
        !autoSearchedTokensRef.current.has(songToken) &&
        candidateStore.getSnapshot().candidates[activeIdx] === undefined &&
        !candidateStore.getSnapshot().loading[activeIdx]
      ) {
        searchCandidates(activeIdx);
      }
    }
  }, [activeIdx, activeSong, activeSourceMode, activeTab, activeView, candidateStore, fullEdit, searchCandidates]);

  useEffect(() => {
    fetchPlaylist('restore').catch(() => {});
    if (externalAdaptersEnabled && !isPublicDemo) {
      fetchBiliStatus();
    }
    fetchCoverVideoStatus();
    fetchAgentCfg();
    const events = isPublicDemo ? null : new EventSource('/api/events');
    if (events) {
      events.onopen = () => { void syncPlaylist(); };
      events.onmessage = event => {
        try {
          applyStatus(JSON.parse(event.data));
        } catch {
          // ignore malformed status frame
        }
      };
      const onPlaylistChanged = () => { void syncPlaylist(); };
      events.addEventListener('playlist-changed', onPlaylistChanged);
      events.addEventListener('playlist_changed', onPlaylistChanged);
      const forwardJobEvent = (type: string) => (event: Event) => {
        const msg = event as MessageEvent<string>;
        let parsed: unknown = msg.data;
        try {
          parsed = JSON.parse(msg.data);
        } catch {
          // keep raw payload
        }
        window.dispatchEvent(new CustomEvent('mrv-job-event', { detail: { type, data: parsed } }));
      };
      for (const evtType of ['job_status', 'step_progress', 'approval_required', 'trace']) {
        events.addEventListener(evtType, forwardJobEvent(evtType));
      }
    }
    return () => {
      events?.close();
      biliModalOpenRef.current = false;
      agentEpochRef.current += 1;
      stopBiliPoll();
      clearToastTimer();
    };
  }, [applyStatus, clearToastTimer, fetchAgentCfg, fetchBiliStatus, fetchCoverVideoStatus, fetchPlaylist, stopBiliPoll, syncPlaylist]);

  useEffect(() => {
    const onKeydown = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented || e.key !== 'Escape') return;
      agentEpochRef.current += 1;
      if (showBiliModal) closeBiliModal();
      setShowNeteaseModal(false);
      setShowAgentModal(false);
      setShowTools(false);
      setShowLogs(false);
    };

    window.addEventListener('keydown', onKeydown);
    return () => {
      window.removeEventListener('keydown', onKeydown);
    };
  }, [closeBiliModal, showBiliModal]);

  const value = useMemo<StudioStoreContextValue>(() => ({
    hydrated,
    theme,
    toggleTheme,
    playlist,
    statusStore,
    historyStore,
    dirty,
    saveState,
    saveError,
    isSaving,
    openingStudio,
    rackFilter,
    setRackFilter,
    activeView,
    activeIdx,
    fullEdit,
    setFullEdit,
    activeTab,
    setActiveTab,
    sequenceInspectorTab,
    setSequenceInspectorTab,
    activeClipIdx: clampedClipIdx,
    fxSelection,
    activeSongToken,
    mediaVersion,
    beatVersion,
    mediaSyncPending,
    filteredSongs,
    activeSong,
    activeClips,
    activeClip,
    activeMediaUrl,
    activeAudioUrl,
    activePlaybackUrl,
    activeSourceMode,
    totalDurationStr,
    readyCount,
    missingCount,
    introPageCount,
    playback,
    trimTotalSec,
    isPlaying,
    trimLoopPlaying,
    setTrimLoopPlaying,
    lyricsLines,
    loadingLyrics,
    activeBeatMap,
    analyzingBeats,
    showLogs,
    setShowLogs,
    showTools,
    setShowTools,
    toast,
    dismissToast,
    notify,
    notifyError,
    videoRef,
    selectSong,
    selectIntro,
    stepTrack,
    setSequenceName,
    savePlaylist,
    retrySave,
    undo,
    redo,
    beginHistoryTransaction,
    commitHistoryTransaction,
    addEmptySong,
    deleteSong,
    reorderSongs,
    switchTrimClip,
    addTrimClip,
    removeTrimClip,
    setTrimPoint,
    nudgeTrim,
    setScrubPoint,
    setSequenceClipPoint,
    setSongAudioOverlap,
    setSongAudioFade,
    setClipReason,
    setClipReasonMode,
    setClipReasonTiming,
    stampClipReasonTiming,
    onVideoLoaded,
    setFallbackDuration,
    onVideoTimeUpdate,
    onFxTimeUpdate: setTrimCurrentSec,
    onVideoPlayState,
    togglePlay,
    seekTo,
    seekBy,
    nudgeLyricsOffset,
    resetLyricsOffset,
    alignLyricToCurrent,
    refetchLyrics,
    importLocalLyrics: syncLyrics,
    syncLyricsToMv,
    syncingLyricsMv,
    reanalyzeBeats,
    alignSegmentJunction,
    alignAllJunctions,
    updateActiveSongField,
    bindMusicSong,
    setClipVisualEffect,
    commitEditorDrafts,
    applyFxPreset,
    applyHudStyle,
    toggleVisualModifier,
    updateIntroField,
    setIntroBgMode,
    setIndexOrder,
    updateGlobalTransition,
    updateOutro,
    updateClipOverlays,
    candidateStore,
    setCustomQuery,
    sourceGalleryOpen,
    setSourceGalleryOpen,
    openCandidateGallery,
    setPlatform,
    searchCandidates,
    scoutCandidates,
    showCandidateGallery,
    sourceCanPlayVideo,
    setSourceMode,
    adoptCandidate,
    uploadingLocal,
    uploadLocalFile,
    downloadSingle,
    downloadAll,
    runPreprocess,
    analyzeAllVisuals,
    openRemotionStudio,
    renderRemotionVideo,
    cancelRemotionRender,
    clearLogs,
    showNeteaseModal,
    setShowNeteaseModal,
    importingNetease,
    importNetease,
    biliUser,
    showBiliModal,
    biliQrLoading,
    biliQrUrl,
    biliQrMessage,
    openBiliModal,
    closeBiliModal,
    generateBiliQr,
    logoutBili,
    coverVideoStatus,
    renderCoverVideo,
    getPlaylistRevision,
    reloadPlaylist,
    applyPlaylistPatch,
    showAgentModal,
    setShowAgentModal: updateShowAgentModal,
    agentCfg,
    savingAgentCfg,
    openAgentModal,
    saveAgentCfg,
    aiPrepareSingle,
    aiPrepareAll,
  }), [
    hydrated,
    theme,
    toggleTheme,
    playlist,
    statusStore,
    historyStore,
    dirty,
    saveState,
    saveError,
    isSaving,
    openingStudio,
    rackFilter,
    activeView,
    activeIdx,
    fullEdit,
    activeTab,
    sequenceInspectorTab,
    clampedClipIdx,
    fxSelection,
    activeSongToken,
    mediaVersion,
    beatVersion,
    mediaSyncPending,
    filteredSongs,
    activeSong,
    activeClips,
    activeClip,
    activeMediaUrl,
    activeAudioUrl,
    activePlaybackUrl,
    activeSourceMode,
    totalDurationStr,
    readyCount,
    missingCount,
    introPageCount,
    playback,
    trimTotalSec,
    isPlaying,
    trimLoopPlaying,
    lyricsLines,
    loadingLyrics,
    activeBeatMap,
    analyzingBeats,
    showLogs,
    showTools,
    toast,
    dismissToast,
    notify,
    notifyError,
    selectSong,
    selectIntro,
    stepTrack,
    setSequenceName,
    savePlaylist,
    retrySave,
    undo,
    redo,
    beginHistoryTransaction,
    commitHistoryTransaction,
    addEmptySong,
    deleteSong,
    reorderSongs,
    switchTrimClip,
    addTrimClip,
    removeTrimClip,
    setTrimPoint,
    nudgeTrim,
    setScrubPoint,
    setSequenceClipPoint,
    setSongAudioOverlap,
    setSongAudioFade,
    setClipReason,
    setClipReasonMode,
    setClipReasonTiming,
    stampClipReasonTiming,
    onVideoLoaded,
    setFallbackDuration,
    onVideoTimeUpdate,
    setTrimCurrentSec,
    onVideoPlayState,
    togglePlay,
    seekTo,
    seekBy,
    nudgeLyricsOffset,
    resetLyricsOffset,
    alignLyricToCurrent,
    refetchLyrics,
    syncLyricsToMv,
    syncingLyricsMv,
    syncLyrics,
    reanalyzeBeats,
    alignSegmentJunction,
    alignAllJunctions,
    updateActiveSongField,
    bindMusicSong,
    setClipVisualEffect,
    commitEditorDrafts,
    applyFxPreset,
    applyHudStyle,
    toggleVisualModifier,
    updateIntroField,
    setIntroBgMode,
    setIndexOrder,
    updateGlobalTransition,
    updateOutro,
    updateClipOverlays,
    candidateStore,
    setCustomQuery,
    sourceGalleryOpen,
    openCandidateGallery,
    setPlatform,
    searchCandidates,
    scoutCandidates,
    showCandidateGallery,
    sourceCanPlayVideo,
    setSourceMode,
    adoptCandidate,
    uploadingLocal,
    uploadLocalFile,
    downloadSingle,
    downloadAll,
    runPreprocess,
    analyzeAllVisuals,
    openRemotionStudio,
    renderRemotionVideo,
    cancelRemotionRender,
    clearLogs,
    showNeteaseModal,
    importingNetease,
    importNetease,
    biliUser,
    showBiliModal,
    biliQrLoading,
    biliQrUrl,
    biliQrMessage,
    openBiliModal,
    closeBiliModal,
    generateBiliQr,
    logoutBili,
    coverVideoStatus,
    renderCoverVideo,
    getPlaylistRevision,
    reloadPlaylist,
    applyPlaylistPatch,
    showAgentModal,
    updateShowAgentModal,
    agentCfg,
    savingAgentCfg,
    openAgentModal,
    saveAgentCfg,
    aiPrepareSingle,
    aiPrepareAll,
  ]);

  return (
    <StudioStoreContext.Provider value={value}>
      {children}
    </StudioStoreContext.Provider>
  );
}

export function useStudioStore(): StudioStoreContextValue {
  const ctx = useContext(StudioStoreContext);
  if (!ctx) {
    throw new Error('useStudioStore must be used inside StudioProvider');
  }
  return ctx;
}

export function usePlaybackTime(): number {
  const { playback } = useStudioStore();
  return useSyncExternalStore(playback.subscribe, playback.getSnapshot);
}

export function useStudioStatus(): StatusState {
  const { statusStore } = useStudioStore();
  return useSyncExternalStore(statusStore.subscribe, statusStore.getSnapshot);
}

export function useHistoryState(): HistoryState {
  const { historyStore } = useStudioStore();
  return useSyncExternalStore(historyStore.subscribe, historyStore.getSnapshot);
}

export function useActiveCandidates() {
  const { activeIdx, activeSong, candidateStore } = useStudioStore();
  const { candidates, platforms, queries, loading } = useSyncExternalStore(
    candidateStore.subscribe,
    candidateStore.getSnapshot,
  );
  const activeCandidates = candidates[activeIdx] || [];
  return {
    activeCandidates,
    activePlatform: platforms[activeIdx] || 'all',
    customQuery: queries[activeIdx] ?? (activeSong ? songSearchQuery(activeSong) : ''),
    loadingCandidates: Boolean(loading[activeIdx]),
    lockedCandidate: activeCandidates.find((candidate) => candidate.url === activeSong?.youtube_url) ?? null,
  };
}
