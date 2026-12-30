import { isPublicDemo, publicDemoResponse } from './publicDemo';
import { AUDIO_TRANSITIONS_UPDATED } from '../../../remotion/src/utils/audioTransitions';
import type { PlaylistChanges } from '../state/playlistChanges';
import {
  RUNTIME_SONG_FIELDS,
  type AgentConfig,
  type AgentProviderMode,
  type AgentStylePreference,
  type AiTraceSnapshot,
  type BeatMap,
  type BiliQrGenerateResponse,
  type BiliQrPollResponse,
  type BiliStatus,
  type CandidateItem,
  type CandidatePlatform,
  type CoverVideoStatus,
  type DirectorPlanRequest,
  type DirectorPlanResponse,
  type JobApproveRequest,
  type JobApproveResponse,
  type JobRecord,
  type LyricsResponse,
  type MetricsSummary,
  type MusicSongMatch,
  type MusicSearchProvider,
  type PlaylistConfig,
  type SongItem,
} from '../types/studio';

export const externalAdaptersEnabled = import.meta.env.VITE_MRV_EXTERNAL_ADAPTERS === '1';

export class ApiError extends Error {
  status: number;
  payload: unknown;

  constructor(status: number, message: string, payload: unknown = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

export function extractErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const rec = data as Record<string, unknown>;
    if (typeof rec.detail === 'string' && rec.detail.trim()) return rec.detail;
    if (typeof rec.message === 'string' && rec.message.trim()) return rec.message;
  }
  return fallback;
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await (isPublicDemo ? publicDemoResponse(url, init) : fetch(url, init));
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, extractErrorMessage(data, `HTTP ${res.status}`), data);
  }
  return data as T;
}

export interface PreviewWaveform {
  duration: number;
  bin_seconds: number;
  bins: [min: number, max: number, rms: number | null][];
}

export async function loadPreviewWaveform(index: number, signal: AbortSignal): Promise<PreviewWaveform | null> {
  const response = await requestJson<(PreviewWaveform | { duration: number; peaks: number[] }) | null>(
    `/api/waveform/${index}`, { signal },
  );
  if (!response || !Number.isFinite(response.duration) || response.duration <= 0) return null;
  if ('bins' in response && Array.isArray(response.bins) && response.bin_seconds > 0) return response;
  if ('peaks' in response && Array.isArray(response.peaks) && response.peaks.length) {
    return {
      duration: response.duration,
      bin_seconds: response.duration / response.peaks.length,
      bins: response.peaks.map(peak => [-peak, peak, null]),
    };
  }
  return null;
}

export function normalizeSong(raw: Partial<SongItem>): SongItem {
  return {
    ...raw,
    title: raw.title ?? '未命名曲目',
    artist: raw.artist ?? '',
    album: raw.album ?? '',
    netease_id: raw.netease_id ?? '',
    youtube_url: raw.youtube_url ?? '',
    media_source: raw.media_source ?? 'auto',
    start: raw.start ?? '0:00',
    end: raw.end ?? '0:30',
    clips: Array.isArray(raw.clips) ? raw.clips : [],
    file_path: raw.file_path ?? '',
    audio_path: raw.audio_path ?? '',
    normalized_path: raw.normalized_path ?? '',
    cover_url: raw.cover_url ?? '',
    cover_path: raw.cover_path ?? '',
    reason: raw.reason ?? '',
    reason_mode: raw.reason_mode === 'manual' ? 'manual' : 'auto',
    reason_timings: Array.isArray(raw.reason_timings) ? raw.reason_timings : [],
    transition_style: raw.transition_style ?? 'inherit',
    audio_transition: raw.audio_transition ?? 'inherit',
    visual_effect: raw.visual_effect ?? 'auto',
    visual_modifiers: Array.isArray(raw.visual_modifiers) ? raw.visual_modifiers : [],
    display_index: raw.display_index ?? null,
    lyrics_path: raw.lyrics_path ?? '',
    lyrics_offset: Number(raw.lyrics_offset) || 0,
    lyrics_enabled: raw.lyrics_enabled !== false,
    beat_path: raw.beat_path ?? '',
    bpm: raw.bpm ?? null,
    beat_shift: Number(raw.beat_shift) || 0,
    palette: raw.palette ?? null,
    shadow_boost: raw.shadow_boost ?? 'auto',
    detected_bright: raw.detected_bright && typeof raw.detected_bright === 'object' ? raw.detected_bright : {},
  };
}

export function normalizePlaylist(raw: Partial<PlaylistConfig>): PlaylistConfig {
  return {
    ...raw,
    output_sequence_name: raw.output_sequence_name ?? '音乐推荐合辑',
    resolution: raw.resolution ?? { width: 1920, height: 1080 },
    fps: Number(raw.fps) || 60,
    index_order: raw.index_order === 'desc' ? 'desc' : 'asc',
    intro: raw.intro ?? {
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
      ...raw.transition,
    },
    songs: Array.isArray(raw.songs) ? raw.songs.map(normalizeSong) : [],
  };
}

export function sanitizePlaylistForSave(playlist: PlaylistConfig): PlaylistConfig {
  const runtimeSet = new Set<string>(RUNTIME_SONG_FIELDS);
  const cleanedPlaylist = { ...playlist } as PlaylistConfig & { revision?: unknown };
  delete cleanedPlaylist.revision;
  return {
    ...cleanedPlaylist,
    songs: (playlist.songs || []).map((song) => {
      const cleaned: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(song)) {
        if (!runtimeSet.has(k)) {
          cleaned[k] = v;
        }
      }
      return cleaned as unknown as SongItem;
    }),
  };
}

export async function fetchPlaylistApi(): Promise<PlaylistConfig> {
  const data = await requestJson<Partial<PlaylistConfig>>('/api/playlist');
  return normalizePlaylist(data);
}

export async function savePlaylistApi(
  playlist: PlaylistConfig,
  opts?: { cleanupRemoved?: boolean; changes?: PlaylistChanges; expectedRevision?: string },
): Promise<{ status: string; message?: string; deleted_files?: string[]; revision?: string }> {
  return requestJson<{ status: string; message?: string; deleted_files?: string[]; revision?: string }>('/api/playlist', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(opts?.changes ? { changes: opts.changes } : { data: sanitizePlaylistForSave(playlist) }),
      ...(opts?.cleanupRemoved ? { cleanup_removed: true } : {}),
      ...(opts?.expectedRevision !== undefined ? { expected_revision: opts.expectedRevision } : {}),
    }),
  });
}

export async function patchSong(
  songId: string,
  patch: Record<string, unknown>,
  expectedRevision?: string,
): Promise<{ status: string; song: SongItem; revision: string }> {
  const res = await requestJson<{ status: string; song: Partial<SongItem>; revision: string }>(
    `/api/songs/${encodeURIComponent(songId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        patch,
        ...(expectedRevision !== undefined ? { expected_revision: expectedRevision } : {}),
      }),
    },
  );
  return {
    ...res,
    song: normalizeSong(res.song),
  };
}

export async function clearLogsApi(): Promise<{ status: string }> {
  return requestJson<{ status: string }>('/api/logs/clear', { method: 'POST' });
}

export interface SystemFont {
  family: string;
  label: string;
  chinese: boolean;
}

/** Fonts installed on the computer running the workstation, which is also the one that renders the MP4. */
export async function loadSystemFonts(): Promise<SystemFont[]> {
  return (await requestJson<{ fonts: SystemFont[] }>('/api/fonts')).fonts;
}

export async function fetchLyricsApi(idx: number): Promise<LyricsResponse> {
  return requestJson<LyricsResponse>(`/api/lyrics/${idx}`);
}

export async function getBeats(index: number, signal?: AbortSignal): Promise<BeatMap | null> {
  try {
    return await requestJson<BeatMap>(`/api/beats/${index}`, signal ? { signal } : undefined);
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      return null;
    }
    throw err;
  }
}

export async function analyzeBeats(
  index: number,
  opts?: { bpm?: number | null; beat_shift?: number },
): Promise<BeatMap> {
  return requestJson<BeatMap>(`/api/beats/${index}/analyze`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(opts ?? {}),
  });
}

export async function refetchLyricsApi(idx: number): Promise<LyricsResponse> {
  return requestJson<LyricsResponse>(`/api/lyrics/${idx}`, { method: 'POST' });
}

export interface SyncLyricsMvResponse extends LyricsResponse {
  mode: 'offset' | 'warp';
  offset: number;
  lyrics_offset: number;
  std: number;
  audio_path?: string;
}

export async function syncLyricsToMvApi(idx: number): Promise<SyncLyricsMvResponse> {
  return requestJson<SyncLyricsMvResponse>(`/api/lyrics/${idx}/sync-mv`, { method: 'POST' });
}

export function importLocalLyricsApi(projectId: string, songId: string, file: File) {
  const form = new FormData();
  form.append('project_id', projectId);
  form.append('song_id', songId);
  form.append('file', file);
  return requestJson<LyricsResponse>('/api/lyrics/import/local', { method: 'POST', body: form });
}

export async function searchCandidatesApi(
  query: string,
  platform: CandidatePlatform,
  limit = 12,
): Promise<{ status: string; candidates: CandidateItem[] }> {
  const params = new URLSearchParams({
    query,
    platform,
    limit: String(limit),
  });
  return requestJson<{ status: string; candidates: CandidateItem[] }>(
    `/api/candidates?${params.toString()}`,
  );
}

export function searchMusicSongs(provider: MusicSearchProvider, query: string, signal: AbortSignal) {
  const params = new URLSearchParams({ query });
  return requestJson<{ songs: MusicSongMatch[] }>(`/api/${provider}/search?${params}`, { signal });
}

export function resolveMusicLinkApi(url: string, signal: AbortSignal) {
  const params = new URLSearchParams({ url });
  return requestJson<{ provider: MusicSearchProvider; song: MusicSongMatch }>(`/api/music/resolve?${params}`, { signal });
}

export function fetchNeteaseCoverApi(id: string, signal: AbortSignal) {
  return requestJson<{ cover_url: string }>(`/api/netease/cover/${encodeURIComponent(id)}`, { signal });
}

export async function uploadMediaApi(
  idx: number,
  file: File,
): Promise<{ status: string; file_path: string }> {
  const fd = new FormData();
  fd.append('file', file);
  return requestJson<{ status: string; file_path: string }>(`/api/upload_media/${idx}`, {
    method: 'POST',
    body: fd,
  });
}

export async function downloadSingleApi(
  idx: number,
  force = true,
  quality = '1080',
  candidateUrl?: string,
): Promise<{ status: string; message?: string; queue_count?: number }> {
  return requestJson(candidateUrl ? '/api/download_candidate' : '/api/download_single', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ index: idx, force, quality, candidate_url: candidateUrl }),
  });
}

export async function downloadAllApi(
  force = false,
  quality = '1080',
): Promise<{ status: string; message?: string }> {
  return requestJson('/api/download_all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force, quality }),
  });
}

export async function runPreprocessApi(
  force = false,
): Promise<{ status: string; message?: string }> {
  return requestJson('/api/preprocess', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force }),
  });
}

export async function analyzeVisualsApi(): Promise<{ status: string }> {
  return requestJson('/api/analyze_visuals', { method: 'POST' });
}

export async function openRemotionStudioApi(): Promise<{ status: string; url: string }> {
  return requestJson('/api/remotion/studio', { method: 'POST' });
}

export async function renderRemotionApi(
  outputName: string | null,
): Promise<{ status: string; message?: string }> {
  return requestJson('/api/remotion/render', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ output_name: outputName }),
  });
}

export async function cancelRemotionApi(): Promise<{ status: string; message?: string }> {
  return requestJson('/api/remotion/cancel', { method: 'POST' });
}

export function fetchProjectsApi() {
  return requestJson<{ active: string; projects: { id: string; name: string }[] }>('/api/projects');
}

export function createProjectApi(name: string, duplicate: boolean) {
  return requestJson('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, duplicate }),
  });
}

export function activateProjectApi(id: string) {
  return requestJson(`/api/projects/${encodeURIComponent(id)}/activate`, { method: 'POST' });
}

export function deleteProjectApi(id: string) {
  return requestJson(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function importProjectsApi(urls: string[], limit: number) {
  return requestJson('/api/projects/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ urls, limit }),
  });
}

export async function importNeteaseApi(
  url: string,
  limit: number,
  append: boolean,
): Promise<{ status: string; count: number; playlist_name?: string }> {
  return requestJson('/api/netease', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url, limit, append }),
  });
}

export function fetchYoutubeCookiesApi() {
  return requestJson<{ configured: boolean }>('/api/youtube/cookies');
}

export function importYoutubeCookiesApi(file: File) {
  const form = new FormData();
  form.append('file', file);
  return requestJson<{ configured: boolean }>('/api/youtube/cookies', { method: 'POST', body: form });
}

export async function fetchBiliStatusApi(): Promise<BiliStatus> {
  return requestJson<BiliStatus>('/api/bilibili/status');
}

export async function generateBiliQrApi(): Promise<BiliQrGenerateResponse> {
  return requestJson<BiliQrGenerateResponse>('/api/bilibili/qr/generate', { method: 'POST' });
}

export async function pollBiliQrApi(qrcodeKey: string): Promise<BiliQrPollResponse> {
  return requestJson<BiliQrPollResponse>(
    `/api/bilibili/qr/poll?qrcode_key=${encodeURIComponent(qrcodeKey)}`,
  );
}

export async function logoutBiliApi(): Promise<{ status: string }> {
  return requestJson('/api/bilibili/logout', { method: 'POST' });
}

export async function fetchCoverVideoStatusApi(): Promise<CoverVideoStatus> {
  return requestJson<CoverVideoStatus>('/api/cover-video/status');
}

export async function renderCoverVideoApi(
  index: number,
  mode: 'video' | 'audio' = 'video',
  force = true,
): Promise<{ status: string; message?: string; queue_count?: number }> {
  return requestJson('/api/cover-video/render', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ index, mode, force }),
  });
}

export async function fetchDemoTraceApi(
  workflow: 'playlist_director' | 'contact_sheet_scout',
): Promise<AiTraceSnapshot> {
  return requestJson<AiTraceSnapshot>(`/api/demo/trace/${encodeURIComponent(workflow)}`);
}

export async function planDirectorApi(payload: DirectorPlanRequest): Promise<DirectorPlanResponse> {
  return requestJson<DirectorPlanResponse>('/api/director/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function fetchJobsApi(limit = 20): Promise<{ jobs: JobRecord[] }> {
  return requestJson<{ jobs: JobRecord[] }>(`/api/jobs?limit=${encodeURIComponent(String(limit))}`);
}

export async function fetchJobApi(jobId: string): Promise<JobRecord> {
  return requestJson<JobRecord>(`/api/jobs/${encodeURIComponent(jobId)}`);
}

export async function fetchJobTraceApi(jobId: string): Promise<AiTraceSnapshot> {
  return requestJson<AiTraceSnapshot>(`/api/jobs/${encodeURIComponent(jobId)}/trace`);
}

export async function approveJobApi(
  jobId: string,
  payload: JobApproveRequest,
): Promise<JobApproveResponse> {
  return requestJson<JobApproveResponse>(`/api/jobs/${encodeURIComponent(jobId)}/approve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function rejectJobApi(
  jobId: string,
  payload?: { approval_token?: string; reason?: string },
): Promise<{ status: string; job_id?: string }> {
  return requestJson<{ status: string; job_id?: string }>(`/api/jobs/${encodeURIComponent(jobId)}/reject`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload ?? {}),
  });
}

export async function cancelJobApi(jobId: string): Promise<{ status: string; job_id?: string }> {
  return requestJson<{ status: string; job_id?: string }>(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
  });
}

export async function resumeJobApi(jobId: string): Promise<{ status: string; job_id?: string }> {
  return requestJson<{ status: string; job_id?: string }>(`/api/jobs/${encodeURIComponent(jobId)}/resume`, {
    method: 'POST',
  });
}

export async function fetchMetricsApi(): Promise<MetricsSummary> {
  return requestJson<MetricsSummary>('/api/metrics');
}

export async function uploadOverlayAsset(file: File): Promise<{
  kind: 'image' | 'gif' | 'video';
  path: string;
  media_duration: number | null;
}> {
  const body = new FormData();
  body.append('file', file);
  return requestJson('/api/overlay-assets', { method: 'POST', body });
}

export async function renderAudioTransitions(force = false) {
  const result = await requestJson<{
    status: string;
    rendered: number;
    cached: number;
    total_assets: number;
    junctions: Array<{
      junction_index: number;
      outgoing_song_id: string;
      incoming_song_id: string;
      requested: string;
      resolved_mode: string;
      out_bpm?: number | null;
      in_bpm?: number | null;
      out_key?: string | null;
      in_key?: string | null;
    }>;
  }>('/api/audio-transitions/render', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force }),
  });
  window.dispatchEvent(new Event(AUDIO_TRANSITIONS_UPDATED));
  return result;
}

export async function fetchAgentConfigApi(): Promise<AgentConfig> {
  return requestJson<AgentConfig>('/api/agent/config');
}

export async function saveAgentConfigApi(payload: {
  provider_mode?: AgentProviderMode;
  base_url?: string;
  api_key?: string;
  clear_api_key?: boolean;
  model?: string;
  vision_enabled?: boolean;
  style_preference?: AgentStylePreference;
}): Promise<AgentConfig> {
  return requestJson<AgentConfig>('/api/agent/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, provider_mode: 'api' }),
  });
}

export async function scoutCandidatesApi(payload: {
  index?: number;
  title?: string;
  artist?: string;
  query?: string;
  platform?: CandidatePlatform;
  limit?: number;
}): Promise<{
  status: string;
  candidates: CandidateItem[];
  mode: string;
  agent_configured: boolean;
}> {
  return requestJson('/api/candidates/scout', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export async function aiPrepareSingleApi(
  index: number,
  quality = '1080',
  overwriteMv = false,
  overwriteClips = false,
): Promise<{ status: string; message?: string; queue_count?: number }> {
  return requestJson('/api/ai_prepare/single', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      index,
      quality,
      overwrite_mv: overwriteMv,
      overwrite_clips: overwriteClips,
    }),
  });
}

export async function aiPrepareAllApi(
  quality = '1080',
  overwriteMv = false,
  overwriteClips = false,
): Promise<{ status: string; message?: string }> {
  return requestJson('/api/ai_prepare/all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quality,
      overwrite_mv: overwriteMv,
      overwrite_clips: overwriteClips,
    }),
  });
}
