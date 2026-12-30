import type { SongItem as GeneratedSongItem } from './generated';

export type {
  HudStyleParams,
  IntroConfig,
  PaletteConfig,
  PlaylistConfig,
  ResolutionConfig,
  SongClip,
  TransitionConfig,
} from './generated';

export type { BeatHighlight, BeatKeyInfo, BeatMap } from '../../../remotion/src/types';
export type { IndexOrder } from '../../../remotion/src/utils/indexOrder';

export const RUNTIME_SONG_FIELDS = [
  'has_file',
  'file_size_mb',
  'has_cover',
  'has_normalized',
  'has_pre_rendered',
  'has_lyrics',
  'has_beat',
  'has_audio',
  'audio_size_mb',
  'detected_bpm',
  'camelot_key',
  'musical_key',
] as const;

export type RuntimeSongField = (typeof RUNTIME_SONG_FIELDS)[number];

export type MediaSourceMode = 'auto' | 'video_url' | 'netease_cover' | 'local';
export type EffectiveSourceMode = 'video_url' | 'netease_cover' | 'local';
export type ReasonMode = 'auto' | 'manual';
export type ShadowBoostMode = 'auto' | 'normal' | 'strong';
export type IntroBgMode = 'black' | 'blur_first_song' | 'image';

export type AudioTransitionStyle =
  | 'inherit'
  | 'auto'
  | 'equal_power'
  | 'echo_out'
  | 'filter_sweep'
  | 'bass_swap'
  | 'beat_cut';

export const AUDIO_TRANSITION_OPTIONS: Array<{
  value: Exclude<AudioTransitionStyle, 'inherit'>;
  label: string;
  short: string;
  legacy?: true;
}> = [
  { value: 'equal_power', label: '交叉淡化 (Equal-Power)', short: 'EQ-PWR' },
  { value: 'beat_cut', label: '强拍硬切 (Beat Cut)', short: 'CUT' },
  { value: 'bass_swap', label: '低频互换 (Bass Swap)', short: 'BASS' },
  { value: 'auto', label: '智能匹配 (Auto)', short: 'AUTO', legacy: true },
  { value: 'echo_out', label: '回声拖尾 (Echo Out)', short: 'ECHO', legacy: true },
  { value: 'filter_sweep', label: '扫频融合 (Filter Sweep)', short: 'SWEEP', legacy: true },
];

export function getAudioTransitionOptions(current: AudioTransitionStyle) {
  return AUDIO_TRANSITION_OPTIONS.filter(option => !option.legacy || option.value === current);
}

export type TransitionStyle =
  | 'inherit'
  | 'cross_dissolve'
  | 'light_leak'
  | 'light_leak_neon'
  | 'whip_pan'
  | 'curtain_split'
  | 'blur_slide'
  | 'zoom_blur'
  | 'cross_zoom'
  | 'color_flood'
  | 'cover_match'
  | 'title_mask'
  | 'lyric_glow'
  | 'dip_to_black'
  | 'flash_white'
  | 'flip'
  | 'none';

export type VisualEffectMode =
  | 'mv'
  | 'fluid'
  | 'cover'
  | 'lyric_stage';

export type VisualModifierId =
  | 'beat_pulse' | 'float_3d' | 'glitch' | 'retro_crt' | 'vinyl_sleeve'
  | 'spectrum_terrain' | 'background_particles' | 'flow_lyrics' | 'waveform_aura' | 'cyber_hud' | 'grid_background'
  | 'radial_spectrum' | 'led_vu_matrix' | 'neon_ribbons';

export interface DetectedBright {
  index?: boolean;
  reason?: boolean;
  bottom?: boolean;
  [key: string]: unknown;
}

export interface SongRuntimeFields {
  has_file?: boolean;
  file_size_mb?: number;
  has_cover?: boolean;
  has_normalized?: boolean;
  has_pre_rendered?: boolean;
  has_lyrics?: boolean;
  has_beat?: boolean;
  has_audio?: boolean;
  audio_size_mb?: number;
  detected_bpm?: number | null;
  camelot_key?: string;
  musical_key?: string;
}

export type SongItem = GeneratedSongItem &
  SongRuntimeFields & {
    detected_bright: DetectedBright;
  };

export interface StatusState {
  is_downloading: boolean;
  is_rendering: boolean;
  queue_count: number;
  current_song: string;
  logs: string[];
  progress_percent: number;
}

export interface LyricWord {
  start: number;
  end: number;
  text: string;
}

export interface LyricLine {
  time: number;
  end?: number;
  orig: string;
  trans?: string;
  text?: string;
  words?: LyricWord[];
}

export interface LyricsResponse {
  netease_id?: string;
  lyrics_path?: string;
  title?: string;
  artist?: string;
  has_translation?: boolean;
  has_word_timing?: boolean;
  lines: LyricLine[];
}

export type CandidatePlatform = 'all' | 'bilibili' | 'youtube';

export type MusicSearchProvider = 'netease' | 'qq_music';

export interface MusicSongMatch {
  id: string;
  title: string;
  artist: string;
  album: string;
  cover_url?: string;
}

export interface CandidateItem {
  id: string;
  title: string;
  uploader: string;
  duration_str: string;
  url: string;
  thumbnail: string;
  platform: 'bilibili' | 'youtube';
  scout_score?: number;
  scout_tag?: string;
  scout_reason?: string;
  recommended?: boolean;
}

export type AgentStylePreference = 'official_first' | 'allow_live' | 'allow_amv';
export type AgentProviderMode = 'api';

export interface AgentConfig {
  configured: boolean;
  provider_mode?: AgentProviderMode;
  api_only?: boolean;
  base_url: string;
  api_key_masked: string;
  model: string;
  vision_enabled: boolean;
  style_preference: AgentStylePreference;
  style_preferences?: AgentStylePreference[];
}

export interface BiliStatus {
  logged_in: boolean;
  uname: string;
  is_vip: boolean;
  vip_label: string;
}

export interface BiliQrGenerateResponse {
  qrcode_key: string;
  url: string;
}

export interface BiliQrPollResponse {
  status: 'waiting' | 'scanned' | 'expired' | 'success' | 'error';
  message: string;
  user?: BiliStatus;
}

export interface CoverVideoStatus {
  provider: 'local' | 'external';
  external_configured: boolean;
}

export type EnergyCurve = 'build_up' | 'chill_wave' | 'peak_middle';

export type JobStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'WAITING_APPROVAL'
  | 'RETRYING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  | 'INTERRUPTED';

export interface DirectorPlanRequest {
  instruction?: string;
  energy_curve?: EnergyCurve;
  target_duration_sec?: number | null;
  project_id?: string;
  idempotency_key?: string;
}

export interface DirectorPlanResponse {
  job_id: string;
  status: JobStatus | string;
  project_id?: string;
  kind?: string;
  message?: string;
}

export interface JobStepRecord {
  step_id?: string;
  step_name: string;
  step_index?: number;
  status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'REPAIRED' | 'FALLBACK' | 'FAILED' | 'SKIPPED' | string;
  attempt?: number;
  duration_ms?: number | null;
  error_message?: string | null;
  output_json?: unknown;
}

export interface JobRecord {
  job_id: string;
  project_id?: string;
  kind: string;
  status: JobStatus | string;
  progress?: number;
  approval_token?: string | null;
  error_code?: string | null;
  error_message?: string | null;
  created_at?: string;
  started_at?: string | null;
  finished_at?: string | null;
  updated_at?: string;
  steps?: JobStepRecord[];
  trace?: AiTraceSnapshot | null;
}

export interface JobApproveRequest {
  approval_token: string;
  expected_revision?: string;
  selected_song_ids?: string[];
}

export interface JobApproveResponse {
  status: string;
  job_id?: string;
  revision?: string;
  applied_song_ids?: string[];
  message?: string;
}

export interface MetricsSummary {
  jobs?: Record<string, unknown>;
  llm?: Record<string, unknown>;
  latency_ms?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface AiTraceStep {
  step: string;
  status: 'succeeded' | 'repaired' | 'fallback' | 'failed';
  latency_ms: number;
  summary: string;
}

export interface AiTraceMetrics {
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost_usd: number;
  total_latency_ms: number;
  schema_valid: boolean;
  qa_passed: boolean;
  repair_attempts: number;
  fallback_mode: string;
}

export interface AiTraceSnapshot {
  trace_id: string;
  job_id?: string;
  mode: 'live' | 'replay';
  workflow: 'playlist_director' | 'contact_sheet_scout';
  approval_status?: 'waiting_approval' | 'approved' | 'rejected';
  approval_token?: string;
  steps: AiTraceStep[];
  metrics: AiTraceMetrics;
  artifact: {
    before_order?: string[];
    after_order?: string[];
    patch_diff?: {
      project_id: string;
      fields: Record<string, unknown>;
      songs: Record<string, Record<string, unknown>>;
      previous_order?: string[];
      order?: string[];
    };
    qa_report?: Record<string, unknown>;
    contact_sheet_url?: string;
    token_saving_vs_12_images_pct?: number;
    candidates?: CandidateItem[];
  };
}

export type SaveState = 'saved' | 'dirty' | 'error';
export type ActiveView = 'song' | 'intro';
export type WorkspaceTab = 'source' | 'trim' | 'stage' | 'cue' | 'overlays';
export type SequenceInspectorTab = 'clip' | 'stage' | 'cue';
export type RackFilter = 'all' | 'missing';
export type ThemeMode = 'light' | 'dark';

export interface ToastState {
  message: string;
  kind: 'info' | 'error' | 'success';
  persistent: boolean;
  showRetry: boolean;
  showUndo?: boolean;
}

export const TRANSITION_OPTIONS: Array<{ value: string; label: string; legacy?: true }> = [
  { value: 'cross_dissolve', label: '交叉叠化 (Fade)' },
  { value: 'none', label: '直切 (Cut)' },
  { value: 'blur_slide', label: '模糊滑入 (Blur Slide)' },
  { value: 'light_leak', label: '漏光 (Light Leak)' },
  { value: 'dip_to_black', label: '淡入黑场 (Dip to Black)' },
  { value: 'lyric_glow', label: '歌词发光 (Lyric Glow)' },
  { value: 'light_leak_neon', label: '霓虹漏光 (Neon Light Leak)', legacy: true },
  { value: 'whip_pan', label: '甩镜横移 (Whip Pan)', legacy: true },
  { value: 'curtain_split', label: '帷幕拉开 (Curtain)', legacy: true },
  { value: 'zoom_blur', label: '缩放模糊 (Zoom Blur)', legacy: true },
  { value: 'cross_zoom', label: '交叉变焦 (Cross Zoom)', legacy: true },
  { value: 'color_flood', label: '主色涌入 (Color Flood)', legacy: true },
  { value: 'cover_match', label: '封面形变 (Cover Match)', legacy: true },
  { value: 'title_mask', label: '歌名遮罩 (Title Mask)', legacy: true },
  { value: 'flash_white', label: '闪白 (Flash White)', legacy: true },
  { value: 'flip', label: '3D 翻转 (Flip)', legacy: true },
];

export function getVideoTransitionOptions(current: string) {
  const options = TRANSITION_OPTIONS.filter(option => !option.legacy || option.value === current);
  if (current !== 'inherit' && !options.some(option => option.value === current)) {
    options.push({ value: current, label: current, legacy: true });
  }
  return options.map(({ value, label, legacy }) => ({
    value,
    label: legacy ? `${label} · 旧设置` : label,
  }));
}

export const VISUAL_EFFECT_OPTIONS: Array<{ value: VisualEffectMode; label: string }> = [
  { value: 'mv', label: 'MV' },
  { value: 'fluid', label: '流体背景' },
  { value: 'cover', label: '封面' },
  { value: 'lyric_stage', label: '侧立封面 + 歌词' },
];

export const VISUAL_MODIFIER_OPTIONS: Array<{ id: VisualModifierId; label: string; code: string }> = [
  { id: 'beat_pulse', label: '鼓点脉冲', code: 'BEAT' },
  { id: 'float_3d', label: '3D 悬浮', code: '3D' },
  { id: 'glitch', label: '赛博故障', code: 'GLITCH' },
  { id: 'retro_crt', label: '复古胶片', code: 'CRT' },
  { id: 'vinyl_sleeve', label: '封面叠黑胶', code: 'VINYL' },
  { id: 'spectrum_terrain', label: '频谱地形', code: 'TERRAIN' },
  { id: 'background_particles', label: '背景粒子', code: 'DUST' },
  { id: 'flow_lyrics', label: '流光歌词', code: 'FLOW' },
  { id: 'waveform_aura', label: '波形', code: 'WAVE' },
  { id: 'cyber_hud', label: '频谱', code: 'FFT' },
  { id: 'grid_background', label: '网格化背景', code: 'GRID' },
  { id: 'radial_spectrum', label: '环形频谱', code: 'RING' },
  { id: 'led_vu_matrix', label: '工业电平矩阵', code: 'VU' },
  { id: 'neon_ribbons', label: '霓虹音浪丝带', code: 'RIBBON' },
];
