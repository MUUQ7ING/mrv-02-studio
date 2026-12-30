// Generated from backend/schema.py by scripts/export_types.py. Do not edit.

export interface ResolutionConfig {
  width: number;
  height: number;
  [key: string]: unknown;
}

export interface IntroConfig {
  enabled: boolean;
  text: string;
  auto_duration: boolean;
  duration: number;
  bg_mode: 'black' | 'blur_first_song' | 'image';
  bg_image: string;
  [key: string]: unknown;
}

export interface OutroConfig {
  enabled: boolean;
  text: string;
  duration: number;
  clear_tail: number;
}

export interface IncomingWarning {
  text: string;
  duration: number;
  style: 'corner' | 'center';
}

export interface IncomingBlack {
  duration: number;
  fade: number;
  text: string;
  wake_style: 'none' | 'eye_open' | 'flash_wake' | 'light_rise';
}

export interface ClipOverlay {
  kind: 'blur' | 'image' | 'gif' | 'video';
  start: number;
  end: number;
  path?: string | null;
  label?: string | null;
  media_duration?: number | null;
  x?: number | null;
  y?: number | null;
  width?: number | null;
  full?: boolean | null;
  blur?: number | null;
  text?: string | null;
  text_mode?: 'auto' | 'manual' | null;
  text_timings?: number[] | null;
}

export interface TransitionConfig {
  video_style: string;
  video_duration: number;
  audio_duration: number;
  video_beats?: number | null;
  audio_beats?: number | null;
  bass_swap: boolean;
  audio_style: 'auto' | 'equal_power' | 'echo_out' | 'filter_sweep' | 'bass_swap' | 'beat_cut';
  sfx: 'none' | 'whoosh' | 'riser_impact';
  [key: string]: unknown;
}

export interface VisualParams {
  cover_x?: number | null;
  cover_y?: number | null;
  cover_scale?: number | null;
  bg_blur?: number | null;
  bg_brightness?: number | null;
  bg_source?: number | null;
  fluid_speed?: number | null;
  fluid_react?: number | null;
  fluid_saturation?: number | null;
  fluid_brightness?: number | null;
  lyrics_x?: number | null;
  lyrics_y?: number | null;
  lyrics_scale?: number | null;
  stage_cover_tilt?: number | null;
  stage_motion?: number | null;
  stage_bg_brightness?: number | null;
  stage_lyrics_tilt?: number | null;
  stage_row_height?: number | null;
  stage_context_opacity?: number | null;
  stage_scroll_speed?: number | null;
  amplitude?: number | null;
  beat_strength?: number | null;
  beat_mode?: number | null;
  beat_target?: number | null;
  beat_decay?: number | null;
  beat_accent?: number | null;
  beat_lead?: number | null;
  float_intensity?: number | null;
  glitch_intensity?: number | null;
  glitch_sensitivity?: number | null;
  glitch_style?: number | null;
  glitch_band_y?: number | null;
  crt_intensity?: number | null;
  particle_density?: number | null;
  particle_speed?: number | null;
  grid_size?: number | null;
  grid_opacity?: number | null;
  glow_intensity?: number | null;
  vinyl_speed?: number | null;
  vu_columns?: number | null;
  ribbon_speed?: number | null;
  terrain_speed?: number | null;
  wave_style?: number | null;
}

export interface HudStyleParams {
  layout?: 'wide_bar' | 'compact_float' | 'minimal_center' | null;
  card_preset?: 'glass' | 'dark_matte' | 'minimal' | 'light_frost' | null;
  bar_opacity?: number | null;
  bar_blur?: number | null;
  bar_saturate?: number | null;
  bar_radius?: number | null;
  bar_margin_bottom?: number | null;
  bar_border_opacity?: number | null;
  font_preset?: 'serif' | 'sans' | 'mono' | null;
  font_family?: string | null;
  shadow_style?: 'soft' | 'strong' | 'glow' | 'outline' | 'none' | null;
  shadow_strength?: number | null;
  text_motion?: 'slide_up' | 'fade' | 'blur_in' | 'none' | null;
  index_size?: number | null;
  index_color?: string | null;
  reason_size?: number | null;
  reason_align?: 'left' | 'right' | null;
  reason_width?: number | null;
  reason_height?: number | null;
  reason_color?: string | null;
  title_size?: number | null;
  title_color?: string | null;
  lyric_scale?: number | null;
  show_index?: boolean | null;
  show_reason?: boolean | null;
  show_bottom_bar?: boolean | null;
  show_spectrum?: boolean | null;
  show_progress_bar?: boolean | null;
  show_album?: boolean | null;
  show_lyrics?: boolean | null;
}

export interface SongClip {
  start: string;
  end: string;
  reason: string;
  reason_mode: 'auto' | 'manual';
  reason_timings: number[];
  visual_effect?: string | null;
  visual_modifiers?: string[] | null;
  visual_params?: VisualParams | null;
  overlays?: ClipOverlay[] | null;
  audio_overlap?: number | null;
  audio_fade_in?: number | null;
  audio_fade_out?: number | null;
  [key: string]: unknown;
}

export interface PaletteConfig {
  bg: string;
  primary: string;
  accent: string;
}

export interface SourceMedia {
  file_path: string;
  normalized_path: string;
  source_url?: string | null;
}

export interface SongItem {
  song_id?: string | null;
  title: string;
  artist: string;
  album: string;
  netease_id: string;
  qq_music_id?: string | null;
  youtube_url: string;
  media_source: 'auto' | 'video_url' | 'netease_cover' | 'local';
  start: string;
  end: string;
  clips: SongClip[];
  file_path: string;
  media_by_source?: Record<string, SourceMedia> | null;
  audio_path: string;
  normalized_path: string;
  cover_url: string;
  cover_path: string;
  reason: string;
  reason_mode: 'auto' | 'manual';
  reason_timings: number[];
  incoming_warning?: IncomingWarning | null;
  transition_style: string;
  audio_transition: 'inherit' | 'auto' | 'equal_power' | 'echo_out' | 'filter_sweep' | 'bass_swap' | 'beat_cut';
  lyric_glow_return?: number | null;
  visual_effect: string;
  visual_modifiers: string[];
  visual_params?: VisualParams | null;
  hud_style?: HudStyleParams | null;
  incoming_black?: IncomingBlack | null;
  audio_fade_in?: number | null;
  audio_fade_out?: number | null;
  audio_overlap?: number | null;
  display_index?: number | null;
  lyrics_path: string;
  lyrics_offset: number;
  lyrics_enabled: boolean;
  beat_path: string;
  bpm?: number | null;
  beat_shift: number;
  palette?: PaletteConfig | null;
  shadow_boost: 'auto' | 'normal' | 'strong';
  detected_bright: Record<string, unknown>;
  [key: string]: unknown;
}

export interface PlaylistConfig {
  output_sequence_name: string;
  resolution: ResolutionConfig;
  fps: number;
  index_order: 'asc' | 'desc';
  intro: IntroConfig;
  outro?: OutroConfig | null;
  transition: TransitionConfig;
  hud_style?: HudStyleParams | null;
  songs: SongItem[];
  [key: string]: unknown;
}
