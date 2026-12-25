import { useEffect, useState } from 'react';
import { Badge } from '../ui/Badge';
import { TactileButton } from '../ui/TactileButton';
import { useStudioStatus, useStudioStore } from '../../state/useStudioStore';
import type { AgentStylePreference } from '../../types/studio';

const PROVIDER_PRESETS: Array<{ label: string; baseUrl: string; model: string; hint: string }> = [
  {
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    hint: '高性价比文本推理（OpenAI 兼容接口）',
  },
  {
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    hint: '支持 VLM 三帧导播视觉寻片',
  },
  {
    label: 'Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    hint: 'OpenAI 兼容端点，支持多模态视觉输入',
  },
  {
    label: 'Qwen-VL',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-vl-max',
    hint: '通义千问视觉兼容接口',
  },
  {
    label: 'Ollama (Local)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llava',
    hint: '本机离线推理，API Key 可留空',
  },
];

export function AgentConfigModal() {
  const status = useStudioStatus();
  const {
    showAgentModal,
    setShowAgentModal,
    agentCfg,
    savingAgentCfg,
    saveAgentCfg,
    aiPrepareAll,
  } = useStudioStore();

  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [model, setModel] = useState('gpt-4o-mini');
  const [visionEnabled, setVisionEnabled] = useState(true);
  const [stylePref, setStylePref] = useState<AgentStylePreference>('official_first');
  const [overwriteMv, setOverwriteMv] = useState(false);
  const [overwriteClips, setOverwriteClips] = useState(false);

  useEffect(() => {
    if (!showAgentModal) return;
    setBaseUrl(agentCfg.base_url || 'https://api.openai.com/v1');
    setModel(agentCfg.model || 'gpt-4o-mini');
    setVisionEnabled(agentCfg.vision_enabled !== false);
    setStylePref(agentCfg.style_preference || 'official_first');
    setApiKey('');
    setClearKey(false);
  }, [
    agentCfg.base_url,
    agentCfg.model,
    agentCfg.style_preference,
    agentCfg.vision_enabled,
    showAgentModal,
  ]);

  if (!showAgentModal) return null;

  const busy = Boolean(status.is_downloading || status.is_rendering);

  const buildPayload = () => ({
    provider_mode: 'api' as const,
    base_url: baseUrl.trim() || undefined,
    api_key: apiKey.trim() || undefined,
    clear_api_key: clearKey,
    model: model.trim() || undefined,
    vision_enabled: visionEnabled,
    style_preference: stylePref,
  });

  const handleSave = async () => {
    const ok = await saveAgentCfg(buildPayload());
    if (ok) {
      setApiKey('');
      setClearKey(false);
    }
  };

  const statusText = agentCfg.configured
    ? agentCfg.vision_enabled
      ? 'VLM 视觉引擎已就绪 (API)'
      : 'LLM 文本引擎已就绪 (API)'
    : '本地快照 + 规则兜底模式';

  return (
    <div
      className="modal-mask"
      data-testid="modal-agent-config"
      onClick={(e) => {
        if (e.target === e.currentTarget) setShowAgentModal(false);
      }}
    >
      <div className="modal-box">
        <div className="modal-head">
          <div className="panel-head-group">
            <span className="modal-title">AI ENGINE · OPENAI-COMPATIBLE API</span>
            <Badge
              tone={agentCfg.configured ? 'green' : 'default'}
              led={agentCfg.configured ? 'green' : 'amber'}
              testId="agent-config-status"
            >
              {statusText}
            </Badge>
          </div>
          <TactileButton
            variant="ghost"
            size="xs"
            data-testid="agent-modal-close-btn"
            onClick={() => setShowAgentModal(false)}
          >
            ESC
          </TactileButton>
        </div>

        <div className="modal-body">
          <div className="field">
            <label className="field-label">
              PROVIDER PRESET（标准 OpenAI 兼容端点 · 支持云端 BYOK 与本机 Ollama）
            </label>
            <div className="empty-card-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap', marginTop: 6 }}>
              {PROVIDER_PRESETS.map((preset) => (
                <TactileButton
                  key={preset.label}
                  size="xs"
                  type="button"
                  title={preset.hint}
                  active={baseUrl === preset.baseUrl}
                  onClick={() => {
                    setBaseUrl(preset.baseUrl);
                    setModel(preset.model);
                  }}
                >
                  {preset.label}
                </TactileButton>
              ))}
            </div>
          </div>

          <div className="field-grid-2">
            <div className="field">
              <label className="field-label">BASE URL</label>
              <input
                type="text"
                className="te-input mono"
                data-testid="agent-base-url-input"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
              />
            </div>
            <div className="field">
              <label className="field-label">MODEL</label>
              <input
                type="text"
                className="te-input mono"
                data-testid="agent-model-input"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="gpt-4o-mini / deepseek-chat / llava"
              />
            </div>
          </div>

          <div className="field">
            <label className="field-label">
              API KEY {agentCfg.api_key_masked ? `(${agentCfg.api_key_masked})` : '（本机 Ollama / vLLM 可留空）'}
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="password"
                className="te-input mono"
                style={{ flex: 1 }}
                data-testid="agent-api-key-input"
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  if (e.target.value) setClearKey(false);
                }}
                placeholder={clearKey ? '保存后将清空已存密钥' : '留空保持当前密钥（仅保存在本机 config 目录）'}
              />
              {agentCfg.api_key_masked ? (
                <TactileButton
                  size="xs"
                  type="button"
                  active={clearKey}
                  onClick={() => {
                    setClearKey((v) => !v);
                    setApiKey('');
                  }}
                >
                  清空密钥
                </TactileButton>
              ) : null}
            </div>
          </div>

          <div className="field-grid-2">
            <div className="field">
              <label className="field-label">SCOUT PREFERENCE</label>
              <select
                className="te-select mono"
                data-testid="agent-style-pref"
                value={stylePref}
                onChange={(e) => setStylePref(e.target.value as AgentStylePreference)}
              >
                <option value="official_first">优先官方实拍 / 动画 MV</option>
                <option value="allow_live">允许官方高清现场 (Live)</option>
                <option value="allow_amv">允许高水准混剪 (AMV / MAD)</option>
              </select>
            </div>
            <div className="field">
              <label className="field-label">DIRECTOR CONTACT SHEET</label>
              <select
                className="te-select mono"
                data-testid="agent-vision-select"
                value={visionEnabled ? 'on' : 'off'}
                onChange={(e) => setVisionEnabled(e.target.value === 'on')}
              >
                <option value="on">开启单图多候选三帧快照视觉总览</option>
                <option value="off">仅使用元数据文本与本地快照动态度</option>
              </select>
            </div>
          </div>

          <div className="field">
            <label className="field-label">AUTO-PREP BATCH OPTIONS（一键智能备料策略）</label>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12 }}>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={overwriteMv}
                  onChange={(e) => setOverwriteMv(e.target.checked)}
                />
                <span>重新寻片并覆盖已绑定的 MV</span>
              </label>
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={overwriteClips}
                  onChange={(e) => setOverwriteClips(e.target.checked)}
                />
                <span>覆盖已手动调整过的片段入出点</span>
              </label>
            </div>
          </div>
        </div>

        <div className="modal-foot">
          <TactileButton
            variant="ghost"
            onClick={() => setShowAgentModal(false)}
          >
            关闭
          </TactileButton>
          <TactileButton
            disabled={busy || savingAgentCfg}
            onClick={async () => {
              const ok = await saveAgentCfg(buildPayload());
              if (ok) {
                void aiPrepareAll('1080', overwriteMv, overwriteClips);
              }
            }}
          >
            保存并启动全单备料
          </TactileButton>
          <TactileButton
            variant="accent"
            data-testid="agent-save-btn"
            disabled={savingAgentCfg}
            onClick={() => void handleSave()}
          >
            {savingAgentCfg ? '保存中...' : '保存配置'}
          </TactileButton>
        </div>
      </div>
    </div>
  );
}
