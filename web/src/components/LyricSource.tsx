import { useRef, type ChangeEvent } from 'react';
import { isPublicDemo } from '../api/publicDemo';
import { useStudioStore } from '../state/useStudioStore';
import { Bay } from './ui/Bay';
import { IconKey } from './ui/IconKey';
import { PanelLegend } from './ui/PanelLegend';

export function useLyricSource() {
  const inputRef = useRef<HTMLInputElement>(null);
  const { loadingLyrics, lyricsLines, importLocalLyrics, refetchLyrics } = useStudioStore();

  const triggerImport = () => {
    inputRef.current?.click();
  };

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) void importLocalLyrics(file);
  };

  const fetchLyrics = () => {
    void refetchLyrics();
  };

  return {
    inputRef,
    loadingLyrics,
    lyricsLines,
    canImport: !isPublicDemo,
    triggerImport,
    handleFileChange,
    fetchLyrics,
  };
}

export function LyricSourceActions() {
  const {
    inputRef,
    loadingLyrics,
    canImport,
    triggerImport,
    handleFileChange,
    fetchLyrics,
  } = useLyricSource();

  return (
    <>
      {canImport && (
        <>
          <input
            ref={inputRef}
            type="file"
            accept=".lrc"
            data-testid="lyrics-import-input"
            hidden
            onChange={handleFileChange}
          />
          <IconKey
            icon="upload"
            label="导入本地 LRC 歌词"
            data-testid="lyrics-import-btn"
            size="xs"
            disabled={loadingLyrics}
            onClick={triggerImport}
          />
        </>
      )}
      <IconKey
        icon="reload"
        label="从网易云抓取歌词"
        data-testid="lyrics-fetch-btn"
        size="xs"
        disabled={loadingLyrics}
        onClick={fetchLyrics}
      />
    </>
  );
}

export function LyricSource() {
  const { loadingLyrics, lyricsLines } = useLyricSource();
  return (
    <Bay
      title={<PanelLegend label="歌词" legend="Lyrics" />}
      testId="source-lyrics"
      right={<LyricSourceActions />}
    >
      <div className="lyric-source-status" role="status">
        {loadingLyrics ? 'Loading lyrics…' : lyricsLines.length ? `${lyricsLines.length} lines loaded` : 'No lyrics loaded'}
      </div>
    </Bay>
  );
}
