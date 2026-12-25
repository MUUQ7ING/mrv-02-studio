import { useShortcutActions } from '../state/shortcuts';
import { PanelLegend } from './ui/PanelLegend';
import { IconKey } from './ui/IconKey';
import { useStudioStore } from '../state/useStudioStore';
import { parseSec, splitReasonParagraphs, syncTimingsArray } from '../utils/time';
import { Segmented } from './ui/Segmented';

export function ReasonPanel({ onStamp, bilingual = true, clipTime, getClipTime }: {
  onStamp?: (index: number) => void;
  bilingual?: boolean;
  clipTime?: number;
  getClipTime?: () => number;
} = {}) {
  const {
    playback,
    activeClipIdx,
    activeClip,
    setClipReason,
    setClipReasonMode,
    setClipReasonTiming,
    stampClipReasonTiming,
  } = useStudioStore();

  const reason = activeClip?.reason || '';
  const reasonMode = activeClip?.reason_mode === 'manual' ? 'manual' : 'auto';
  const timings = Array.isArray(activeClip?.reason_timings) ? activeClip.reason_timings : [];
  const paragraphs = splitReasonParagraphs(reason);

  const stamp = onStamp ?? stampClipReasonTiming;
  useShortcutActions(activeClip ? {
    timingMode: () => setClipReasonMode(reasonMode === 'manual' ? 'auto' : 'manual'),
    stamp: reasonMode === 'manual' && paragraphs.length > 1 ? () => {
      const focused = document.activeElement?.closest<HTMLElement>('[data-paragraph-index]');
      const elapsed = getClipTime ? getClipTime() : (clipTime ?? Math.max(0, playback.getSnapshot() - parseSec(activeClip.start)));
      const effectiveTimings = syncTimingsArray(timings, paragraphs.length, Math.max(4, parseSec(activeClip.end) - parseSec(activeClip.start)));
      const current = effectiveTimings.reduce((best, time, index) =>
        time <= elapsed && (effectiveTimings[best] === undefined || effectiveTimings[best] <= time) ? index : best, -1);
      stamp(focused ? Number(focused.dataset.paragraphIndex) : Math.max(0, current));
    } : undefined,
  } : {});

  return (
    <section className="panel-box reason-col" data-testid="reason-panel">
      <div className="panel-head">
        {bilingual ? <PanelLegend label="文案" legend="Copy" suffix={` · ${activeClipIdx + 1}`} printLegend /> : <span><span className="print-legend">COPY</span> · {activeClipIdx + 1}</span>}
        <Segmented
          value={reasonMode}
          onChange={setClipReasonMode}
          options={[
            { value: 'auto', label: 'AUTO', tooltip: '自动均分各段文案显示时间', testId: 'reason-mode-auto' },
            { value: 'manual', label: 'MANUAL', tooltip: '手动为每段文案打点时间', testId: 'reason-mode-manual' },
          ]}
        />
      </div>

      <div className="reason-body">
        <textarea
          className="te-textarea reason-textarea"
          data-testid="reason-textarea"
          value={reason}
          onChange={(e) => setClipReason(e.target.value)}
          aria-label="Recommendation copy"
          placeholder="Write a recommendation…"
        />

        {reasonMode === 'manual' && paragraphs.length > 1 ? (
          <div className="timing-list">
            {paragraphs.map((p, pIdx) => (
              <div
                key={pIdx}
                className="timing-row"
                data-testid={`timing-row-${pIdx}`}
                data-paragraph-index={pIdx}
              >
                <span className="mono">P{pIdx + 1}</span>
                <span className="timing-snippet">{p}</span>
                <input
                  type="number"
                  step="0.1"
                  min="0"
                  className="te-input mono"
                  value={timings[pIdx] ?? 0}
                  onChange={(e) =>
                    setClipReasonTiming(pIdx, parseFloat(e.target.value) || 0)
                  }
                />
                <IconKey
                  icon="stamp"
                  label="打点到当前播放位置"
                  size="xs"
                  onClick={() => stamp(pIdx)}
                />
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
