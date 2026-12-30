import { demoAssetUrl, isPublicDemo } from '../api/publicDemo';
import type { PlaylistConfig, SongClip, SongItem } from '../types/studio';
import { getPlaylistDurationFrames } from '../../../remotion/src/utils/segments';

export function parseSec(t: string | number | undefined): number {
  if (typeof t === 'number') {
    return Number.isFinite(t) ? t : 0;
  }
  const raw = String(t ?? '0').trim();
  if (!raw) return 0;
  const sign = raw.startsWith('-') ? -1 : 1;
  const s = sign < 0 ? raw.slice(1).trim() : raw;
  if (!s) return 0;
  const parts = s.split(':');
  if (parts.length === 3) {
    const total =
      (parseInt(parts[0], 10) || 0) * 3600 +
      (parseInt(parts[1], 10) || 0) * 60 +
      (parseFloat(parts[2]) || 0);
    return Number.isFinite(total) ? sign * total : 0;
  }
  if (parts.length === 2) {
    const total = (parseInt(parts[0], 10) || 0) * 60 + (parseFloat(parts[1]) || 0);
    return Number.isFinite(total) ? sign * total : 0;
  }
  const v = parseFloat(s);
  return Number.isFinite(v) ? sign * v : 0;
}

export function fmtSec(sec: number, precision = 1): string {
  const unitsPerSecond = 10 ** precision;
  const units = Number.isFinite(sec) ? Math.round(Math.max(0, sec) * unitsPerSecond) : 0;
  const minutes = Math.floor(units / (60 * unitsPerSecond));
  const remainder = (units % (60 * unitsPerSecond)) / unitsPerSecond;
  return `${minutes}:${remainder < 10 ? '0' : ''}${remainder.toFixed(precision)}`;
}

export function computeTimeRulerTicks(
  startSec: number,
  endSec: number,
): Array<{ seconds: number; label: string }> {
  const spanSec = Math.max(0.1, endSec - startSec);
  const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
  const stepSec = candidates.find(c => spanSec / c <= 9) ?? 600;
  const firstTick = Math.ceil(startSec / stepSec) * stepSec;
  const ticks: Array<{ seconds: number; label: string }> = [];
  for (let s = firstTick; s <= endSec + 0.001; s += stepSec) {
    if (s < startSec - 0.001) continue;
    const rounded = Math.round(s * 10) / 10;
    const mins = Math.floor(rounded / 60);
    const rem = rounded % 60;
    const label = stepSec < 1
      ? `${mins}:${rem < 10 ? '0' : ''}${rem.toFixed(1)}`
      : `${mins}:${Math.round(rem) < 10 ? '0' : ''}${Math.round(rem)}`;
    ticks.push({ seconds: rounded, label });
  }
  return ticks;
}

export function splitReasonParagraphs(text: string | undefined): string[] {
  const raw = (text || '').trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n\s*\r?\n|^---+$/m)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function computeAutoIntroDuration(text: string | undefined): number {
  const pages = splitReasonParagraphs(text);
  const list = pages.length ? pages : [''];
  const total = list.reduce((sum, p) => {
    const chars = p.replace(/\s+/g, '').length;
    return sum + Math.max(2.8, Math.min(12, 1.3 + chars * 0.2));
  }, 0);
  return Math.max(3, Math.round(total * 2) / 2);
}

export function syncTimingsArray(
  timings: number[] | undefined,
  count: number,
  totalSecs: number,
): number[] {
  const arr = Array.isArray(timings) ? [...timings] : [];
  if (arr.length > count) arr.length = count;
  const step = count > 0 ? Math.max(2, Math.round((totalSecs / count) * 10) / 10) : 5;
  for (let i = 0; i < count; i += 1) {
    if (typeof arr[i] !== 'number' || Number.isNaN(arr[i])) {
      arr[i] = i === 0 ? 0 : Math.round(i * step * 10) / 10;
    }
  }
  return arr;
}

const clipTokens = new WeakMap<Partial<SongClip>, symbol>();

export function getClipToken(clip: Partial<SongClip>): symbol {
  let token = clipTokens.get(clip);
  if (!token) {
    token = Symbol('clip');
    clipTokens.set(clip, token);
  }
  return token;
}

export function transferClipToken(from: Partial<SongClip>, to: SongClip): SongClip {
  clipTokens.set(to, getClipToken(from));
  return to;
}

export function cloneClip(c: Partial<SongClip>): SongClip {
  return transferClipToken(c, {
    ...c,
    start: c.start || '0:00',
    end: c.end || '0:30',
    reason: c.reason || '',
    reason_mode: c.reason_mode === 'manual' ? 'manual' : 'auto',
    reason_timings: Array.isArray(c.reason_timings) ? [...c.reason_timings] : [],
  });
}

export function getEffectiveClips(song: SongItem | null | undefined): SongClip[] {
  if (!song) return [];
  if (Array.isArray(song.clips) && song.clips.length > 0) {
    return song.clips.map(cloneClip);
  }
  return [
    cloneClip({
      start: song.start || '0:00',
      end: song.end || '0:30',
      reason: song.reason || '',
      reason_mode: song.reason_mode || 'auto',
      reason_timings: song.reason_timings,
    }),
  ];
}

export function applyClipsToSong(song: SongItem, clips: SongClip[]): SongItem {
  const normalized = clips.length > 0 ? clips.map(cloneClip) : [cloneClip({})];
  const first = normalized[0];
  return {
    ...song,
    start: first.start,
    end: first.end,
    reason: first.reason,
    reason_mode: first.reason_mode,
    reason_timings: [...first.reason_timings],
    ...(normalized.length === 1 && typeof first.visual_effect === 'string' ? { visual_effect: first.visual_effect } : {}),
    ...(normalized.length === 1 && Array.isArray(first.visual_modifiers) ? { visual_modifiers: first.visual_modifiers } : {}),
    ...(normalized.length === 1 && first.visual_params ? { visual_params: first.visual_params } : {}),
    clips: normalized.length > 1 || first.overlays?.length ? normalized : [],
  };
}

export function songTotalSeconds(song: SongItem | null | undefined): number {
  if (!song) return 0;
  if (Array.isArray(song.clips) && song.clips.length > 0) {
    return song.clips.reduce(
      (acc, c) => acc + Math.max(0, parseSec(c.end) - parseSec(c.start)),
      0,
    );
  }
  return Math.max(0, parseSec(song.end) - parseSec(song.start));
}

export function formatSongDuration(song: SongItem | null | undefined): string {
  const d = songTotalSeconds(song);
  return d > 0 ? `${d.toFixed(1)}s` : '--';
}

export function computeTotalPlaylistDurationStr(playlist: PlaylistConfig): string {
  let sum = playlist.intro?.enabled ? Number(playlist.intro.duration) || 0 : 0;
  for (const s of playlist.songs || []) {
    sum += songTotalSeconds(s);
  }
  return fmtSec(sum);
}

export function formatEstimatedExportSize(playlist: PlaylistConfig): string {
  const fps = playlist.fps || 60;
  const width = playlist.resolution?.width || 1920;
  const height = playlist.resolution?.height || 1080;
  const duration = getPlaylistDurationFrames(playlist, fps) / fps;
  const videoMbps = 4.5 * (width * height * fps) / (1920 * 1080 * 60);
  const megabytes = duration * (videoMbps + 0.32) / 8;
  if (megabytes >= 1000) return `${(megabytes / 1000).toFixed(1)} GB`;
  return `${megabytes.toFixed(megabytes < 10 ? 1 : 0)} MB`;
}

export function coverSrc(song: SongItem | null | undefined): string {
  if (!song) return '';
  if (isPublicDemo) {
    if (song.cover_path && song.has_cover !== false) {
      return demoAssetUrl(song.cover_path);
    }
    return song.cover_url?.replace(/^http:\/\//, 'https://') || '';
  }
  if (song.cover_path && song.has_cover !== false) {
    const parts = song.cover_path.split('/');
    const last = parts[parts.length - 1] || '';
    const winParts = last.split('\\');
    const name = winParts[winParts.length - 1] || '';
    if (name) {
      return `/covers/${encodeURIComponent(name)}`;
    }
  }
  return song.cover_url || '';
}
