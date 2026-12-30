/**
 * 画面栏（FxRack）与 FX 副机（FxCompanion）共用的修饰器目录（分组、依赖、互斥规则）。
 */
import { VISUAL_EFFECT_OPTIONS, VISUAL_MODIFIER_OPTIONS, type VisualEffectMode, type VisualModifierId } from '../../types/studio';

export type ModifierRequirement = 'audio';

export interface ModifierCatalogEntry {
  id: VisualModifierId;
  label: string;
  code: string;
  requires?: readonly ModifierRequirement[];
  conflictsWithEffects?: readonly VisualEffectMode[];
  conflictsWithModifiers?: readonly VisualModifierId[];
}

export interface ModifierCatalogGroup {
  id: 'texture' | 'audio_viz' | 'atmosphere';
  title: string;
  ids: readonly VisualModifierId[];
}

export const FX_MODIFIER_GROUPS: readonly ModifierCatalogGroup[] = [
  {
    id: 'texture',
    title: 'SURFACE & MOTION',
    ids: ['beat_pulse', 'float_3d', 'glitch', 'retro_crt', 'vinyl_sleeve'],
  },
  {
    id: 'audio_viz',
    title: 'AUDIO VISUALIZER',
    ids: ['spectrum_terrain', 'waveform_aura', 'cyber_hud', 'radial_spectrum', 'led_vu_matrix', 'neon_ribbons'],
  },
  {
    id: 'atmosphere',
    title: 'ATMOSPHERE & TYPE',
    ids: ['background_particles', 'grid_background', 'flow_lyrics'],
  },
];

const modifierMeta: Partial<Record<VisualModifierId, {
  requires?: readonly ModifierRequirement[];
  conflictsWithEffects?: readonly VisualEffectMode[];
  conflictsWithModifiers?: readonly VisualModifierId[];
}>> = {
  beat_pulse: { requires: ['audio'], conflictsWithEffects: ['fluid'] },
  float_3d: { conflictsWithEffects: ['fluid'] },
  vinyl_sleeve: { conflictsWithEffects: ['fluid'] },
  spectrum_terrain: { requires: ['audio'] },
  waveform_aura: { requires: ['audio'] },
  cyber_hud: { requires: ['audio'] },
  radial_spectrum: { requires: ['audio'] },
  led_vu_matrix: { requires: ['audio'] },
  neon_ribbons: { requires: ['audio'] },
  flow_lyrics: { conflictsWithEffects: ['lyric_stage'] },
};

const optionById = new Map(VISUAL_MODIFIER_OPTIONS.map(opt => [opt.id, opt]));
const effectLabelById = new Map(VISUAL_EFFECT_OPTIONS.map(opt => [opt.value, opt.label]));

export const FX_MODIFIER_CATALOG: Readonly<Record<VisualModifierId, ModifierCatalogEntry>> = Object.fromEntries(
  VISUAL_MODIFIER_OPTIONS.map(opt => [
    opt.id,
    {
      id: opt.id,
      label: opt.label,
      code: opt.code,
      ...modifierMeta[opt.id],
    },
  ]),
) as Record<VisualModifierId, ModifierCatalogEntry>;

export const FX_MODIFIER_ORDER: readonly VisualModifierId[] = FX_MODIFIER_GROUPS.flatMap(group => [...group.ids]);

export interface ModifierAvailabilityContext {
  hasAudio: boolean;
  effectiveVisualEffect: string;
  activeModifiers: readonly string[];
}

export interface ModifierAvailability {
  disabled: boolean;
  reason: string | null;
  conflict?: boolean;
}

export function getModifierAvailability(
  id: VisualModifierId,
  ctx: ModifierAvailabilityContext,
): ModifierAvailability {
  const entry = FX_MODIFIER_CATALOG[id];
  if (!entry) return { disabled: false, reason: null };

  if (entry.requires?.includes('audio') && !ctx.hasAudio) {
    return { disabled: true, reason: '需要音频' };
  }

  if (entry.conflictsWithEffects) {
    const conflictEffect = entry.conflictsWithEffects.find(effect => effect === ctx.effectiveVisualEffect);
    if (conflictEffect) {
      const label = effectLabelById.get(conflictEffect) ?? conflictEffect;
      return { disabled: true, reason: `与「${label}」互斥`, conflict: true };
    }
  }

  if (entry.conflictsWithModifiers) {
    const conflictMod = entry.conflictsWithModifiers.find(modId => ctx.activeModifiers.includes(modId));
    if (conflictMod) {
      const label = optionById.get(conflictMod)?.label ?? conflictMod;
      return { disabled: true, reason: `与「${label}」互斥`, conflict: true };
    }
  }

  return { disabled: false, reason: null };
}
