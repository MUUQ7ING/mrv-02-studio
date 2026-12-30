import { AudioWaveform, Clapperboard, Download, ListMusic, Sparkles, Subtitles } from 'lucide-react';
import { IconKey } from './ui/IconKey';
import { TactileButton } from './ui/TactileButton';
import { WorkbenchDrawer } from './ui/WorkbenchDrawer';
import { useEffect, useMemo, useRef, useState } from 'react';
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
        title={showTools ? '' : '批量管线与引擎配置'}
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
    playlist,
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

  const counts = useMemo(() => {
    const songs = playlist.songs || [];
    let missingMedia = 0;
    let missingNorm = 0;
    let missingAnalysis = 0;
    let needsPrepare = 0;
    for (const s of songs) {
      const hasMedia = Boolean(s.file_path || s.audio_path || s.normalized_path);
      if (!hasMedia) missingMedia += 1;
      if (hasMedia && !s.normalized_path) missingNorm += 1;
      if (!s.lyrics_path || !s.beat_path) missingAnalysis += 1;
      if (!hasMedia || !s.lyrics_path || !s.beat_path) needsPrepare += 1;
    }
    return {
      total: songs.length,
      missingMedia,
      missingNorm,
      missingAnalysis,
      needsPrepare,
    };
  }, [playlist.songs]);

  if (!showTools) return null;

  const busy = Boolean(status.is_downloading || status.is_rendering);

  const stepMeta = (missing: number, emptyLabel: string) => {
    if (counts.total === 0) return { text: emptyLabel, ready: false };
    if (missing > 0) return { text: `缺 ${missing} 首`, ready: false };
    return { text: '已就绪', ready: true };
  };

  const mediaStep = stepMeta(counts.missingMedia, 'MV');
  const normStep = stepMeta(counts.missingNorm, '-14 LUFS');
  const analysisStep = stepMeta(counts.missingAnalysis, 'LRC · BEAT');

  return (
    <WorkbenchDrawer
      id="workbench-batch-tools"
      heading="BATCH & CONNECTIONS"
      ariaLabel="批量管线与引擎配置"
      closeLabel="关闭批量管线与引擎配置"
      className="tools-menu"
      testId="batch-menu-panel"
      onClose={() => setShowTools(false)}
    >
      <div className="batch-section">
        <div className="tools-section-label">WORKFLOW</div>
        <div className="batch-hero-grid">
          <TactileButton
            customLayout
            type="button"
            className="batch-hero-card"
            onClick={() => {
              setShowTools(false);
              setShowNeteaseModal(true);
            }}
          >
            <span className="batch-hero-head">
              <span className="batch-hero-title">
                <ListMusic size={14} strokeWidth={2} aria-hidden="true" />
                <span>导入公开歌单元数据</span>
              </span>
              <span className="mono tools-tag">META</span>
            </span>
            <span className="batch-hero-desc">拉取曲目 · 新建或追加项目</span>
          </TactileButton>

          <TactileButton
            customLayout
            type="button"
            className="batch-hero-card is-accent"
            data-testid="batch-ai-prepare-btn"
            title="自动寻片排雷 + 媒体预处理 + 歌词对齐 + 副歌高潮初剪"
            disabled={busy}
            onClick={() => void aiPrepareAll()}
          >
            <span className="batch-hero-head">
              <span className="batch-hero-title">
                <Sparkles size={14} strokeWidth={2} aria-hidden="true" />
                <span>AI 一键智能备料</span>
              </span>
              <span className={`mono tools-tag${counts.total > 0 && counts.needsPrepare === 0 ? ' is-ready' : counts.needsPrepare > 0 ? ' is-pending' : ''}`}>
                {counts.total === 0 ? 'AI' : counts.needsPrepare > 0 ? `待 ${counts.needsPrepare}` : '就绪'}
              </span>
            </span>
            <span className="batch-hero-desc">寻片 · 预处理 · 歌词 · 高潮初剪</span>
          </TactileButton>

          {onOpenDirector ? (
            <TactileButton
              customLayout
              type="button"
              className="batch-hero-card is-full is-accent"
              data-testid="batch-open-director-btn"
              title="打开 AI Director：谐波排序 + 受限 DSL + QA 校验与人工确认"
              onClick={() => {
                setShowTools(false);
                onOpenDirector();
              }}
            >
              <span className="batch-hero-head">
                <span className="batch-hero-title">
                  <Clapperboard size={14} strokeWidth={2} aria-hidden="true" />
                  <span>AI Director 智能编导</span>
                </span>
                <span className="mono tools-tag">PLAN</span>
              </span>
              <span className="batch-hero-desc">谐波排序 · 受限 DSL · QA 核验 · HITL 审批</span>
            </TactileButton>
          ) : null}
        </div>
      </div>

      <div className="batch-section">
        <div className="tools-section-label">PIPELINE</div>
        <div className="batch-steps-grid">
          <TactileButton
            customLayout
            type="button"
            className="batch-step-card"
            title="批量拉取歌单中所有待获取曲目的候选视频/音频素材"
            disabled={busy}
            onClick={() => downloadAll()}
          >
            <span className="batch-step-top">
              <span className="mono batch-step-num">01</span>
              <Download size={12} strokeWidth={2} aria-hidden="true" />
            </span>
            <span className="batch-step-name">拉取素材</span>
            <span className={`mono batch-step-meta${mediaStep.ready ? ' is-ready' : counts.missingMedia > 0 ? ' is-pending' : ''}`}>
              {mediaStep.text}
            </span>
          </TactileButton>

          <TactileButton
            customLayout
            type="button"
            className="batch-step-card"
            title="对已获取素材统一执行 -14 LUFS 音频响度归一化"
            disabled={busy}
            onClick={() => runPreprocess()}
          >
            <span className="batch-step-top">
              <span className="mono batch-step-num">02</span>
              <AudioWaveform size={12} strokeWidth={2} aria-hidden="true" />
            </span>
            <span className="batch-step-name">响度预处理</span>
            <span className={`mono batch-step-meta${normStep.ready ? ' is-ready' : counts.missingNorm > 0 ? ' is-pending' : ''}`}>
              {normStep.text}
            </span>
          </TactileButton>

          <TactileButton
            customLayout
            type="button"
            className="batch-step-card"
            title="批量拉取双语歌词、分析节拍与封面视觉配色"
            disabled={busy}
            onClick={() => analyzeAllVisuals()}
          >
            <span className="batch-step-top">
              <span className="mono batch-step-num">03</span>
              <Subtitles size={12} strokeWidth={2} aria-hidden="true" />
            </span>
            <span className="batch-step-name">歌词与分析</span>
            <span className={`mono batch-step-meta${analysisStep.ready ? ' is-ready' : counts.missingAnalysis > 0 ? ' is-pending' : ''}`}>
              {analysisStep.text}
            </span>
          </TactileButton>
        </div>
      </div>

      <div className="batch-section">
        <div className="tools-section-label">CONNECTIONS</div>
        <div className="batch-conn-grid" role="group" aria-label="引擎与服务连接">
          <TactileButton
            customLayout
            type="button"
            className="batch-conn-key"
            data-testid="batch-open-agent-btn"
            aria-label="AI 引擎配置"
            title={agentCfg.configured ? 'AI 引擎已就绪：点击调整 OpenAI API / Ollama 配置' : 'AI 引擎未配置：点击配置 OpenAI 兼容 API 或 Ollama'}
            onClick={() => void openAgentModal()}
          >
            <span className={agentCfg.configured ? 'te-led green' : 'te-led amber'} aria-hidden="true" />
            <span className="mono">AI API</span>
          </TactileButton>

          <span
            className="batch-conn-key"
            title={coverVideoStatus.external_configured ? '已启用外部封面合成音频源' : '本地音频与封面舞台管线就绪'}
          >
            <span className="te-led green" aria-hidden="true" />
            <span className="mono">{coverVideoStatus.external_configured ? 'AUDIO EXT' : 'LOCAL AUDIO'}</span>
          </span>

          {externalAdaptersEnabled && (
            <>
              <TactileButton
                customLayout
                type="button"
                className="batch-conn-key"
                aria-label="B站扫码登录"
                title={biliUser.logged_in ? 'B站已登录：点击管理或重新扫码' : 'B站未登录：点击扫码登录以获取高清 MV'}
                onClick={() => openBiliModal()}
              >
                <span className={biliUser.logged_in ? 'te-led green' : 'te-led amber'} aria-hidden="true" />
                <span className="mono">BILI</span>
              </TactileButton>

              <TactileButton
                customLayout
                type="button"
                className="batch-conn-key"
                aria-label="导入 YouTube Cookies"
                title={cookiesReady ? 'YouTube Cookies 已导入：点击重新导入' : '未导入 YouTube Cookies：点击选择 cookies.txt'}
                disabled={busy || importingCookies}
                onClick={() => cookieInput.current?.click()}
              >
                <span className={cookiesReady ? 'te-led green' : 'te-led off'} aria-hidden="true" />
                <span className="mono">{importingCookies ? 'YT…' : 'YT'}</span>
              </TactileButton>
            </>
          )}
        </div>

        {externalAdaptersEnabled && (
          <>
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
    </WorkbenchDrawer>
  );
}
