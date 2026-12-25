import { revealInScroller } from './workstation3d/coordinates';
import { useLayoutEffect, useRef, useState } from 'react';
import { isPublicDemo } from '../api/publicDemo';
import { useStudioStore } from '../state/useStudioStore';
import { coverSrc, formatSongDuration } from '../utils/time';
import { SafeImage } from './ui/SafeImage';
import { Segmented } from './ui/Segmented';
import { TactileButton } from './ui/TactileButton';
import { IconKey } from './ui/IconKey';

const rackExpandedKey = 'mrv_rack_expanded';

export function TrackRack({ followSelection = false }: { followSelection?: boolean }) {
  const {
    playlist,
    rackFilter,
    setRackFilter,
    filteredSongs,
    activeView,
    activeIdx,
    readyCount,
    missingCount,
    selectIntro,
    selectSong,
    addEmptySong,
    reorderSongs,
  } = useStudioStore();

  const [dragSrcIdx, setDragSrcIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);

  const rackRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previousSelection = useRef({ activeIdx, activeView, filteredSongs, followSelection });
  const scrollKey = `mrv_rack_scroll:${playlist.project_id ?? 'default'}:${rackFilter}`;
  const [compactRack, setCompactRack] = useState(false);
  const [rackOverride, setRackOverride] = useState<boolean | undefined>(() => {
    try {
      const saved = localStorage.getItem(rackExpandedKey);
      if (saved === 'true' || saved === 'false') return saved === 'true';
    } catch {
      // The rack can still be toggled when browser storage is unavailable.
    }
    return undefined;
  });
  const rackExpanded = rackOverride ?? !compactRack;

  useLayoutEffect(() => {
    const shell = rackRef.current?.closest<HTMLElement>('.shell');
    if (!shell) return;
    let compact: boolean | undefined;
    const update = () => {
      const next = shell.offsetWidth <= 1120;
      if (next === compact) return;
      compact = next;
      setCompactRack(next);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(shell);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    let offset = NaN;
    try {
      const stored = sessionStorage.getItem(scrollKey);
      if (stored !== null) offset = Number(stored);
    } catch {
    }
    if (Number.isFinite(offset) && offset >= 0) {
      list.scrollTop = offset;
    } else {
      list.scrollTop = 0;
      const selected = list.querySelector<HTMLElement>('.rack-item.active');
      if (selected) revealInScroller(list, selected, 'y');
    }

    const persist = () => {
      try {
        sessionStorage.setItem(scrollKey, String(list.scrollTop));
      } catch {
      }
    };
    list.addEventListener('scroll', persist);
    window.addEventListener('pagehide', persist);
    return () => {
      list.removeEventListener('scroll', persist);
      window.removeEventListener('pagehide', persist);
    };
  }, [scrollKey]);

  useLayoutEffect(() => {
    const previous = previousSelection.current;
    previousSelection.current = { activeIdx, activeView, filteredSongs, followSelection };
    if (!followSelection || (previous.activeIdx === activeIdx && previous.activeView === activeView
      && previous.filteredSongs === filteredSongs && previous.followSelection === followSelection)) return;
    const list = listRef.current;
    const selected = list?.querySelector<HTMLElement>('.rack-item.active');
    if (!list || !selected) return;
    revealInScroller(list, selected, 'y');
  }, [activeIdx, activeView, filteredSongs, followSelection]);

  useLayoutEffect(() => {
    const focused = document.activeElement;
    const rack = rackRef.current;
    if (!focused?.matches('.rack-item') || !rack?.contains(focused)) return;
    const selected = rack.querySelector<HTMLElement>('.rack-item.active');
    if (selected !== focused) selected?.focus();
  }, [activeIdx, activeView]);

  const totalCount = (playlist.songs || []).length;
  const introEnabled = Boolean(playlist.intro?.enabled);
  const introDur = Number(playlist.intro?.duration) || 8;

  return (
    <aside ref={rackRef} className="rack" data-testid="track-rack" data-expanded={rackExpanded}>
      <div className="rack-header">
        <span className="panel-legend print-legend">TRACK RACK</span>
        <TactileButton
          size="xs"
          className="rack-width-key"
          aria-label={rackExpanded ? '收起曲目列表' : '展开曲目列表'}
          aria-expanded={rackExpanded}
          title={rackExpanded ? '收起曲目列表' : '展开曲目列表'}
          onClick={() => {
            const expanded = !rackExpanded;
            setRackOverride(expanded);
            try {
              localStorage.setItem(rackExpandedKey, String(expanded));
            } catch {
              // Keep the current choice for this page.
            }
          }}
        >
          {rackExpanded ? '‹' : '›'}
        </TactileButton>
        <Segmented
          value={rackFilter}
          onChange={setRackFilter}
          options={[
            { value: 'all', label: 'ALL', tooltip: '显示全部曲目', testId: 'filter-all' },
            { value: 'missing', label: `MISS (${missingCount})`, tooltip: '仅显示缺少素材的曲目', testId: 'filter-miss' },
          ]}
        />
      </div>

      <div className="rack-list" ref={listRef}>
        <TactileButton customLayout
          active={activeView === 'intro'}
          aria-pressed={activeView === 'intro'}
          data-testid="rack-intro"
          title="开场白与全局转场设置"
          className={
            activeView === 'intro' ? 'rack-item intro-item active' : 'rack-item intro-item'
          }
          onClick={() => selectIntro()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              selectIntro();
            }
          }}
        >
          <span className="rack-num">00</span>
          <span className="rack-thumb">INTRO</span>
          <span className="rack-meta">
            <span className="rack-song">开场与全局</span>
            <span className="rack-artist">
              {playlist.transition?.video_style || 'cross_dissolve'}
            </span>
            <span className="rack-telemetry">
              <span className="rack-dur">{introEnabled ? `${introDur}s` : 'OFF'}</span>
              <span className={introEnabled ? 'te-led green' : 'te-led off'} />
            </span>
          </span>
        </TactileButton>

        {filteredSongs.map(({ song, idx }) => {
          const isActive = activeView === 'song' && activeIdx === idx;
          const isDragging = dragSrcIdx === idx;
          const isDragOver = dragOverIdx === idx && dragSrcIdx !== idx;
          const itemClasses = ['rack-item', 'rack-song-item'];
          if (isActive) itemClasses.push('active');
          if (isDragging) itemClasses.push('dragging');
          if (isDragOver) itemClasses.push('drag-over');

          const clipCount = Array.isArray(song.clips) ? song.clips.length : 0;
          const demoAudioStage = isPublicDemo && !song.has_file && Boolean(song.has_audio);

          return (
            <TactileButton customLayout
              key={song.song_id || `${idx}-${song.netease_id || song.title}`}
              active={isActive}
              aria-pressed={isActive}
              draggable
              aria-label={song.title || 'Untitled track'}
              title={song.artist ? `${song.title} · ${song.artist}` : song.title}
              data-testid={`rack-song-${idx}`}
              className={itemClasses.join(' ')}
              onClick={() => selectSong(idx)}
              onDragStart={() => setDragSrcIdx(idx)}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverIdx(idx);
              }}
              onDragEnd={() => {
                setDragSrcIdx(null);
                setDragOverIdx(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                const from = dragSrcIdx;
                setDragSrcIdx(null);
                setDragOverIdx(null);
                if (from !== null && from !== idx) {
                  reorderSongs(from, idx);
                }
              }}
            >
              <span className="drag-grip" aria-hidden="true">
                ⋮⋮
              </span>
              <span className="rack-num">{String(idx + 1).padStart(2, '0')}</span>
              <span className="rack-thumb">
                <SafeImage
                  src={coverSrc(song)}
                  alt={song.title}
                  fallback={<span>NO IMG</span>}
                />
              </span>
              <span className="rack-meta">
                <span className="rack-song">{song.title || '未命名曲目'}</span>
                <span className="rack-artist">{song.artist || '未知歌手'}</span>
                <span className="rack-telemetry">
                  <span className="rack-dur">
                    {formatSongDuration(song)}
                    {clipCount > 1 ? <span className="clip-tag">×{clipCount}</span> : null}
                  </span>
                  <span className="led-group">
                    <span className="led-cell" title={demoAudioStage ? 'CC0 音频舞台已就绪' : '视频素材'}>
                      <span className={song.has_file || demoAudioStage ? 'te-led green' : 'te-led off'} />
                      {demoAudioStage ? 'A' : 'V'}
                    </span>
                    <span className="led-cell" title="-14 LUFS 响度标准化">
                      <span className={song.has_normalized || demoAudioStage ? 'te-led green' : 'te-led off'} />N
                    </span>
                    <span className="led-cell" title="双语歌词">
                      <span className={song.has_lyrics ? 'te-led green' : 'te-led off'} />L
                    </span>
                    <span className="led-cell" title="节拍网格">
                      <span className={song.has_beat ? 'te-led green' : 'te-led off'} />B
                    </span>
                  </span>
                </span>
              </span>
            </TactileButton>
          );
        })}

        {rackFilter === 'missing' && filteredSongs.length === 0 ? (
          <div className="rack-empty-note" role="status">
            <span className="te-led green" aria-hidden="true" />
            <span>全部曲目素材已就绪</span>
          </div>
        ) : null}
      </div>

      <div className="rack-footer">
        <span>
          {readyCount}/{totalCount} READY
        </span>
        <IconKey
          icon="plus"
          data-testid="add-track-btn"
          label="新增空白曲目"
          title="新增空白曲目"
          onClick={() => addEmptySong()}
        />
      </div>
    </aside>
  );
}
