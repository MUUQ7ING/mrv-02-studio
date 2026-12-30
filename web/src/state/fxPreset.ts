import {
  resolveVisualParams,
  visualParamControls,
  visualParamKeys,
  type ResolvedVisualParams,
} from '../../../remotion/src/utils/visualParams';
import { stageWithoutVideo } from '../../../remotion/src/effects/registry';
import { transferClipToken } from '../utils/time';
import { VISUAL_EFFECT_OPTIONS, VISUAL_MODIFIER_OPTIONS, type SongClip, type SongItem } from '../types/studio';

export interface FxPreset {
  version: 1;
  visual_effect: string;
  visual_modifiers: string[];
  visual_params: ResolvedVisualParams;
}

const modifiers = new Set<string>(VISUAL_MODIFIER_OPTIONS.map(option => option.id));
const stages = new Set<string>(VISUAL_EFFECT_OPTIONS.map(option => option.value));
const effects = new Set<string>([...stages, ...modifiers, 'auto', 'none', 'vinyl_spin', 'ken_burns']);
const legacyCoverEffects = new Set(['spectrum_terrain', 'flow_lyrics', 'waveform_aura', 'cyber_hud', 'vinyl_spin']);

export function stageSelection(effect: string, active: string[] = []) {
  const legacyModifiers = modifiers.has(effect) ? [effect] : [];
  if (effect === 'flow_lyrics') legacyModifiers.push('background_particles');
  if (effect === 'cyber_hud') legacyModifiers.push('background_particles', 'grid_background');
  return {
    visual_effect: stages.has(effect) ? effect : legacyCoverEffects.has(effect) ? 'cover' : 'mv',
    visual_modifiers: [...new Set([...active.filter(modifier => modifiers.has(modifier)), ...legacyModifiers])],
  };
}

export function songHasNoMv(song: SongItem): boolean {
  return song.media_source === 'netease_cover' || Boolean(song.has_audio && !song.has_file && !song.has_normalized);
}

/** The stage actually on screen: a song without an MV plays its MV stage as the fluid (or as the cover it needs). */
export function shownStage(song: SongItem, effect: string, active: string[]): string {
  return effect === 'mv' && songHasNoMv(song) ? stageWithoutVideo(active) : effect;
}

export function stageOptions(song: SongItem) {
  return songHasNoMv(song) ? VISUAL_EFFECT_OPTIONS.filter(option => option.value !== 'mv') : VISUAL_EFFECT_OPTIONS;
}

export function readFxPreset(song: SongItem, clip?: SongClip | null): FxPreset {
  const effect = clip?.visual_effect ?? song.visual_effect;
  return {
    version: 1,
    ...stageSelection(effect, clip?.visual_modifiers ?? song.visual_modifiers),
    visual_params: resolveVisualParams(clip?.visual_params ?? song.visual_params),
  };
}

export function fxFields(preset: FxPreset) {
  const { visual_effect, visual_modifiers, visual_params } = preset;
  return { visual_effect, visual_modifiers, visual_params };
}

export function parseFxPreset(text: string): FxPreset {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== 'object' || !raw || !('version' in raw) || raw.version !== 1) {
    throw new Error('仅支持版本 1 的 FX 预设');
  }
  if (!('visual_effect' in raw) || typeof raw.visual_effect !== 'string' || !effects.has(raw.visual_effect) ||
      !('visual_modifiers' in raw) || !Array.isArray(raw.visual_modifiers) ||
      !raw.visual_modifiers.every(value => typeof value === 'string' && modifiers.has(value)) ||
      !('visual_params' in raw) || !raw.visual_params || typeof raw.visual_params !== 'object' || Array.isArray(raw.visual_params)) {
    throw new Error('FX 预设缺少有效的效果、修饰器或参数');
  }
  const params = raw.visual_params as Record<string, unknown>;
  for (const key of visualParamKeys) {
    const value = params[key];
    const { min, max } = visualParamControls[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)) {
      throw new Error('FX 预设含有超出范围的参数');
    }
  }
  return {
    version: 1,
    ...stageSelection(raw.visual_effect, raw.visual_modifiers),
    visual_params: resolveVisualParams(params),
  };
}

export interface FxSelection {
  song: symbol;
  clip: symbol | null;
}

export interface FxEdit {
  selection: FxSelection;
  preset: FxPreset;
}

export function applyFxToSong(song: SongItem, clipIndex: number | null, preset: FxPreset | null): SongItem {
  if (clipIndex === null) {
    if (!preset) return song;
    const next = { ...song, ...fxFields(preset) };
    if (song.clips?.length === 1) {
      const clip = song.clips[0];
      next.clips = [transferClipToken(clip, {
        ...clip, visual_effect: undefined, visual_modifiers: undefined, visual_params: undefined,
      })];
    }
    return next;
  }
  const fields = preset ? fxFields(preset) : {
    visual_effect: undefined, visual_modifiers: undefined, visual_params: undefined,
  };
  return {
    ...song,
    clips: song.clips.map((clip, index) => index === clipIndex
      ? transferClipToken(clip, { ...clip, ...fields })
      : clip),
  };
}
