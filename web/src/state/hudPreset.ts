import {
  cleanHudParams,
  HUD_CARD_PRESETS,
  HUD_FONT_OPTIONS,
  HUD_LAYOUT_OPTIONS,
  HUD_MOTION_OPTIONS,
  HUD_SHADOW_OPTIONS,
  hudNumericControls,
  hudNumericKeys,
  mergeHudParams,
  type ResolvedHudParams,
} from '../../../remotion/src/utils/hudStyle';
import type { HudStyleParams } from '../types/studio';

export type HudScope = 'global' | 'song';

export interface HudDraft {
  scope: HudScope;
  songToken: symbol | null;
  params: HudStyleParams;
}

export interface HudPreset {
  version: 1;
  hud_style: ResolvedHudParams;
}

const layouts = new Set<string>(HUD_LAYOUT_OPTIONS.map(o => o.value));
const presets = new Set<string>(HUD_CARD_PRESETS.map(o => o.value));
const fonts = new Set<string>(HUD_FONT_OPTIONS.map(o => o.value));
const shadows = new Set<string>(HUD_SHADOW_OPTIONS.map(o => o.value));
const motions = new Set<string>(HUD_MOTION_OPTIONS.map(o => o.value));
const hexColorPattern = /^#[0-9a-fA-F]{6}$/;
const fontFamilyPattern = /^[^"\\;{}<>\r\n]{0,120}$/;

const booleanKeys = [
  'show_index',
  'show_reason',
  'show_bottom_bar',
  'show_spectrum',
  'show_progress_bar',
  'show_album',
  'show_lyrics',
] as const;

const colorKeys = ['index_color', 'reason_color', 'title_color'] as const;

export function hasHudOverride(style?: HudStyleParams | null): boolean {
  if (!style) return false;
  return Object.keys(cleanHudParams(style)).length > 0;
}

export function buildHudPreset(params: HudStyleParams): HudPreset {
  return {
    version: 1,
    hud_style: mergeHudParams(params),
  };
}

export function parseHudPreset(text: string): HudPreset {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== 'object' || !raw || !('version' in raw) || raw.version !== 1) {
    throw new Error('仅支持版本 1 的 HUD 预设');
  }
  if (!('hud_style' in raw) || !raw.hud_style || typeof raw.hud_style !== 'object' || Array.isArray(raw.hud_style)) {
    throw new Error('HUD 预设缺少有效的样式参数');
  }
  const style = raw.hud_style as Record<string, unknown>;
  if (style.layout !== undefined && (typeof style.layout !== 'string' || !layouts.has(style.layout))) {
    throw new Error('HUD 预设包含无效的卡片布局');
  }
  if (style.card_preset !== undefined && (typeof style.card_preset !== 'string' || !presets.has(style.card_preset))) {
    throw new Error('HUD 预设包含无效的卡片材质');
  }
  if (style.font_preset !== undefined && (typeof style.font_preset !== 'string' || !fonts.has(style.font_preset))) {
    throw new Error('HUD 预设包含无效的字体预设');
  }
  if (style.font_family !== undefined && (typeof style.font_family !== 'string' || !fontFamilyPattern.test(style.font_family))) {
    throw new Error('HUD 预设包含无效的字体名称');
  }
  if (style.shadow_style !== undefined && (typeof style.shadow_style !== 'string' || !shadows.has(style.shadow_style))) {
    throw new Error('HUD 预设包含无效的阴影风格');
  }
  if (style.text_motion !== undefined && (typeof style.text_motion !== 'string' || !motions.has(style.text_motion))) {
    throw new Error('HUD 预设包含无效的文本动效');
  }
  if (style.reason_align !== undefined && style.reason_align !== 'left' && style.reason_align !== 'right') {
    throw new Error('HUD 预设包含无效的推荐理由对齐方式');
  }
  for (const key of hudNumericKeys) {
    const value = style[key];
    const { min, max } = hudNumericControls[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)) {
      throw new Error('HUD 预设含有超出范围的数值参数');
    }
  }
  for (const key of colorKeys) {
    const value = style[key];
    if (value !== undefined && (typeof value !== 'string' || !hexColorPattern.test(value))) {
      throw new Error('HUD 预设含有无效的颜色值');
    }
  }
  for (const key of booleanKeys) {
    const value = style[key];
    if (value !== undefined && typeof value !== 'boolean') {
      throw new Error('HUD 预设含有无效的开关参数');
    }
  }
  return {
    version: 1,
    hud_style: mergeHudParams(style as HudStyleParams),
  };
}
