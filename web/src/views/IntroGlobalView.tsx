import { useState } from 'react';
import { Eye, WandSparkles } from 'lucide-react';
import type { ExpandedSegment } from '../../../remotion/src/utils/segments';
import { PanelLegend } from '../components/ui/PanelLegend';
import { RotaryKnob } from '../components/ui/RotaryKnob';
import { Bay } from '../components/ui/Bay';
import { Segmented } from '../components/ui/Segmented';
import { Switch } from '../components/ui/Switch';
import { TactileButton } from '../components/ui/TactileButton';
import { usePlaylistSegments } from '../state/usePlaylistSegments';
import { useStudioStore } from '../state/useStudioStore';
import * as api from '../api/client';
import { getAudioTransitionOptions, getVideoTransitionOptions, type AudioTransitionStyle, type IndexOrder, type IntroBgMode } from '../types/studio';

function visibleFrame(span: { from: number; to: number }, fps: number) {
  return span.from + Math.min(Math.floor((span.to - span.from - 1) / 2), Math.round(fps * 0.35));
}

function globalFrame(segments: ExpandedSegment[], index: number, localFrame: number) {
  return segments.slice(0, index).reduce(
    (frame, segment) => frame + segment.durationFrames - segment.transitionAfterFrames + segment.blackAfterFrames,
    localFrame,
  );
}

function OutroNumberField({ label, value, set, min = 0, step = 0.1 }: {
  label: string; value: number; set: (value: number) => void; min?: number; step?: number;
}) {
  return (
    <label className="overlay-field">
      {label}
      <input
        key={value}
        className="te-input mono"
        type="number"
        defaultValue={value}
        min={min}
        step={step}
        onBlur={event => {
          const input = event.currentTarget;
          const next = input.valueAsNumber;
          if (Number.isFinite(next) && next >= min) set(next);
          input.value = String(value);
        }}
        onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      />
    </label>
  );
}

export function IntroGlobalView({ embedded = false, onPreview }: { embedded?: boolean; onPreview?: (frame: number) => void } = {}) {
  const {
    playlist,
    introPageCount,
    totalDurationStr,
    updateIntroField,
    setIntroBgMode,
    setIndexOrder,
    updateGlobalTransition,
    updateOutro,
    savePlaylist,
    notify,
    notifyError,
  } = useStudioStore();

  const [subTab, setSubTab] = useState<'intro' | 'transition'>('intro');

  const intro = playlist.intro;
  const indexOrder: IndexOrder = playlist.index_order === 'desc' ? 'desc' : 'asc';
  const transition = playlist.transition;
  const audioStyle = transition.audio_style || 'equal_power';
  const videoStyle = transition.video_style || 'cross_dissolve';
  const outro = playlist.outro ?? { enabled: false, text: '', duration: 5, clear_tail: 2 };
  const videoUsesBeats = transition.video_beats != null;
  const audioUsesBeats = transition.audio_beats != null;
  const resW = playlist.resolution?.width || 1920;
  const resH = playlist.resolution?.height || 1080;
  const fps = playlist.fps || 60;
  const [renderingAudioTx, setRenderingAudioTx] = useState(false);

  const handleRenderAudioTransitions = async () => {
    if (renderingAudioTx) return;
    setRenderingAudioTx(true);
    try {
      await savePlaylist({ silent: true });
      const res = await api.renderAudioTransitions(false);
      notify(`音频过渡就绪：新渲染 ${res.rendered} 处，命中缓存 ${res.cached} 处`, 'success');
    } catch (err) {
      notifyError(err instanceof Error ? err.message : '音频过渡渲染失败');
    } finally {
      setRenderingAudioTx(false);
    }
  };

  const trackCount = (playlist.songs || []).length;

  const segments = usePlaylistSegments(fps);
  const outroEffect = segments.at(-1)?.outro;
  const outroPreviewFrame = outroEffect
    ? globalFrame(segments, segments.length - 1, visibleFrame(outroEffect, fps))
    : undefined;

  return (
    <>
      <div className="deck-bar intro-deck-bar">
        <div className="deck-bar-left">
          <div className="deck-id">
            <span className="deck-index">00</span>
            <div className="deck-title-wrap">
              <div className="deck-title" data-testid={embedded ? undefined : 'deck-title'}>
                <PanelLegend label="开场与全局" legend="Intro & Global" />
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className={embedded ? 'deck-body' : 'deck-body intro-deck-body'}>
        <div style={{ marginBottom: 8 }}>
          <Segmented<'intro' | 'transition'>
            className="intro-subtabs"
            value={subTab}
            onChange={setSubTab}
            options={[
              { value: 'intro', label: 'Intro & Outro', testId: 'intro-subtab-intro', tooltip: '开场白、结尾文案与序号方向' },
              { value: 'transition', label: 'Transition & Output', testId: 'intro-subtab-transition', tooltip: '全局转场与输出规格' },
            ]}
          />
        </div>

        <div className="meta-grid intro-grid" style={{ minBlockSize: 'auto' }}>
          {subTab === 'intro' ? (
            <>
              <Bay
                className="intro-settings"
                title={<PanelLegend label="开场白" legend="Intro" />}
                right={
                  <span className="mono" data-testid="intro-page-badge">
                    {intro.enabled
                      ? `${introPageCount} PAGE · ${intro.duration}S`
                      : `${introPageCount} PAGE · BYPASSED`}
                  </span>
                }
              >
                <div className="intro-fields">
                  <div className="switch-row">
                    <span>启用片头开场白</span>
                    <Switch
                      checked={Boolean(intro.enabled)}
                      onChange={(next) => updateIntroField({ enabled: next })}
                      label="启用片头开场白"
                      testId="intro-enabled-switch"
                    />
                  </div>

                  <div className="switch-row">
                    <span>自动计算开场白时长</span>
                    <Switch
                      checked={intro.auto_duration !== false}
                      onChange={(next) =>
                        updateIntroField({ auto_duration: next }, { recalc: next })
                      }
                      label="自动计算开场白时长"
                      testId="intro-auto-dur-switch"
                    />
                  </div>

                  <div
                    className="field-grid-2 intro-dur-bg-grid"
                    style={{ gridTemplateColumns: 'minmax(76px, 0.38fr) minmax(0, 1fr)', columnGap: 12, alignItems: 'end' }}
                  >
                    <div className="field">
                      <label className="field-label" htmlFor="intro-duration">
                        <PanelLegend label="时长（秒）" legend="Dur (s)" />
                      </label>
                      <input
                        id="intro-duration"
                        type="number"
                        step="0.5"
                        min="2"
                        className="te-input mono"
                        disabled={intro.auto_duration !== false}
                        value={intro.duration ?? 8}
                        onChange={(e) =>
                          updateIntroField({ duration: parseFloat(e.target.value) || 8 })
                        }
                      />
                    </div>
                    <div className="field">
                      <div className="field-label" id="intro-background-label">
                        <PanelLegend label="背景模式" legend="Background" />
                      </div>
                      <div role="group" aria-labelledby="intro-background-label">
                        <Segmented<IntroBgMode>
                          value={intro.bg_mode || 'blur_first_song'}
                          onChange={setIntroBgMode}
                          options={[
                            { value: 'blur_first_song', label: 'BLUR TRK 01', icon: 'blend', tooltip: '首曲模糊' },
                            { value: 'black', label: 'BLACK', icon: 'stop', tooltip: '纯黑' },
                            { value: 'image', label: 'IMAGE', icon: 'image', tooltip: '自定义图片' },
                          ]}
                        />
                      </div>
                    </div>
                  </div>

                  {intro.bg_mode === 'image' ? (
                    <div className="field">
                      <label className="field-label" htmlFor="intro-background-image">
                        <PanelLegend label="背景图片路径" legend="Image Path" />
                      </label>
                      <input
                        id="intro-background-image"
                        type="text"
                        className="te-input mono"
                        value={intro.bg_image || ''}
                        onChange={(e) => updateIntroField({ bg_image: e.target.value })}
                        placeholder="covers/intro_bg.jpg"
                      />
                    </div>
                  ) : null}

                  <div className="field intro-copy">
                    <div className="intro-copy-label">
                      <label className="field-label" htmlFor="intro-copy">
                        <PanelLegend label="开场白文案" legend="Intro Copy" />
                      </label>
                    </div>
                    <textarea
                      id="intro-copy"
                      rows={4}
                      style={{ minBlockSize: '5.25rem' }}
                      className="te-textarea"
                      data-testid="intro-text-input"
                      value={intro.text || ''}
                      onChange={(e) =>
                        updateIntroField({ text: e.target.value }, { recalc: true })
                      }
                      placeholder="Intro copy (blank line to paginate)…"
                    />
                  </div>
                </div>
              </Bay>

              <div className="meta-col panel-stack">
                <Bay
                  title={<PanelLegend label="结尾文案" legend="Outro" />}
                  right={
                    <TactileButton
                      className="icon-key"
                      size="xs"
                      aria-label="预览此处"
                      title="预览此处"
                      disabled={outroPreviewFrame === undefined || !onPreview}
                      onClick={() => {
                        if (outroPreviewFrame !== undefined) onPreview?.(outroPreviewFrame);
                      }}
                    >
                      <Eye size={14} strokeWidth={2} aria-hidden="true" />
                    </TactileButton>
                  }
                >
                  <div className="overlay-fields">
                    <div className="switch-row">
                      <span>启用结尾文案</span>
                      <Switch
                        checked={outro.enabled}
                        onChange={enabled => updateOutro({ enabled })}
                        label="启用结尾文案"
                      />
                    </div>
                    {outro.enabled && (
                      <>
                        <label className="overlay-field">
                          结尾文案（用空行分页）
                          <textarea
                            className="te-textarea"
                            rows={3}
                            value={outro.text}
                            onChange={event => updateOutro({ text: event.target.value })}
                          />
                        </label>
                        <div className="overlay-grid">
                          <OutroNumberField
                            label="文案时长（秒）"
                            value={outro.duration}
                            min={0.1}
                            set={duration => updateOutro({ duration })}
                          />
                          <OutroNumberField
                            label="清晰尾段（秒）"
                            value={outro.clear_tail}
                            set={clear_tail => updateOutro({ clear_tail })}
                          />
                        </div>
                        {outro.text.trim() && !outroEffect && (
                          <small role="status">最后一个片段没有可用的结尾文案时段。</small>
                        )}
                      </>
                    )}
                  </div>
                </Bay>

                <Bay
                  title={<PanelLegend label="序号方向" legend="Track Index" />}
                  right={
                    <span className="mono" data-testid="index-order-badge">
                      {indexOrder === 'desc'
                        ? `#${trackCount > 0 ? String(trackCount).padStart(2, '0') : 'N'} → #01`
                        : `#01 → #${trackCount > 0 ? String(trackCount).padStart(2, '0') : 'N'}`}
                    </span>
                  }
                >
                  <div className="field">
                    <div className="fx-block-title" id="index-order-label">DIRECTION</div>
                    <div role="group" aria-labelledby="index-order-label">
                      <Segmented<IndexOrder>
                        value={indexOrder}
                        onChange={setIndexOrder}
                        options={[
                          { value: 'asc', label: '01 → N', tooltip: '正序编号（从 #01 递增至最后一首）', testId: 'index-order-asc' },
                          { value: 'desc', label: 'N → 01', tooltip: '倒序编号（从总数倒数至 #01，适合倒数榜单）', testId: 'index-order-desc' },
                        ]}
                      />
                    </div>
                  </div>
                </Bay>
              </div>
            </>
          ) : (
            <>
              <Bay title={<PanelLegend label="全局转场" legend="Transition" />}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, alignItems: 'end' }}>
                    <div className="field">
                      <label className="field-label" htmlFor="intro-video-transition">
                        <PanelLegend label="画面转场" legend="Video Transition" />
                      </label>
                      <select
                        id="intro-video-transition"
                        className="te-select"
                        data-testid="global-transition-select"
                        value={videoStyle}
                        onChange={(e) =>
                          updateGlobalTransition({ video_style: e.target.value })
                        }
                      >
                        {getVideoTransitionOptions(videoStyle).map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                  </div>

                  <div className="field-grid-2 transition-knobs">
                    <div className="field">
                      <div className="fx-block-title" id="transition-unit-label">VIDEO UNIT</div>
                      <div role="group" aria-labelledby="transition-unit-label">
                        <Segmented<'sec' | 'beat'>
                          value={videoUsesBeats ? 'beat' : 'sec'}
                          onChange={(unit) => updateGlobalTransition({
                            video_beats: unit === 'beat' ? transition.video_beats ?? 1 : null,
                          })}
                          options={[
                            { value: 'sec', label: 'SEC', tooltip: '按秒设置画面转场时长', testId: 'transition-unit-sec' },
                            { value: 'beat', label: 'BEAT', tooltip: '按出场歌曲的拍数设置画面转场时长', testId: 'transition-unit-beat' },
                          ]}
                        />
                      </div>
                      {videoUsesBeats ? (
                        <RotaryKnob
                          label="Video beats"
                          tone="orange"
                          min={0.25}
                          max={8}
                          exactMax={8}
                          step={0.25}
                          unit="拍"
                          value={transition.video_beats ?? 1}
                          defaultValue={1}
                          onChange={video_beats => updateGlobalTransition({ video_beats })}
                        />
                      ) : (
                        <RotaryKnob
                          label="Video duration"
                          tone="orange"
                          min={0}
                          max={Math.max(3, Math.ceil(transition.video_duration ?? 0.6))}
                          exactMax={Infinity}
                          step={0.1}
                          unit="s"
                          value={transition.video_duration ?? 0.6}
                          defaultValue={0.6}
                          onChange={video_duration => updateGlobalTransition({ video_duration })}
                        />
                      )}
                    </div>
                    <div className="field">
                      <div className="fx-block-title" id="audio-transition-unit-label">AUDIO UNIT</div>
                      <div role="group" aria-labelledby="audio-transition-unit-label">
                        <Segmented<'sec' | 'beat'>
                          value={audioUsesBeats ? 'beat' : 'sec'}
                          onChange={(unit) => updateGlobalTransition({
                            audio_beats: unit === 'beat' ? transition.audio_beats ?? 2 : null,
                          })}
                          options={[
                            { value: 'sec', label: 'SEC', tooltip: '按秒设置音乐转场时长', testId: 'audio-transition-unit-sec' },
                            { value: 'beat', label: 'BEAT', tooltip: '按出场歌曲的拍数设置音乐转场时长', testId: 'audio-transition-unit-beat' },
                          ]}
                        />
                      </div>
                      {audioUsesBeats ? (
                        <RotaryKnob
                          label="Audio beats"
                          tone="ivory"
                          min={0.25}
                          max={8}
                          exactMax={8}
                          step={0.25}
                          unit="拍"
                          value={transition.audio_beats ?? 2}
                          defaultValue={2}
                          onChange={audio_beats => updateGlobalTransition({ audio_beats })}
                        />
                      ) : (
                        <RotaryKnob
                          label="Audio crossfade"
                          tone="ivory"
                          min={0}
                          max={Math.max(3, Math.ceil(transition.audio_duration ?? 0.8))}
                          exactMax={Infinity}
                          step={0.1}
                          unit="s"
                          value={transition.audio_duration ?? 0.8}
                          defaultValue={0.8}
                          onChange={audio_duration => updateGlobalTransition({ audio_duration })}
                        />
                      )}
                    </div>
                  </div>

                  <div className="field-row">
                    <div className="field" style={{ flex: 1 }}>
                      <label className="field-label" htmlFor="intro-transition-sfx">
                        <PanelLegend label="转场音效" legend="SFX" />
                      </label>
                      <select
                        id="intro-transition-sfx"
                        className="te-select"
                        data-testid="transition-sfx-select"
                        value={transition.sfx || 'none'}
                        onChange={(e) =>
                          updateGlobalTransition({
                            sfx: e.target.value as 'none' | 'whoosh' | 'riser_impact',
                          })
                        }
                      >
                        <option value="none">无（None）</option>
                        <option value="whoosh">气流扫频（Whoosh）</option>
                        <option value="riser_impact">上升 + 冲击（Riser + Impact）</option>
                      </select>
                    </div>

                    {transition.bass_swap && (
                      <div className="field">
                        <div className="field-label">
                          <PanelLegend label="旧版低频交换" legend="Legacy Bass" />
                        </div>
                        <div style={{ height: 32, display: 'flex', alignItems: 'center' }}>
                          <Switch
                            checked
                            onChange={(next) => updateGlobalTransition({ bass_swap: next })}
                            label="停用旧版全局低频交换"
                            testId="transition-bass-swap-switch"
                          />
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="field-row">
                    <div className="field" style={{ flex: 1 }}>
                      <label className="field-label" htmlFor="intro-audio-transition-style">
                        <PanelLegend label="音频过渡" legend="Audio Mix" />
                      </label>
                      <select
                        id="intro-audio-transition-style"
                        className="te-select"
                        data-testid="transition-audio-style-select"
                        value={audioStyle}
                        onChange={(e) =>
                          updateGlobalTransition({
                            audio_style: e.target.value as Exclude<AudioTransitionStyle, 'inherit'>,
                          })
                        }
                      >
                        {getAudioTransitionOptions(audioStyle).map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}{opt.legacy && ' · 旧设置'}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field" style={{ alignItems: 'flex-end', justifyContent: 'flex-end' }}>
                      <TactileButton
                        size="sm"
                        data-testid="render-audio-transitions-btn"
                        disabled={renderingAudioTx || trackCount < 2}
                        aria-label="预渲染全部 DSP 音频过渡"
                        title="预渲染所有曲目交接的音乐转场，用于实时预览"
                        onClick={() => void handleRenderAudioTransitions()}
                      >
                        <WandSparkles size={13} strokeWidth={2} aria-hidden="true" />
                        <span>{renderingAudioTx ? 'MIXING…' : 'RENDER'}</span>
                      </TactileButton>
                    </div>
                  </div>
                </div>
              </Bay>

              <div className="meta-col panel-stack">
                <Bay title={<PanelLegend label="输出规格" legend="Output" />}>
                  <div className="telemetry-list">
                    <div className="telemetry-row">
                      <span className="te-led green" />
                      <span>CANVAS</span>
                      <span className="telemetry-path">
                        {resW}×{resH} · {fps} FPS
                      </span>
                    </div>
                    <div className="telemetry-row">
                      <span className={trackCount > 0 ? 'te-led green' : 'te-led off'} />
                      <span>TRACKS</span>
                      <span className="telemetry-path">
                        {trackCount} TRACKS · {totalDurationStr} TOTAL
                      </span>
                    </div>
                  </div>
                </Bay>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}
