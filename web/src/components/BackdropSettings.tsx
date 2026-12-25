import { useId, useRef, useState } from 'react';
import { Palette, Plus, RotateCcw, Trash2 } from 'lucide-react';
import {
  applyBackdropPreset,
  deleteCustomBackdropPreset,
  RECOMMENDED_BACKDROP_PRESETS,
  resetBackdropConfig,
  saveCustomBackdropPreset,
  updateBackdropConfig,
  useBackdropPrefs,
  type BackdropPreset,
} from '../state/backdropPrefs';
import { Switch } from './ui/Switch';
import { TactileButton } from './ui/TactileButton';

export function BackdropSettings() {
  const { config, customPresets } = useBackdropPrefs();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [savingName, setSavingName] = useState(false);
  const [presetName, setPresetName] = useState('');

  const openModal = () => {
    setSavingName(false);
    setPresetName('');
    dialogRef.current?.showModal();
  };

  const renderPresetCard = (preset: BackdropPreset, removable = false) => {
    const selected = config.mode === 'custom' && config.activePresetId === preset.id;
    return (
      <div
        key={preset.id}
        className={`backdrop-preset-card${selected ? ' is-active' : ''}`}
        style={{
          '--preset-base': preset.baseColor,
          '--preset-primary': preset.primaryColor,
          '--preset-secondary': preset.secondaryColor,
        } as React.CSSProperties}
      >
        <button
          type="button"
          className="backdrop-preset-btn"
          data-testid={`backdrop-preset-${preset.id}`}
          aria-pressed={selected}
          data-control-tooltip={`应用「${preset.name}」背景预设`}
          onClick={() => applyBackdropPreset(preset)}
        >
          <span className="backdrop-preset-main">
            <span className="backdrop-preset-name">{preset.name}</span>
            <span className="backdrop-preset-bar" aria-hidden="true" />
          </span>
          <span className="backdrop-preset-side" aria-hidden="true" />
        </button>
        {removable && (
          <button
            type="button"
            className="backdrop-preset-del"
            aria-label={`删除预设 ${preset.name}`}
            data-control-tooltip={`删除自定义预设「${preset.name}」`}
            onClick={(e) => {
              e.stopPropagation();
              deleteCustomBackdropPreset(preset.id);
            }}
          >
            <Trash2 size={11} aria-hidden="true" />
          </button>
        )}
      </div>
    );
  };

  return (
    <>
      <button
        type="button"
        className="te-btn andeus-key icon-key backdrop-settings-trigger"
        data-testid="backdrop-settings-trigger"
        aria-label="背景氛围与预设设置"
        data-control-tooltip="背景氛围配色、模糊度与预设"
        onClick={openModal}
      >
        <Palette size={14} strokeWidth={2} aria-hidden="true" />
      </button>

      <dialog
        ref={dialogRef}
        className="backdrop-dialog outer-hardware-dialog"
        aria-labelledby={titleId}
      >
        <div className="outer-dialog-head">
          <h2 id={titleId} className="outer-dialog-title">BACKDROP STUDIO</h2>
          <button
            type="button"
            className="outer-esc-key"
            aria-label="关闭背景设置"
            data-control-tooltip="关闭弹窗 (Esc)"
            onClick={() => dialogRef.current?.close()}
          >
            ESC
          </button>
        </div>

        <div className="backdrop-dialog-body">
          {/* 1. Theme Color Mode Toggle + Dual-Tone Preview & Pickers */}
          <div className="backdrop-mode-head">
            <div>
              <div className="backdrop-section-title">背景氛围配色</div>
              <div className="backdrop-section-sub">
                {config.mode === 'custom' ? '已启用自定义双色氛围背景' : '关闭时自动跟随当前曲目封面染色'}
              </div>
            </div>
            <Switch
              checked={config.mode === 'custom'}
              onChange={(checked) => updateBackdropConfig({ mode: checked ? 'custom' : 'cover' })}
              aria-label="启用自定义背景配色"
            />
          </div>

          <div className={`backdrop-color-studio${config.mode === 'cover' ? ' is-cover-mode' : ''}`}>
            <div
              className="backdrop-swatch-stage"
              style={{
                background: `radial-gradient(circle at 28% 30%, ${config.primaryColor}, transparent 68%), radial-gradient(circle at 76% 74%, ${config.secondaryColor}, transparent 68%), ${config.baseColor}`,
              }}
              aria-hidden="true"
            >
              <span
                className="backdrop-swatch-orb"
                style={{ backgroundColor: config.primaryColor }}
              />
            </div>

            <div className="backdrop-color-slots">
              <label className="backdrop-color-slot">
                <span className="backdrop-color-slot-meta">
                  <span className="backdrop-color-slot-label">主色调</span>
                  <span className="backdrop-color-hex mono">{config.primaryColor.toUpperCase()}</span>
                </span>
                <input
                  type="color"
                  className="backdrop-color-input"
                  aria-label="选择背景主色调"
                  value={config.primaryColor}
                  onChange={(e) => updateBackdropConfig({
                    mode: 'custom',
                    primaryColor: e.target.value,
                    activePresetId: null,
                  })}
                />
              </label>

              <label className="backdrop-color-slot">
                <span className="backdrop-color-slot-meta">
                  <span className="backdrop-color-slot-label">副色调</span>
                  <span className="backdrop-color-hex mono">{config.secondaryColor.toUpperCase()}</span>
                </span>
                <input
                  type="color"
                  className="backdrop-color-input"
                  aria-label="选择背景副色调"
                  value={config.secondaryColor}
                  onChange={(e) => updateBackdropConfig({
                    mode: 'custom',
                    secondaryColor: e.target.value,
                    activePresetId: null,
                  })}
                />
              </label>

              <label className="backdrop-color-slot">
                <span className="backdrop-color-slot-meta">
                  <span className="backdrop-color-slot-label">台面底色</span>
                  <span className="backdrop-color-hex mono">{config.baseColor.toUpperCase()}</span>
                </span>
                <input
                  type="color"
                  className="backdrop-color-input"
                  aria-label="选择背景台面底色"
                  value={config.baseColor}
                  onChange={(e) => updateBackdropConfig({
                    mode: 'custom',
                    baseColor: e.target.value,
                    activePresetId: null,
                  })}
                />
              </label>
            </div>
          </div>

          {/* 2. Optical Parameters (Blur / Brightness / Opacity / Saturation / Grid) */}
          <div className="backdrop-sliders-section">
            <div className="backdrop-section-bar">
              <span className="backdrop-section-title">光学与台面参数</span>
              <button
                type="button"
                className="backdrop-reset-link"
                data-control-tooltip="恢复默认光学参数与封面跟随"
                onClick={() => resetBackdropConfig()}
              >
                <RotateCcw size={11} aria-hidden="true" />
                <span>复位默认</span>
              </button>
            </div>

            <div className="backdrop-sliders-grid">
              <label className="backdrop-slider-row">
                <span className="backdrop-slider-label">模糊度</span>
                <input
                  type="range"
                  min={40}
                  max={180}
                  step={2}
                  value={config.blur}
                  onChange={(e) => updateBackdropConfig({ blur: Number(e.target.value) })}
                />
                <span className="backdrop-slider-val mono">{config.blur}px</span>
              </label>

              <label className="backdrop-slider-row">
                <span className="backdrop-slider-label">背景亮度</span>
                <input
                  type="range"
                  min={40}
                  max={150}
                  step={2}
                  value={config.brightness}
                  onChange={(e) => updateBackdropConfig({ brightness: Number(e.target.value) })}
                />
                <span className="backdrop-slider-val mono">{config.brightness}%</span>
              </label>

              <label className="backdrop-slider-row">
                <span className="backdrop-slider-label">光晕浓度</span>
                <input
                  type="range"
                  min={0}
                  max={65}
                  step={1}
                  value={config.opacity}
                  onChange={(e) => updateBackdropConfig({ opacity: Number(e.target.value) })}
                />
                <span className="backdrop-slider-val mono">{config.opacity}%</span>
              </label>

              <label className="backdrop-slider-row">
                <span className="backdrop-slider-label">色彩饱和</span>
                <input
                  type="range"
                  min={60}
                  max={200}
                  step={5}
                  value={config.saturate}
                  onChange={(e) => updateBackdropConfig({ saturate: Number(e.target.value) })}
                />
                <span className="backdrop-slider-val mono">{config.saturate}%</span>
              </label>

              <label className="backdrop-slider-row">
                <span className="backdrop-slider-label">台面点阵</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={config.gridOpacity}
                  onChange={(e) => updateBackdropConfig({ gridOpacity: Number(e.target.value) })}
                />
                <span className="backdrop-slider-val mono">{config.gridOpacity}%</span>
              </label>
            </div>
          </div>

          {/* 3. Recommended Backdrop Presets (2x6 Grid) */}
          <div className="backdrop-presets-section">
            <div className="backdrop-section-title">推荐背景预设</div>
            <div className="backdrop-presets-grid">
              {RECOMMENDED_BACKDROP_PRESETS.map(p => renderPresetCard(p, false))}
            </div>
          </div>

          {/* 4. Custom Saved Presets */}
          <div className="backdrop-presets-section">
            <div className="backdrop-section-title">我的自定义背景预设</div>
            {savingName ? (
              <form
                className="backdrop-save-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!presetName.trim()) return;
                  saveCustomBackdropPreset(presetName);
                  setPresetName('');
                  setSavingName(false);
                }}
              >
                <input
                  type="text"
                  className="te-input"
                  maxLength={16}
                  autoFocus
                  placeholder="输入预设名称（如：深夜蓝调）"
                  value={presetName}
                  onChange={(e) => setPresetName(e.target.value)}
                />
                <TactileButton size="xs" variant="ghost" onClick={() => setSavingName(false)}>取消</TactileButton>
                <TactileButton size="xs" variant="accent" type="submit" disabled={!presetName.trim()}>保存</TactileButton>
              </form>
            ) : null}
            <div className="backdrop-presets-grid">
              {customPresets.map(p => renderPresetCard(p, true))}
              <button
                type="button"
                className="backdrop-save-card"
                data-testid="backdrop-save-preset-btn"
                data-control-tooltip="将当前配色、模糊度与亮度保存为自定义背景预设"
                onClick={() => setSavingName(true)}
              >
                <Plus size={14} aria-hidden="true" />
                <span>保存当前为预设</span>
              </button>
            </div>
          </div>
        </div>
      </dialog>
    </>
  );
}
