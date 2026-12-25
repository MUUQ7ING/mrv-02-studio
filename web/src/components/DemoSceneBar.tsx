import { Sparkles, Magnet, Box } from 'lucide-react';
import { isPublicDemo } from '../api/publicDemo';

export function DemoSceneBar({
  traceOpen,
  fullEdit,
  view,
  desktop,
  onOpenDirector,
  onOpenBeatSync,
  onToggle3dOrFx,
}: {
  traceOpen: boolean;
  fullEdit: boolean;
  view: 'flat' | 'loading' | 'projected';
  desktop: boolean;
  onOpenDirector: () => void;
  onOpenBeatSync: () => void;
  onToggle3dOrFx: () => void;
}) {
  if (!isPublicDemo) return null;

  return (
    <div
      className="workbench-control-group workbench-island demo-scene-bar"
      role="group"
      aria-label="Demo scenarios"
      data-testid="demo-scene-bar"
    >
      <button
        type="button"
        className="workbench-top-btn"
        data-testid="demo-scene-director"
        aria-pressed={traceOpen}
        data-control-tooltip="查看 AI Director 编排轨迹回放与 HITL Diff（支持应用与撤销）"
        onClick={onOpenDirector}
      >
        <Sparkles size={12} strokeWidth={2.2} aria-hidden="true" />
        <span>AI DIRECTOR</span>
      </button>
      <button
        type="button"
        className="workbench-top-btn"
        data-testid="demo-scene-beatsync"
        aria-pressed={fullEdit && !traceOpen}
        data-control-tooltip="切入 Sequence 强拍齐拍与 48kHz PCM WAV 音频交接试听"
        onClick={onOpenBeatSync}
      >
        <Magnet size={12} strokeWidth={2.2} aria-hidden="true" />
        <span>BEAT SYNC</span>
      </button>
      <button
        type="button"
        className="workbench-top-btn"
        data-testid="demo-scene-3dfx"
        aria-pressed={view !== 'flat'}
        data-control-tooltip={desktop ? '切换 3D 硬件工作台与 FX 实时参数副机' : '展开 FX 实时参数副机'}
        onClick={onToggle3dOrFx}
      >
        <Box size={12} strokeWidth={2.2} aria-hidden="true" />
        <span>3D / FX</span>
      </button>
    </div>
  );
}
