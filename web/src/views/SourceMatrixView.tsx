import { CandidatePicker } from '../components/CandidatePicker';
import { Icon } from '../components/ui/Icon';
import { IconKey } from '../components/ui/IconKey';
import { TrackDeleteKey, TrackMetaFields } from '../components/TrackDetailsFields';
import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import { MusicSearch } from '../components/MusicSearch';
import { PanelLegend } from '../components/ui/PanelLegend';
import { Bay } from '../components/ui/Bay';
import { SafeImage } from '../components/ui/SafeImage';
import { Segmented } from '../components/ui/Segmented';
import { TactileButton } from '../components/ui/TactileButton';
import { useActiveCandidates, useStudioStore } from '../state/useStudioStore';
import { coverSrc } from '../utils/time';
import { getDirectVideoUrl } from '../utils/songSearch';

const MV_QUALITY_STORAGE_KEY = 'mrv_mv_quality';
const MV_QUALITY_OPTIONS = [
  { value: '2160', label: '4K' },
  { value: '1440', label: '2K' },
  { value: '1080', label: '1080P' },
  { value: '720', label: '720P' },
  { value: '480', label: '480P' },
  { value: 'best', label: '最高' },
] as const;

function readStoredMvQuality() {
  try {
    const raw = localStorage.getItem(MV_QUALITY_STORAGE_KEY) || '1080';
    return MV_QUALITY_OPTIONS.some(option => option.value === raw) ? raw : '1080';
  } catch {
    return '1080';
  }
}

export function SourceMatrixView() {
  const {
    playlist,
    activeIdx,
    activeSong,
    activeMediaUrl,
    activeSourceMode,
    setCustomQuery,
    showCandidateGallery,
    setSourceGalleryOpen,
    openCandidateGallery,
    setPlatform,
    searchCandidates,
    scoutCandidates,
    openAgentModal,
    aiPrepareSingle,
    sourceCanPlayVideo,
    setSourceMode,
    adoptCandidate,
    uploadingLocal,
    uploadLocalFile,
    downloadSingle,
    renderCoverVideo,
    refetchLyrics,
    loadingLyrics,
    isSaving,
    notify,
    notifyError,
  } = useStudioStore();
  const { activePlatform, activeCandidates, customQuery, loadingCandidates, lockedCandidate } = useActiveCandidates();

  const [localDragActive, setLocalDragActive] = useState(false);
  const [stagePlaying, setStagePlaying] = useState(false);
  const [submittingDirectUrl, setSubmittingDirectUrl] = useState(false);
  const [rebindScope, setRebindScope] = useState<string>();
  const [submittingCandidate, setSubmittingCandidate] = useState(false);
  const [candidatePick, setCandidatePick] = useState<{ scope: string; url: string }>();
  const [mvQuality, setMvQuality] = useState(readStoredMvQuality);
  const stageVideoRef = useRef<HTMLVideoElement | null>(null);
  const localUploadRef = useRef<HTMLInputElement | null>(null);

  const selectMvQuality = (next: string) => {
    setMvQuality(next);
    try {
      localStorage.setItem(MV_QUALITY_STORAGE_KEY, next);
    } catch {
      return;
    }
  };

  useEffect(() => {
    setStagePlaying(false);
  }, [activeIdx, activeMediaUrl, activeSourceMode]);

  useEffect(() => {
    if (!showCandidateGallery) setCandidatePick(undefined);
  }, [showCandidateGallery]);

  if (!activeSong) return null;

  const trackScope = JSON.stringify([playlist.project_id, activeIdx]);
  const musicBound = Boolean(activeSong.netease_id || activeSong.qq_music_id);
  const rebinding = musicBound && rebindScope === trackScope;
  const prepareLocalAudio = () => renderCoverVideo(activeIdx, 'audio');

  const videoUrl = getDirectVideoUrl(customQuery);
  const originalVideoUrl = getDirectVideoUrl(activeSong.youtube_url);
  const candidateScope = JSON.stringify([trackScope, activePlatform]);
  const pickedUrl = candidatePick?.scope === candidateScope ? candidatePick.url : activeSong.youtube_url;
  const selectedCandidate = activeCandidates.find(candidate => candidate.url === pickedUrl) ?? activeCandidates[0];
  const urlToSave = videoUrl || (showCandidateGallery && !loadingCandidates ? selectedCandidate?.url : undefined);
  const candidateActionDisabled = videoUrl
    ? submittingDirectUrl || submittingCandidate
    : loadingCandidates || !customQuery.trim();

  const submitCandidateInput = async () => {
    if (candidateActionDisabled) return;
    if (!videoUrl) {
      await searchCandidates();
      return;
    }
    setSubmittingDirectUrl(true);
    try {
      await adoptCandidate({ url: videoUrl }, true, mvQuality);
    } finally {
      setSubmittingDirectUrl(false);
    }
  };

  const queueCandidate = async (url: string) => {
    if (submittingCandidate) return;
    setSubmittingCandidate(true);
    try {
      const queued = await downloadSingle(activeIdx, url, mvQuality);
      if (queued && activeSong.youtube_url) setSourceGalleryOpen(false);
    } finally {
      setSubmittingCandidate(false);
    }
  };

  const saveCandidateLink = async (url: string) => {
    if (submittingCandidate || submittingDirectUrl) return;
    setSubmittingCandidate(true);
    try {
      await adoptCandidate({ url });
    } finally {
      setSubmittingCandidate(false);
    }
  };

  const copyOriginalVideoLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      notify('已复制原视频链接', 'success');
    } catch {
      notifyError('无法复制原视频链接');
    }
  };

  const coverAsset = activeSong.media_by_source?.netease_cover;
  const coverVideoReady = Boolean(coverAsset?.file_path || coverAsset?.normalized_path);

  const toggleStagePlay = () => {
    const v = stageVideoRef.current;
    if (!v) return;
    if (v.paused) {
      v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  const handleFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await uploadLocalFile(file);
    }
    e.target.value = '';
  };

  const handleDrop = async (e: DragEvent<HTMLElement>) => {
    e.preventDefault();
    setLocalDragActive(false);
    if (uploadingLocal) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      await uploadLocalFile(file);
    }
  };

  return (
    <div className="deck-body fill-mode source-panels panel-stack">
      <Bay
        title={<PanelLegend label="曲目资料" legend="Track Details" />}
        className={musicBound ? 'netease-search-bay source-track-bound' : 'netease-search-bay'}
        testId="source-track-panel"
        right={
          <>
            {musicBound && (
              <>
                <IconKey
                  icon="download"
                  label="校验本地音轨并同步歌词 · 右键直接拉取歌词"
                  title="校验本地音轨并同步歌词 · 右键直接拉取歌词"
                  size="xs"
                  data-testid="track-download-music"
                  disabled={isSaving}
                  onClick={prepareLocalAudio}
                  onContextMenu={event => {
                    event.preventDefault();
                    if (!loadingLyrics) void refetchLyrics();
                  }}
                  onKeyDown={event => {
                    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
                    event.preventDefault();
                    if (!loadingLyrics) void refetchLyrics();
                  }}
                />
                <IconKey
                  icon={rebinding ? 'close' : 'search'}
                  label={rebinding ? '取消重新搜歌' : '重新搜歌绑定'}
                  size="xs"
                  aria-expanded={rebinding}
                  data-testid="track-rebind-music"
                  onClick={() => setRebindScope(rebinding ? undefined : trackScope)}
                />
              </>
            )}
            <IconKey
              icon="sparkles"
              label="单曲 AI 一键备料（寻片+下载+歌词对齐+切高潮）· 右键配置模型"
              size="xs"
              data-testid="track-ai-prepare"
              disabled={isSaving}
              onClick={() => void aiPrepareSingle(activeIdx, mvQuality)}
              onContextMenu={event => {
                event.preventDefault();
                void openAgentModal();
              }}
            />
            <TrackDeleteKey />
          </>
        }
      >
        <div className="panel-stack">
          {(!musicBound || rebinding) && (
            <MusicSearch
              key={trackScope}
              song={activeSong}
              autoFocus={rebinding}
              onBound={() => setRebindScope(scope => scope === trackScope ? undefined : scope)}
            />
          )}
          <TrackMetaFields testId="source-track-details" />
        </div>
      </Bay>
      <Bay
        title={<PanelLegend label="输入来源" legend="Input Source" />}
        right={
          activeSourceMode === 'video_url' ? (
            <span className="mono source-status-badge">
              {showCandidateGallery
                ? `${activeCandidates.length} RESULTS`
                : activeSong.youtube_url
                  ? sourceCanPlayVideo ? '已绑定' : '已绑定 · 待下载'
                  : sourceCanPlayVideo
                    ? 'CACHED'
                    : 'STANDBY'}
            </span>
          ) : activeSourceMode === 'local' ? (
            <span className="mono telemetry-path panel-head-path">
              {activeSong.file_path || 'UNBOUND'}
            </span>
          ) : (
            <span className="mono source-status-badge">
              {coverVideoReady ? 'READY' : '待合成'}
            </span>
          )
        }
        className="source-routing"
        testId="source-routing"
        flush
      >
        <div className="source-routing-bar">
          <Segmented
            className="source-mode-seg"
            value={activeSourceMode}
            onChange={(m) => setSourceMode(m)}
            options={[
              {
                value: 'video_url',
                label: 'Video URL',
                icon: 'main-video',
                tooltip: '在线视频链接 (MV)',
                testId: 'source-mode-video_url',
              },
              {
                value: 'netease_cover',
                label: 'Cover Video',
                icon: 'image',
                tooltip: '1080P 封面舞台视频',
                testId: 'source-mode-netease_cover',
              },
              {
                value: 'local',
                label: 'Local File',
                icon: 'upload',
                tooltip: '本地视频文件',
                testId: 'source-mode-local',
              },
            ]}
          />
          {activeSourceMode === 'video_url' && (
            <Segmented
              className="source-platform-seg"
              value={activePlatform}
              onChange={setPlatform}
              options={[
                { value: 'all', label: 'ALL', icon: 'globe', tooltip: '全站搜索（B站 + YouTube）' },
                { value: 'bilibili', label: 'BILI', tooltip: '仅搜索 Bilibili' },
                { value: 'youtube', label: 'YT', tooltip: '仅搜索 YouTube' },
              ]}
            />
          )}
        </div>
        {activeSourceMode !== 'netease_cover' ? (
          <div className="cand-bay source-mode-body" data-testid="cand-bay">
            {activeSourceMode === 'video_url' ? (
              <>
                <div className="cand-toolbar">
                  <div className="cand-search-row">
                    <input
                      type="text"
                      className="te-input"
                      data-testid="cand-search-input"
                      value={customQuery}
                      onChange={(e) => setCustomQuery(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void submitCandidateInput();
                        }
                      }}
                      aria-label="视频检索关键词或链接"
                      placeholder="输入关键词或粘贴 B 站 / YouTube 链接"
                    />
                    <select
                      className="te-select mv-quality-select"
                      data-testid="mv-quality-select"
                      aria-label="下载分辨率"
                      title="选择 MV 下载分辨率"
                      value={mvQuality}
                      onChange={(e) => selectMvQuality(e.target.value)}
                    >
                      {MV_QUALITY_OPTIONS.map(option => (
                        <option key={option.value} value={option.value}>{option.label}</option>
                      ))}
                    </select>
                  </div>
                  <div className="cand-actions" data-testid="candidate-toolbar-actions">
                    <IconKey
                      size="xs"
                      icon={videoUrl ? 'download' : 'search'}
                      label={videoUrl ? '下载链接视频' : '检索'}
                      disabled={candidateActionDisabled}
                      data-testid="cand-search-btn"
                      onClick={() => void submitCandidateInput()}
                    />
                    <IconKey
                      size="xs"
                      icon="sparkles"
                      label="AI 智能寻片与三帧快照排雷 · 右键配置模型"
                      disabled={loadingCandidates || submittingDirectUrl || submittingCandidate}
                      data-testid="cand-scout-btn"
                      onClick={() => void scoutCandidates(activeIdx)}
                      onContextMenu={event => {
                        event.preventDefault();
                        void openAgentModal();
                      }}
                    />
                    <IconKey
                      size="xs"
                      icon="save"
                      label={videoUrl ? '仅保存链接' : '保存链接'}
                      data-testid="cand-save-btn"
                      disabled={!urlToSave || urlToSave === originalVideoUrl || submittingCandidate || submittingDirectUrl}
                      onClick={() => { if (urlToSave) void saveCandidateLink(urlToSave); }}
                    />
                    <IconKey
                      size="xs"
                      icon={showCandidateGallery ? 'main-video' : 'video-candidates'}
                      label={showCandidateGallery ? '返回主视频' : '更换候选'}
                      data-testid="cand-switch-btn"
                      onClick={() => {
                        if (showCandidateGallery) {
                          setSourceGalleryOpen(false);
                        } else {
                          openCandidateGallery();
                        }
                      }}
                    />
                    {!showCandidateGallery && (
                      <>
                        {sourceCanPlayVideo ? (
                          <IconKey
                            icon={stagePlaying ? 'pause' : 'play'}
                            label={stagePlaying ? '暂停预览' : '播放预览'}
                            size="xs"
                            className="cand-action-group-end"
                            onClick={toggleStagePlay}
                          />
                        ) : null}
                        {originalVideoUrl ? (
                          <IconKey
                            icon="download"
                            label={sourceCanPlayVideo ? '重新下载视频' : '下载视频'}
                            size="xs"
                            className={!sourceCanPlayVideo ? 'cand-action-group-end' : undefined}
                            data-testid="cand-redownload-btn"
                            onClick={() => void downloadSingle(activeIdx, undefined, mvQuality)}
                          />
                        ) : null}
                        {originalVideoUrl ? (
                          <a
                            href={originalVideoUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="te-btn te-btn-xs icon-key candidate-link"
                            aria-label="打开原视频"
                            data-control-tooltip="打开原视频 · 右键复制链接"
                            onContextMenu={event => {
                              event.preventDefault();
                              void copyOriginalVideoLink(originalVideoUrl);
                            }}
                          >
                            <Icon name="external" />
                          </a>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>

                {showCandidateGallery ? (
                  <div className="cand-scroll">
                    {loadingCandidates ? (
                      <div className="cand-empty">
                        <span>SEARCHING CANDIDATES...</span>
                      </div>
                    ) : activeCandidates.length === 0 ? (
                      <div className="cand-empty">
                        <span>{customQuery.trim() ? 'NO CANDIDATES FOUND · TRY CUSTOM QUERY' : '输入关键词检索视频'}</span>
                      </div>
                    ) : (
                      <CandidatePicker
                        key={candidateScope}
                        items={activeCandidates}
                        label="视频搜索结果"
                        kind="video"
                        selection={{
                          id: selectedCandidate?.url,
                          onChange: url => setCandidatePick({ scope: candidateScope, url }),
                        }}
                        rowTestId={index => `cand-card-${index}`}
                        summarize={candidate => {
                          const platform = candidate.platform === 'bilibili' ? 'BILI' : 'YT';
                          const hasScout = typeof candidate.scout_score === 'number';
                          const badge = hasScout
                            ? `${candidate.recommended ? '★ ' : ''}${platform} ${candidate.scout_score}`
                            : platform;
                          const status = [
                            hasScout ? candidate.scout_tag : platform,
                            candidate.duration_str,
                            candidate.url === activeSong.youtube_url ? '已选用' : '',
                          ];
                          const detailParts = hasScout
                            ? [candidate.scout_reason, candidate.uploader]
                            : [...status, candidate.uploader];
                          return {
                            id: candidate.url,
                            title: candidate.title,
                            image: candidate.thumbnail,
                            badge,
                            caption: status.filter(Boolean).join(' · '),
                            detail: detailParts.filter(Boolean).join(' · '),
                          };
                        }}
                        actions={candidate => (
                          <>
                            <a
                              className="te-btn candidate-link"
                              href={getDirectVideoUrl(candidate.url) || undefined}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label="原站查看"
                              data-control-tooltip="原站查看"
                            >
                              <Icon name="external" />
                            </a>
                            <IconKey
                              icon={submittingCandidate ? 'clock' : 'download'}
                              size="xs"
                              label={submittingCandidate ? '正在加入队列' : '下载并替换'}
                              disabled={submittingCandidate || submittingDirectUrl}
                              onClick={() => void queueCandidate(candidate.url)}
                            />
                          </>
                        )}
                      />
                    )}
                  </div>
                ) : (
                  <div className="stage-focus" data-testid="locked-source-stage">
                    <div className="stage-screen">
                      <div className="screen-bezel stage-screen-bezel">
                        <div className="screen-frame">
                          <div className="screen-bar">
                            <span>VIDEO LINK</span>
                            <span>
                              {sourceCanPlayVideo
                                ? stagePlaying
                                  ? 'PLAYING'
                                  : 'READY'
                                : 'STANDBY'}
                            </span>
                          </div>
                          <div className="stage-video-wrap">
                            {sourceCanPlayVideo ? (
                              <video
                                key={activeMediaUrl}
                                ref={stageVideoRef}
                                src={activeMediaUrl}
                                playsInline
                                preload="metadata"
                                onPlay={() => setStagePlaying(true)}
                                onPause={() => setStagePlaying(false)}
                                onEnded={() => setStagePlaying(false)}
                              />
                            ) : (
                              <>
                                <SafeImage
                                  src={lockedCandidate?.thumbnail || coverSrc(activeSong)}
                                  alt={activeSong.title}
                                  className="stage-poster"
                                  fallback={null}
                                />
                                <div className="stage-overlay source-preview-overlay">
                                  <div className="mono">
                                    {lockedCandidate?.title || activeSong.title}
                                  </div>
                                  <span className="source-preview-note">Preview after download</span>
                                </div>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="stage-focus">
                  <input
                    ref={localUploadRef}
                    type="file"
                    accept="video/*,.mkv"
                    hidden
                    data-testid="local-upload-input"
                    onChange={handleFileChange}
                  />
                  {activeMediaUrl ? (
                    <>
                      <div className="stage-screen">
                        <div className="screen-bezel stage-screen-bezel">
                          <div className="screen-frame">
                            <div className="screen-bar">
                              <span>SYS.02 · LOCAL_STAGE</span>
                              <span>{stagePlaying ? 'PLAYING' : 'READY'}</span>
                            </div>
                            <div className="stage-video-wrap">
                              <video
                                key={activeMediaUrl}
                                ref={stageVideoRef}
                                src={activeMediaUrl}
                                playsInline
                                preload="metadata"
                                onPlay={() => setStagePlaying(true)}
                                onPause={() => setStagePlaying(false)}
                                onEnded={() => setStagePlaying(false)}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="stage-focus-foot">
                        <TactileButton
                          variant="dark"
                          size="sm"
                          title={stagePlaying ? '暂停视频试看' : '预览本地视频'}
                          onClick={() => toggleStagePlay()}
                        >
                          <Icon name={stagePlaying ? 'pause' : 'play'} size={16} />
                          {stagePlaying ? 'PAUSE' : 'PREVIEW'}
                        </TactileButton>
                        <TactileButton
                          size="sm"
                          disabled={uploadingLocal}
                          title={uploadingLocal ? '正在上传视频…' : '选择本地视频替换当前素材'}
                          onClick={() => localUploadRef.current?.click()}
                        >
                          <Icon name="upload" size={16} />
                          {uploadingLocal ? 'UPLOADING…' : 'REPLACE'}
                        </TactileButton>
                      </div>
                    </>
                  ) : (
                    <TactileButton customLayout
                      className={
                        localDragActive ? 'stage-drop-hero drag-active' : 'stage-drop-hero'
                      }
                      onClick={() => localUploadRef.current?.click()}
                      disabled={uploadingLocal}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setLocalDragActive(true);
                      }}
                      onDragLeave={() => setLocalDragActive(false)}
                      onDrop={handleDrop}
                    >
                      <Icon name="upload" size={24} />
                      <span className="mono">{uploadingLocal ? 'Uploading…' : 'Drop or choose video'}</span>
                    </TactileButton>
                  )}
                </div>
            )}
          </div>
        ) : !coverVideoReady ? (
          <div className="source-mode-body source-cover-action">
            <TactileButton
              variant="accent"
              title="使用本地音频与封面合成 1080P 封面舞台视频"
              onClick={() => renderCoverVideo(activeIdx, 'video')}
            >
              <Icon name="image" size={15} />
              1080P COVER
            </TactileButton>
          </div>
        ) : null}
      </Bay>
      <div className="source-bay panel-stack" data-testid="source-bay">
        <Bay title={<PanelLegend label="素材状态" legend="Media Status" />} testId="source-media-status">
            <div className="telemetry-list">
              <div className="telemetry-row">
                <span className={activeSong.has_audio ? 'te-led green' : 'te-led off'} />
                <span>AUDIO</span>
                <span className="telemetry-path">
                  {activeSong.has_audio ? `READY (${activeSong.audio_size_mb || 0}MB)` : 'NOT DOWNLOADED'}
                </span>
              </div>
              <div className="telemetry-row">
                <span className={activeSong.has_lyrics ? 'te-led green' : 'te-led off'} />
                <span>LYRICS</span>
                <span className="telemetry-path">{activeSong.has_lyrics ? 'READY' : 'NOT DOWNLOADED'}</span>
              </div>
              <div className="telemetry-row">
                <span className={activeSong.has_cover ? 'te-led green' : 'te-led off'} />
                <span>1:1 COVER</span>
                <span className="telemetry-path">{activeSong.cover_path || 'MISSING'}</span>
              </div>
              <div className="telemetry-row">
                <span className={activeSong.has_file ? 'te-led green' : 'te-led off'} />
                <span>RAW MV</span>
                <span className="telemetry-path">{activeSong.file_path || 'EMPTY'}</span>
              </div>
              <div className="telemetry-row">
                <span className={activeSong.has_normalized ? 'te-led green' : 'te-led off'} />
                <span>NORM</span>
                <span className="telemetry-path">{activeSong.normalized_path || 'EMPTY'}</span>
              </div>
            </div>
            {!musicBound && (!activeSong.has_audio || !activeSong.has_lyrics) && (
              <div className="empty-card-actions">
                <TactileButton
                  size="sm"
                  title="校验当前曲目的本地音频并尝试拉取歌词"
                  onClick={prepareLocalAudio}
                >
                  <Icon name="download" size={16} />
                  AUDIO + LRC
                </TactileButton>
              </div>
          )}
        </Bay>
      </div>
    </div>
  );
}
