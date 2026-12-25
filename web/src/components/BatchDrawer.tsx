import { IconKey } from './ui/IconKey';
import { TactileButton } from './ui/TactileButton';
import { WorkbenchDrawer } from './ui/WorkbenchDrawer';
import { useEffect, useRef, useState } from 'react';
import { externalAdaptersEnabled, fetchYoutubeCookiesApi, importYoutubeCookiesApi } from '../api/client';
import { useStudioStatus, useStudioStore } from '../state/useStudioStore';

export function BatchTools({ onOpenDirector }: { onOpenDirector?: () => void } = {}) {
  const { showTools, setShowTools, setShowLogs, biliUser, agentCfg } = useStudioStore();
  const ready = externalAdaptersEnabled ? biliUser.logged_in && agentCfg.configured : agentCfg.configured;

  return (
    <div className="tools-wrap workbench-batch">
      <IconKey
        icon="grid"
        className="task-key"
        label="批量管线与引擎配置"
        active={showTools}
        aria-expanded={showTools}
        aria-controls="workbench-batch-tools"
        led={ready ? 'green' : 'amber'}
        data-testid="batch-menu-btn"
        onClick={() => {
          setShowLogs(false);
          setShowTools(prev => !prev);
        }}
      />
      <BatchDrawer onOpenDirector={onOpenDirector} />
    </div>
  );
}

function BatchDrawer({ onOpenDirector }: { onOpenDirector?: () => void }) {
  const status = useStudioStatus();
  const {
    showTools,
    setShowTools,
    biliUser,
    coverVideoStatus,
    agentCfg,
    setShowNeteaseModal,
    openBiliModal,
    openAgentModal,
    aiPrepareAll,
    downloadAll,
    runPreprocess,
    analyzeAllVisuals,
  } = useStudioStore();

  const cookieInput = useRef<HTMLInputElement>(null);
  const [cookiesReady, setCookiesReady] = useState(false);
  const [importingCookies, setImportingCookies] = useState(false);
  const [cookieMessage, setCookieMessage] = useState('');

  useEffect(() => {
    if (!showTools || !externalAdaptersEnabled) return;
    let active = true;
    fetchYoutubeCookiesApi().then(data => {
      if (active) setCookiesReady(data.configured);
    }).catch(() => {});
    return () => { active = false; };
  }, [showTools]);

  if (!showTools) return null;

  const busy = Boolean(status.is_downloading || status.is_rendering);

  return (
    <WorkbenchDrawer
      id="workbench-batch-tools"
      heading="BATCH & ENGINE"
      ariaLabel="批量管线与引擎配置"
      closeLabel="关闭批量管线与引擎配置"
      className="tools-menu"
      testId="batch-menu-panel"
      onClose={() => setShowTools(false)}
    >
      <div className="batch-status-strip" aria-label="引擎连接状态">
        <span className="batch-status-pill">
          <span className="te-led green" aria-hidden="true" />
          <span>{coverVideoStatus.external_configured ? 'AUDIO EXT' : 'LOCAL AUDIO'}</span>
        </span>
        <span className="batch-status-pill">
          <span className={agentCfg.configured ? 'te-led green' : 'te-led amber'} aria-hidden="true" />
          <span>AI API</span>
        </span>
        {externalAdaptersEnabled && (
          <>
            <span className="batch-status-pill">
              <span className={biliUser.logged_in ? 'te-led green' : 'te-led amber'} aria-hidden="true" />
              <span>BILI</span>
            </span>
            <span className="batch-status-pill">
              <span className={cookiesReady ? 'te-led green' : 'te-led off'} aria-hidden="true" />
              <span>YT</span>
            </span>
          </>
        )}
      </div>

      <div className="tools-columns">
        <div className="tools-col">
          <div className="tools-section-label">ENGINE &amp; IMPORT</div>
          <TactileButton
            customLayout
            type="button"
            className="tools-item"
            data-testid="batch-open-agent-btn"
            onClick={() => void openAgentModal()}
          >
            <span>AI 引擎配置 (OpenAI API / Ollama)</span>
            <span className={agentCfg.configured ? 'te-led green' : 'te-led amber'} />
          </TactileButton>
          <TactileButton
            customLayout
            type="button"
            className="tools-item"
            onClick={() => {
              setShowTools(false);
              setShowNeteaseModal(true);
            }}
          >
            <span>导入公开歌单元数据</span>
            <span className="mono tools-tag">META</span>
          </TactileButton>

          {externalAdaptersEnabled && (
            <>
              <TactileButton
                customLayout
                type="button"
                className="tools-item"
                onClick={() => openBiliModal()}
              >
                <span>B 站扫码登录</span>
                <span className={biliUser.logged_in ? 'te-led green' : 'te-led amber'} />
              </TactileButton>
              <TactileButton
                customLayout
                type="button"
                className="tools-item"
                disabled={busy || importingCookies}
                onClick={() => cookieInput.current?.click()}
              >
                <span>{importingCookies ? '正在导入 Cookies…' : '导入 YouTube Cookies'}</span>
                <span className={cookiesReady ? 'te-led green' : 'te-led off'} aria-label={cookiesReady ? '已导入' : '未导入'} />
              </TactileButton>
              <input
                hidden
                ref={cookieInput}
                type="file"
                accept=".txt,text/plain"
                aria-label="YouTube cookies.txt"
                onChange={async event => {
                  const input = event.currentTarget;
                  const file = input.files?.[0];
                  input.value = '';
                  if (!file) return;
                  setImportingCookies(true);
                  setCookieMessage('');
                  try {
                    const result = await importYoutubeCookiesApi(file);
                    setCookiesReady(result.configured);
                    setCookieMessage('YouTube Cookies 已导入');
                  } catch (error) {
                    setCookieMessage(error instanceof Error ? error.message : '导入失败');
                  } finally {
                    setImportingCookies(false);
                  }
                }}
              />
              {cookieMessage && <div className="tools-status-msg" role="status">{cookieMessage}</div>}
            </>
          )}
        </div>

        <div className="tools-col">
          <div className="tools-section-label">BATCH PIPELINE</div>
          {onOpenDirector ? (
            <TactileButton
              customLayout
              type="button"
              className="tools-item"
              data-testid="batch-open-director-btn"
              title="打开 AI Director：谐波排序 + 受限 DSL + QA 校验与人工确认"
              onClick={() => {
                setShowTools(false);
                onOpenDirector();
              }}
            >
              <span>AI Director 智能编导</span>
              <span className="mono tools-tag">PLAN</span>
            </TactileButton>
          ) : null}
          <TactileButton
            customLayout
            type="button"
            className="tools-item"
            data-testid="batch-ai-prepare-btn"
            title="自动寻片排雷 + 媒体预处理 + 歌词对齐 + 副歌高潮初剪"
            disabled={busy}
            onClick={() => void aiPrepareAll()}
          >
            <span>AI 一键智能备料</span>
            <span className="mono tools-tag">AI</span>
          </TactileButton>
          <TactileButton
            customLayout
            type="button"
            className="tools-item"
            disabled={busy}
            onClick={() => downloadAll()}
          >
            <span>批量拉取候选视频</span>
            <span className="mono tools-tag">MV</span>
          </TactileButton>
          <TactileButton
            customLayout
            type="button"
            className="tools-item"
            disabled={busy}
            onClick={() => runPreprocess()}
          >
            <span>音频响度预处理 (-14 LUFS)</span>
            <span className="mono tools-tag">NORM</span>
          </TactileButton>
          <TactileButton
            customLayout
            type="button"
            className="tools-item"
            disabled={busy}
            onClick={() => analyzeAllVisuals()}
          >
            <span>视觉分析与歌词拉取</span>
            <span className="mono tools-tag">LRC</span>
          </TactileButton>
        </div>
      </div>
    </WorkbenchDrawer>
  );
}
