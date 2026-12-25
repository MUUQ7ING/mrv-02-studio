import type {
  HudStyleParams,
  IntroConfig,
  PaletteConfig,
  PlaylistConfig,
  ResolutionConfig,
  SongClip,
  SongItem as GeneratedSongItem,
  TransitionConfig,
} from './types/generated';

export type { HudStyleParams, IntroConfig, PaletteConfig, PlaylistConfig, ResolutionConfig, SongClip, TransitionConfig };

export interface DetectedBright {
  index?: boolean;
  reason?: boolean;
  bottom?: boolean;
}

export type SongItem = GeneratedSongItem & { detected_bright: DetectedBright };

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
  words?: LyricWord[];
}

export interface LyricsFile {
  netease_id?: string;
  title?: string;
  artist?: string;
  has_translation?: boolean;
  has_word_timing?: boolean;
  lines: LyricLine[];
}

export interface BeatHighlight {
  start: number;
  end: number;
  score: number;
}

export interface BeatKeyInfo {
  tonic: string;
  mode: 'major' | 'minor';
  camelot: string;
  confidence: number;
}

export interface BeatMap {
  version: number;
  source: string;
  source_mtime_ns: number;
  source_size: number;
  duration: number;
  bpm: number;
  bpm_confidence: number;
  beats: number[];
  downbeats: number[];
  beats_per_bar: number;
  strength: number[];
  phrases: number[];
  bar_energy: number[];
  drops: number[];
  breaks: number[];
  highlights: BeatHighlight[];
  key: BeatKeyInfo | null;
}

/** @deprecated Use BeatMap instead. */
export type BeatFile = BeatMap;

export type PlaylistVideoProps = {
  meterMix?: boolean;
  playlist: PlaylistConfig;
  mediaBaseUrl?: string;
  [key: string]: unknown;
};
