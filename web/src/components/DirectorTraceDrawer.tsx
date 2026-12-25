import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ApiError,
  approveJobApi,
  cancelJobApi,
  fetchDemoTraceApi,
  fetchJobApi,
  fetchJobsApi,
  fetchJobTraceApi,
  planDirectorApi,
  rejectJobApi,
} from '../api/client';
import { isPublicDemo } from '../api/publicDemo';
import type { PlaylistChanges } from '../state/playlistChanges';
import { useStudioStore } from '../state/useStudioStore';
import type { AiTraceSnapshot, AiTraceStep, EnergyCurve, JobRecord } from '../types/studio';
import { Badge } from './ui/Badge';
import { Segmented } from './ui/Segmented';
import { TactileButton } from './ui/TactileButton';
import { WorkbenchDrawer } from './ui/WorkbenchDrawer';

export type DirectorDrawerTab = 'playlist_director' | 'contact_sheet_scout';

const BOUNDED_DIRECTOR_STEPS = [
  { key: 'mir_route', label: 'MIR_ROUTE', desc: 'Held-Karp 谐波排序与强拍选段' },
  { key: 'director_generate', label: 'DIRECTOR_GENERATE', desc: '受限 JSON Schema 语义编导' },
  { key: 'qa_verify_repair', label: 'QA_VERIFY_REPAIR', desc: 'qa_junctions 对拍核验与自修复' },
  { key: 'hitl_approval', label: 'HITL_APPROVAL', desc: '挂起人工确认并释放 Worker' },
] as const;

function normalizeStepKey(name: string): string {
  return name.trim().toLowerCase();
}

function summarizeSongPatch(diff: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof diff.visual_effect === 'string') parts.push(`stage:${diff.visual_effect}`);
  if (Array.isArray(diff.visual_modifiers) && diff.visual_modifiers.length) {
    parts.push(`fx:${diff.visual_modifiers.join('+')}`);
  }
  if (typeof diff.transition_style === 'string') parts.push(`tr:${diff.transition_style}`);
  if (typeof diff.audio_transition === 'string') parts.push(`mix:${diff.audio_transition}`);
  if (typeof diff.start === 'string' || typeof diff.end === 'string') {
    parts.push(`clip:${String(diff.start ?? '..')}→${String(diff.end ?? '..')}`);
  }
  if (typeof diff.reason === 'string' && diff.reason.trim()) parts.push('copy');
  return parts.length ? parts.join(' · ') : Object.keys(diff).join(' · ');
}

function filterPatchBySongs(patch: PlaylistChanges, selectedIds: Set<string>): PlaylistChanges {
  const filteredSongs = Object.fromEntries(
    Object.entries(patch.songs || {}).filter(([id]) => selectedIds.has(id)),
  );
  return {
    ...patch,
    songs: filteredSongs,
  };
}

export function DirectorTraceDrawer({
  open,
  workflow,
  onWorkflowChange,
  onClose,
}: {
  open: boolean;
  workflow: DirectorDrawerTab;
  onWorkflowChange: (next: DirectorDrawerTab) => void;
  onClose: () => void;
}) {
  const {
    playlist,
    applyPlaylistPatch,
    getPlaylistRevision,
    reloadPlaylist,
    notify,
    notifyError,
  } = useStudioStore();

  // Demo Replay cache
  const [demoTraces, setDemoTraces] = useState<Partial<Record<DirectorDrawerTab, AiTraceSnapshot>>>({});

  // Live Director state
  const [instruction, setInstruction] = useState('');
  const [energyCurve, setEnergyCurve] = useState<EnergyCurve>('build_up');
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [jobStatus, setJobStatus] = useState<string>('IDLE');
  const [liveTrace, setLiveTrace] = useState<AiTraceSnapshot | null>(null);
  const [liveStepsMap, setLiveStepsMap] = useState<Record<string, AiTraceStep>>({});
  const [submitting, setSubmitting] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedSongIds, setSelectedSongIds] = useState<string[]>([]);
  const [demoDecision, setDemoDecision] = useState<'waiting_approval' | 'approved' | 'rejected'>('waiting_approval');

  const activeJobIdRef = useRef<string | null>(activeJobId);
  activeJobIdRef.current = activeJobId;

  const songTitleMap = useMemo(() => {
    const map = new Map<string, { title: string; artist: string }>();
    for (const s of playlist.songs || []) {
      if (s.song_id) map.set(s.song_id, { title: s.title || s.song_id, artist: s.artist || '' });
    }
    return map;
  }, [playlist.songs]);

  const hydrateLiveJob = useCallback(async (jobId: string) => {
    try {
      const [job, trace] = await Promise.all([
        fetchJobApi(jobId).catch(() => null as JobRecord | null),
        fetchJobTraceApi(jobId).catch(() => null as AiTraceSnapshot | null),
      ]);
      if (activeJobIdRef.current && activeJobIdRef.current !== jobId) return;
      if (job) {
        setJobStatus(String(job.status || 'RUNNING').toUpperCase());
        if (job.error_message) setErrorMsg(job.error_message);
        if (Array.isArray(job.steps) && job.steps.length > 0) {
          const nextMap: Record<string, AiTraceStep> = {};
          for (const st of job.steps) {
            const key = normalizeStepKey(st.step_name);
            nextMap[key] = {
              step: st.step_name,
              status: String(st.status || 'succeeded').toLowerCase() as AiTraceStep['status'],
              latency_ms: Math.round(Number(st.duration_ms ?? 0)),
              summary: st.error_message || `${st.step_name} (${st.status})`,
            };
          }
          setLiveStepsMap(prev => ({ ...prev, ...nextMap }));
        }
      }
      if (trace) {
        setLiveTrace(trace);
        if (trace.approval_status === 'waiting_approval') setJobStatus('WAITING_APPROVAL');
        if (trace.approval_status === 'approved') setJobStatus('SUCCEEDED');
        if (trace.approval_status === 'rejected') setJobStatus('CANCELLED');
      }
    } catch {
      // keep polling / SSE listener active
    }
  }, []);

  // Load demo replay JSON when in Public Demo mode
  useEffect(() => {
    if (!open || !isPublicDemo) return;
    if (demoTraces[workflow]) return;
    let active = true;
    fetchDemoTraceApi(workflow)
      .then((data) => {
        if (active) setDemoTraces(prev => ({ ...prev, [workflow]: data }));
      })
      .catch(() => {});
    return () => { active = false; };
  }, [demoTraces, open, workflow]);

  // On open in Live mode, pick up latest director job if any
  useEffect(() => {
    if (!open || isPublicDemo || activeJobId) return;
    let cancelled = false;
    fetchJobsApi(10)
      .then(({ jobs }) => {
        if (cancelled || !Array.isArray(jobs)) return;
        const latest = jobs.find(j => j.kind === 'playlist_director' || j.kind === 'director_plan');
        if (latest?.job_id) {
          setActiveJobId(latest.job_id);
          setJobStatus(String(latest.status || 'IDLE').toUpperCase());
          void hydrateLiveJob(latest.job_id);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [activeJobId, hydrateLiveJob, open]);

  // Listen to shared SSE `/api/events` job events forwarded by useStudioStore
  useEffect(() => {
    if (!open || isPublicDemo) return;
    const onJobEvent = (rawEvent: Event) => {
      const detail = (rawEvent as CustomEvent<{ type: string; data: Record<string, unknown> }>).detail;
      if (!detail || !detail.data || typeof detail.data !== 'object') return;
      const data = detail.data;
      const evtJobId = typeof data.job_id === 'string' ? data.job_id : null;
      if (activeJobIdRef.current && evtJobId && evtJobId !== activeJobIdRef.current) return;

      if (detail.type === 'step_progress' && typeof data.step_name === 'string') {
        const key = normalizeStepKey(data.step_name);
        setLiveStepsMap(prev => ({
          ...prev,
          [key]: {
            step: data.step_name as string,
            status: String(data.status || 'succeeded').toLowerCase() as AiTraceStep['status'],
            latency_ms: Math.round(Number(data.duration_ms ?? data.latency_ms ?? 0)),
            summary: String(data.summary ?? data.message ?? data.status ?? ''),
          },
        }));
      } else if (detail.type === 'job_status' && typeof data.status === 'string') {
        const nextStatus = data.status.toUpperCase();
        setJobStatus(nextStatus);
        if (evtJobId && ['WAITING_APPROVAL', 'SUCCEEDED', 'FAILED', 'CANCELLED'].includes(nextStatus)) {
          void hydrateLiveJob(evtJobId);
        }
      } else if (detail.type === 'approval_required' || detail.type === 'trace') {
        const targetId = evtJobId ?? activeJobIdRef.current;
        if (detail.type === 'approval_required') setJobStatus('WAITING_APPROVAL');
        if (targetId) void hydrateLiveJob(targetId);
      }
    };
    window.addEventListener('mrv-job-event', onJobEvent);
    return () => window.removeEventListener('mrv-job-event', onJobEvent);
  }, [hydrateLiveJob, open]);

  // Safety poll while active live job is running
  useEffect(() => {
    if (!open || isPublicDemo || !activeJobId) return;
    if (!['QUEUED', 'RUNNING', 'RETRYING'].includes(jobStatus)) return;
    const timer = window.setInterval(() => {
      void hydrateLiveJob(activeJobId);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [activeJobId, hydrateLiveJob, jobStatus, open]);

  const activeTrace: AiTraceSnapshot | null = isPublicDemo
    ? (demoTraces[workflow] ?? null)
    : liveTrace;

  const patchDiff = activeTrace?.artifact?.patch_diff as PlaylistChanges | undefined;
  const patchSongIds = useMemo(
    () => Object.keys(patchDiff?.songs ?? {}),
    [patchDiff],
  );

  // Sync default checkbox selection (all tracks selected) when a new trace loads
  const traceKey = `${activeTrace?.trace_id ?? ''}:${patchSongIds.join(',')}`;
  useEffect(() => {
    setSelectedSongIds(patchSongIds);
    setConflictMsg(null);
  }, [traceKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const isRunningLive = !isPublicDemo && ['QUEUED', 'RUNNING', 'RETRYING'].includes(jobStatus);
  const qa = activeTrace?.artifact?.qa_report as Record<string, unknown> | undefined;
  const candidates = activeTrace?.artifact?.candidates ?? [];
  const effectiveApprovalStatus = isPublicDemo
    ? (workflow === 'playlist_director' ? demoDecision : (activeTrace?.approval_status ?? 'approved'))
    : (activeTrace?.approval_status ?? (jobStatus === 'WAITING_APPROVAL' ? 'waiting_approval' : undefined));

  const traceStepsByKey = new Map<string, AiTraceStep>();
  for (const [k, v] of Object.entries(liveStepsMap)) traceStepsByKey.set(k, v);
  for (const st of activeTrace?.steps ?? []) traceStepsByKey.set(normalizeStepKey(st.step), st);

  const selectedSet = new Set(selectedSongIds);
  const allSelected = patchSongIds.length > 0 && selectedSongIds.length === patchSongIds.length;

  const toggleSongSelection = (songId: string) => {
    setSelectedSongIds(prev => (prev.includes(songId) ? prev.filter(id => id !== songId) : [...prev, songId]));
  };

  const handleStartLivePlan = async () => {
    if (submitting || isRunningLive) return;
    setSubmitting(true);
    setErrorMsg(null);
    setConflictMsg(null);
    setLiveTrace(null);
    setLiveStepsMap({});
    try {
      const res = await planDirectorApi({
        instruction: instruction.trim() || undefined,
        energy_curve: energyCurve,
        project_id: typeof playlist.project_id === 'string' && playlist.project_id ? playlist.project_id : 'default',
      });
      setActiveJobId(res.job_id);
      setJobStatus(String(res.status || 'QUEUED').toUpperCase());
      notify('AI Director 编排任务已启动', 'info');
      void hydrateLiveJob(res.job_id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '启动 AI Director 失败';
      setErrorMsg(msg);
      notifyError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelLiveJob = async () => {
    if (!activeJobId || actionBusy) return;
    setActionBusy(true);
    try {
      await cancelJobApi(activeJobId);
      setJobStatus('CANCELLED');
      notify('已取消 AI Director 任务', 'info');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '取消任务失败');
    } finally {
      setActionBusy(false);
    }
  };

  const handleApplyDiff = async () => {
    if (!patchDiff || actionBusy || selectedSongIds.length === 0) return;
    const filteredPatch = filterPatchBySongs(patchDiff, selectedSet);

    if (isPublicDemo) {
      applyPlaylistPatch(
        filteredPatch,
        `已应用 AI Director 补丁（${selectedSongIds.length}/${patchSongIds.length} 首 · ⌘/Ctrl+Z 可撤销）`,
      );
      setDemoDecision('approved');
      return;
    }

    const jobId = activeTrace?.job_id ?? activeJobId;
    const approvalToken = activeTrace?.approval_token;
    if (!jobId || !approvalToken) {
      notifyError('缺少审批令牌，请重新生成编导方案');
      return;
    }

    setActionBusy(true);
    setConflictMsg(null);
    try {
      const res = await approveJobApi(jobId, {
        approval_token: approvalToken,
        expected_revision: getPlaylistRevision(),
        selected_song_ids: selectedSongIds,
      });
      applyPlaylistPatch(
        filteredPatch,
        `已审批并应用 AI Director 方案（${selectedSongIds.length}/${patchSongIds.length} 首 · ⌘/Ctrl+Z 可撤销）`,
        { alreadySavedRevision: res.revision },
      );
      setJobStatus('SUCCEEDED');
      setLiveTrace(prev => (prev ? { ...prev, approval_status: 'approved' } : prev));
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        const msg = '歌单在审批期间已被修改（Revision 冲突 409），请先刷新最新歌单或重新运行 AI Director。';
        setConflictMsg(msg);
        notifyError(msg);
      } else {
        notifyError(err instanceof Error ? err.message : '审批应用失败');
      }
    } finally {
      setActionBusy(false);
    }
  };

  const handleRejectDiff = async () => {
    if (actionBusy) return;
    if (isPublicDemo) {
      setDemoDecision('rejected');
      notify('已驳回本次演示编排建议', 'info');
      return;
    }
    const jobId = activeTrace?.job_id ?? activeJobId;
    if (!jobId) return;
    setActionBusy(true);
    try {
      await rejectJobApi(jobId, {
        approval_token: activeTrace?.approval_token,
        reason: 'user_rejected_in_workbench',
      });
      setJobStatus('CANCELLED');
      setLiveTrace(prev => (prev ? { ...prev, approval_status: 'rejected' } : prev));
      notify('已驳回 AI Director 方案', 'info');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '驳回失败');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <WorkbenchDrawer
      id="workbench-director-trace"
      heading={isPublicDemo ? 'AI DIRECTOR · TRACE REPLAY' : 'AI DIRECTOR · HITL STUDIO'}
      ariaLabel="AI Director 智能编排与轨迹审批面板"
      closeLabel="关闭 AI Director 编排与轨迹审批面板"
      className="demo-trace-drawer"
      testId="director-trace-panel"
      onClose={onClose}
    >
      <div className="demo-trace-top">
        {isPublicDemo ? (
          <Segmented<DirectorDrawerTab>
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
        ) : (
          <Segmented<EnergyCurve>
            value={energyCurve}
            onChange={setEnergyCurve}
            options={[
              { value: 'build_up', label: 'BUILD UP', tooltip: '递进爬坡能量曲线（BPM 与能量由低到高）' },
              { value: 'chill_wave', label: 'CHILL', tooltip: '平稳舒缓起伏曲线（减少剧烈跳变）' },
              { value: 'peak_middle', label: 'PEAK', tooltip: '中段高潮拱形曲线（先扬后抑）' },
            ]}
          />
        )}
        <div className="demo-trace-badges">
          <Badge tone={isPublicDemo ? 'default' : 'green'} led={isPublicDemo ? 'amber' : 'green'} testId="director-mode-badge">
            {isPublicDemo ? 'REPLAY' : 'LIVE'}
          </Badge>
          {effectiveApprovalStatus ? (
            <Badge
              tone={effectiveApprovalStatus === 'approved' ? 'green' : 'default'}
              led={
                effectiveApprovalStatus === 'approved'
                  ? 'green'
                  : effectiveApprovalStatus === 'rejected'
                    ? 'off'
                    : 'amber'
              }
              testId="director-approval-badge"
            >
              {effectiveApprovalStatus.toUpperCase()}
            </Badge>
          ) : !isPublicDemo && jobStatus !== 'IDLE' ? (
            <Badge tone="default" led={isRunningLive ? 'amber' : 'green'}>
              {jobStatus}
            </Badge>
          ) : null}
        </div>
      </div>

      {!isPublicDemo ? (
        <div className="director-live-form">
          <input
            type="text"
            className="te-input"
            data-testid="director-instruction-input"
            value={instruction}
            onChange={e => setInstruction(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void handleStartLivePlan();
              }
            }}
            aria-label="编导风格指令"
            placeholder="输入编导风格指令（可选，例如：情绪渐进、强拍清晰、双语精炼推荐语）"
          />
          {isRunningLive ? (
            <TactileButton
              size="xs"
              variant="danger"
              data-testid="director-cancel-btn"
              disabled={actionBusy}
              title="中止当前运行中的 AI Director 编排任务"
              onClick={() => void handleCancelLiveJob()}
            >
              CANCEL
            </TactileButton>
          ) : (
            <TactileButton
              size="xs"
              variant="accent"
              data-testid="director-plan-btn"
              disabled={submitting || (playlist.songs || []).length === 0}
              title="启动 Playlist Director：MIR 谐波排序 → 受限 DSL 生成 → QA 校验自修复 → 等待人工审批"
              onClick={() => void handleStartLivePlan()}
            >
              {submitting ? 'STARTING…' : 'PLAN'}
            </TactileButton>
          )}
        </div>
      ) : null}

      {errorMsg ? (
        <div className="director-alert is-error" role="alert">
          <span>{errorMsg}</span>
        </div>
      ) : null}

      {conflictMsg ? (
        <div className="director-alert is-conflict" role="alert" data-testid="director-conflict-banner">
          <span>{conflictMsg}</span>
          <TactileButton
            size="xs"
            title="拉取服务器最新歌单状态以解除 Revision 冲突"
            onClick={() => {
              setConflictMsg(null);
              void reloadPlaylist();
            }}
          >
            REFRESH
          </TactileButton>
        </div>
      ) : null}

      {isPublicDemo && !activeTrace ? (
        <div className="mono demo-trace-loading">LOADING TRACE SNAPSHOT...</div>
      ) : (
        <div className="demo-trace-body">
          {activeTrace?.metrics ? (
            <div className="demo-trace-metrics mono" data-testid="demo-trace-metrics">
              <span>{activeTrace.metrics.prompt_tokens + activeTrace.metrics.completion_tokens} TOKENS</span>
              <span>${activeTrace.metrics.estimated_cost_usd.toFixed(4)}</span>
              <span>{activeTrace.metrics.total_latency_ms}ms</span>
              <span>REPAIR {activeTrace.metrics.repair_attempts}</span>
              {activeTrace.metrics.fallback_mode && activeTrace.metrics.fallback_mode !== 'none' ? (
                <span>FALLBACK {activeTrace.metrics.fallback_mode.toUpperCase()}</span>
              ) : null}
              <span>{activeTrace.metrics.schema_valid && activeTrace.metrics.qa_passed ? 'SCHEMA + QA PASS' : 'CHECK'}</span>
            </div>
          ) : null}

          {(workflow === 'playlist_director' || !isPublicDemo) ? (
            <ol className="demo-trace-steps" data-testid="director-steps-list">
              {BOUNDED_DIRECTOR_STEPS.map(({ key, label, desc }) => {
                const recorded = traceStepsByKey.get(key);
                const status = recorded?.status ?? (isRunningLive ? 'pending' : 'idle');
                return (
                  <li key={key} className="demo-trace-step">
                    <div className="demo-trace-step-head mono">
                      <span className="demo-trace-step-name">{label}</span>
                      <span className={`demo-trace-status is-${status}`}>
                        {recorded ? `${recorded.status.toUpperCase()} · ${recorded.latency_ms}ms` : status.toUpperCase()}
                      </span>
                    </div>
                    <p className="demo-trace-step-summary">{recorded?.summary || desc}</p>
                  </li>
                );
              })}
            </ol>
          ) : activeTrace?.steps?.length ? (
            <ol className="demo-trace-steps">
              {activeTrace.steps.map((step) => (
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
          ) : null}

          {(workflow === 'playlist_director' || !isPublicDemo) && patchDiff ? (
            <div className="demo-trace-card" data-testid="director-diff-card">
              <div className="demo-trace-card-head">
                <span className="mono">
                  HITL PATCH DIFF ({selectedSongIds.length}/{patchSongIds.length})
                </span>
                <div className="director-diff-actions">
                  {patchSongIds.length > 1 ? (
                    <TactileButton
                      size="xs"
                      variant="ghost"
                      title={allSelected ? '取消全选待应用曲目' : '全选全部待应用曲目'}
                      onClick={() => setSelectedSongIds(allSelected ? [] : patchSongIds)}
                    >
                      {allSelected ? 'NONE' : 'ALL'}
                    </TactileButton>
                  ) : null}
                  {effectiveApprovalStatus === 'waiting_approval' ? (
                    <TactileButton
                      size="xs"
                      variant="ghost"
                      data-testid="director-reject-btn"
                      disabled={actionBusy}
                      title="驳回本次编排提案，不修改当前歌单"
                      onClick={() => void handleRejectDiff()}
                    >
                      REJECT
                    </TactileButton>
                  ) : null}
                  <TactileButton
                    size="xs"
                    variant="accent"
                    data-testid="demo-apply-director-diff"
                    disabled={
                      actionBusy
                      || selectedSongIds.length === 0
                      || (!isPublicDemo && effectiveApprovalStatus !== 'waiting_approval')
                    }
                    title="将已勾选曲目的 PlaylistChanges 补丁应用到当前歌单（支持 50 步撤销）"
                    onClick={() => void handleApplyDiff()}
                  >
                    {effectiveApprovalStatus === 'approved'
                      ? 'APPLIED'
                      : selectedSongIds.length === patchSongIds.length
                        ? 'APPLY'
                        : `APPLY (${selectedSongIds.length}/${patchSongIds.length})`}
                  </TactileButton>
                </div>
              </div>

              {qa ? (
                <div className="demo-trace-qa-grid mono">
                  <span>
                    CAMELOT {Math.round(Number(qa.camelot_compat_after ?? 1) * 100)}% ({String(qa.camelot_path ?? '8B→8B→9B')})
                  </span>
                  <span>
                    MAX BPM Δ {String(qa.bpm_jump_max_before ?? qa.bpm_jump_before ?? '-')} → {String(qa.bpm_jump_max_after ?? qa.bpm_jump_after ?? '-')}
                  </span>
                  <span>MAX BEAT Δ ≤ {String(qa.max_beat_delta_frames ?? 1)}F</span>
                  <span>REPAIRED {String(qa.repaired_junctions ?? 0)}</span>
                </div>
              ) : null}

              {patchSongIds.length > 0 ? (
                <ul className="demo-trace-diff-list">
                  {patchSongIds.map((songId) => {
                    const diff = patchDiff.songs[songId] ?? {};
                    const meta = songTitleMap.get(songId);
                    const checked = selectedSet.has(songId);
                    return (
                      <li key={songId} className="director-diff-row">
                        <label className="director-diff-check">
                          <input
                            type="checkbox"
                            checked={checked}
                            data-testid={`director-song-check-${songId}`}
                            onChange={() => toggleSongSelection(songId)}
                          />
                          <span className="director-diff-title">
                            <strong>{meta?.title ?? songId}</strong>
                            <span className="mono">{summarizeSongPatch(diff)}</span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
            </div>
          ) : null}

          {workflow === 'contact_sheet_scout' && activeTrace ? (
            <div className="demo-trace-card">
              <div className="demo-trace-card-head mono">
                <span>DIRECTOR CONTACT SHEET (4×3)</span>
                {activeTrace.artifact.token_saving_vs_12_images_pct ? (
                  <span>-{activeTrace.artifact.token_saving_vs_12_images_pct}% VISION TOKENS</span>
                ) : null}
              </div>
              {activeTrace.artifact.contact_sheet_url ? (
                <img
                  src={activeTrace.artifact.contact_sheet_url}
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
