import { useRef, useState, type KeyboardEvent } from 'react';
import { Unlink } from 'lucide-react';
import { canDecodeAudioUrl } from '../../../../remotion/src/utils/audioSources';
import { shownStage, stageOptions, stageSelection, type FxPreset } from '../../state/fxPreset';
import type { StagePresetController, StagePresetDraft } from '../../state/useStagePresetDraft';
import { useStudioStore } from '../../state/useStudioStore';
import type { VisualModifierId } from '../../types/studio';
import { PresetEncoder } from '../ui/PresetEncoder';
import { Segmented } from '../ui/Segmented';
import { TactileButton } from '../ui/TactileButton';
import {
  FX_MODIFIER_CATALOG,
  FX_MODIFIER_GROUPS,
  FX_MODIFIER_ORDER,
  getModifierAvailability,
} from './fxCatalog';
import './fx-rack.css';

export type FxScope = 'track' | 'clip';

export interface FxRackProps {
  draft: StagePresetDraft | null;
  onDraftChange?: StagePresetController['onDraftChange'];
  onPointerApply?: () => void;
  onModifierApply?: () => void;
  fxScope?: FxScope;
  onFxScopeChange?: (scope: FxScope) => void;
  fxDraft?: FxPreset | null;
  onFxDraftChange?: (preset: FxPreset | null, target?: symbol, options?: { applied?: boolean; coalesceKey?: string }) => void;
}

export function FxRack({
  draft,
  onDraftChange,
  onPointerApply,
  onModifierApply,
  fxScope,
  onFxScopeChange,
  fxDraft,
  onFxDraftChange,
}: FxRackProps) {
  const {
    activeSong,
    activeIdx,
    activeClip,
    activeClipIdx,
    activeClips,
    fxSelection,
    isSaving,
    setClipVisualEffect,
    toggleVisualModifier,
    updateActiveSongField,
    applyFxPreset,
    savePlaylist,
  } = useStudioStore();

  const [resettingScope, setResettingScope] = useState(false);
  const matrixRef = useRef<HTMLDivElement>(null);

  const multiClip = activeClips.length > 1;
  const clipHasFxOverride = Boolean(
    activeClip && (activeClip.visual_effect != null || activeClip.visual_modifiers != null),
  );
  const clipHasAnyOverride = clipHasFxOverride || activeClip?.visual_params != null;

  const scopeKey = `${activeSong?.song_id ?? activeIdx}:${activeClipIdx}:${multiClip ? 'multi' : 'single'}`;
  const defaultScope: FxScope = multiClip && clipHasAnyOverride ? 'clip' : 'track';
  const [scopeOverride, setScopeOverride] = useState<{ key: string; value: FxScope } | null>(null);
  const scope: FxScope = multiClip
    ? (fxScope ?? (scopeOverride?.key === scopeKey ? scopeOverride.value : defaultScope))
    : 'track';

  if (!activeSong) return null;

  const isClipScope = multiClip && scope === 'clip';
  const useFxDraft = Boolean(fxDraft);

  const storedEffect = isClipScope
    ? (activeClip?.visual_effect ?? 'inherit')
    : multiClip
      ? activeSong.visual_effect
      : (activeClip?.visual_effect ?? activeSong.visual_effect);

  const storedModifiers = isClipScope
    ? (activeClip?.visual_modifiers ?? activeSong.visual_modifiers)
    : multiClip
      ? activeSong.visual_modifiers
      : (activeClip?.visual_modifiers ?? activeSong.visual_modifiers);

  const selection = useFxDraft && fxDraft
    ? fxDraft
    : stageSelection(
      storedEffect === 'inherit' ? activeSong.visual_effect : storedEffect,
      storedModifiers,
    );

  const mods = selection.visual_modifiers;
  const effectiveVisualEffect = shownStage(activeSong, selection.visual_effect, mods);
  const effect = !useFxDraft && storedEffect === 'inherit' ? 'inherit' : effectiveVisualEffect;
  const effectOptions: Array<{ value: string; label: string }> = stageOptions(activeSong);

  const media = activeSong.has_normalized
    ? activeSong.normalized_path
    : activeSong.has_file
      ? activeSong.file_path
      : activeSong.has_audio
        ? activeSong.audio_path
        : '';
  const hasAudio = canDecodeAudioUrl(media);

  const visualActive = selection.visual_effect !== 'mv';
  const modsActive = mods.length > 0;

  const handleScopeChange = (next: FxScope) => {
    if (onFxScopeChange) onFxScopeChange(next);
    else setScopeOverride({ key: scopeKey, value: next });
    onDraftChange?.('visual');
  };

  const handleResetClipOverride = async () => {
    if (!fxSelection?.clip || resettingScope || isSaving) return;
    setResettingScope(true);
    try {
      const ok = await applyFxPreset(fxSelection, null);
      if (ok) onFxDraftChange?.(null, fxSelection.clip, { applied: true });
      onDraftChange?.('visual');
    } finally {
      setResettingScope(false);
    }
  };

  const handleConfirmVisual = (value: string, source: 'pointer' | 'keyboard') => {
    if (isClipScope) {
      if (value === 'inherit') {
        onFxDraftChange?.(null, fxSelection?.clip ?? undefined, { applied: true });
        setClipVisualEffect(value);
      } else if (useFxDraft && fxDraft && onFxDraftChange) {
        onFxDraftChange({ ...fxDraft, visual_effect: value });
      } else {
        setClipVisualEffect(value);
      }
    } else if (useFxDraft && fxDraft && onFxDraftChange) {
      onFxDraftChange({ ...fxDraft, visual_effect: value });
    } else if (!multiClip) {
      setClipVisualEffect(value);
    } else {
      updateActiveSongField('visual_effect', value);
    }
    onDraftChange?.('visual');
    if (source === 'pointer') onPointerApply?.();
  };

  const selectModifier = (id: VisualModifierId, source: 'pointer' | 'keyboard') => {
    if (useFxDraft && fxDraft && onFxDraftChange) {
      onFxDraftChange({
        ...fxDraft,
        visual_modifiers: mods.includes(id) ? mods.filter(mod => mod !== id) : [...mods, id],
      });
    } else if (isClipScope || !multiClip) {
      void toggleVisualModifier(id);
    } else {
      const normalized = stageSelection(activeSong.visual_effect, activeSong.visual_modifiers);
      const nextMods = normalized.visual_modifiers.includes(id)
        ? normalized.visual_modifiers.filter(mod => mod !== id)
        : [...normalized.visual_modifiers, id];
      if (normalized.visual_effect !== activeSong.visual_effect) {
        updateActiveSongField('visual_effect', normalized.visual_effect);
      }
      updateActiveSongField('visual_modifiers', nextMods);
      void savePlaylist({ silent: true });
    }
    onModifierApply?.();
    if (source === 'pointer') onPointerApply?.();
  };

  const openCompanion = (id: VisualModifierId) => {
    window.dispatchEvent(new CustomEvent('mrv:open-fx-companion', { detail: { modifierId: id } }));
  };

  const handleMatrixKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const target = event.target as HTMLElement | null;
    const modId = target?.closest<HTMLElement>('[data-mod-id]')?.dataset.modId as VisualModifierId | undefined;
    const currentIndex = modId ? FX_MODIFIER_ORDER.indexOf(modId) : -1;
    if (currentIndex < 0) return;

    const matrix = matrixRef.current;
    if (!matrix) return;

    const focusEnabledFrom = (start: number, step: number) => {
      for (let i = start; i >= 0 && i < FX_MODIFIER_ORDER.length; i += step) {
        const btn = matrix.querySelector<HTMLButtonElement>(`button[data-mod-id="${FX_MODIFIER_ORDER[i]}"]`);
        if (btn && !btn.disabled) {
          btn.focus();
          return true;
        }
      }
      return false;
    };

    event.preventDefault();
    if (event.key === 'Home') {
      focusEnabledFrom(0, 1);
      return;
    }
    if (event.key === 'End') {
      focusEnabledFrom(FX_MODIFIER_ORDER.length - 1, -1);
      return;
    }

    const delta =
      event.key === 'ArrowLeft' ? -1
        : event.key === 'ArrowRight' ? 1
          : event.key === 'ArrowUp' ? -2
            : 2;
    const step = delta < 0 ? -1 : 1;
    const candidate = currentIndex + delta;
    if (candidate >= 0 && candidate < FX_MODIFIER_ORDER.length) {
      if (!focusEnabledFrom(candidate, step)) {
        focusEnabledFrom(currentIndex + step, step);
      }
    }
  };

  return (
    <div className="fx-bank fx-rack" data-testid="fx-rack">
      {multiClip && (
        <div className="fx-block fx-scope-bar" data-testid="fx-scope-bar">
          <div className="fx-scope-row">
            <Segmented<FxScope>
              className="fx-scope-tabs"
              size="s"
              value={scope}
              onChange={handleScopeChange}
              options={[
                { value: 'track', label: 'TRACK', tooltip: '作用于整首曲目', testId: 'fx-scope-track' },
                { value: 'clip', label: `CLIP ${activeClipIdx + 1}`, tooltip: `仅覆盖当前片段 ${activeClipIdx + 1}`, testId: 'fx-scope-clip' },
              ]}
            />
          </div>
          <div className="fx-scope-meta">
            <span
              className={isClipScope && clipHasAnyOverride ? 'fx-scope-badge custom' : 'fx-scope-badge'}
              data-testid="fx-scope-status"
            >
              <span
                className={isClipScope && clipHasAnyOverride ? 'te-led accent' : 'te-led off'}
                aria-hidden="true"
              />
              {isClipScope
                ? (clipHasAnyOverride ? '自定义' : '跟随整曲')
                : (clipHasAnyOverride ? `片段 ${activeClipIdx + 1} 已自定义` : '整曲默认')}
            </span>
            {isClipScope && clipHasAnyOverride && (
              <TactileButton
                size="xs"
                className="fx-scope-reset"
                data-testid="fx-scope-reset"
                aria-label="清除片段覆盖并恢复跟随整曲"
                title="清除当前片段的独立特效覆盖，恢复跟随整曲"
                disabled={resettingScope || isSaving}
                onClick={() => void handleResetClipOverride()}
              >
                <Unlink size={11} strokeWidth={2} aria-hidden="true" />
                <span>INHERIT</span>
              </TactileButton>
            )}
          </div>
        </div>
      )}

      <div className="fx-block fx-selectors fx-rack-stage">
        <PresetEncoder
          label={isClipScope ? `CLIP ${activeClipIdx + 1} STAGE` : 'VISUAL STAGE'}
          tone="orange"
          status={effect === 'inherit' ? 'INHERIT' : visualActive ? 'CUSTOM' : 'AUTO'}
          options={isClipScope ? [{ value: 'inherit', label: '跟随整曲' }, ...effectOptions] : effectOptions}
          value={effect}
          preview={draft?.visual}
          testId="fx-visual-select"
          onBrowse={value => onDraftChange?.('visual', value === effect ? undefined : value)}
          onConfirm={handleConfirmVisual}
          onCancel={() => onDraftChange?.('visual')}
        />
      </div>

      <div className={modsActive ? 'fx-block fx-rack-mods active' : 'fx-block fx-rack-mods'}>
        <div className="fx-block-head">
          <div className="fx-block-title">
            <span>MODIFIERS</span>
          </div>
          <span className="te-tag">{mods.length} ACTIVE</span>
        </div>

        <div
          ref={matrixRef}
          className="fx-rack-matrix"
          data-testid="fx-modifiers-matrix"
          role="group"
          aria-label="修饰器"
          onKeyDown={handleMatrixKeyDown}
        >
          {FX_MODIFIER_GROUPS.map(group => (
            <div key={group.id} className="fx-rack-group" data-testid={`fx-group-${group.id}`}>
              <span className="fx-rack-group-title">{group.title}</span>
              <div className="fx-rack-grid">
                {group.ids.map(id => {
                  const mod = FX_MODIFIER_CATALOG[id];
                  if (!mod) return null;
                  const on = mods.includes(id);
                  const availability = getModifierAvailability(id, {
                    hasAudio,
                    effectiveVisualEffect,
                    activeModifiers: mods,
                  });
                  const tooltip = availability.disabled && availability.reason
                    ? `${mod.label} (${mod.code}) · ${availability.reason}`
                    : `${on ? '关闭' : '开启'} ${mod.label} (${mod.code})`;
                  const showGear = on && !availability.disabled;

                  return (
                    <div key={id} className="fx-rack-mod-cell" title={tooltip}>
                      <TactileButton
                        customLayout
                        type="button"
                        data-testid={`fx-mod-${id}`}
                        data-mod-id={id}
                        data-disabled-reason={availability.reason ?? undefined}
                        aria-label={availability.disabled && availability.reason ? `${mod.label}（${availability.reason}）` : undefined}
                        aria-pressed={on}
                        disabled={availability.disabled}
                        className={[
                          'mod-key',
                          'fx-rack-mod-key',
                          on ? 'on' : '',
                          availability.disabled ? 'disabled' : '',
                          showGear ? 'has-gear' : '',
                        ].filter(Boolean).join(' ')}
                        onClick={event => selectModifier(id, event.detail > 0 ? 'pointer' : 'keyboard')}
                      >
                        <span className="mod-key-lead">
                          <span className={on && !availability.disabled ? 'te-led accent' : 'te-led off'} aria-hidden="true" />
                          <span>{mod.label}</span>
                        </span>
                      </TactileButton>
                      {showGear && (
                        <button
                          type="button"
                          className="fx-rack-mod-gear"
                          data-testid={`fx-mod-gear-${id}`}
                          aria-label={`调节 ${mod.label} 参数`}
                          title={`打开 FX 副机调节 ${mod.label} 参数`}
                          onPointerDown={event => event.stopPropagation()}
                          onClick={event => {
                            event.stopPropagation();
                            openCompanion(id);
                          }}
                        >
                          ⚙
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
