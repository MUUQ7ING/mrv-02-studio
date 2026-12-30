import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Command,
  Download,
  FileText,
  Film,
  FolderOpen,
  Keyboard,
  Layers,
  Magnet,
  Moon,
  Music,
  Play,
  Plus,
  Redo2,
  Save,
  Search,
  Sparkles,
  Sun,
  Terminal,
  Undo2,
  Wand2,
} from 'lucide-react';
import { isPublicDemo } from '../api/publicDemo';
import { useEditorSave } from '../state/editorSave';
import { shortcutLabel, useShortcuts } from '../state/shortcuts';
import { useStudioStore } from '../state/useStudioStore';
import { formatTrackIndex, resolveDisplayIndex } from '../../../remotion/src/utils/indexOrder';
import './command-palette.css';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  hudOpen: boolean;
  fxOpen: boolean;
  onToggleHud: () => void;
  onToggleFx: () => void;
  onOpenDirector?: () => void;
}

interface PaletteItem {
  id: string;
  section: 'recommended' | 'actions' | 'tracks';
  label: string;
  hint?: string;
  shortcut?: string;
  keywords: string;
  icon: React.ReactNode;
  run: () => void;
}

const SECTION_TITLES: Record<PaletteItem['section'], string> = {
  recommended: '当前建议',
  actions: '工作台指令',
  tracks: '跳转曲目',
};

export function CommandPalette({
  open,
  onClose,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  hudOpen,
  fxOpen,
  onToggleHud,
  onToggleFx,
  onOpenDirector,
}: CommandPaletteProps) {
  const {
    playlist,
    activeIdx,
    activeView,
    activeSong,
    activeBeatMap,
    fullEdit,
    setFullEdit,
    setActiveTab,
    selectSong,
    selectIntro,
    addEmptySong,
    refetchLyrics,
    reanalyzeBeats,
    alignAllJunctions,
    setShowNeteaseModal,
    setShowLogs,
    showLogs,
    openRemotionStudio,
    renderRemotionVideo,
    theme,
    toggleTheme,
    saveState,
  } = useStudioStore();
  const { save: saveEditor, hasDrafts: editorDirty } = useEditorSave();
  const { binding, setOpen: setShortcutsOpen } = useShortcuts();

  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setSelectedIdx(0);
    // Focus immediately on open (zero delay for keyboard-first workflow)
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [open]);

  const allItems = useMemo<PaletteItem[]>(() => {
    if (!open) return [];
    const items: PaletteItem[] = [];
    const songs = playlist.songs || [];
    const song = activeView === 'song' ? activeSong : null;

    // 1. Context-aware & intent-driven recommendations
    if (saveState === 'dirty' || editorDirty) {
      items.push({
        id: 'rec-save',
        section: 'recommended',
        label: '保存当前全部修改',
        hint: '存在未保存变更',
        shortcut: shortcutLabel(binding('save')),
        keywords: 'save 保存 dirty 修改',
        icon: <Save size={14} />,
        run: () => { void saveEditor(); },
      });
    }

    if (song) {
      if (!song.has_file) {
        items.push({
          id: 'rec-source',
          section: 'recommended',
          label: `为「${song.title || '当前曲目'}」检索或绑定视频素材`,
          hint: '当前曲目缺少视频信号',
          shortcut: shortcutLabel(binding('sourceTab')),
          keywords: 'source video mv 素材 检索 绑定 封面',
          icon: <FolderOpen size={14} />,
          run: () => {
            setFullEdit(false);
            setActiveTab('source');
          },
        });
      }
      if (!song.has_lyrics && !isPublicDemo) {
        items.push({
          id: 'rec-lyrics',
          section: 'recommended',
          label: `拉取「${song.title || '当前曲目'}」双语歌词`,
          hint: '尚未加载歌词文件',
          keywords: 'lyrics fetch 拉取 歌词',
          icon: <FileText size={14} />,
          run: () => {
            setFullEdit(false);
            setActiveTab('trim');
            void refetchLyrics();
          },
        });
      }
      if (song.has_file && !activeBeatMap && !song.has_beat && !isPublicDemo) {
        items.push({
          id: 'rec-beats',
          section: 'recommended',
          label: `分析「${song.title || '当前曲目'}」BPM 与节拍网格`,
          hint: '分析后支持一键齐拍与自动音频衔接',
          keywords: 'bpm beat grid 节拍 分析 齐拍',
          icon: <Magnet size={14} />,
          run: () => {
            setFullEdit(false);
            setActiveTab('cue');
            void reanalyzeBeats();
          },
        });
      }
    }

    if (songs.length >= 2) {
      if (!isPublicDemo) {
        items.push({
          id: 'rec-align-all',
          section: 'recommended',
          label: '批量齐拍全部衔接点',
          hint: `${songs.length - 1} 处切歌衔接`,
          keywords: 'align sync all junction 齐拍 衔接',
          icon: <Magnet size={14} />,
          run: () => { void alignAllJunctions(); },
        });
      }
      items.push({
        id: 'rec-sequence',
        section: 'recommended',
        label: fullEdit ? '切回 Track 单曲精修模式' : '进入 Sequence 全片联播模式',
        hint: fullEdit ? '逐首精修素材、歌词与画面' : '预览整片串烧与转场衔接',
        shortcut: shortcutLabel(binding('mode')),
        keywords: 'mode track sequence 联播 单曲 模式',
        icon: <Film size={14} />,
        run: () => setFullEdit(!fullEdit),
      });
    }

    // 2. Core workstation actions
    items.push(
      {
        id: 'act-tab-source',
        section: 'actions',
        label: '切换到素材面板 (Source)',
        shortcut: shortcutLabel(binding('sourceTab')),
        keywords: 'source tab 素材 检索 绑定 上传',
        icon: <FolderOpen size={14} />,
        run: () => { setFullEdit(false); setActiveTab('source'); },
      },
      {
        id: 'act-tab-trim',
        section: 'actions',
        label: '切换到歌词与文案面板 (Lyrics)',
        shortcut: shortcutLabel(binding('lyricsTab')),
        keywords: 'lyrics trim tab 歌词 文案 打点',
        icon: <FileText size={14} />,
        run: () => { setFullEdit(false); setActiveTab('trim'); },
      },
      {
        id: 'act-tab-stage',
        section: 'actions',
        label: '切换到画面与特效面板 (Look)',
        shortcut: shortcutLabel(binding('fxTab')),
        keywords: 'stage look fx tab 画面 特效',
        icon: <Sparkles size={14} />,
        run: () => { setFullEdit(false); setActiveTab('stage'); },
      },
      {
        id: 'act-tab-cue',
        section: 'actions',
        label: '切换到衔接与节奏面板 (Cue)',
        shortcut: shortcutLabel(binding('cueTab')),
        keywords: 'cue transition audio mix tab 衔接 转场 音频',
        icon: <Magnet size={14} />,
        run: () => { setFullEdit(false); setActiveTab('cue'); },
      },
      {
        id: 'act-tab-overlays',
        section: 'actions',
        label: '切换到叠加层面板 (Overlays)',
        shortcut: shortcutLabel(binding('overlaysTab')),
        keywords: 'overlays tab 叠加 贴纸 文字',
        icon: <Layers size={14} />,
        run: () => { setFullEdit(false); setActiveTab('overlays'); },
      },
      ...(onOpenDirector
        ? [
            {
              id: 'act-ai-director',
              section: 'actions' as const,
              label: isPublicDemo ? '打开 AI Director 轨迹回放 (Replay)' : '打开 AI Director 歌单智能编导与 HITL 审批',
              hint: isPublicDemo ? '查看谐波排序与 Diff 补丁' : 'MIR 排序 + 受限 DSL + QA 自修复',
              keywords: 'ai director agent plan diff hitl trace 智能 编导 排序 审批',
              icon: <Sparkles size={14} />,
              run: onOpenDirector,
            },
          ]
        : []),
      {
        id: 'act-add-track',
        section: 'actions',
        label: '新增空白曲目',
        keywords: 'add new track song 新增 曲目',
        icon: <Plus size={14} />,
        run: () => addEmptySong(),
      },
      ...(!isPublicDemo
        ? [
            {
              id: 'act-netease-import',
              section: 'actions' as const,
              label: '导入网易云歌单',
              keywords: 'import netease playlist 导入 网易云 歌单',
              icon: <Music size={14} />,
              run: () => setShowNeteaseModal(true),
            },
            {
              id: 'act-studio',
              section: 'actions' as const,
              label: '打开 Remotion Studio 预览',
              keywords: 'remotion studio preview 预览',
              icon: <Play size={14} />,
              run: () => { void openRemotionStudio(); },
            },
            {
              id: 'act-export',
              section: 'actions' as const,
              label: '渲染导出 60fps MP4 视频',
              keywords: 'render export mp4 渲染 导出 成片',
              icon: <Download size={14} />,
              run: () => { void renderRemotionVideo(); },
            },
          ]
        : []),
      {
        id: 'act-toggle-fx',
        section: 'actions',
        label: fxOpen ? '关闭 FX 特效副机' : '打开 FX 特效副机',
        keywords: 'fx companion panel 特效 副机',
        icon: <Wand2 size={14} />,
        run: onToggleFx,
      },
      {
        id: 'act-toggle-hud',
        section: 'actions',
        label: hudOpen ? '关闭 HUD 样式副机' : '打开 HUD 样式副机',
        keywords: 'hud companion panel 样式 副机',
        icon: <Layers size={14} />,
        run: onToggleHud,
      },
      {
        id: 'act-toggle-logs',
        section: 'actions',
        label: showLogs ? '关闭任务日志抽屉 (Logs)' : '打开任务日志抽屉 (Logs)',
        keywords: 'logs console drawer 日志 任务',
        icon: <Terminal size={14} />,
        run: () => setShowLogs(!showLogs),
      },
      {
        id: 'act-toggle-theme',
        section: 'actions',
        label: theme === 'dark' ? '切换为浅色金属面板 (Light)' : '切换为暗色机身面板 (Dark)',
        keywords: 'theme light dark 主题 浅色 深色 暗色',
        icon: theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />,
        run: toggleTheme,
      },
      {
        id: 'act-shortcuts',
        section: 'actions',
        label: '查看与自定义快捷键',
        shortcut: shortcutLabel(binding('help')),
        keywords: 'shortcuts keyboard help 快捷键 帮助',
        icon: <Keyboard size={14} />,
        run: () => setShortcutsOpen(true),
      },
    );

    if (canUndo) {
      items.push({
        id: 'act-undo',
        section: 'actions',
        label: '撤销上一步操作',
        shortcut: shortcutLabel(binding('undo')),
        keywords: 'undo 撤销',
        icon: <Undo2 size={14} />,
        run: onUndo,
      });
    }
    if (canRedo) {
      items.push({
        id: 'act-redo',
        section: 'actions',
        label: '重做上一步操作',
        shortcut: shortcutLabel(binding('redo')),
        keywords: 'redo 重做',
        icon: <Redo2 size={14} />,
        run: onRedo,
      });
    }

    // 3. Direct track switcher
    items.push({
      id: 'track-intro',
      section: 'tracks',
      label: '00 INTRO · 开场与全局设定',
      hint: activeView === 'intro' ? '当前所在' : undefined,
      keywords: '00 intro global 开场 全局',
      icon: <Film size={14} />,
      run: () => selectIntro(),
    });
    songs.forEach((s, idx) => {
      const num = formatTrackIndex(resolveDisplayIndex(idx, songs.length, playlist.index_order, s.display_index));
      const title = s.title || `Track ${num}`;
      const artist = s.artist || '';
      items.push({
        id: `track-${idx}`,
        section: 'tracks',
        label: `${num} ${title}`,
        hint: [artist, activeView === 'song' && activeIdx === idx ? '当前所在' : ''].filter(Boolean).join(' · ') || undefined,
        keywords: `${num} ${title} ${artist} track song 曲目`,
        icon: <Music size={14} />,
        run: () => selectSong(idx),
      });
    });

    return items;
  }, [
    open,
    playlist.songs,
    playlist.index_order,
    activeIdx,
    activeView,
    activeSong,
    activeBeatMap,
    saveState,
    editorDirty,
    fullEdit,
    fxOpen,
    hudOpen,
    showLogs,
    theme,
    canUndo,
    canRedo,
    binding,
    saveEditor,
    setFullEdit,
    setActiveTab,
    refetchLyrics,
    reanalyzeBeats,
    alignAllJunctions,
    addEmptySong,
    setShowNeteaseModal,
    openRemotionStudio,
    renderRemotionVideo,
    onToggleFx,
    onToggleHud,
    onOpenDirector,
    setShowLogs,
    toggleTheme,
    setShortcutsOpen,
    onUndo,
    onRedo,
    selectIntro,
    selectSong,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems;
    const tokens = q.split(/\s+/).filter(Boolean);
    return allItems.filter((item) => {
      const hay = `${item.label} ${item.hint || ''} ${item.keywords}`.toLowerCase();
      return tokens.every((tok) => hay.includes(tok));
    });
  }, [allItems, query]);

  const clampedIdx = filtered.length ? Math.min(selectedIdx, filtered.length - 1) : 0;

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${clampedIdx}"]`);
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [clampedIdx, open]);

  if (!open) return null;

  const executeItem = (item: PaletteItem) => {
    onClose();
    item.run();
  };

  const handleKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIdx((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIdx((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
      return;
    }
    if (event.key === 'Enter') {
      const item = filtered[clampedIdx];
      if (!item) return;
      event.preventDefault();
      executeItem(item);
    }
  };

  const sections: PaletteItem['section'][] = ['recommended', 'actions', 'tracks'];
  let runningIdx = 0;

  return createPortal(
    <div
      className="command-palette-backdrop"
      data-testid="command-palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="指令面板"
        data-testid="command-palette"
        onKeyDown={handleKeyDown}
      >
        <div className="command-palette-header">
          <Search size={15} className="command-palette-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="command-palette-input"
            data-testid="command-palette-input"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            placeholder="输入指令、面板名或曲目名称…"
            aria-label="搜索指令或曲目"
          />
          {query.trim() && (
            <span className="command-palette-count mono" aria-hidden="true">
              {filtered.length}
            </span>
          )}
          <button
            type="button"
            className="command-palette-esc"
            aria-label="关闭指令面板"
            onClick={onClose}
          >
            ESC
          </button>
        </div>

        <div className="command-palette-list" ref={listRef} role="listbox" aria-label="可用指令">
          {filtered.length === 0 ? (
            <div className="command-palette-empty" role="status">
              <Command size={16} aria-hidden="true" />
              <span>没有匹配「{query}」的指令或曲目</span>
            </div>
          ) : (
            sections.map((section) => {
              const group = filtered.filter((item) => item.section === section);
              if (group.length === 0) return null;
              return (
                <div key={section} className="command-palette-section">
                  <div className="command-palette-section-title">{SECTION_TITLES[section]}</div>
                  {group.map((item) => {
                    const idx = runningIdx++;
                    const isSelected = idx === clampedIdx;
                    const keyTokens = item.shortcut
                      ? item.shortcut.split(/\s*\+\s*/).filter(Boolean)
                      : [];
                    return (
                      <button
                        key={item.id}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        data-palette-index={idx}
                        data-testid={`palette-item-${item.id}`}
                        className={`command-palette-item ${isSelected ? 'selected' : ''}`}
                        onMouseEnter={() => setSelectedIdx(idx)}
                        onClick={() => executeItem(item)}
                      >
                        <span className="command-palette-item-icon" aria-hidden="true">
                          {item.icon}
                        </span>
                        <span className="command-palette-item-main">
                          <span className="command-palette-item-label">{item.label}</span>
                          {item.hint && <span className="command-palette-item-hint">{item.hint}</span>}
                        </span>
                        {keyTokens.length > 0 && (
                          <span className="command-palette-kbd-group" aria-hidden="true">
                            {keyTokens.map((token, kIdx) => (
                              <kbd key={kIdx} className="command-palette-item-kbd">{token}</kbd>
                            ))}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="command-palette-footer">
          <span className="command-palette-foot-hint"><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
          <span className="command-palette-foot-hint"><kbd>↵</kbd> 执行</span>
          <span className="command-palette-foot-hint"><kbd>ESC</kbd> 关闭</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
