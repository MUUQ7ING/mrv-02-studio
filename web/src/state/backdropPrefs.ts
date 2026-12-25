import { useSyncExternalStore } from 'react';

export interface BackdropConfig {
  mode: 'cover' | 'custom';
  baseColor: string;
  primaryColor: string;
  secondaryColor: string;
  blur: number;        // px (40 - 180)
  brightness: number;  // % (40 - 150)
  opacity: number;     // % (0 - 65)
  saturate: number;    // % (60 - 200)
  gridOpacity: number; // % (0 - 100)
  activePresetId: string | null;
}

export interface BackdropPreset {
  id: string;
  name: string;
  baseColor: string;
  primaryColor: string;
  secondaryColor: string;
  blur: number;
  brightness: number;
  opacity: number;
  saturate: number;
  gridOpacity: number;
}

export const DEFAULT_BACKDROP_CONFIG: BackdropConfig = {
  mode: 'cover',
  baseColor: '#15171b',
  primaryColor: '#7c9cf5',
  secondaryColor: '#3a4254',
  blur: 110,
  brightness: 95,
  opacity: 28,
  saturate: 145,
  gridOpacity: 100,
  activePresetId: null,
};

export const RECOMMENDED_BACKDROP_PRESETS: readonly BackdropPreset[] = [
  { id: 'untitled', name: '无题', baseColor: '#121418', primaryColor: '#a6b1c8', secondaryColor: '#252a34', blur: 110, brightness: 95, opacity: 26, saturate: 120, gridOpacity: 100 },
  { id: 'ultramarine', name: '群青', baseColor: '#0a1020', primaryColor: '#4c9aff', secondaryColor: '#162c54', blur: 115, brightness: 100, opacity: 38, saturate: 145, gridOpacity: 90 },
  { id: 'whitepaper', name: '白纸', baseColor: '#17130f', primaryColor: '#d4b48a', secondaryColor: '#3a2d21', blur: 120, brightness: 98, opacity: 34, saturate: 125, gridOpacity: 85 },
  { id: 'bluebird', name: '青鸟', baseColor: '#091614', primaryColor: '#18d4b4', secondaryColor: '#10382f', blur: 110, brightness: 100, opacity: 36, saturate: 140, gridOpacity: 90 },
  { id: 'hanamizu', name: '花水', baseColor: '#160d16', primaryColor: '#6ea8fe', secondaryColor: '#461e3e', blur: 115, brightness: 102, opacity: 38, saturate: 145, gridOpacity: 85 },
  { id: 'natsukasumi', name: '夏霞', baseColor: '#17110b', primaryColor: '#22d3ee', secondaryColor: '#4a2a12', blur: 120, brightness: 100, opacity: 36, saturate: 145, gridOpacity: 85 },
  { id: 'lilac', name: '丁香', baseColor: '#101511', primaryColor: '#d6a4e8', secondaryColor: '#223326', blur: 115, brightness: 98, opacity: 34, saturate: 135, gridOpacity: 90 },
  { id: 'moonwalk', name: '月步', baseColor: '#0d0d22', primaryColor: '#f5b726', secondaryColor: '#261d58', blur: 115, brightness: 102, opacity: 38, saturate: 150, gridOpacity: 90 },
  { id: 'mikan', name: '蜜柑', baseColor: '#1a0a0a', primaryColor: '#ef2323', secondaryColor: '#561313', blur: 110, brightness: 100, opacity: 36, saturate: 145, gridOpacity: 85 },
  { id: 'gentou', name: '幻灯', baseColor: '#091517', primaryColor: '#e935f2', secondaryColor: '#113a3d', blur: 115, brightness: 102, opacity: 40, saturate: 155, gridOpacity: 85 },
  { id: 'haruhi', name: '春日', baseColor: '#170b1a', primaryColor: '#f96518', secondaryColor: '#4b164e', blur: 115, brightness: 102, opacity: 38, saturate: 150, gridOpacity: 85 },
  { id: 'mayonaka', name: '真夜', baseColor: '#110a1a', primaryColor: '#5be02e', secondaryColor: '#3b1557', blur: 115, brightness: 100, opacity: 36, saturate: 145, gridOpacity: 90 },
];

const CONFIG_KEY = 'mrv_backdrop_config_v1';
const CUSTOM_PRESETS_KEY = 'mrv_backdrop_custom_presets_v1';

interface BackdropStoreState {
  config: BackdropConfig;
  customPresets: BackdropPreset[];
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function sanitizeColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim()) ? value.trim() : fallback;
}

function loadConfig(): BackdropConfig {
  try {
    const raw = JSON.parse(localStorage.getItem(CONFIG_KEY) || '{}') as Partial<BackdropConfig>;
    return {
      mode: raw.mode === 'custom' ? 'custom' : 'cover',
      baseColor: sanitizeColor(raw.baseColor, DEFAULT_BACKDROP_CONFIG.baseColor),
      primaryColor: sanitizeColor(raw.primaryColor, DEFAULT_BACKDROP_CONFIG.primaryColor),
      secondaryColor: sanitizeColor(raw.secondaryColor, DEFAULT_BACKDROP_CONFIG.secondaryColor),
      blur: clamp(raw.blur as number, 40, 180, DEFAULT_BACKDROP_CONFIG.blur),
      brightness: clamp(raw.brightness as number, 40, 150, DEFAULT_BACKDROP_CONFIG.brightness),
      opacity: clamp(raw.opacity as number, 0, 65, DEFAULT_BACKDROP_CONFIG.opacity),
      saturate: clamp(raw.saturate as number, 60, 200, DEFAULT_BACKDROP_CONFIG.saturate),
      gridOpacity: clamp(raw.gridOpacity as number, 0, 100, DEFAULT_BACKDROP_CONFIG.gridOpacity),
      activePresetId: typeof raw.activePresetId === 'string' ? raw.activePresetId : null,
    };
  } catch {
    return { ...DEFAULT_BACKDROP_CONFIG };
  }
}

function loadCustomPresets(): BackdropPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(CUSTOM_PRESETS_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((item): item is Partial<BackdropPreset> => Boolean(item && typeof item === 'object' && typeof item.name === 'string'))
      .slice(0, 24)
      .map((item, idx) => ({
        id: typeof item.id === 'string' && item.id ? item.id : `custom-${idx}`,
        name: String(item.name).trim().slice(0, 16) || '自定义',
        baseColor: sanitizeColor(item.baseColor, DEFAULT_BACKDROP_CONFIG.baseColor),
        primaryColor: sanitizeColor(item.primaryColor, DEFAULT_BACKDROP_CONFIG.primaryColor),
        secondaryColor: sanitizeColor(item.secondaryColor, DEFAULT_BACKDROP_CONFIG.secondaryColor),
        blur: clamp(item.blur as number, 40, 180, DEFAULT_BACKDROP_CONFIG.blur),
        brightness: clamp(item.brightness as number, 40, 150, DEFAULT_BACKDROP_CONFIG.brightness),
        opacity: clamp(item.opacity as number, 0, 65, DEFAULT_BACKDROP_CONFIG.opacity),
        saturate: clamp(item.saturate as number, 60, 200, DEFAULT_BACKDROP_CONFIG.saturate),
        gridOpacity: clamp(item.gridOpacity as number, 0, 100, DEFAULT_BACKDROP_CONFIG.gridOpacity),
      }));
  } catch {
    return [];
  }
}

let state: BackdropStoreState = {
  config: loadConfig(),
  customPresets: loadCustomPresets(),
};

const listeners = new Set<() => void>();

function emit(next: BackdropStoreState) {
  state = next;
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(state.config));
    localStorage.setItem(CUSTOM_PRESETS_KEY, JSON.stringify(state.customPresets));
  } catch {
    // ignore storage quota errors
  }
  listeners.forEach(fn => fn());
}

export function updateBackdropConfig(patch: Partial<BackdropConfig>) {
  emit({
    ...state,
    config: { ...state.config, ...patch },
  });
}

export function applyBackdropPreset(preset: BackdropPreset) {
  emit({
    ...state,
    config: {
      mode: 'custom',
      baseColor: preset.baseColor,
      primaryColor: preset.primaryColor,
      secondaryColor: preset.secondaryColor,
      blur: preset.blur,
      brightness: preset.brightness,
      opacity: preset.opacity,
      saturate: preset.saturate,
      gridOpacity: preset.gridOpacity,
      activePresetId: preset.id,
    },
  });
}

export function saveCustomBackdropPreset(name: string) {
  const cleanName = name.trim().slice(0, 16);
  if (!cleanName) return;
  const id = `custom-${Date.now().toString(36)}`;
  const preset: BackdropPreset = {
    id,
    name: cleanName,
    baseColor: state.config.baseColor,
    primaryColor: state.config.primaryColor,
    secondaryColor: state.config.secondaryColor,
    blur: state.config.blur,
    brightness: state.config.brightness,
    opacity: state.config.opacity,
    saturate: state.config.saturate,
    gridOpacity: state.config.gridOpacity,
  };
  emit({
    config: { ...state.config, mode: 'custom', activePresetId: id },
    customPresets: [...state.customPresets, preset],
  });
}

export function deleteCustomBackdropPreset(id: string) {
  emit({
    config: state.config.activePresetId === id
      ? { ...state.config, activePresetId: null }
      : state.config,
    customPresets: state.customPresets.filter(p => p.id !== id),
  });
}

export function resetBackdropConfig() {
  emit({
    ...state,
    config: { ...DEFAULT_BACKDROP_CONFIG },
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function getSnapshot() {
  return state;
}

export function useBackdropPrefs() {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
