import type { HudStyleParams, SongItem } from '../types';

export type ShadowBoost = 'auto' | 'normal' | 'strong';
export type HudLayout = 'wide_bar' | 'compact_float' | 'minimal_center';
export type HudCardPreset = 'glass' | 'dark_matte' | 'minimal' | 'light_frost';
export type HudFontPreset = 'serif' | 'sans' | 'mono';
export type HudShadowStyle = 'soft' | 'strong' | 'glow' | 'outline' | 'none';
export type HudTextMotion = 'slide_up' | 'fade' | 'blur_in' | 'none';

export interface HudNumericControl {
  min: number;
  max: number;
  step: number;
  defaultValue: number;
}

export const hudNumericControls = {
  bar_opacity: { min: 0, max: 100, step: 1, defaultValue: 16 },
  bar_blur: { min: 0, max: 60, step: 1, defaultValue: 28 },
  bar_saturate: { min: 50, max: 250, step: 5, defaultValue: 155 },
  bar_radius: { min: 0, max: 40, step: 1, defaultValue: 12 },
  bar_margin_bottom: { min: 0, max: 120, step: 2, defaultValue: 24 },
  bar_border_opacity: { min: 0, max: 100, step: 1, defaultValue: 22 },
  shadow_strength: { min: 0, max: 200, step: 5, defaultValue: 100 },
  index_size: { min: 36, max: 140, step: 2, defaultValue: 82 },
  reason_size: { min: 20, max: 80, step: 2, defaultValue: 40 },
  reason_width: { min: 0, max: 95, step: 5, defaultValue: 0 },
  reason_height: { min: 0, max: 95, step: 5, defaultValue: 0 },
  title_size: { min: 24, max: 72, step: 2, defaultValue: 44 },
  lyric_scale: { min: 60, max: 150, step: 5, defaultValue: 100 },
} as const satisfies Record<string, HudNumericControl>;

export type HudNumericKey = keyof typeof hudNumericControls;
export const hudNumericKeys = Object.keys(hudNumericControls) as HudNumericKey[];

export const HUD_FONT_FAMILIES: Record<HudFontPreset, string> = {
  serif: '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "SimSun", serif',
  sans: '"Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  mono: '"Space Mono", "JetBrains Mono", "Noto Sans SC", monospace',
};

export const HUD_LAYOUT_OPTIONS: Array<{ value: HudLayout; label: string }> = [
  { value: 'wide_bar', label: '横条底栏' },
  { value: 'compact_float', label: '左下悬浮' },
  { value: 'minimal_center', label: '居中极简' },
];

export const HUD_CARD_PRESETS: Array<{
  value: HudCardPreset;
  label: string;
  rgb: [number, number, number];
  borderRgb: [number, number, number];
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  progressTrack: string;
  progressFill: string;
  defaults: Partial<HudStyleParams>;
}> = [
  {
    value: 'glass',
    label: '毛玻璃',
    rgb: [20, 24, 34],
    borderRgb: [255, 255, 255],
    textPrimary: '#ffffff',
    textSecondary: 'rgba(235, 240, 250, 0.92)',
    textTertiary: 'rgba(219, 230, 242, 0.86)',
    progressTrack: 'rgba(255, 255, 255, 0.14)',
    progressFill: 'rgba(255, 255, 255, 0.9)',
    defaults: { bar_opacity: 16, bar_blur: 28, bar_saturate: 155, bar_border_opacity: 22, bar_radius: 12 },
  },
  {
    value: 'dark_matte',
    label: '暗磨砂',
    rgb: [12, 13, 16],
    borderRgb: [255, 255, 255],
    textPrimary: '#ffffff',
    textSecondary: 'rgba(232, 236, 242, 0.9)',
    textTertiary: 'rgba(206, 214, 226, 0.82)',
    progressTrack: 'rgba(255, 255, 255, 0.12)',
    progressFill: 'rgba(255, 255, 255, 0.92)',
    defaults: { bar_opacity: 72, bar_blur: 22, bar_saturate: 110, bar_border_opacity: 14, bar_radius: 10 },
  },
  {
    value: 'minimal',
    label: '极简透明',
    rgb: [14, 16, 22],
    borderRgb: [255, 255, 255],
    textPrimary: '#ffffff',
    textSecondary: 'rgba(240, 244, 252, 0.9)',
    textTertiary: 'rgba(224, 232, 245, 0.82)',
    progressTrack: 'rgba(255, 255, 255, 0.16)',
    progressFill: 'rgba(255, 255, 255, 0.95)',
    defaults: { bar_opacity: 0, bar_blur: 0, bar_saturate: 100, bar_border_opacity: 0, bar_radius: 8 },
  },
  {
    value: 'light_frost',
    label: '浅色纸感',
    rgb: [246, 246, 244],
    borderRgb: [24, 26, 30],
    textPrimary: '#15171b',
    textSecondary: 'rgba(28, 31, 38, 0.82)',
    textTertiary: 'rgba(42, 46, 56, 0.72)',
    progressTrack: 'rgba(20, 24, 30, 0.12)',
    progressFill: 'rgba(20, 24, 30, 0.82)',
    defaults: { bar_opacity: 76, bar_blur: 24, bar_saturate: 120, bar_border_opacity: 16, bar_radius: 12 },
  },
];

export const HUD_FONT_OPTIONS: Array<{ value: HudFontPreset; label: string }> = [
  { value: 'serif', label: '衬线' },
  { value: 'sans', label: '黑体' },
  { value: 'mono', label: '等宽' },
];

export const HUD_SHADOW_OPTIONS: Array<{ value: HudShadowStyle; label: string }> = [
  { value: 'soft', label: '柔和' },
  { value: 'strong', label: '强阴影' },
  { value: 'glow', label: '微光' },
  { value: 'outline', label: '描边' },
  { value: 'none', label: '无' },
];

export const HUD_MOTION_OPTIONS: Array<{ value: HudTextMotion; label: string }> = [
  { value: 'slide_up', label: '上浮淡入' },
  { value: 'fade', label: '纯淡入' },
  { value: 'blur_in', label: '模糊展开' },
  { value: 'none', label: '无动效' },
];

export const DEFAULT_HUD_FONT = HUD_FONT_FAMILIES.serif;

/** CSS font stack: the chosen installed font first, then the preset for glyphs it lacks. */
export function resolveFontFamily({ font_family, font_preset }: Pick<ResolvedHudParams, 'font_family' | 'font_preset'>): string {
  const fallback = HUD_FONT_FAMILIES[font_preset] ?? DEFAULT_HUD_FONT;
  return font_family ? `"${font_family}", ${fallback}` : fallback;
}

export type ResolvedHudParams = {
  [K in keyof HudStyleParams]-?: NonNullable<HudStyleParams[K]>;
};

export const DEFAULT_HUD_PARAMS: ResolvedHudParams = {
  layout: 'wide_bar',
  card_preset: 'glass',
  bar_opacity: 16,
  bar_blur: 28,
  bar_saturate: 155,
  bar_radius: 12,
  bar_margin_bottom: 24,
  bar_border_opacity: 22,
  font_preset: 'serif',
  font_family: '',
  shadow_style: 'soft',
  shadow_strength: 100,
  text_motion: 'slide_up',
  index_size: 82,
  index_color: '#ffffff',
  reason_size: 40,
  reason_align: 'right',
  reason_width: 0,
  reason_height: 0,
  reason_color: '#ffffff',
  title_size: 44,
  title_color: '#ffffff',
  lyric_scale: 100,
  show_index: true,
  show_reason: true,
  show_bottom_bar: true,
  show_spectrum: true,
  show_progress_bar: true,
  show_album: true,
  show_lyrics: true,
};

export interface HudStyleConfig {
  layout: HudLayout;
  cardPreset: HudCardPreset;
  textMotion: HudTextMotion;
  fontFamily: string;
  indexColor: string;
  indexFontSize: number;
  indexShadow: string;
  reasonColor: string;
  reasonFontSize: number;
  reasonAlign: ResolvedHudParams['reason_align'];
  reasonWidthPct: number;
  reasonHeightPct: number;
  reasonShadow: string;
  barBackground: string;
  barBlurPx: number;
  barSaturatePct: number;
  barBorderColor: string;
  barRadius: number;
  barMarginBottom: number;
  barShadow: string;
  barTextColor: string;
  barSecondaryColor: string;
  barTertiaryColor: string;
  barTextShadow: string;
  progressTrackColor: string;
  progressFillColor: string;
  accentColor: string;
  titleFontSize: number;
  lyricScale: number;
  showIndex: boolean;
  showReason: boolean;
  showBottomBar: boolean;
  showSpectrum: boolean;
  showProgressBar: boolean;
  showAlbum: boolean;
  showLyrics: boolean;
}

function clampNum(value: number | null | undefined, control: HudNumericControl): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return control.defaultValue;
  return Math.max(control.min, Math.min(control.max, value));
}

export function cleanHudParams(params?: HudStyleParams | null): HudStyleParams {
  if (!params) return {};
  const out: HudStyleParams = {};
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      (out as Record<string, unknown>)[k] = v;
    }
  }
  return out;
}

export function mergeHudParams(
  globalHud?: HudStyleParams | null,
  songHud?: HudStyleParams | null,
): ResolvedHudParams {
  const own = cleanHudParams(songHud);
  const merged = {
    ...DEFAULT_HUD_PARAMS,
    ...cleanHudParams(globalHud),
    // A song that picked a preset of its own must not inherit the playlist's installed font on top of it.
    ...(own.font_preset !== undefined && own.font_family === undefined ? { font_family: '' } : {}),
    ...own,
  };
  return {
    layout: (merged.layout ?? DEFAULT_HUD_PARAMS.layout) as HudLayout,
    card_preset: (merged.card_preset ?? DEFAULT_HUD_PARAMS.card_preset) as HudCardPreset,
    bar_opacity: clampNum(merged.bar_opacity, hudNumericControls.bar_opacity),
    bar_blur: clampNum(merged.bar_blur, hudNumericControls.bar_blur),
    bar_saturate: clampNum(merged.bar_saturate, hudNumericControls.bar_saturate),
    bar_radius: clampNum(merged.bar_radius, hudNumericControls.bar_radius),
    bar_margin_bottom: clampNum(merged.bar_margin_bottom, hudNumericControls.bar_margin_bottom),
    bar_border_opacity: clampNum(merged.bar_border_opacity, hudNumericControls.bar_border_opacity),
    font_preset: (merged.font_preset ?? DEFAULT_HUD_PARAMS.font_preset) as HudFontPreset,
    font_family: merged.font_family ?? '',
    shadow_style: (merged.shadow_style ?? DEFAULT_HUD_PARAMS.shadow_style) as HudShadowStyle,
    shadow_strength: clampNum(merged.shadow_strength, hudNumericControls.shadow_strength),
    text_motion: (merged.text_motion ?? DEFAULT_HUD_PARAMS.text_motion) as HudTextMotion,
    index_size: clampNum(merged.index_size, hudNumericControls.index_size),
    index_color: merged.index_color ?? DEFAULT_HUD_PARAMS.index_color,
    reason_size: clampNum(merged.reason_size, hudNumericControls.reason_size),
    reason_align: merged.reason_align === 'left' ? 'left' : 'right',
    reason_width: clampNum(merged.reason_width, hudNumericControls.reason_width),
    reason_height: clampNum(merged.reason_height, hudNumericControls.reason_height),
    reason_color: merged.reason_color ?? DEFAULT_HUD_PARAMS.reason_color,
    title_size: clampNum(merged.title_size, hudNumericControls.title_size),
    title_color: merged.title_color ?? DEFAULT_HUD_PARAMS.title_color,
    lyric_scale: clampNum(merged.lyric_scale, hudNumericControls.lyric_scale),
    show_index: Boolean(merged.show_index),
    show_reason: Boolean(merged.show_reason),
    show_bottom_bar: Boolean(merged.show_bottom_bar),
    show_spectrum: Boolean(merged.show_spectrum),
    show_progress_bar: Boolean(merged.show_progress_bar),
    show_album: Boolean(merged.show_album),
    show_lyrics: Boolean(merged.show_lyrics),
  };
}

function buildTextShadow(
  style: HudShadowStyle,
  strengthPct: number,
  isBright: boolean,
  boost: ShadowBoost | undefined,
  compact: boolean,
  lightCard: boolean,
): string {
  if (style === 'none' || strengthPct <= 0) return 'none';
  const k = Math.max(0, Math.min(2, strengthPct / 100));
  if (style === 'glow') {
    const a1 = +(Math.min(0.95, 0.55 * k)).toFixed(2);
    const a2 = +(Math.min(0.8, 0.32 * k)).toFixed(2);
    const color = lightCard ? '20, 24, 34' : '255, 255, 255';
    return compact
      ? `0 0 ${Math.round(8 * k)}px rgba(${color}, ${a1}), 0 1px 4px rgba(0, 0, 0, ${a2})`
      : `0 0 ${Math.round(14 * k)}px rgba(${color}, ${a1}), 0 2px 10px rgba(0, 0, 0, ${a2})`;
  }
  if (style === 'outline') {
    const a = +(Math.min(0.95, 0.72 * k)).toFixed(2);
    const c = lightCard ? `rgba(255, 255, 255, ${a})` : `rgba(0, 0, 0, ${a})`;
    return `0 1px 0 ${c}, 0 -1px 0 ${c}, 1px 0 0 ${c}, -1px 0 0 ${c}, 0 2px 6px rgba(0, 0, 0, ${+(0.32 * k).toFixed(2)})`;
  }
  if (lightCard && compact) {
    return `0 1px 2px rgba(255, 255, 255, ${+(Math.min(0.85, 0.45 * k)).toFixed(2)})`;
  }
  const strong = style === 'strong' || boost === 'strong' || (boost !== 'normal' && isBright);
  if (compact) {
    const alpha = +(Math.min(0.92, (strong ? 0.56 : 0.3) * k)).toFixed(2);
    const blur = Math.round((strong ? 8 : 5) * Math.max(0.5, k));
    return `0 1px ${blur}px rgba(0, 0, 0, ${alpha})`;
  }
  const alpha = +(Math.min(0.95, (strong ? 0.64 : 0.38) * k)).toFixed(2);
  const blur = Math.round((strong ? 14 : 8) * Math.max(0.5, k));
  return `0 2px ${blur}px rgba(0, 0, 0, ${alpha})`;
}

export function buildSoftTextShadow(isBright: boolean, boost?: ShadowBoost): string {
  return buildTextShadow('soft', 100, isBright, boost, false, false);
}

export function buildSoftBarTextShadow(isBright: boolean, boost?: ShadowBoost): string {
  return buildTextShadow('soft', 100, isBright, boost, true, false);
}

export function resolveHudStyle(
  song: Pick<SongItem, 'detected_bright' | 'shadow_boost' | 'hud_style' | 'palette'>,
  playlistHud?: HudStyleParams | null,
  overrides?: Partial<HudStyleConfig>,
): HudStyleConfig {
  const rawMerged = {
    ...cleanHudParams(playlistHud),
    ...cleanHudParams(song.hud_style),
  };
  const params = mergeHudParams(playlistHud, song.hud_style);
  const preset = HUD_CARD_PRESETS.find(item => item.value === params.card_preset) ?? HUD_CARD_PRESETS[0];
  const isLightCard = params.card_preset === 'light_frost';
  const boost = song.shadow_boost as ShadowBoost | undefined;
  const isIndexBright = Boolean(song.detected_bright?.index);
  const isReasonBright = Boolean(song.detected_bright?.reason);
  const isBottomBright = Boolean(song.detected_bright?.bottom);
  const strongBottom = boost === 'strong' || (boost !== 'normal' && isBottomBright);

  const hasExplicitOpacity = rawMerged.bar_opacity !== undefined;
  const effectiveOpacityPct = hasExplicitOpacity
    ? params.bar_opacity
    : params.card_preset === 'glass' && strongBottom
      ? 28
      : params.bar_opacity;
  const [r, g, b] = params.card_preset === 'glass' && strongBottom && !hasExplicitOpacity
    ? [18, 22, 30]
    : preset.rgb;
  const [br, bg, bb] = preset.borderRgb;
  const barAlpha = +(effectiveOpacityPct / 100).toFixed(3);
  const borderAlpha = +(params.bar_border_opacity / 100).toFixed(3);

  const hasExplicitTitleColor = rawMerged.title_color !== undefined;
  const hasExplicitIndexColor = rawMerged.index_color !== undefined;
  const paletteAccent = song.palette?.accent;
  const accentColor = hasExplicitIndexColor
    ? params.index_color
    : paletteAccent || preset.progressFill;
  const indexColor = hasExplicitIndexColor
    ? params.index_color
    : paletteAccent || params.index_color;
  const progressFillColor = hasExplicitIndexColor
    ? params.index_color
    : paletteAccent || preset.progressFill;
  const barTextColor = hasExplicitTitleColor ? params.title_color : preset.textPrimary;

  const base: HudStyleConfig = {
    layout: params.layout,
    cardPreset: params.card_preset,
    textMotion: params.text_motion,
    fontFamily: resolveFontFamily(params),
    indexColor,
    indexFontSize: params.index_size,
    indexShadow: buildTextShadow(params.shadow_style, params.shadow_strength, isIndexBright, boost, false, false),
    reasonColor: params.reason_color,
    reasonFontSize: params.reason_size,
    reasonAlign: params.reason_align,
    reasonWidthPct: params.reason_width,
    reasonHeightPct: params.reason_height,
    reasonShadow: buildTextShadow(params.shadow_style, params.shadow_strength, isReasonBright, boost, false, false),
    barBackground: barAlpha <= 0 ? 'transparent' : `rgba(${r}, ${g}, ${b}, ${barAlpha})`,
    barBlurPx: params.bar_blur,
    barSaturatePct: params.bar_saturate,
    barBorderColor: borderAlpha <= 0 ? 'transparent' : `rgba(${br}, ${bg}, ${bb}, ${borderAlpha})`,
    barRadius: params.bar_radius,
    barMarginBottom: params.bar_margin_bottom,
    barShadow: barAlpha <= 0 && borderAlpha <= 0 ? 'none' : '0 10px 32px rgba(0, 0, 0, 0.28)',
    barTextColor,
    barSecondaryColor: preset.textSecondary,
    barTertiaryColor: preset.textTertiary,
    barTextShadow: buildTextShadow(params.shadow_style, params.shadow_strength, isBottomBright, boost, true, isLightCard),
    progressTrackColor: preset.progressTrack,
    progressFillColor,
    accentColor,
    titleFontSize: params.title_size,
    lyricScale: params.lyric_scale / 100,
    showIndex: params.show_index,
    showReason: params.show_reason,
    showBottomBar: params.show_bottom_bar,
    showSpectrum: params.show_spectrum,
    showProgressBar: params.show_progress_bar,
    showAlbum: params.show_album,
    showLyrics: params.show_lyrics,
  };

  return overrides ? { ...base, ...overrides } : base;
}
