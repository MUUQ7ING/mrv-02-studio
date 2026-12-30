import type { VisualParams } from '../types/generated';

export const visualParamControls = {
  cover_x: { min: -25, max: 25, initial: 0 },
  cover_y: { min: -25, max: 25, initial: 0 },
  cover_scale: { min: 50, max: 160, initial: 100 },
  bg_blur: { min: 0, max: 200, initial: 100 },
  bg_brightness: { min: 10, max: 100, initial: 38 },
  bg_source: { min: 0, max: 3, initial: 0 },
  fluid_speed: { min: 0, max: 200, initial: 100 },
  fluid_react: { min: 0, max: 200, initial: 100 },
  fluid_saturation: { min: 0, max: 200, initial: 100 },
  fluid_brightness: { min: 40, max: 140, initial: 100 },
  lyrics_x: { min: -25, max: 25, initial: 0 },
  lyrics_y: { min: -25, max: 25, initial: 0 },
  lyrics_scale: { min: 60, max: 160, initial: 100 },
  stage_cover_tilt: { min: 0, max: 45, initial: 16 },
  stage_motion: { min: 0, max: 200, initial: 100 },
  stage_bg_brightness: { min: 0, max: 100, initial: 34 },
  stage_lyrics_tilt: { min: 0, max: 45, initial: 16 },
  stage_row_height: { min: 100, max: 180, initial: 122 },
  stage_context_opacity: { min: 0, max: 200, initial: 100 },
  stage_scroll_speed: { min: 25, max: 200, initial: 100 },
  amplitude: { min: 0, max: 250, initial: 100 },
  beat_strength: { min: 0, max: 200, initial: 100 },
  beat_mode: { min: 0, max: 3, initial: 0 },
  beat_target: { min: 0, max: 2, initial: 0 },
  beat_decay: { min: 80, max: 400, initial: 180 },
  beat_accent: { min: 0, max: 200, initial: 100 },
  beat_lead: { min: -50, max: 50, initial: 0 },
  float_intensity: { min: 0, max: 200, initial: 100 },
  glitch_intensity: { min: 0, max: 200, initial: 100 },
  glitch_sensitivity: { min: 25, max: 200, initial: 100 },
  glitch_style: { min: 0, max: 2, initial: 0 },
  glitch_band_y: { min: 15, max: 90, initial: 74 },
  crt_intensity: { min: 0, max: 200, initial: 100 },
  particle_density: { min: 25, max: 200, initial: 100 },
  particle_speed: { min: 0, max: 250, initial: 100 },
  grid_size: { min: 24, max: 120, initial: 48 },
  grid_opacity: { min: 5, max: 80, initial: 20 },
  glow_intensity: { min: 0, max: 200, initial: 100 },
  vinyl_speed: { min: 0, max: 250, initial: 100 },
  vu_columns: { min: 12, max: 48, initial: 28 },
  ribbon_speed: { min: 0, max: 250, initial: 100 },
  terrain_speed: { min: 25, max: 200, initial: 100 },
  wave_style: { min: 0, max: 2, initial: 0 },
} satisfies Record<keyof VisualParams, { min: number; max: number; initial: number }>;

export type VisualParamKey = keyof typeof visualParamControls;
export type ResolvedVisualParams = Record<VisualParamKey, number>;
export const visualParamKeys = Object.keys(visualParamControls) as VisualParamKey[];

export function resolveVisualParams(params?: VisualParams | null): ResolvedVisualParams {
  return Object.fromEntries(visualParamKeys.map(key => {
    const { initial, min, max } = visualParamControls[key];
    const value = params?.[key];
    return [key, typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : initial];
  })) as ResolvedVisualParams;
}

export const defaultVisualParams = resolveVisualParams();
