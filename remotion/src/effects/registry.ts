import type { VisualEffectType } from '../components/VisualEffects';

export type VisualModifierId =
  | 'beat_pulse'
  | 'float_3d'
  | 'glitch'
  | 'retro_crt'
  | 'waveform_aura'
  | 'cyber_hud'
  | 'radial_spectrum'
  | 'led_vu_matrix'
  | 'neon_ribbons'
  | 'grid_background'
  | 'background_particles'
  | 'spectrum_terrain'
  | 'flow_lyrics'
  | 'vinyl_sleeve';

export type VisualModifierLayer =
  | 'stage_flag'
  | 'backdrop'
  | 'audio_overlay'
  | 'screen_overlay';

export interface VisualModifierSpec {
  id: VisualModifierId;
  layer: VisualModifierLayer;
  legacyEffect?: boolean;
  requiresAudio?: boolean;
}

export const VISUAL_MODIFIER_REGISTRY: readonly VisualModifierSpec[] = [
  { id: 'beat_pulse', layer: 'stage_flag', legacyEffect: true, requiresAudio: true },
  { id: 'float_3d', layer: 'stage_flag', legacyEffect: true },
  { id: 'vinyl_sleeve', layer: 'stage_flag' },
  { id: 'grid_background', layer: 'backdrop' },
  { id: 'background_particles', layer: 'backdrop' },
  { id: 'spectrum_terrain', layer: 'backdrop', requiresAudio: true },
  { id: 'waveform_aura', layer: 'audio_overlay', requiresAudio: true },
  { id: 'cyber_hud', layer: 'audio_overlay', requiresAudio: true },
  { id: 'radial_spectrum', layer: 'audio_overlay', requiresAudio: true },
  { id: 'led_vu_matrix', layer: 'audio_overlay', requiresAudio: true },
  { id: 'neon_ribbons', layer: 'audio_overlay', requiresAudio: true },
  { id: 'flow_lyrics', layer: 'screen_overlay' },
  { id: 'glitch', layer: 'screen_overlay', legacyEffect: true },
  { id: 'retro_crt', layer: 'screen_overlay', legacyEffect: true },
] as const;

export const VISUAL_MODIFIER_MAP: Record<VisualModifierId, VisualModifierSpec> =
  VISUAL_MODIFIER_REGISTRY.reduce(
    (acc, spec) => {
      acc[spec.id] = spec;
      return acc;
    },
    {} as Record<VisualModifierId, VisualModifierSpec>,
  );

export const LEGACY_MODIFIER_EFFECTS: ReadonlySet<string> = new Set(
  VISUAL_MODIFIER_REGISTRY.filter((spec) => spec.legacyEffect).map((spec) => spec.id),
);

export const AUDIO_OVERLAY_MODIFIERS: readonly VisualModifierId[] =
  VISUAL_MODIFIER_REGISTRY.filter((spec) => spec.layer === 'audio_overlay').map((spec) => spec.id);

export const BACKDROP_MODIFIERS: readonly VisualModifierId[] =
  VISUAL_MODIFIER_REGISTRY.filter((spec) => spec.layer === 'backdrop').map((spec) => spec.id);

/** Modifiers that need a cover standing on the stage to act on. */
export const COVER_MODIFIERS: readonly VisualModifierId[] = ['float_3d', 'vinyl_sleeve'];

/** What the MV stage shows when a song has no MV. */
export const stageWithoutVideo = (modifiers: Iterable<string>): 'fluid' | 'cover' => {
  const active = new Set(modifiers);
  return COVER_MODIFIERS.some((id) => active.has(id)) ? 'cover' : 'fluid';
};

/** bg_source: 0 = auto, 1 = blurred cover, 2 = MV, 3 = fluid. Auto is the fluid whenever there is no MV. */
export const usesFluidBackdrop = (effect: string, bgSource: number, hasVideo: boolean): boolean => {
  if (effect === 'fluid') return true;
  if (effect === 'mv' && hasVideo) return false;
  const source = Math.round(bgSource);
  return source === 3 || (source === 0 && !hasVideo);
};

export interface ResolvedEffectsState {
  resolvedEffect: VisualEffectType;
  activeModifiers: Set<string>;
  hasBeatPulse: boolean;
  hasFloat3d: boolean;
  hasGlitch: boolean;
  hasRetroCrt: boolean;
  hasVinylSleeve: boolean;
  showWave: boolean;
  showSpectrum: boolean;
  showRadial: boolean;
  showVu: boolean;
  showRibbons: boolean;
  showAudioOverlays: boolean;
  hasBackdrop: boolean;
}

export const resolveEffectsState = (
  effect: string | undefined,
  modifiers: string[],
  isCoverMode: boolean,
): ResolvedEffectsState => {
  const activeModifiers = new Set(modifiers);

  let resolvedEffect: VisualEffectType = 'none';
  if (!effect || effect === 'auto') {
    resolvedEffect = 'none';
  } else if (LEGACY_MODIFIER_EFFECTS.has(effect)) {
    resolvedEffect = 'none';
    activeModifiers.add(effect);
  } else {
    resolvedEffect = effect as VisualEffectType;
  }
  if (isCoverMode && (resolvedEffect === 'none' || resolvedEffect === 'mv')) {
    resolvedEffect = stageWithoutVideo(activeModifiers);
  }

  const showWave = activeModifiers.has('waveform_aura');
  const showSpectrum = activeModifiers.has('cyber_hud');
  const showRadial = activeModifiers.has('radial_spectrum');
  const showVu = activeModifiers.has('led_vu_matrix');
  const showRibbons = activeModifiers.has('neon_ribbons');
  const showAudioOverlays = AUDIO_OVERLAY_MODIFIERS.some((id) => activeModifiers.has(id));
  const hasBackdrop =
    showAudioOverlays || BACKDROP_MODIFIERS.some((id) => activeModifiers.has(id));

  return {
    resolvedEffect,
    activeModifiers,
    hasBeatPulse: activeModifiers.has('beat_pulse'),
    hasFloat3d: activeModifiers.has('float_3d'),
    hasGlitch: activeModifiers.has('glitch'),
    hasRetroCrt: activeModifiers.has('retro_crt'),
    hasVinylSleeve: activeModifiers.has('vinyl_sleeve') || resolvedEffect === 'vinyl_sleeve',
    showWave,
    showSpectrum,
    showRadial,
    showVu,
    showRibbons,
    showAudioOverlays,
    hasBackdrop,
  };
};
