import { lazy, Suspense, type ReactNode } from 'react';
import { FxRack, type FxScope } from '../components/fx/FxRack';
import { Bay } from '../components/ui/Bay';
import { PanelLegend } from '../components/ui/PanelLegend';
import type { FxPreset } from '../state/fxPreset';
import type { StagePresetController, StagePresetDraft } from '../state/useStagePresetDraft';
import { useStudioStore } from '../state/useStudioStore';

const TrackCompositionPreview = lazy(() => import('../components/TrackCompositionPreview'));

export function StageFxView({
  embedded = false,
  children,
  draft,
  onDraftChange,
  onPointerApply,
  onModifierApply,
  fxScope,
  onFxScopeChange,
  fxDraft,
  onFxDraftChange,
}: {
  embedded?: boolean;
  compact?: boolean;
  children?: ReactNode;
  draft: StagePresetDraft | null;
  onDraftChange?: StagePresetController['onDraftChange'];
  onPointerApply?: () => void;
  onModifierApply?: () => void;
  onSequencePreview?: (frame: number) => void;
  fxScope?: FxScope;
  onFxScopeChange?: (scope: FxScope) => void;
  fxDraft?: FxPreset | null;
  onFxDraftChange?: (preset: FxPreset | null, target?: symbol, options?: { applied?: boolean; coalesceKey?: string }) => void;
}) {
  const { activeSong } = useStudioStore();
  if (!activeSong) return null;

  return (
    <div className="deck-body">
      <div className="meta-grid stage-layout">
        {!embedded && (
          <div className="meta-col">
            <Suspense fallback={<p>正在加载效果预览…</p>}>
              <TrackCompositionPreview />
            </Suspense>
          </div>
        )}
        <div className="meta-col panel-stack">
          <Bay title={<PanelLegend label="画面" legend="Look" />} flush>
            <FxRack
              draft={draft}
              onDraftChange={onDraftChange}
              onPointerApply={onPointerApply}
              onModifierApply={onModifierApply}
              fxScope={fxScope}
              onFxScopeChange={onFxScopeChange}
              fxDraft={fxDraft}
              onFxDraftChange={onFxDraftChange}
            />
          </Bay>
          {children}
        </div>
      </div>
    </div>
  );
}
