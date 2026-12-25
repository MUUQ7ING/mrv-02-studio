import { IconKey } from './ui/IconKey';
import { WorkbenchDrawer } from './ui/WorkbenchDrawer';
import { useStudioStatus, useStudioStore } from '../state/useStudioStore';

function classifyLogLine(line: string): 'error' | 'ok' | 'normal' {
  if (/error|fail|exception|失败|错误|异常/i.test(line)) return 'error';
  if (/done|success|complete|ready|完成|成功|已保存/i.test(line)) return 'ok';
  return 'normal';
}

export function ConsoleToggle() {
  const status = useStudioStatus();
  const { showLogs, setShowLogs, setShowTools } = useStudioStore();
  const busy = status.is_downloading || status.is_rendering;

  return (
    <IconKey
      icon="list"
      label="任务日志与进度"
      className="task-console-key task-key"
      active={showLogs}
      led={busy ? 'accent' : 'green'}
      data-testid="console-toggle-btn"
      data-rendering={status.is_rendering || undefined}
      aria-expanded={showLogs}
      aria-controls="task-console"
      onClick={() => {
        setShowTools(false);
        setShowLogs(prev => !prev);
      }}
    />
  );
}

export function ConsoleDrawer() {
  const status = useStudioStatus();
  const { showLogs, setShowLogs, clearLogs } = useStudioStore();
  if (!showLogs) return null;

  const busy = status.is_downloading || status.is_rendering;
  const logs = status.logs || [];
  const latest = logs.at(-1);
  const stateLabel = status.is_rendering ? 'RENDER' : status.is_downloading ? 'QUEUE' : 'IDLE';
  const stateTone = status.is_rendering ? 'render' : status.is_downloading ? 'queue' : 'idle';
  const progress = Math.max(0, Math.min(100, Math.round(status.progress_percent || 0)));

  return (
    <WorkbenchDrawer
      id="task-console"
      heading="TASK LOGS"
      ariaLabel="Task logs"
      closeLabel="关闭日志抽屉"
      className="task-console"
      dataRendering={status.is_rendering}
      onClose={() => setShowLogs(false)}
      headerActions={
        logs.length > 0 ? (
          <IconKey size="xs" icon="trash" label="清空任务日志" data-testid="console-clear-btn" onClick={() => clearLogs()} />
        ) : null
      }
    >
      <div className="task-console-screen">
        <div className="console-bar" data-testid="console-bar">
          <span className={`console-state-pill ${stateTone}`}>
            <span className={stateTone === 'render' ? 'te-led accent pulse' : stateTone === 'queue' ? 'te-led amber pulse' : 'te-led green'} aria-hidden="true" />
            <span>{stateLabel}</span>
          </span>
          {busy && (
            <div
              className="console-progress-track"
              role="progressbar"
              aria-label="任务进度"
              aria-valuenow={progress}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div className="console-progress-fill" style={{ width: `${progress}%` }} />
            </div>
          )}
          {busy && <span className="console-pct mono">{progress}%</span>}
          {status.queue_count > 0 && <span className="console-queue mono">Q:{status.queue_count}</span>}
          {status.current_song && <span className="console-song" title={status.current_song}>{status.current_song}</span>}
        </div>
        <div className="console-latest" data-testid="console-latest-msg">{latest || 'READY · REMOTION ENGINE STANDBY'}</div>
        <div className="console-drawer" data-testid="console-drawer" tabIndex={0} aria-label="日志记录">
          {logs.length === 0 ? (
            <div className="console-empty">NO LOGS YET</div>
          ) : (
            logs.map((line, index) => (
              <div key={index} className={`console-line ${classifyLogLine(line)}`}>{line}</div>
            ))
          )}
        </div>
      </div>
    </WorkbenchDrawer>
  );
}
