import { useEffect, useState } from 'react';
import { fetchDemoTraceApi } from '../api/client';
import { isPublicDemo } from '../api/publicDemo';
import { useStudioStore } from '../state/useStudioStore';
import type { AiTraceSnapshot } from '../types/studio';
import { Badge } from './ui/Badge';
import { Segmented } from './ui/Segmented';
import { TactileButton } from './ui/TactileButton';
import { WorkbenchDrawer } from './ui/WorkbenchDrawer';

type DemoWorkflow = 'playlist_director' | 'contact_sheet_scout';

export function DemoTraceDrawer({
  open,
  workflow,
  onWorkflowChange,
  onClose,
}: {
  open: boolean;
  workflow: DemoWorkflow;
  onWorkflowChange: (next: DemoWorkflow) => void;
  onClose: () => void;
}) {
  const { applyPlaylistPatch, notify } = useStudioStore();
  const [traces, setTraces] = useState<Partial<Record<DemoWorkflow, AiTraceSnapshot>>>({});
  const [applied, setApplied] = useState(false);

  useEffect(() => {
    if (!open || !isPublicDemo) return;
    if (traces[workflow]) return;
    let active = true;
    fetchDemoTraceApi(workflow)
      .then((data) => {
        if (active) {
          setTraces((prev) => ({ ...prev, [workflow]: data }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, traces, workflow]);

  if (!open || !isPublicDemo) return null;

  const trace = traces[workflow];
  const qa = trace?.artifact?.qa_report as Record<string, number | boolean> | undefined;
  const patchDiff = trace?.artifact?.patch_diff;
  const candidates = trace?.artifact?.candidates ?? [];

  const handleApplyDiff = () => {
    if (!patchDiff) return;
    applyPlaylistPatch(
      patchDiff,
      '已应用 AI Director 编排补丁（按 ⌘ / Ctrl + Z 可随时撤销）',
    );
    setApplied(true);
    notify('已应用 AI Director Patch Diff · 按 ⌘/Ctrl+Z 可撤销', 'success');
  };

  return (
    <WorkbenchDrawer
      id="workbench-demo-trace"
      heading="AI TRACE REPLAY"
      ariaLabel="AI 编排轨迹回放面板"
      closeLabel="关闭 AI 编排轨迹回放面板"
      className="demo-trace-drawer"
      testId="demo-trace-panel"
      onClose={onClose}
    >
      <div className="demo-trace-top">
        <Segmented<DemoWorkflow>
          value={workflow}
          onChange={onWorkflowChange}
          options={[
            {
              value: 'playlist_director',
              label: 'DIRECTOR',
              tooltip: '回放 Playlist Director 谐波排序、受限 DSL 与 QA 校验闭环',
              testId: 'demo-trace-tab-director',
            },
            {
              value: 'contact_sheet_scout',
              label: 'SCOUT',
              tooltip: '回放三帧导播总览图多模态视觉寻片与静态封面排雷',
              testId: 'demo-trace-tab-scout',
            },
          ]}
        />
        <div className="demo-trace-badges">
          <Badge tone="default" led="amber" testId="demo-trace-mode-badge">
            {trace?.mode === 'live' ? 'LIVE' : 'REPLAY'}
          </Badge>
          {trace?.approval_status && (
            <Badge
              tone={applied || trace.approval_status === 'approved' ? 'green' : 'default'}
              led={applied || trace.approval_status === 'approved' ? 'green' : 'amber'}
            >
              {applied ? 'APPROVED' : trace.approval_status.toUpperCase()}
            </Badge>
          )}
        </div>
      </div>

      {!trace ? (
        <div className="mono demo-trace-loading">LOADING TRACE SNAPSHOT...</div>
      ) : (
        <div className="demo-trace-body">
          <div className="demo-trace-metrics mono" data-testid="demo-trace-metrics">
            <span>{trace.metrics.prompt_tokens + trace.metrics.completion_tokens} TOKENS</span>
            <span>${trace.metrics.estimated_cost_usd.toFixed(4)}</span>
            <span>{trace.metrics.total_latency_ms}ms</span>
            <span>REPAIR {trace.metrics.repair_attempts}</span>
            <span>{trace.metrics.schema_valid && trace.metrics.qa_passed ? 'SCHEMA + QA PASS' : 'CHECK'}</span>
          </div>

          <ol className="demo-trace-steps">
            {trace.steps.map((step) => (
              <li key={step.step} className="demo-trace-step">
                <div className="demo-trace-step-head mono">
                  <span className="demo-trace-step-name">{step.step.toUpperCase()}</span>
                  <span className={`demo-trace-status is-${step.status}`}>
                    {step.status.toUpperCase()} · {step.latency_ms}ms
                  </span>
                </div>
                <p className="demo-trace-step-summary">{step.summary}</p>
              </li>
            ))}
          </ol>

          {workflow === 'playlist_director' && qa ? (
            <div className="demo-trace-card">
              <div className="demo-trace-card-head">
                <span className="mono">HITL PATCH DIFF &amp; QA REPORT</span>
                <TactileButton
                  size="xs"
                  variant="accent"
                  data-testid="demo-apply-director-diff"
                  title="将脱敏回放的 PlaylistChanges 补丁应用到当前演示歌单（支持 50 步撤销）"
                  onClick={handleApplyDiff}
                >
                  {applied ? 'APPLIED' : 'APPLY DIFF'}
                </TactileButton>
              </div>
              <div className="demo-trace-qa-grid mono">
                <span>
                  CAMELOT {Math.round(Number(qa.camelot_compat_after ?? 1) * 100)}% ({String(qa.camelot_path ?? '8B→8B→9B')})
                </span>
                <span>MAX BPM Δ {String(qa.bpm_jump_max_before ?? '-')} → {String(qa.bpm_jump_max_after ?? '-')}</span>
                <span>MAX BEAT Δ ≤ {String(qa.max_beat_delta_frames ?? 1)}F</span>
                <span>REPAIRED {String(qa.repaired_junctions ?? 0)}</span>
              </div>
              {patchDiff?.songs ? (
                <ul className="demo-trace-diff-list">
                  {Object.entries(patchDiff.songs).map(([songId, diff]) => (
                    <li key={songId} className="mono">
                      <strong>{songId}</strong>
                      <span>
                        {Object.keys(diff).join(' · ')}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {workflow === 'contact_sheet_scout' ? (
            <div className="demo-trace-card">
              <div className="demo-trace-card-head mono">
                <span>DIRECTOR CONTACT SHEET (4×3)</span>
                {trace.artifact.token_saving_vs_12_images_pct ? (
                  <span>-{trace.artifact.token_saving_vs_12_images_pct}% VISION TOKENS</span>
                ) : null}
              </div>
              {trace.artifact.contact_sheet_url ? (
                <img
                  src={trace.artifact.contact_sheet_url}
                  alt="多候选三帧导播监看总览图示例"
                  className="demo-contact-sheet-img"
                />
              ) : null}
              {candidates.length > 0 ? (
                <ul className="demo-trace-cand-list">
                  {candidates.map((cand) => (
                    <li key={cand.id} className={cand.recommended ? 'is-recommended' : undefined}>
                      <span className="mono demo-trace-cand-score">
                        {cand.recommended ? '★ ' : ''}{cand.scout_score ?? '--'}
                      </span>
                      <div className="demo-trace-cand-copy">
                        <strong>{cand.title}</strong>
                        <span>{cand.scout_tag} · {cand.scout_reason}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </WorkbenchDrawer>
  );
}
