import type { AgentConfig, AiTraceSnapshot, CandidateItem, PlaylistConfig, SongItem } from '../types/studio';

export const isPublicDemo = import.meta.env.VITE_MRV_PUBLIC_DEMO === '1';

const STORAGE_KEY = 'mrv_public_demo_playlist_v2';
const AGENT_CFG_KEY = 'mrv_public_demo_agent_cfg_v1';
const DEMO_BASE = `${import.meta.env.BASE_URL}demo/`;

export function demoAssetUrl(relPath: string | undefined): string {
  if (!relPath) return '';
  if (/^https?:\/\//i.test(relPath) || relPath.startsWith('data:') || relPath.startsWith('blob:')) {
    return relPath;
  }
  return `${DEMO_BASE}${relPath.replace(/^\/+/, '')}`;
}

export function resetPublicDemoPlaylist(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
}

const DEFAULT_DEMO_AGENT_CFG: AgentConfig = {
  configured: true,
  provider_mode: 'api',
  api_only: true,
  base_url: 'https://api.openai.com/v1',
  api_key_masked: 'demo-••••-replay',
  model: 'gpt-4o-mini',
  vision_enabled: true,
  style_preference: 'official_first',
  style_preferences: ['official_first', 'allow_live', 'allow_amv'],
};

function readDemoAgentConfig(): AgentConfig {
  try {
    const raw = localStorage.getItem(AGENT_CFG_KEY);
    if (raw) return { ...DEFAULT_DEMO_AGENT_CFG, ...JSON.parse(raw), provider_mode: 'api', api_only: true };
  } catch {
    // ignore
  }
  return { ...DEFAULT_DEMO_AGENT_CFG };
}

function writeDemoAgentConfig(patch: Partial<AgentConfig> & { api_key?: string; clear_api_key?: boolean }): AgentConfig {
  const current = readDemoAgentConfig();
  const next: AgentConfig = {
    ...current,
    provider_mode: 'api',
    api_only: true,
    base_url: typeof patch.base_url === 'string' && patch.base_url.trim() ? patch.base_url.trim() : current.base_url,
    model: typeof patch.model === 'string' && patch.model.trim() ? patch.model.trim() : current.model,
    vision_enabled: patch.vision_enabled ?? current.vision_enabled,
    style_preference: patch.style_preference ?? current.style_preference,
    api_key_masked: patch.clear_api_key
      ? ''
      : patch.api_key?.trim()
        ? `${patch.api_key.trim().slice(0, 4)}••••${patch.api_key.trim().slice(-2)}`
        : current.api_key_masked,
    configured: patch.clear_api_key ? false : true,
  };
  try {
    localStorage.setItem(AGENT_CFG_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

const jsonCache = new Map<string, Promise<unknown>>();

async function fetchDemoJson<T>(relPath: string): Promise<T | null> {
  const url = demoAssetUrl(relPath);
  if (!jsonCache.has(url)) {
    jsonCache.set(
      url,
      fetch(url)
        .then(res => (res.ok ? res.json() : null))
        .catch(() => null),
    );
  }
  return (await jsonCache.get(url)) as T | null;
}

const DEMO_HARMONY_DEFAULTS: Record<string, { detected_bpm: number; camelot_key: string; musical_key: string }> = {
  'demo-signal-horizon': { detected_bpm: 120, camelot_key: '8B', musical_key: 'C major' },
  'demo-amber-transit': { detected_bpm: 124, camelot_key: '8B', musical_key: 'C major' },
  'demo-midnight-telemetry': { detected_bpm: 128, camelot_key: '9B', musical_key: 'G major' },
};

const DEMO_SYSTEM_FONTS = [
  { family: 'PingFang SC', label: '苹方 (PingFang SC)', chinese: true },
  { family: 'Hiragino Sans GB', label: '冬青黑体 (Hiragino Sans GB)', chinese: true },
  { family: 'Songti SC', label: '宋体 (Songti SC)', chinese: true },
  { family: 'Kaiti SC', label: '楷体 (Kaiti SC)', chinese: true },
  { family: 'Archivo', label: 'Archivo', chinese: false },
  { family: 'Space Grotesk', label: 'Space Grotesk', chinese: false },
  { family: 'Space Mono', label: 'Space Mono', chinese: false },
  { family: 'Georgia', label: 'Georgia', chinese: false },
];

function enrichDemoPlaylist(pl: PlaylistConfig): PlaylistConfig {
  return {
    ...pl,
    songs: (pl.songs || []).map((song) => {
      const defaults = song.song_id ? DEMO_HARMONY_DEFAULTS[song.song_id] : undefined;
      if (!defaults) return song;
      return {
        ...song,
        detected_bpm: song.detected_bpm ?? defaults.detected_bpm,
        camelot_key: song.camelot_key || defaults.camelot_key,
        musical_key: song.musical_key || defaults.musical_key,
      };
    }),
  };
}

async function readPlaylist(): Promise<PlaylistConfig> {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return enrichDemoPlaylist(JSON.parse(saved) as PlaylistConfig);
  } catch {
    // ignore storage errors
  }
  const bundled = await fetchDemoJson<PlaylistConfig>('playlist.json');
  if (bundled) return enrichDemoPlaylist(structuredClone(bundled));
  return {
    project_id: 'demo',
    output_sequence_name: 'MRV-02 Telemetry Showcase (CC0)',
    resolution: { width: 1920, height: 1080 },
    fps: 60,
    index_order: 'asc',
    intro: {
      enabled: false,
      text: '',
      auto_duration: true,
      duration: 6,
      bg_mode: 'blur_first_song',
      bg_image: '',
    },
    transition: {
      video_style: 'blur_slide',
      video_duration: 0.6,
      audio_duration: 1.0,
      video_beats: 1.0,
      audio_beats: 2.0,
      bass_swap: false,
      audio_style: 'bass_swap',
      sfx: 'none',
    },
    songs: [],
  };
}

function savePlaylistToStorage(data: PlaylistConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // ignore quota failures
  }
}

function demoSlugForSong(song: SongItem | undefined, index: number): string {
  const fromPath = (song?.beat_path || song?.audio_path || song?.lyrics_path || '')
    .split('/')
    .pop()
    ?.replace(/\.(json|mp3|wav)$/i, '');
  if (fromPath) return fromPath;
  const fallbackIdx = Math.max(1, Math.min(3, index + 1));
  return `track-${fallbackIdx}`;
}

function parseJsonBody(init?: RequestInit): Record<string, unknown> {
  if (!init?.body || typeof init.body !== 'string') return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function hydrateTraceUrls(trace: AiTraceSnapshot): AiTraceSnapshot {
  const cloned = structuredClone(trace);
  if (cloned.artifact?.contact_sheet_url) {
    cloned.artifact.contact_sheet_url = demoAssetUrl(cloned.artifact.contact_sheet_url);
  }
  if (Array.isArray(cloned.artifact?.candidates)) {
    cloned.artifact.candidates = cloned.artifact.candidates.map(cand => ({
      ...cand,
      thumbnail: cand.thumbnail ? demoAssetUrl(cand.thumbnail) : '',
    }));
  }
  return cloned;
}

export async function publicDemoResponse(url: string, init?: RequestInit): Promise<Response> {
  const path = url.split('?')[0];
  const method = (init?.method ?? 'GET').toUpperCase();

  if (path === '/api/playlist') {
    if (method === 'GET') {
      return Response.json(await readPlaylist());
    }
    const body = parseJsonBody(init);
    if (body.data && typeof body.data === 'object') {
      savePlaylistToStorage(body.data as PlaylistConfig);
    }
    return Response.json({ status: 'ok', revision: `demo-${Date.now()}` });
  }

  const patchSongMatch = path.match(/^\/api\/songs\/(.+)$/);
  if (method === 'PATCH' && patchSongMatch) {
    const songId = decodeURIComponent(patchSongMatch[1]);
    const body = parseJsonBody(init);
    const patch = (body.patch && typeof body.patch === 'object' ? body.patch : {}) as Record<string, unknown>;
    const playlist = await readPlaylist();
    const songs = playlist.songs || [];
    const idx = songs.findIndex(s => s.song_id === songId);
    const updated = idx >= 0 ? { ...songs[idx], ...patch } : ({ song_id: songId, ...patch } as SongItem);
    if (idx >= 0) {
      songs[idx] = updated;
      savePlaylistToStorage({ ...playlist, songs });
    }
    return Response.json({ status: 'ok', song: updated, revision: `demo-${Date.now()}` });
  }

  const demoTraceMatch = path.match(/^\/api\/demo\/trace\/(playlist_director|contact_sheet_scout)$/);
  if (method === 'GET' && demoTraceMatch) {
    const wf = demoTraceMatch[1];
    const rel = wf === 'playlist_director' ? 'traces/director_replay.json' : 'traces/scout_replay.json';
    const trace = await fetchDemoJson<AiTraceSnapshot>(rel);
    if (trace) return Response.json(hydrateTraceUrls(trace));
    return Response.json({
      trace_id: `trc_fallback_${wf}`,
      mode: 'replay',
      workflow: wf,
      steps: [],
      metrics: {
        prompt_tokens: 0,
        completion_tokens: 0,
        estimated_cost_usd: 0,
        total_latency_ms: 0,
        schema_valid: true,
        qa_passed: true,
        repair_attempts: 0,
        fallback_mode: 'static_empty',
      },
      artifact: {},
    });
  }

  const lyricsMatch = path.match(/^\/api\/lyrics\/(\d+)(?:\/sync-mv)?$/);
  if (lyricsMatch) {
    const idx = Number(lyricsMatch[1]);
    const playlist = await readPlaylist();
    const song = playlist.songs?.[idx];
    const slug = demoSlugForSong(song, idx);
    const data = await fetchDemoJson<Record<string, unknown>>(`lyrics/${slug}.json`);
    const base = data ?? { lines: [] };
    if (path.endsWith('/sync-mv')) {
      return Response.json({
        ...base,
        mode: 'offset',
        offset: 0,
        lyrics_offset: song?.lyrics_offset ?? 0,
        std: 0.04,
      });
    }
    return Response.json(base);
  }

  const beatsMatch = path.match(/^\/api\/beats\/(\d+)(\/analyze)?$/);
  if (beatsMatch) {
    const idx = Number(beatsMatch[1]);
    const playlist = await readPlaylist();
    const song = playlist.songs?.[idx];
    const slug = demoSlugForSong(song, idx);
    const beatMap = await fetchDemoJson<Record<string, unknown>>(`beats/${slug}.json`);
    if (beatMap) {
      const body = method === 'POST' ? parseJsonBody(init) : {};
      const nextBpm = typeof body.bpm === 'number' && Number.isFinite(body.bpm) ? body.bpm : beatMap.bpm;
      return Response.json({ ...beatMap, bpm: nextBpm });
    }
    return Response.json({
      version: 1,
      source: '',
      source_mtime_ns: 0,
      source_size: 0,
      duration: 20,
      bpm: song?.bpm ?? 120,
      bpm_confidence: 1,
      beats: [],
      downbeats: [],
      beats_per_bar: 4,
      strength: [],
      phrases: [],
      bar_energy: [],
      drops: [],
      breaks: [],
      highlights: [],
      key: null,
    });
  }

  const waveformMatch = path.match(/^\/api\/waveform\/(\d+)$/);
  if (method === 'GET' && waveformMatch) {
    const idx = Number(waveformMatch[1]);
    const playlist = await readPlaylist();
    const song = playlist.songs?.[idx];
    const slug = demoSlugForSong(song, idx);
    const wf = await fetchDemoJson<Record<string, unknown>>(`waveforms/${slug}.json`);
    return Response.json(wf ?? { duration: 20, bin_seconds: 0.02, bins: [] });
  }

  if (path === '/api/candidates/scout' || path === '/api/candidates') {
    const trace = await fetchDemoJson<AiTraceSnapshot>('traces/scout_replay.json');
    const hydrated = trace ? hydrateTraceUrls(trace) : null;
    const candidates: CandidateItem[] = hydrated?.artifact?.candidates ?? [];
    return Response.json({
      status: 'ok',
      candidates,
      mode: 'replay',
      agent_configured: true,
      trace: hydrated,
    });
  }

  if (path === '/api/ai_prepare/single' || path === '/api/ai_prepare/all') {
    return Response.json({
      status: 'queued',
      mode: 'replay',
      message: '在线演示模式：已加载脱敏 AI Director / Scout 规划轨迹回放',
      queue_count: 0,
    });
  }

  if (path === '/api/audio-transitions/render') {
    return Response.json({
      status: 'ok',
      rendered: 0,
      cached: 2,
      total_assets: 2,
      junctions: [
        {
          junction_index: 0,
          outgoing_song_id: 'demo-signal-horizon',
          incoming_song_id: 'demo-amber-transit',
          requested: 'bass_swap',
          resolved_mode: 'bass_swap',
          out_bpm: 120,
          in_bpm: 124,
          out_key: '8B',
          in_key: '8B',
        },
        {
          junction_index: 1,
          outgoing_song_id: 'demo-amber-transit',
          incoming_song_id: 'demo-midnight-telemetry',
          requested: 'filter_sweep',
          resolved_mode: 'filter_sweep',
          out_bpm: 124,
          in_bpm: 128,
          out_key: '8B',
          in_key: '9B',
        },
      ],
    });
  }

  if (path === '/api/status') {
    return Response.json({
      is_downloading: false,
      is_rendering: false,
      queue_count: 0,
      current_song: '',
      logs: [
        '[DEMO] Loaded 3 original CC0 tracks with offline MIR beatmaps & 48kHz PCM WAV transitions.',
        '[DEMO] Click [AI DIRECTOR] in the top island to inspect & apply the AI planning trace.',
      ],
      progress_percent: 0,
    });
  }

  if (path === '/api/projects') {
    const playlist = await readPlaylist();
    return Response.json({ active: 'demo', projects: [{ id: 'demo', name: playlist.output_sequence_name }] });
  }

  if (path === '/api/cover-video/status') {
    return Response.json({ provider: 'local', external_configured: false });
  }

  if (path === '/api/cover-video/render') {
    return Response.json({
      status: 'queued',
      mode: 'replay',
      message: '在线演示模式已内置 CC0 封面舞台音轨，可直接实时预览',
      queue_count: 0,
    });
  }

  if (path === '/api/agent/config') {
    if (method === 'POST') {
      const body = parseJsonBody(init);
      return Response.json(writeDemoAgentConfig(body as Partial<AgentConfig> & { api_key?: string; clear_api_key?: boolean }));
    }
    return Response.json(readDemoAgentConfig());
  }

  if (path === '/api/director/plan' && method === 'POST') {
    const trace = await fetchDemoJson<AiTraceSnapshot>('traces/director_replay.json');
    return Response.json({
      job_id: trace?.job_id ?? 'job_demo_director_01',
      status: 'WAITING_APPROVAL',
      project_id: 'demo',
      kind: 'playlist_director',
      message: '在线演示模式：已加载 AI Director 回放轨迹',
    });
  }

  if (path === '/api/jobs' && method === 'GET') {
    const trace = await fetchDemoJson<AiTraceSnapshot>('traces/director_replay.json');
    return Response.json({
      jobs: trace
        ? [{
            job_id: trace.job_id ?? 'job_demo_director_01',
            project_id: 'demo',
            kind: 'playlist_director',
            status: 'WAITING_APPROVAL',
            progress: 100,
            approval_token: trace.approval_token ?? null,
          }]
        : [],
    });
  }

  const jobTraceMatch = path.match(/^\/api\/jobs\/([^/]+)\/trace$/);
  if (method === 'GET' && jobTraceMatch) {
    const trace = await fetchDemoJson<AiTraceSnapshot>('traces/director_replay.json');
    if (trace) return Response.json(hydrateTraceUrls(trace));
  }

  const jobActionMatch = path.match(/^\/api\/jobs\/([^/]+)\/(approve|reject|cancel|resume)$/);
  if (method === 'POST' && jobActionMatch) {
    const [, jobId, action] = jobActionMatch;
    return Response.json({
      status: action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : action,
      job_id: jobId,
      revision: `demo-${Date.now()}`,
      mode: 'replay',
    });
  }

  const jobSingleMatch = path.match(/^\/api\/jobs\/([^/]+)$/);
  if (method === 'GET' && jobSingleMatch) {
    const trace = await fetchDemoJson<AiTraceSnapshot>('traces/director_replay.json');
    return Response.json({
      job_id: jobSingleMatch[1],
      project_id: 'demo',
      kind: 'playlist_director',
      status: 'WAITING_APPROVAL',
      progress: 100,
      approval_token: trace?.approval_token ?? null,
      trace: trace ? hydrateTraceUrls(trace) : null,
    });
  }

  if (path === '/api/metrics' && method === 'GET') {
    const trace = await fetchDemoJson<AiTraceSnapshot>('traces/director_replay.json');
    return Response.json({
      mode: 'replay',
      jobs: { total: 1, waiting_approval: 1 },
      llm: {
        total_prompt_tokens: trace?.metrics?.prompt_tokens ?? 1420,
        total_completion_tokens: trace?.metrics?.completion_tokens ?? 586,
        total_estimated_cost_usd: trace?.metrics?.estimated_cost_usd ?? 0.0018,
      },
    });
  }

  if (path === '/api/bilibili/status') {
    return Response.json({ logged_in: false, uname: '', is_vip: false, vip_label: '' });
  }

  if (path === '/api/youtube/cookies') {
    return Response.json({ configured: false });
  }

  if (path === '/api/fonts') {
    return Response.json({ fonts: DEMO_SYSTEM_FONTS });
  }

  if (path === '/api/logs/clear') {
    return Response.json({ status: 'ok' });
  }

  if (path.startsWith('/api/netease/search') || path.startsWith('/api/qq_music/search')) {
    return Response.json({ songs: [] });
  }

  // Zero HTTP 501 in public demo: return graceful replay noop for any local-only endpoint
  return Response.json({
    status: 'demo_noop',
    mode: 'replay',
    message: '在线演示模式已模拟完成（离线 MP4 渲染与本地文件写入需启动本地服务）',
  });
}
