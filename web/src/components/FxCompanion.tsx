import { useEditorSave } from '../state/editorSave';
import { useEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { Check, Crosshair, Download, Pin, PinOff, RotateCcw, Save, Unlink, Upload, X } from 'lucide-react';
import {
  defaultVisualParams,
  visualParamControls,
  type VisualParamKey,
} from '../../../remotion/src/utils/visualParams';
import { LYRIC_GLOW_DEFAULT, LYRIC_GLOW_MAX, LYRIC_GLOW_MIN, resolveIncomingStyle } from '../../../remotion/src/utils/segments';
import { canDecodeAudioUrl } from '../../../remotion/src/utils/audioSources';
import { usesFluidBackdrop } from '../../../remotion/src/effects/registry';
import { VISUAL_EFFECT_OPTIONS, type VisualModifierId } from '../types/studio';
import { parseFxPreset, readFxPreset, shownStage, stageOptions, type FxPreset } from '../state/fxPreset';
import { usePlaylistSegments } from '../state/usePlaylistSegments';
import { useStudioStore } from '../state/useStudioStore';
import { downloadJsonFile, useFloatingPanel } from './useFloatingPanel';
import {
  FX_MODIFIER_CATALOG,
  FX_MODIFIER_GROUPS,
  getModifierAvailability,
} from './fx/fxCatalog';
import type { FxScope } from './fx/FxRack';
import { FxMenuReadout } from './ui/FxMenuReadout';
import { RotaryKnob } from './ui/RotaryKnob';
import { Segmented } from './ui/Segmented';
import { TactileButton } from './ui/TactileButton';
import '../styles/fx-companion.css';

const DEFAULT_WIDTH = 312;
const MIN_WIDTH = 280;
const MAX_WIDTH = 560;
const MIN_HEIGHT = 360;
const SIZE_STORAGE_KEY = 'mrv_fx_companion_size';

const coverControls = ['cover_x', 'cover_y', 'cover_scale'] as const;
const lyricsControls = ['lyrics_x', 'lyrics_y', 'lyrics_scale'] as const;
const beatPulseControls = ['beat_decay', 'beat_accent', 'beat_lead'] as const;
const amplitudeModifiers: VisualModifierId[] = [
  'spectrum_terrain',
  'waveform_aura',
  'cyber_hud',
  'radial_spectrum',
  'led_vu_matrix',
  'neon_ribbons',
];
const glowModifiers: VisualModifierId[] = [
  'waveform_aura',
  'cyber_hud',
  'radial_spectrum',
  'neon_ribbons',
];

const modifierCardId: Record<VisualModifierId, string> = {
  beat_pulse: 'beat_pulse',
  float_3d: 'float_3d',
  glitch: 'glitch',
  retro_crt: 'retro_crt',
  vinyl_sleeve: 'vinyl_spin',
  spectrum_terrain: 'spectrum_terrain',
  waveform_aura: 'waveform_aura',
  cyber_hud: 'audio_master',
  radial_spectrum: 'vinyl_spin',
  led_vu_matrix: 'led_vu_matrix',
  neon_ribbons: 'neon_ribbons',
  background_particles: 'background_particles',
  grid_background: 'grid_background',
  flow_lyrics: 'flow_lyrics',
};

const paramMeta: Record<VisualParamKey, { label: string; unit: string; tone?: 'ivory' | 'blue' | 'orange' | 'green' }> = {
  cover_x: { label: '横向', unit: '%', tone: 'ivory' },
  cover_y: { label: '纵向', unit: '%', tone: 'ivory' },
  cover_scale: { label: '缩放', unit: '%', tone: 'ivory' },
  bg_blur: { label: '背景模糊', unit: '%', tone: 'ivory' },
  bg_brightness: { label: '背景亮度', unit: '%', tone: 'ivory' },
  bg_source: { label: '背景来源', unit: '', tone: 'ivory' },
  fluid_speed: { label: '流动速度', unit: '%', tone: 'blue' },
  fluid_react: { label: '律动强度', unit: '%', tone: 'orange' },
  fluid_saturation: { label: '鲜艳度', unit: '%', tone: 'ivory' },
  fluid_brightness: { label: '背景亮度', unit: '%', tone: 'ivory' },
  lyrics_x: { label: '横向', unit: '%', tone: 'blue' },
  lyrics_y: { label: '纵向', unit: '%', tone: 'blue' },
  lyrics_scale: { label: '字号', unit: '%', tone: 'blue' },
  stage_cover_tilt: { label: '封面侧转', unit: '°', tone: 'ivory' },
  stage_motion: { label: '漂浮幅度', unit: '%', tone: 'ivory' },
  stage_bg_brightness: { label: '背景亮度', unit: '%', tone: 'ivory' },
  stage_lyrics_tilt: { label: '歌词侧转', unit: '°', tone: 'blue' },
  stage_row_height: { label: '歌词行高', unit: 'px', tone: 'blue' },
  stage_context_opacity: { label: '其余行亮度', unit: '%', tone: 'blue' },
  stage_scroll_speed: { label: '滚动速度', unit: '%', tone: 'blue' },
  amplitude: { label: '总幅度', unit: '%', tone: 'orange' },
  glow_intensity: { label: '霓虹辉光', unit: '%', tone: 'blue' },
  beat_strength: { label: '脉冲强度', unit: '%', tone: 'orange' },
  beat_mode: { label: '采样模式', unit: '', tone: 'orange' },
  beat_target: { label: '动效作用', unit: '', tone: 'orange' },
  beat_decay: { label: '衰减', unit: 'ms', tone: 'orange' },
  beat_accent: { label: '强拍加重', unit: '%', tone: 'orange' },
  beat_lead: { label: '提前量', unit: 'ms', tone: 'orange' },
  float_intensity: { label: '悬浮幅度', unit: '%', tone: 'blue' },
  glitch_intensity: { label: '故障强度', unit: '%', tone: 'orange' },
  glitch_sensitivity: { label: '触发灵敏', unit: '%', tone: 'orange' },
  glitch_style: { label: '故障风格', unit: '', tone: 'orange' },
  glitch_band_y: { label: '撕裂位置', unit: '%', tone: 'orange' },
  crt_intensity: { label: '复古强度', unit: '%', tone: 'ivory' },
  particle_density: { label: '粒子密度', unit: '%', tone: 'green' },
  particle_speed: { label: '漂浮速度', unit: '%', tone: 'green' },
  grid_size: { label: '网格间距', unit: 'px', tone: 'blue' },
  grid_opacity: { label: '网格显隐', unit: '%', tone: 'blue' },
  vinyl_speed: { label: '黑胶转速', unit: '%', tone: 'orange' },
  vu_columns: { label: '电平柱数', unit: '列', tone: 'green' },
  ribbon_speed: { label: '丝带流速', unit: '%', tone: 'blue' },
  terrain_speed: { label: '地形速度', unit: '%', tone: 'green' },
  wave_style: { label: '波形形态', unit: '', tone: 'blue' },
};

export function FxCompanion({
  hidden,
  scope = 'track',
  onScopeChange,
  draft,
  onDraft,
  pinned,
  onTogglePin,
  onClose,
  onSequencePreview,
  focusModifier,
}: {
  hidden: boolean;
  scope?: FxScope;
  onScopeChange?: (scope: FxScope) => void;
  draft: FxPreset | null;
  onDraft: (preset: FxPreset | null, target?: symbol, options?: { applied?: boolean; coalesceKey?: string }) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  onClose?: () => void;
  onSequencePreview: (frame: number) => void;
  focusModifier?: { id: VisualModifierId; nonce: number } | null;
}) {
  const {
    activeSong, activeClip, activeClips, activeClipIdx, activeIdx, activeBeatMap, playlist, fxSelection, applyFxPreset, isSaving,
    loadingLyrics, lyricsLines, updateActiveSongField,
  } = useStudioStore();
  const { save: saveEditor } = useEditorSave();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ target: symbol; text: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { asideRef, resizing, moving, moved, moveHandlers, resizeHandlers } = useFloatingPanel({
    storageKey: SIZE_STORAGE_KEY,
    cssVarPrefix: 'fx-companion',
    defaultWidth: DEFAULT_WIDTH,
    minWidth: MIN_WIDTH,
    maxWidth: MAX_WIDTH,
    maxWidthViewportRatio: 0.45,
    minHeight: MIN_HEIGHT,
  });

  const multiClip = activeClips.length > 1;
  const isClipScope = multiClip && scope === 'clip';
  const target = isClipScope ? (fxSelection?.clip ?? fxSelection?.song) : fxSelection?.song;
  const preset = activeSong ? draft ?? readFxPreset(activeSong, isClipScope ? activeClip : null) : null;

  useEffect(() => {
    if (!focusModifier || hidden) return;
    const cardId = modifierCardId[focusModifier.id];
    const card = asideRef.current?.querySelector<HTMLDetailsElement>(`[data-testid="fx-card-${cardId}"]`);
    if (!card) return;
    card.open = true;
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [focusModifier, hidden, asideRef]);
  const media = activeSong?.has_normalized ? activeSong.normalized_path
    : activeSong?.has_file ? activeSong.file_path : activeSong?.has_audio ? activeSong.audio_path : '';
  const hasAudio = canDecodeAudioUrl(media);
  const hasCover = Boolean(activeSong?.has_cover || activeSong?.cover_url);
  const hasMv = Boolean(activeSong?.has_file || activeSong?.has_normalized) && activeSong?.media_source !== 'netease_cover';
  const hasLyrics = activeSong?.lyrics_enabled !== false && Boolean(
    lyricsLines.length || (loadingLyrics && activeSong?.has_lyrics),
  );
  const clipOverride = Boolean(fxSelection?.clip && (activeClip?.visual_effect != null ||
    activeClip?.visual_modifiers != null || activeClip?.visual_params != null));
  const groupBusy = pending || isSaving;
  const showLyricGlow = Boolean(activeSong && resolveIncomingStyle(activeSong, playlist) === 'lyric_glow');
  const fps = playlist.fps || 60;
  const allSegments = usePlaylistSegments(fps);
  const segments = showLyricGlow ? allSegments : [];
  const entryIndex = segments.findIndex(segment => segment.songIndex === activeIdx && segment.clipIndex === 0);
  const glowFrames = segments[entryIndex]?.lyricGlowFrames;
  const returnSeconds = activeSong?.lyric_glow_return ?? LYRIC_GLOW_DEFAULT;
  const previewLyricGlow = () => onSequencePreview(segments.slice(0, entryIndex).reduce(
    (frame, segment) => frame + segment.durationFrames - segment.transitionAfterFrames + segment.blackAfterFrames, 0,
  ));

  const edit = (next: FxPreset | null, key = target, coalesceKey?: string) => {
    if (!key) return;
    setFeedback(null);
    onDraft(next, key, coalesceKey ? { coalesceKey } : undefined);
  };

  const save = async (applyScope: 'song' | 'clip' | 'inherit') => {
    if (!fxSelection || !target || !preset || groupBusy) return;
    setPending(true);
    setFeedback(null);
    try {
      const ok = await applyFxPreset({
        song: fxSelection.song,
        clip: applyScope === 'song' ? null : fxSelection.clip,
      }, applyScope === 'inherit' ? null : preset);
      if (ok) {
        const clearTarget = applyScope === 'inherit' ? (fxSelection.clip ?? target) : target;
        onDraft(null, clearTarget, { applied: true });
      }
      setFeedback({
        target,
        text: ok
          ? applyScope === 'inherit' ? '已跟随曲目' : applyScope === 'clip' ? '已应用到片段' : '已应用到曲目'
          : '保存失败，可以重试',
      });
    } finally {
      setPending(false);
    }
  };

  const importPreset = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || !target) return;
    try {
      edit(parseFxPreset(await file.text()), target);
    } catch (error) {
      setFeedback({
        target,
        text: error instanceof SyntaxError ? '无法读取预设 JSON'
          : error instanceof Error ? error.message : '无法导入预设',
      });
    }
  };

  const exportPreset = () => {
    if (!preset) return;
    downloadJsonFile(preset, 'mrv-fx-preset.json');
  };

  const resetAllParams = () => {
    if (!preset) return;
    edit({ ...preset, visual_params: { ...defaultVisualParams } });
  };

  const renderCard = ({
    id,
    title,
    code,
    knobs = [],
    faders = [],
    missing,
    extra,
  }: {
    id: string;
    title: string;
    code: string;
    knobs?: readonly VisualParamKey[];
    faders?: readonly VisualParamKey[];
    missing?: string;
    extra?: ReactNode;
  }) => {
    if (!preset) return null;
    const allKeys: VisualParamKey[] = [...knobs, ...faders];
    const change = (key: VisualParamKey, value: number) => edit({
      ...preset,
      visual_params: { ...preset.visual_params, [key]: value },
    }, target, `param:${key}`);
    const reset = () => edit({
      ...preset,
      visual_params: {
        ...preset.visual_params,
        ...Object.fromEntries(allKeys.map(key => [key, visualParamControls[key].initial])),
      },
    });
    const dirty = allKeys.some(key => preset.visual_params[key] !== visualParamControls[key].initial);

    return (
      <details key={id} className="fx-companion-card" data-testid={`fx-card-${id}`} open>
        <summary className="fx-companion-card-head">
          <span className="fx-companion-card-title">
            <span className={dirty ? 'te-led accent' : 'te-led green'} aria-hidden="true" />
            <span>{title}</span>
          </span>
          <span className="fx-companion-card-code">{code}</span>
        </summary>
        <fieldset className="fx-companion-card-body" disabled={groupBusy}>
          {missing ? (
            <p className="fx-companion-missing">{missing}</p>
          ) : (
            <>
              {extra}
              {knobs.length > 0 && (
                <div className="fx-companion-controls">
                  {knobs.map(key => {
                    const { min, max, initial } = visualParamControls[key];
                    const { label, unit, tone = 'ivory' } = paramMeta[key];
                    return (
                      <RotaryKnob
                        key={key}
                        label={label}
                        value={preset.visual_params[key]}
                        min={min}
                        max={max}
                        step={1}
                        defaultValue={initial}
                        unit={unit}
                        tone={tone}
                        compact
                        disabled={groupBusy}
                        testId={`fx-param-${key}`}
                        onChange={next => change(key, next)}
                      />
                    );
                  })}
                </div>
              )}
              {faders.length > 0 && (
                <div className="fx-companion-faders">
                  {faders.map(key => {
                    const { min, max } = visualParamControls[key];
                    const { label, unit } = paramMeta[key];
                    const value = preset.visual_params[key];
                    return (
                      <label className="fx-companion-fader" key={key}>
                        <span>{label}</span>
                        <input
                          className="hardware-fader"
                          type="range"
                          min={min}
                          max={max}
                          step={1}
                          value={value}
                          data-testid={`fx-param-${key}`}
                          aria-valuetext={`${value}${unit}`}
                          onChange={event => change(key, event.currentTarget.valueAsNumber)}
                        />
                        <span aria-hidden="true">{value}{unit}</span>
                      </label>
                    );
                  })}
                </div>
              )}
              <TactileButton
                size="xs"
                className="fx-companion-reset"
                aria-label="恢复当前模块默认参数"
                title="恢复当前模块默认参数"
                disabled={!dirty || groupBusy}
                onClick={reset}
              >
                <RotateCcw size={11} strokeWidth={2} aria-hidden="true" />
                <span>RESET</span>
              </TactileButton>
            </>
          )}
        </fieldset>
      </details>
    );
  };

  const enabledModifiers = preset?.visual_modifiers ?? [];
  const has = (id: VisualModifierId) => enabledModifiers.includes(id);
  const effect = preset && activeSong ? shownStage(activeSong, preset.visual_effect, enabledModifiers) : 'mv';
  const standingLyrics = effect === 'lyric_stage';
  const options = activeSong ? stageOptions(activeSong) : VISUAL_EFFECT_OPTIONS;
  const index = Math.max(0, options.findIndex(option => option.value === effect));
  const showCoverCard = effect !== 'fluid' && (effect !== 'mv' || !hasMv);
  const fluidBackdrop = Boolean(preset && usesFluidBackdrop(effect, preset.visual_params.bg_source, hasMv));
  const showFluidCard = fluidBackdrop && (hasCover || effect === 'fluid');
  const showAudioMaster = amplitudeModifiers.some(has);
  const showGlow = glowModifiers.some(has);
  const anyParamModified = preset
    ? Object.entries(visualParamControls).some(([key, ctrl]) => preset.visual_params[key as VisualParamKey] !== ctrl.initial)
    : false;

  return (
    <aside
      ref={asideRef}
      className={['fx-companion', resizing ? 'resizing' : '', moving ? 'moving' : '', moved ? 'moved' : ''].filter(Boolean).join(' ')}
      data-testid="fx-companion"
      aria-label="FX 副机"
      hidden={hidden}
    >
      <div className="fx-companion-top">
        <header
          className="fx-companion-header"
          data-testid="fx-companion-drag-handle"
          tabIndex={0}
          title="拖拽移动副机位置，双击复位"
          aria-label="拖拽移动 FX 副机，双击复位"
          {...moveHandlers}
        >
          <strong>FX 副机</strong>
          <span className="fx-companion-badges">
            <span className="fx-companion-count">{enabledModifiers.length} FX</span>
            <span>MRV–02</span>
            {onTogglePin && (
              <button
                type="button"
                className={`fx-companion-pin${pinned ? ' is-pinned' : ''}`}
                data-testid="fx-companion-pin"
                aria-label={pinned ? '取消固定 FX 副机' : '固定 FX 副机'}
                aria-pressed={Boolean(pinned)}
                data-control-tooltip={pinned ? '取消固定（改为靠边自动弹出与收回）' : '固定副机（鼠标离开不自动收回）'}
                onPointerDown={event => event.stopPropagation()}
                onClick={event => {
                  event.stopPropagation();
                  onTogglePin();
                }}
              >
                {pinned ? <PinOff size={12} strokeWidth={2.2} aria-hidden="true" /> : <Pin size={12} strokeWidth={2.2} aria-hidden="true" />}
              </button>
            )}
            {onClose && (
              <button
                type="button"
                className="fx-companion-close"
                data-testid="fx-companion-close"
                aria-label="收起 FX 副机"
                data-control-tooltip="收起 FX 副机到屏幕右侧"
                onPointerDown={event => event.stopPropagation()}
                onClick={event => {
                  event.stopPropagation();
                  onClose();
                }}
              >
                ×
              </button>
            )}
          </span>
        </header>
        <div className="fx-companion-display">
          <strong>{activeSong?.title || 'NO TRACK'}</strong>
          <span>
            {!target
              ? 'SELECT TRACK'
              : isClipScope
                ? `CLIP ${activeClipIdx + 1} · ${clipOverride ? 'CUSTOM' : 'INHERIT'}`
                : multiClip && clipOverride
                  ? `TRACK · CLIP ${activeClipIdx + 1} CUSTOM`
                  : 'TRACK'}
          </span>
          {draft && <span className="fx-companion-draft">PREVIEW · UNSAVED</span>}
        </div>
        {multiClip && onScopeChange && (
          <div className="fx-companion-scope-bar" data-testid="fx-companion-scope-bar">
            <Segmented<FxScope>
              size="s"
              value={scope}
              onChange={onScopeChange}
              options={[
                { value: 'track', label: 'TRACK', tooltip: '作用于整首曲目', testId: 'fx-companion-scope-track' },
                { value: 'clip', label: `CLIP ${activeClipIdx + 1}`, tooltip: `仅覆盖当前片段 ${activeClipIdx + 1}`, testId: 'fx-companion-scope-clip' },
              ]}
            />
          </div>
        )}
        {preset && (
          <div className="fx-companion-preset">
            <RotaryKnob
              label="效果"
              value={index}
              min={0}
              max={options.length - 1}
              step={1}
              defaultValue={0}
              unit=""
              tone="orange"
              compact
              hideValue
              disabled={groupBusy}
              valueText={options[index].label}
              testId="fx-companion-effect"
              onChange={next => edit({ ...preset, visual_effect: options[next].value })}
            />
            <div className="fx-companion-preset-meta">
              <span className="fx-companion-preset-label">VISUAL STAGE</span>
              <FxMenuReadout
                label="VISUAL STAGE"
                readout={options[index].label}
                index={`${String(index + 1).padStart(2, '0')} / ${String(options.length).padStart(2, '0')}`}
                testId="fx-companion-effect-readout"
                current={options[index].value}
                options={options.map(option => ({ ...option, checked: option.value === effect }))}
                onSelect={selected => edit({ ...preset, visual_effect: selected })}
              />
            </div>
            <TactileButton
              size="xs"
              className="fx-companion-reset-all"
              data-testid="fx-reset-all-btn"
              aria-label="重置全部特效参数"
              title="将当前曲目的全部 FX 参数重置为默认"
              disabled={!anyParamModified || groupBusy}
              onClick={resetAllParams}
            >
              <RotateCcw size={11} strokeWidth={2} aria-hidden="true" />
              <span>RESET</span>
            </TactileButton>
          </div>
        )}
      </div>

      {preset && (
        <>
          <div className="fx-companion-rack">
            <div className="fx-companion-matrix" aria-label="修饰器">
              {FX_MODIFIER_GROUPS.map(section => (
                <div key={section.id} className="fx-companion-matrix-group">
                  <span className="fx-companion-matrix-label">{section.title}</span>
                  <div className="fx-companion-modifiers">
                    {section.ids.map(id => {
                      const mod = FX_MODIFIER_CATALOG[id];
                      if (!mod) return null;
                      const isOn = has(id);
                      const availability = getModifierAvailability(id, {
                        hasAudio,
                        effectiveVisualEffect: effect,
                        activeModifiers: enabledModifiers,
                      });
                      const tooltip = availability.disabled && availability.reason
                        ? `${mod.label} (${mod.code}) · ${availability.reason}`
                        : `${isOn ? '关闭' : '开启'} ${mod.label} (${mod.code})`;
                      return (
                        <TactileButton
                          key={id}
                          size="xs"
                          className="fx-mod-chip"
                          aria-pressed={isOn}
                          aria-label={availability.disabled && availability.reason ? `${mod.label}（${availability.reason}）` : mod.label}
                          title={tooltip}
                          disabled={groupBusy || availability.disabled}
                          onClick={() => edit({
                            ...preset,
                            visual_modifiers: isOn
                              ? preset.visual_modifiers.filter(modifier => modifier !== id)
                              : [...preset.visual_modifiers, id],
                          })}
                        >
                          <span className={isOn && !availability.disabled ? 'te-led accent' : 'te-led off'} aria-hidden="true" />
                          <span>{mod.code}</span>
                        </TactileButton>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            <div className="fx-companion-cards">
              {showLyricGlow && renderCard({
                id: 'lyric_glow',
                title: '发光歌词转场',
                code: 'IN',
                extra: (
                  <>
                    <div className="fx-companion-controls">
                      <RotaryKnob label="恢复 MV 画面" tone="blue" compact min={LYRIC_GLOW_MIN}
                        max={Math.max(8, Math.ceil(returnSeconds))} exactMax={LYRIC_GLOW_MAX}
                        step={0.1} unit="s" value={returnSeconds} defaultValue={LYRIC_GLOW_DEFAULT}
                        disabled={groupBusy} testId="fx-lyric-glow-return"
                        onChange={seconds => updateActiveSongField('lyric_glow_return', seconds)} />
                    </div>
                    {!glowFrames && <p className="fx-companion-missing">当前片段无可用入场时段</p>}
                    {glowFrames != null && glowFrames < Math.round(returnSeconds * fps) && (
                      <p className="fx-companion-missing">可用时长 {(glowFrames / fps).toFixed(2)}s</p>
                    )}
                    {Boolean(glowFrames) && !hasLyrics && <p className="fx-companion-missing">无歌词，入场仅暗化</p>}
                    <div className="fx-companion-actions">
                      <TactileButton size="xs" disabled={!glowFrames} aria-label="定位到发光歌词入场位置" title="定位到发光歌词入场位置预览" onClick={previewLyricGlow}>
                        <Crosshair size={11} strokeWidth={2} aria-hidden="true" />
                        <span>CUE</span>
                      </TactileButton>
                      <TactileButton size="xs" aria-label="保存入场设置" title="保存发光歌词入场设置" onClick={() => void saveEditor()}>
                        <Save size={11} strokeWidth={2} aria-hidden="true" />
                        <span>SAVE</span>
                      </TactileButton>
                    </div>
                  </>
                ),
              })}
              {showCoverCard && renderCard({
                id: 'cover',
                title: standingLyrics ? '侧立封面' : '封面舞台',
                code: 'COVER',
                knobs: coverControls,
                faders: [
                  ...(standingLyrics ? ['stage_cover_tilt', 'stage_motion'] as const : []),
                  ...(fluidBackdrop ? [] : ['bg_blur', standingLyrics ? 'stage_bg_brightness' : 'bg_brightness'] as const),
                ],
                missing: hasCover || standingLyrics ? undefined : '此曲目缺少封面',
                extra: (
                  <div className="hud-option-group">
                    <span className="fx-companion-matrix-label">BACKGROUND SOURCE</span>
                    <div className="hud-chip-grid hud-chip-grid-2">
                      {([
                        { value: 0, label: '自动', tooltip: standingLyrics ? '有 MV 时用 MV，没有时用流体' : '有 MV 时用静态封面，没有时用流体' },
                        { value: 3, label: '流体', tooltip: '用封面颜色生成随音乐流动的背景' },
                        { value: 1, label: '静态封面', tooltip: '用模糊的封面当背景' },
                        { value: 2, label: '动态 MV', tooltip: hasMv ? '用模糊的 MV 当背景' : '此曲目暂无可用 MV 视频' },
                      ] as const).map(opt => {
                        const active = Math.round(preset.visual_params.bg_source) === opt.value;
                        const disabled = groupBusy || (opt.value === 2 && !hasMv);
                        return (
                          <TactileButton
                            key={opt.value}
                            size="xs"
                            className="fx-mod-chip hud-chip"
                            aria-pressed={active}
                            disabled={disabled}
                            title={opt.tooltip}
                            data-testid={`fx-bg-source-${opt.value}`}
                            onClick={() => edit({
                              ...preset,
                              visual_params: { ...preset.visual_params, bg_source: opt.value },
                            })}
                          >
                            {opt.label}
                          </TactileButton>
                        );
                      })}
                    </div>
                  </div>
                ),
              })}
              {showFluidCard && renderCard({
                id: 'fluid',
                title: '流体背景',
                code: 'FLUID',
                faders: hasAudio || activeBeatMap
                  ? ['fluid_react', 'fluid_speed', 'fluid_saturation', 'fluid_brightness']
                  : ['fluid_speed', 'fluid_saturation', 'fluid_brightness'],
                missing: hasCover ? undefined : '此曲目缺少封面',
              })}
              {standingLyrics && renderCard({
                id: 'lyric_stage',
                title: '侧立歌词',
                code: 'LYRICS',
                knobs: lyricsControls,
                faders: ['stage_lyrics_tilt', 'stage_row_height', 'stage_context_opacity', 'stage_scroll_speed'],
              })}
              {!standingLyrics && has('flow_lyrics') && renderCard({
                id: 'flow_lyrics',
                title: '流光歌词',
                code: 'FLOW',
                knobs: lyricsControls,
                missing: hasLyrics ? undefined : '此曲目暂无可用歌词',
              })}
              {showAudioMaster && renderCard({
                id: 'audio_master',
                title: '音频响应总控',
                code: 'AUDIO',
                faders: showGlow ? ['amplitude', 'glow_intensity'] : ['amplitude'],
                missing: hasAudio ? undefined : '此曲目缺少可用音频',
              })}
              {has('waveform_aura') && hasAudio && renderCard({
                id: 'waveform_aura',
                title: '波形形态',
                code: 'WAVE',
                extra: (
                  <div className="hud-option-group">
                    <span className="fx-companion-matrix-label">WAVEFORM STYLE</span>
                    <div className="hud-chip-grid hud-chip-grid-3">
                      {([
                        { value: 0, label: '流光平滑' },
                        { value: 1, label: '尖锐脉冲' },
                        { value: 2, label: '双线对称' },
                      ] as const).map(opt => (
                        <TactileButton
                          key={opt.value}
                          size="xs"
                          className="fx-mod-chip hud-chip"
                          aria-pressed={Math.round(preset.visual_params.wave_style) === opt.value}
                          disabled={groupBusy}
                          data-testid={`fx-wave-style-${opt.value}`}
                          onClick={() => edit({
                            ...preset,
                            visual_params: { ...preset.visual_params, wave_style: opt.value },
                          })}
                        >
                          {opt.label}
                        </TactileButton>
                      ))}
                    </div>
                  </div>
                ),
              })}
              {effect !== 'fluid' && has('beat_pulse') && (() => {
                const beatMode = Math.round(preset.visual_params.beat_mode ?? 0);
                const beatTarget = Math.round(preset.visual_params.beat_target ?? 0);
                const useBeatGrid = beatMode >= 1;
                return renderCard({
                  id: 'beat_pulse',
                  title: '鼓点脉冲',
                  code: useBeatGrid && activeBeatMap ? (beatMode === 3 ? 'HYBRID' : 'BEAT') : 'KICK',
                  knobs: useBeatGrid ? beatPulseControls : (['beat_decay'] as const),
                  faders: ['beat_strength'],
                  missing: hasAudio ? undefined : '此曲目缺少可用音频',
                  extra: (
                    <>
                      <div className="fx-companion-field">
                        <span className="fx-companion-field-label">采样模式</span>
                        <div className="fx-companion-segmented" role="group" aria-label="鼓点脉冲采样模式">
                          {([
                            { value: 0, label: '实时低频' },
                            { value: 1, label: '节拍·衰减' },
                            { value: 2, label: '节拍·弹簧' },
                            { value: 3, label: '节拍×低频' },
                          ] as const).map(opt => (
                            <TactileButton
                              key={opt.value}
                              size="xs"
                              className="fx-mod-chip hud-chip"
                              aria-pressed={beatMode === opt.value}
                              disabled={groupBusy}
                              data-testid={`fx-beat-mode-${opt.value}`}
                              onClick={() => edit({
                                ...preset,
                                visual_params: { ...preset.visual_params, beat_mode: opt.value },
                              })}
                            >
                              {opt.label}
                            </TactileButton>
                          ))}
                        </div>
                      </div>
                      <div className="fx-companion-field">
                        <span className="fx-companion-field-label">动效作用</span>
                        <div className="fx-companion-segmented" role="group" aria-label="鼓点脉冲作用对象">
                          {([
                            { value: 0, label: '封面+光晕' },
                            { value: 1, label: '全画面' },
                            { value: 2, label: '仅光晕' },
                          ] as const).map(opt => (
                            <TactileButton
                              key={opt.value}
                              size="xs"
                              className="fx-mod-chip hud-chip"
                              aria-pressed={beatTarget === opt.value}
                              disabled={groupBusy}
                              data-testid={`fx-beat-target-${opt.value}`}
                              onClick={() => edit({
                                ...preset,
                                visual_params: { ...preset.visual_params, beat_target: opt.value },
                              })}
                            >
                              {opt.label}
                            </TactileButton>
                          ))}
                        </div>
                      </div>
                      {useBeatGrid && !activeBeatMap && (
                        <p className="fx-companion-missing" data-testid="fx-beat-energy-mode">
                          当前曲目无节拍地图，将自动回退为实时低频采样
                        </p>
                      )}
                    </>
                  ),
                });
              })()}
              {has('float_3d') && renderCard({
                id: 'float_3d',
                title: '3D 悬浮',
                code: '3D',
                faders: ['float_intensity'],
              })}
              {has('glitch') && (() => {
                const glitchStyle = Math.round(preset.visual_params.glitch_style);
                return renderCard({
                  id: 'glitch',
                  title: '赛博故障',
                  code: 'GLITCH',
                  faders: glitchStyle === 0
                    ? ['glitch_intensity', 'glitch_sensitivity']
                    : glitchStyle === 1
                      ? ['glitch_intensity', 'glitch_band_y']
                      : ['glitch_intensity'],
                  missing: glitchStyle === 0 && !hasAudio ? '此曲目缺少可用音频（可切换为 VHS 撕裂）' : undefined,
                  extra: (
                    <div className="hud-option-group">
                      <span className="fx-companion-matrix-label">GLITCH STYLE</span>
                      <div className="hud-chip-grid hud-chip-grid-3">
                        {([
                          { value: 0, label: '数字脉冲' },
                          { value: 1, label: 'VHS 撕裂' },
                          { value: 2, label: '滚动磁带' },
                        ] as const).map(opt => (
                          <TactileButton
                            key={opt.value}
                            size="xs"
                            className="fx-mod-chip hud-chip"
                            aria-pressed={glitchStyle === opt.value}
                            disabled={groupBusy}
                            data-testid={`fx-glitch-style-${opt.value}`}
                            onClick={() => edit({
                              ...preset,
                              visual_params: { ...preset.visual_params, glitch_style: opt.value },
                            })}
                          >
                            {opt.label}
                          </TactileButton>
                        ))}
                      </div>
                    </div>
                  ),
                });
              })()}
              {has('retro_crt') && renderCard({
                id: 'retro_crt',
                title: '复古胶片',
                code: 'CRT',
                faders: ['crt_intensity'],
              })}
              {has('background_particles') && renderCard({
                id: 'background_particles',
                title: '背景粒子',
                code: 'DUST',
                faders: ['particle_density', 'particle_speed'],
              })}
              {has('grid_background') && renderCard({
                id: 'grid_background',
                title: '网格化背景',
                code: 'GRID',
                faders: ['grid_size', 'grid_opacity'],
              })}
              {(has('vinyl_sleeve') || (has('radial_spectrum') && hasAudio)) && renderCard({
                id: 'vinyl_spin',
                title: has('vinyl_sleeve') ? '封面叠黑胶' : '环形频谱 · 黑胶',
                code: has('vinyl_sleeve') ? 'VINYL' : 'RING',
                faders: ['vinyl_speed'],
                extra: (
                  <TactileButton
                    size="xs"
                    className="fx-mod-chip"
                    aria-pressed={preset.visual_params.vinyl_speed > 0}
                    data-testid="fx-vinyl-spin-toggle"
                    disabled={groupBusy}
                    onClick={() => edit({
                      ...preset,
                      visual_params: {
                        ...preset.visual_params,
                        vinyl_speed: preset.visual_params.vinyl_speed > 0 ? 0 : 100,
                      },
                    })}
                  >
                    <span className={preset.visual_params.vinyl_speed > 0 ? 'te-led accent' : 'te-led off'} aria-hidden="true" />
                    <span>{preset.visual_params.vinyl_speed > 0 ? '黑胶旋转 ON' : '黑胶静止 OFF'}</span>
                  </TactileButton>
                ),
              })}
              {has('led_vu_matrix') && hasAudio && renderCard({
                id: 'led_vu_matrix',
                title: '工业电平矩阵',
                code: 'VU',
                faders: ['vu_columns'],
              })}
              {has('neon_ribbons') && hasAudio && renderCard({
                id: 'neon_ribbons',
                title: '霓虹音浪丝带',
                code: 'RIBBON',
                faders: ['ribbon_speed'],
              })}
              {has('spectrum_terrain') && hasAudio && renderCard({
                id: 'spectrum_terrain',
                title: '频谱地形',
                code: 'TERRAIN',
                faders: ['terrain_speed'],
              })}
            </div>
          </div>

          <div className="fx-companion-footer">
            <div className="fx-companion-actions">
              <TactileButton
                size="xs"
                data-testid="fx-apply-song"
                aria-label="应用到当前曲目"
                title="将当前 FX 参数应用到整首曲目"
                disabled={!draft || groupBusy}
                onClick={() => void save('song')}
              >
                <Check size={11} strokeWidth={2.2} aria-hidden="true" />
                <span>TRACK</span>
              </TactileButton>
              {fxSelection?.clip && (
                <TactileButton
                  size="xs"
                  data-testid="fx-apply-clip"
                  aria-label="应用到当前片段"
                  title="仅将当前 FX 参数应用到当前片段"
                  disabled={!draft || groupBusy}
                  onClick={() => void save('clip')}
                >
                  <Check size={11} strokeWidth={2.2} aria-hidden="true" />
                  <span>CLIP</span>
                </TactileButton>
              )}
              <TactileButton
                size="xs"
                aria-label="取消未保存的 FX 预览"
                title="放弃本次 FX 调整"
                disabled={!draft || groupBusy}
                onClick={() => edit(null)}
              >
                <X size={11} strokeWidth={2.2} aria-hidden="true" />
              </TactileButton>
              {clipOverride && (
                <TactileButton
                  size="xs"
                  aria-label="清除片段独立设置并跟随曲目"
                  title="清除片段独立设置，恢复跟随整曲 FX"
                  disabled={groupBusy}
                  onClick={() => void save('inherit')}
                >
                  <Unlink size={11} strokeWidth={2} aria-hidden="true" />
                  <span>INHERIT</span>
                </TactileButton>
              )}
            </div>
            <div className="fx-companion-files">
              <input ref={fileInput} hidden type="file" accept=".json,application/json" data-testid="fx-preset-file" onChange={event => void importPreset(event)} />
              <TactileButton
                variant="ghost"
                size="xs"
                aria-label="导入 FX 预设 JSON"
                title="从本地 JSON 文件导入 FX 预设"
                disabled={groupBusy}
                onClick={() => fileInput.current?.click()}
              >
                <Upload size={11} strokeWidth={2} aria-hidden="true" />
                <span>IMPORT</span>
              </TactileButton>
              <TactileButton
                variant="ghost"
                size="xs"
                aria-label="导出 FX 预设 JSON"
                title="将当前 FX 预设导出为 JSON 文件"
                disabled={groupBusy}
                onClick={exportPreset}
              >
                <Download size={11} strokeWidth={2} aria-hidden="true" />
                <span>EXPORT</span>
              </TactileButton>
            </div>
            {feedback && feedback.target === target && (
              <div role="status" className="fx-companion-feedback">{feedback.text}</div>
            )}
          </div>
        </>
      )}
      <button
        type="button"
        className="fx-companion-resize"
        data-testid="fx-companion-resizer"
        aria-label="调整 FX 副机尺寸"
        title="拖拽右下角调整尺寸，双击恢复默认"
        {...resizeHandlers}
      />
    </aside>
  );
}
