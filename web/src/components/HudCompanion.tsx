import { useRef, useState, type ChangeEvent } from 'react';
import { AlignLeft, AlignRight, Check, Download, Globe, Pin, PinOff, RotateCcw, Unlink, Upload } from 'lucide-react';
import {
  DEFAULT_HUD_PARAMS,
  HUD_CARD_PRESETS,
  HUD_FONT_OPTIONS,
  HUD_LAYOUT_OPTIONS,
  HUD_MOTION_OPTIONS,
  HUD_SHADOW_OPTIONS,
  hudNumericControls,
  mergeHudParams,
  type HudCardPreset,
  type HudNumericKey,
} from '../../../remotion/src/utils/hudStyle';
import type { HudStyleParams } from '../types/studio';
import { buildHudPreset, hasHudOverride, parseHudPreset, type HudDraft, type HudScope } from '../state/hudPreset';
import { formatTrackIndex, resolveDisplayIndex } from '../../../remotion/src/utils/indexOrder';
import { useStudioStore } from '../state/useStudioStore';
import { downloadJsonFile, useFloatingPanel } from './useFloatingPanel';
import { isPublicDemo } from '../api/publicDemo';
import { FontPicker } from './ui/FontPicker';
import { RotaryKnob } from './ui/RotaryKnob';
import { TactileButton } from './ui/TactileButton';
import '../styles/fx-companion.css';

const DEFAULT_WIDTH = 296;
const MIN_WIDTH = 272;
const MAX_WIDTH = 480;
const MIN_HEIGHT = 360;
const SIZE_STORAGE_KEY = 'mrv_hud_companion_size';

const QUICK_SWATCHES = ['#ffffff', '#f5efe6', '#dbe6f4', '#ff6b35', '#15171b'] as const;

const LAYER_TOGGLES: Array<{ key: keyof Pick<HudStyleParams, 'show_index' | 'show_reason' | 'show_bottom_bar' | 'show_spectrum' | 'show_progress_bar' | 'show_album' | 'show_lyrics'>; label: string }> = [
  { key: 'show_index', label: '序号' },
  { key: 'show_reason', label: '理由' },
  { key: 'show_bottom_bar', label: '卡片' },
  { key: 'show_spectrum', label: '频谱' },
  { key: 'show_progress_bar', label: '进度条' },
  { key: 'show_album', label: '专辑' },
  { key: 'show_lyrics', label: '歌词' },
];

const CARD_ROW_1: HudNumericKey[] = ['bar_opacity', 'bar_blur', 'bar_saturate'];
const CARD_ROW_2: HudNumericKey[] = ['bar_radius', 'bar_margin_bottom', 'bar_border_opacity'];
const SCALE_ROW_1: HudNumericKey[] = ['index_size', 'reason_size'];
const SCALE_ROW_2: HudNumericKey[] = ['title_size', 'lyric_scale'];

const numericMeta: Record<HudNumericKey, { label: string; unit: string; tone: 'ivory' | 'blue' | 'orange' | 'green' }> = {
  bar_opacity: { label: '透明', unit: '%', tone: 'ivory' },
  bar_blur: { label: '模糊', unit: 'px', tone: 'blue' },
  bar_saturate: { label: '饱和', unit: '%', tone: 'orange' },
  bar_radius: { label: '圆角', unit: 'px', tone: 'ivory' },
  bar_margin_bottom: { label: '底距', unit: 'px', tone: 'green' },
  bar_border_opacity: { label: '边框', unit: '%', tone: 'ivory' },
  shadow_strength: { label: '阴影强度', unit: '%', tone: 'orange' },
  index_size: { label: '序号', unit: 'px', tone: 'ivory' },
  reason_size: { label: '理由', unit: 'px', tone: 'blue' },
  reason_width: { label: '理由框宽度', unit: '%', tone: 'blue' },
  reason_height: { label: '理由框高度', unit: '%', tone: 'ivory' },
  title_size: { label: '歌名', unit: 'px', tone: 'orange' },
  lyric_scale: { label: '歌词', unit: '%', tone: 'green' },
};

const colorFields: Array<{ key: 'index_color' | 'reason_color' | 'title_color'; label: string }> = [
  { key: 'index_color', label: '序号色' },
  { key: 'reason_color', label: '理由色' },
  { key: 'title_color', label: '歌名色' },
];

export function HudCompanion({
  hidden,
  scope,
  onScopeChange,
  draft,
  onDraft,
  pinned,
  onTogglePin,
  onClose,
}: {
  hidden: boolean;
  scope: HudScope;
  onScopeChange: (scope: HudScope) => void;
  draft: HudDraft | null;
  onDraft: (
    draft: HudDraft | null,
    options?: { applied?: boolean; coalesceKey?: string; targetScope?: HudScope; targetSongToken?: symbol | null },
  ) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  onClose?: () => void;
}) {
  const { playlist, activeSong, activeIdx, activeSongToken, applyHudStyle, isSaving } = useStudioStore();
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const { asideRef, resizing, moving, moved, moveHandlers, resizeHandlers } = useFloatingPanel({
    storageKey: SIZE_STORAGE_KEY,
    cssVarPrefix: 'hud-companion',
    defaultWidth: DEFAULT_WIDTH,
    minWidth: MIN_WIDTH,
    maxWidth: MAX_WIDTH,
    maxWidthViewportRatio: 0.38,
    minHeight: MIN_HEIGHT,
  });

  const effectiveScope: HudScope = scope === 'song' && activeSong ? 'song' : 'global';
  const songHasOverride = hasHudOverride(activeSong?.hud_style);

  const savedEffective = mergeHudParams(
    playlist.hud_style,
    effectiveScope === 'song' ? activeSong?.hud_style : undefined,
  );
  const draftMatches = Boolean(
    draft
    && draft.scope === effectiveScope
    && (effectiveScope === 'global' || draft.songToken === activeSongToken),
  );
  const current = draftMatches && draft ? mergeHudParams(savedEffective, draft.params) : savedEffective;
  const dirty = draftMatches;

  const busy = pending || isSaving;

  const updateParams = (patch: Partial<HudStyleParams>, coalesceKey?: string) => {
    const base = draftMatches && draft ? draft.params : savedEffective;
    setFeedback(null);
    onDraft({
      scope: effectiveScope,
      songToken: effectiveScope === 'song' ? activeSongToken : null,
      params: { ...base, ...patch },
    }, coalesceKey ? { coalesceKey } : undefined);
  };

  const selectCardPreset = (presetId: HudCardPreset) => {
    const preset = HUD_CARD_PRESETS.find(item => item.value === presetId);
    if (!preset) return;
    updateParams({
      card_preset: presetId,
      ...preset.defaults,
      title_color: preset.textPrimary,
    });
  };

  const handleApply = async (targetScope: HudScope) => {
    if (targetScope === 'song' && !activeSongToken) return;
    setPending(true);
    setFeedback(null);
    try {
      const targetToken = targetScope === 'song' ? activeSongToken : null;
      const ok = await applyHudStyle(targetScope, current, targetToken);
      if (ok) {
        onDraft(null, { applied: true, targetScope, targetSongToken: targetToken });
        onScopeChange(targetScope);
        setFeedback(targetScope === 'global' ? '已应用到整个合辑' : '已应用到当前曲目');
      } else {
        setFeedback('保存未成功，请重试');
      }
    } finally {
      setPending(false);
    }
  };

  const handleClearSongOverride = async () => {
    if (!activeSongToken) return;
    setPending(true);
    setFeedback(null);
    try {
      const ok = await applyHudStyle('song', null, activeSongToken);
      if (ok) {
        onDraft(null, { applied: true });
        setFeedback('已恢复继承合辑全局样式');
      } else {
        setFeedback('保存未成功，请重试');
      }
    } finally {
      setPending(false);
    }
  };

  const handleResetDefaults = () => {
    setFeedback(null);
    onDraft({
      scope: effectiveScope,
      songToken: effectiveScope === 'song' ? activeSongToken : null,
      params: { ...DEFAULT_HUD_PARAMS },
    });
  };

  const handleExport = () => {
    downloadJsonFile(buildHudPreset(current), `hud-preset-${effectiveScope}.json`);
    setFeedback('已导出 HUD 预设 JSON');
  };

  const handleImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const parsed = parseHudPreset(await file.text());
      onDraft({
        scope: effectiveScope,
        songToken: effectiveScope === 'song' ? activeSongToken : null,
        params: parsed.hud_style,
      });
      setFeedback('已载入 HUD 预设（未保存）');
    } catch (error) {
      setFeedback(error instanceof Error ? error.message : '预设文件格式无效');
    }
  };

  const activeLayoutLabel = HUD_LAYOUT_OPTIONS.find(o => o.value === current.layout)?.label ?? current.layout;
  const activePresetLabel = HUD_CARD_PRESETS.find(o => o.value === current.card_preset)?.label ?? current.card_preset;

  const renderKnob = (key: HudNumericKey) => {
    const control = hudNumericControls[key];
    const meta = numericMeta[key];
    return (
      <RotaryKnob
        key={key}
        label={meta.label}
        value={current[key]}
        min={control.min}
        max={control.max}
        step={control.step}
        defaultValue={control.defaultValue}
        unit={meta.unit}
        valueText={(key === 'reason_width' || key === 'reason_height') && current[key] === 0 ? '自动' : undefined}
        tone={meta.tone}
        onChange={value => updateParams({ [key]: value }, `param:${key}`)}
      />
    );
  };

  return (
    <aside
      ref={asideRef}
      className={`fx-companion hud-companion${resizing ? ' resizing' : ''}${moving ? ' moving' : ''}${moved ? ' moved' : ''}`}
      aria-label="音乐卡片与文本副机"
      data-testid="hud-companion"
      hidden={hidden}
    >
      <div className="fx-companion-top">
        <div
          className="fx-companion-header"
          data-testid="hud-companion-move"
          title="拖动移动副机，双击回位"
          {...moveHandlers}
        >
          <strong>MRV-03 HUD</strong>
          <div className="fx-companion-badges">
            <span className="fx-companion-count">
              {effectiveScope === 'global'
                ? 'GLOBAL'
                : `#${formatTrackIndex(resolveDisplayIndex(activeIdx, playlist.songs.length, playlist.index_order, activeSong?.display_index))} ${songHasOverride ? 'OVR' : 'INH'}`}
            </span>
            {onTogglePin && (
              <button
                type="button"
                className={`fx-companion-pin${pinned ? ' is-pinned' : ''}`}
                data-testid="hud-companion-pin"
                aria-label={pinned ? '取消固定 HUD 副机' : '固定 HUD 副机'}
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
                data-testid="hud-companion-close"
                aria-label="收起卡片副机"
                data-control-tooltip="收起卡片副机到屏幕左侧"
                onPointerDown={event => event.stopPropagation()}
                onClick={event => {
                  event.stopPropagation();
                  onClose();
                }}
              >
                ×
              </button>
            )}
          </div>
        </div>

        <div className="hud-scope-bar" role="group" aria-label="样式作用域">
          <TactileButton
            size="sm"
            active={effectiveScope === 'global'}
            data-testid="hud-scope-global"
            onClick={() => onScopeChange('global')}
          >
            Global
          </TactileButton>
          <TactileButton
            size="sm"
            active={effectiveScope === 'song'}
            disabled={!activeSong}
            data-testid="hud-scope-song"
            onClick={() => onScopeChange('song')}
          >
            Track{songHasOverride ? ' ●' : ''}
          </TactileButton>
        </div>

        <div className="fx-companion-display">
          <span>{activeLayoutLabel} · {activePresetLabel}</span>
          <span className={dirty ? 'fx-companion-draft' : undefined}>
            {dirty
              ? 'PREVIEW · ⌘S TO SAVE'
              : effectiveScope === 'song' && songHasOverride
                ? 'TRACK OVERRIDE'
                : 'SYNCED'}
          </span>
        </div>
      </div>

      <div className="fx-companion-rack">
        <div className="fx-companion-cards">
          <details className="fx-companion-card" open>
            <summary className="fx-companion-card-head">
              <span className="fx-companion-card-title">
                <span className="fx-companion-card-code">01</span>
                <span>Card &amp; Material</span>
              </span>
              <span className="fx-companion-card-code">CARD</span>
            </summary>
            <fieldset className="fx-companion-card-body">
              <div className="hud-option-group">
                <span className="fx-companion-matrix-label">LAYOUT</span>
                <div className="hud-chip-grid hud-chip-grid-3">
                  {HUD_LAYOUT_OPTIONS.map(opt => (
                    <TactileButton
                      key={opt.value}
                      size="sm"
                      className="fx-mod-chip hud-chip"
                      active={current.layout === opt.value}
                      data-testid={`hud-layout-${opt.value}`}
                      onClick={() => updateParams({ layout: opt.value })}
                    >
                      {opt.label}
                    </TactileButton>
                  ))}
                </div>
              </div>

              <div className="hud-option-group">
                <span className="fx-companion-matrix-label">MATERIAL PRESET</span>
                <div className="hud-chip-grid hud-chip-grid-2">
                  {HUD_CARD_PRESETS.map(opt => (
                    <TactileButton
                      key={opt.value}
                      size="sm"
                      className="fx-mod-chip hud-chip"
                      active={current.card_preset === opt.value}
                      data-testid={`hud-preset-${opt.value}`}
                      onClick={() => selectCardPreset(opt.value)}
                    >
                      {opt.label}
                    </TactileButton>
                  ))}
                </div>
              </div>

              <div className="fx-companion-controls">{CARD_ROW_1.map(renderKnob)}</div>
              <div className="fx-companion-controls">{CARD_ROW_2.map(renderKnob)}</div>
            </fieldset>
          </details>

          <details className="fx-companion-card" open>
            <summary className="fx-companion-card-head">
              <span className="fx-companion-card-title">
                <span className="fx-companion-card-code">02</span>
                <span>字体与阴影动效</span>
              </span>
              <span className="fx-companion-card-code">TYPE</span>
            </summary>
            <fieldset className="fx-companion-card-body">
              <div className="hud-option-group">
                <span className="fx-companion-matrix-label">FONT FAMILY</span>
                <div className="hud-chip-grid hud-chip-grid-3">
                  {HUD_FONT_OPTIONS.map(opt => (
                    <TactileButton
                      key={opt.value}
                      size="sm"
                      className="fx-mod-chip hud-chip"
                      active={!current.font_family && current.font_preset === opt.value}
                      data-testid={`hud-font-${opt.value}`}
                      onClick={() => updateParams({ font_preset: opt.value, font_family: '' })}
                    >
                      {opt.label}
                    </TactileButton>
                  ))}
                </div>
                {!isPublicDemo && (
                  <FontPicker
                    value={current.font_family}
                    fallbackLabel={HUD_FONT_OPTIONS.find(opt => opt.value === current.font_preset)?.label ?? ''}
                    onChange={family => updateParams({ font_family: family })}
                  />
                )}
              </div>

              <div className="hud-option-group" role="group" aria-label="Copy box size">
                <span className="fx-companion-matrix-label">COPY BOX (0 AUTO)</span>
                <div className="fx-companion-controls">
                  {renderKnob('reason_width')}
                  {renderKnob('reason_height')}
                </div>
              </div>

              <div className="hud-option-group" role="group" aria-label="推荐理由对齐">
                <span className="fx-companion-matrix-label">COPY ALIGN</span>
                <div className="hud-chip-grid hud-chip-grid-2">
                  {(['left', 'right'] as const).map(align => (
                    <TactileButton
                      key={align}
                      size="sm"
                      className="fx-mod-chip hud-chip"
                      active={current.reason_align === align}
                      aria-pressed={current.reason_align === align}
                      aria-label={align === 'left' ? '推荐理由左对齐' : '推荐理由右对齐'}
                      title={align === 'left' ? '推荐理由文字左对齐' : '推荐理由文字右对齐'}
                      data-testid={`hud-reason-align-${align}`}
                      onClick={() => updateParams({ reason_align: align })}
                    >
                      {align === 'left'
                        ? <AlignLeft size={13} strokeWidth={2} aria-hidden="true" />
                        : <AlignRight size={13} strokeWidth={2} aria-hidden="true" />}
                    </TactileButton>
                  ))}
                </div>
              </div>

              <div className="hud-option-group">
                <span className="fx-companion-matrix-label">TEXT SHADOW</span>
                <div className="hud-chip-grid hud-chip-grid-3">
                  {HUD_SHADOW_OPTIONS.map(opt => (
                    <TactileButton
                      key={opt.value}
                      size="sm"
                      className="fx-mod-chip hud-chip"
                      active={current.shadow_style === opt.value}
                      data-testid={`hud-shadow-${opt.value}`}
                      onClick={() => updateParams({ shadow_style: opt.value })}
                    >
                      {opt.label}
                    </TactileButton>
                  ))}
                </div>
              </div>

              <label className="fx-companion-fader">
                <span>阴影强度</span>
                <input
                  type="range"
                  className="hardware-fader"
                  min={hudNumericControls.shadow_strength.min}
                  max={hudNumericControls.shadow_strength.max}
                  step={hudNumericControls.shadow_strength.step}
                  value={current.shadow_strength}
                  onChange={e => updateParams({ shadow_strength: Number(e.target.value) }, 'param:shadow_strength')}
                />
                <span>{Math.round(current.shadow_strength)}%</span>
              </label>

              <div className="hud-option-group">
                <span className="fx-companion-matrix-label">ENTRY MOTION</span>
                <div className="hud-chip-grid hud-chip-grid-2">
                  {HUD_MOTION_OPTIONS.map(opt => (
                    <TactileButton
                      key={opt.value}
                      size="sm"
                      className="fx-mod-chip hud-chip"
                      active={current.text_motion === opt.value}
                      data-testid={`hud-motion-${opt.value}`}
                      onClick={() => updateParams({ text_motion: opt.value })}
                    >
                      {opt.label}
                    </TactileButton>
                  ))}
                </div>
              </div>
            </fieldset>
          </details>

          <details className="fx-companion-card">
            <summary className="fx-companion-card-head">
              <span className="fx-companion-card-title">
                <span className="fx-companion-card-code">03</span>
                <span>字号与配色</span>
              </span>
              <span className="fx-companion-card-code">SCALE</span>
            </summary>
            <fieldset className="fx-companion-card-body">
              <div className="fx-companion-controls">{SCALE_ROW_1.map(renderKnob)}</div>
              <div className="fx-companion-controls">{SCALE_ROW_2.map(renderKnob)}</div>
              <div className="hud-color-list">
                {colorFields.map(field => (
                  <div key={field.key} className="hud-color-row">
                    <span className="fx-companion-matrix-label">{field.label}</span>
                    <div className="hud-swatches">
                      {QUICK_SWATCHES.map(hex => (
                        <button
                          key={hex}
                          type="button"
                          className="hud-swatch"
                          style={{ backgroundColor: hex }}
                          aria-label={`${field.label} ${hex}`}
                          aria-pressed={current[field.key].toLowerCase() === hex}
                          onClick={() => updateParams({ [field.key]: hex })}
                        />
                      ))}
                      <input
                        type="color"
                        className="hud-color-input"
                        aria-label={`自定义${field.label}`}
                        value={current[field.key]}
                        onChange={e => updateParams({ [field.key]: e.target.value }, `param:${field.key}`)}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </fieldset>
          </details>

          <details className="fx-companion-card">
            <summary className="fx-companion-card-head">
              <span className="fx-companion-card-title">
                <span className="fx-companion-card-code">04</span>
                <span>元素显隐开关</span>
              </span>
              <span className="fx-companion-card-code">LAYERS</span>
            </summary>
            <fieldset className="fx-companion-card-body">
              <div className="fx-companion-modifiers">
                {LAYER_TOGGLES.map(item => (
                  <TactileButton
                    key={item.key}
                    size="sm"
                    className="fx-mod-chip"
                    active={Boolean(current[item.key])}
                    led={current[item.key] ? 'green' : 'off'}
                    data-testid={`hud-toggle-${item.key}`}
                    onClick={() => updateParams({ [item.key]: !current[item.key] })}
                  >
                    {item.label}
                  </TactileButton>
                ))}
              </div>
            </fieldset>
          </details>
        </div>
      </div>

      <div className="fx-companion-footer">
        {feedback && <span className="fx-companion-feedback" role="status">{feedback}</span>}
        <div className="fx-companion-actions">
          <TactileButton
            size="sm"
            variant={effectiveScope === 'global' ? 'accent' : 'default'}
            disabled={busy}
            data-testid="hud-apply-global"
            aria-label="应用到全局默认 HUD"
            title="将当前卡片样式保存为全局默认"
            onClick={() => void handleApply('global')}
          >
            <Globe size={12} strokeWidth={2} aria-hidden="true" />
            <span>GLOBAL</span>
          </TactileButton>
          <TactileButton
            size="sm"
            variant={effectiveScope === 'song' ? 'accent' : 'default'}
            disabled={busy || !activeSong}
            data-testid="hud-apply-song"
            aria-label="应用到当前曲目"
            title="仅将当前卡片样式覆盖应用到当前曲目"
            onClick={() => void handleApply('song')}
          >
            <Check size={12} strokeWidth={2.2} aria-hidden="true" />
            <span>TRACK</span>
          </TactileButton>
          {effectiveScope === 'song' && songHasOverride && (
            <TactileButton
              size="sm"
              variant="ghost"
              disabled={busy}
              data-testid="hud-clear-song"
              aria-label="清除曲目覆盖并继承全局"
              title="清除当前曲目的独立卡片样式，恢复继承全局"
              onClick={() => void handleClearSongOverride()}
            >
              <Unlink size={12} strokeWidth={2} aria-hidden="true" />
              <span>INHERIT</span>
            </TactileButton>
          )}
        </div>
        <div className="fx-companion-files">
          <TactileButton size="sm" variant="ghost" disabled={busy} data-testid="hud-reset" aria-label="恢复默认卡片样式" title="恢复为出厂默认 HUD 样式" onClick={handleResetDefaults}>
            <RotateCcw size={12} strokeWidth={2} aria-hidden="true" />
            <span>RESET</span>
          </TactileButton>
          <TactileButton size="sm" variant="ghost" disabled={busy} aria-label="导入 HUD 样式 JSON" title="从本地 JSON 导入 HUD 样式预设" onClick={() => fileInput.current?.click()}>
            <Upload size={12} strokeWidth={2} aria-hidden="true" />
            <span>IMPORT</span>
          </TactileButton>
          <TactileButton size="sm" variant="ghost" disabled={busy} aria-label="导出 HUD 样式 JSON" title="将当前 HUD 样式导出为 JSON 文件" onClick={handleExport}>
            <Download size={12} strokeWidth={2} aria-hidden="true" />
            <span>EXPORT</span>
          </TactileButton>
          <input ref={fileInput} type="file" accept="application/json" hidden onChange={e => void handleImport(e)} />
        </div>
      </div>

      <button
        type="button"
        className="fx-companion-resize"
        data-testid="hud-companion-resize"
        aria-label="调整卡片副机尺寸，双击恢复默认"
        title="拖动调整卡片副机尺寸，双击恢复默认"
        {...resizeHandlers}
      />
    </aside>
  );
}
