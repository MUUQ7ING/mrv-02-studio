import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

export const shortcutGroups = [
  { label: '工作台', commands: [
    ['palette', '打开指令面板', 'Mod+k'],
    ['save', '保存', 'Mod+s'],
    ['undo', '撤销', 'Mod+z'],
    ['redo', '重做', 'Mod+Shift+z'],
    ['help', '打开快捷键设置', '?'],
    ['mode', '切换 Track / Sequence', 'm'],
    ['trackBack', '上一首', 'ArrowUp'],
    ['trackNext', '下一首', 'ArrowDown'],
    ['sourceTab', '素材 Source / 序列片段', '1'],
    ['lyricsTab', '歌词与文案 Lyrics / 序列舞台', '2'],
    ['fxTab', '画面 Look / 序列衔接', '3'],
    ['cueTab', '衔接 Cue', '4'],
    ['overlaysTab', '叠加 Overlays', '5'],
  ] },
  { label: '播放与剪辑', commands: [
    ['play', '播放 / 暂停', 'Space'],
    ['playTrack', '播放 / 暂停 · Track（备用键）', 'Enter'],
    ['back', '后退 0.5 秒', 'ArrowLeft'],
    ['forward', '前进 0.5 秒', 'ArrowRight'],
    ['backFast', '后退 2 秒', 'Shift+ArrowLeft'],
    ['forwardFast', '前进 2 秒', 'Shift+ArrowRight'],
    ['frameBack', '后退一帧（Track 按项目帧率）', ','],
    ['frameNext', '前进一帧（Track 按项目帧率）', '.'],
    ['clipBack', '上一片段', '['],
    ['clipNext', '下一片段', ']'],
    ['markIn', '设置入点 · Track', 'i'],
    ['markOut', '设置出点 · Track', 'o'],
    ['jumpIn', '跳到入点', 'Shift+i'],
    ['jumpOut', '跳到出点', 'Shift+o'],
    ['loop', '切换循环', 'l'],
    ['fullscreen', '切换视频全屏', 'f'],
    ['zoom', 'Clip Zoom · Sequence', 'z'],
    ['preview', '切换原画面 / FX · Track', 'x'],
    ['addClip', '新增片段 · Track', 'a'],
  ] },
  { label: '歌词与文案', commands: [
    ['lyricEarlier', '歌词提前 0.2 秒', '-'],
    ['lyricLater', '歌词延后 0.2 秒', '='],
    ['lyricReset', '歌词偏移归零', '0'],
    ['lyricAlign', '当前歌词对齐播放头', 'y'],
    ['stamp', '为选中或当前文案段落打点', 't'],
    ['timingMode', '切换自动 / 手动文案定时', 'u'],
  ] },
] as const;

type Command = (typeof shortcutGroups)[number]['commands'][number];
type Action = Command[0];
type Bindings = Partial<Record<Action, string>>;
type Handlers = Partial<Record<Action, () => void>>;
const commands = shortcutGroups.flatMap(group => [...group.commands]);
const defaults = Object.fromEntries(commands.map(([id, , chord]) => [id, chord])) as Record<Action, string>;
const repeating = new Set<Action>(['trackBack', 'trackNext', 'back', 'forward', 'backFast', 'forwardFast', 'frameBack', 'frameNext', 'lyricEarlier', 'lyricLater']);
const fullscreenActions = new Set<Action>(['play', 'playTrack', 'fullscreen', 'back', 'forward', 'backFast', 'forwardFast', 'frameBack', 'frameNext']);
const storageKey = 'mrv_shortcut_bindings';

export function shortcutChord(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>) {
  if (['Escape', 'Tab', 'Dead', 'Unidentified', 'Process', 'Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'Backspace', 'Delete'].includes(event.key)) return '';
  const key = event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const shifted = event.shiftKey && (key.length > 1 || /^[a-z]$/.test(key));
  return [event.ctrlKey || event.metaKey ? 'Mod' : '', event.altKey ? 'Alt' : '', shifted ? 'Shift' : '', key].filter(Boolean).join('+');
}

export function shortcutLabel(chord: string) {
  if (!chord) return '未绑定';
  return chord.replace('Mod+', '⌘/Ctrl + ').replace('Shift+', 'Shift + ').replace('Alt+', 'Alt + ')
    .replace(/Arrow(Left|Right|Up|Down)/, (_, key: 'Left' | 'Right' | 'Up' | 'Down') => ({ Left: '←', Right: '→', Up: '↑', Down: '↓' })[key])
    .replace(/\b[a-z]$/, key => key.toUpperCase());
}

export function shortcutAria(chord: string) {
  if (!chord) return undefined;
  const combo = chord.replace(/\b[a-z]$/, key => key.toUpperCase());
  return combo.startsWith('Mod+') ? `${combo.replace('Mod+', 'Control+')} ${combo.replace('Mod+', 'Meta+')}` : combo;
}

function loadBindings(): Bindings {
  try {
    const saved = { ...(JSON.parse(localStorage.getItem(storageKey) || '{}') as Bindings) };
    // Migrate legacy factory defaults from before Source (#1) and Lyrics (#2) tabs were swapped.
    if (saved.sourceTab === '2' && saved.lyricsTab === '1') {
      delete saved.sourceTab;
      delete saved.lyricsTab;
    }
    const overrides: Bindings = {};
    const used = new Set<string>();
    for (const [id] of commands) {
      const chord = typeof saved[id] === 'string' ? saved[id]! : defaults[id];
      const resolved = used.has(chord) ? '' : chord;
      if (resolved) used.add(resolved);
      if (resolved !== defaults[id]) overrides[id] = resolved;
    }
    return overrides;
  } catch {
    return {};
  }
}

type ShortcutContextValue = {
  binding: (action: Action) => string;
  rebind: (action: Action, chord: string) => string | undefined;
  reset: () => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  register: (getHandlers: () => Handlers) => () => void;
};
const ShortcutContext = createContext<ShortcutContextValue | null>(null);

export function ShortcutProvider({ children }: { children: ReactNode }) {
  const [overrides, setOverrides] = useState(loadBindings);
  const [open, setOpen] = useState(false);
  const handlers = useRef(new Set<() => Handlers>());
  const binding = useCallback((action: Action) => overrides[action] ?? defaults[action], [overrides]);
  const register = useCallback((getHandlers: () => Handlers) => {
    handlers.current.add(getHandlers);
    return () => { handlers.current.delete(getHandlers); };
  }, []);

  const rebind = useCallback((action: Action, chord: string) => {
    const conflicting = chord && commands.find(([id]) => id !== action && binding(id) === chord);
    if (conflicting) return `该按键已用于「${conflicting[1]}」`;
    setOverrides(current => {
      const next = { ...current };
      if (chord === defaults[action]) delete next[action];
      else next[action] = chord;
      return next;
    });
  }, [binding]);

  const reset = useCallback(() => setOverrides({}), []);

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(overrides)); } catch {}
  }, [overrides]);

  useEffect(() => {
    let pointerControl: Element | null = null;
    const controlSelector = 'button, a[href], [role="button"], [role="switch"], [role="checkbox"], input[type="checkbox"], input[type="radio"]';
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      pointerControl = target?.closest(controlSelector) ?? null;
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (pointerControl && target !== pointerControl && !pointerControl.contains(target)) {
        pointerControl = null;
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') pointerControl = null;
      if (event.defaultPrevented || event.isComposing || !event.key || open) return;
      const chord = shortcutChord(event);
      if (!chord) return;
      const action = commands.find(([id]) => binding(id) === chord)?.[0];
      if (!action || document.querySelector('dialog[open], .modal-mask, [role="dialog"][aria-modal="true"]')) return;
      if (document.fullscreenElement && !fullscreenActions.has(action)) return;
      const target = event.target instanceof Element ? event.target : null;
      const isPlaySpace = (action === 'play' || action === 'playTrack') && event.key === ' ';
      const isModGlobal = (action === 'palette' || action === 'save' || action === 'undo' || action === 'redo') && (event.ctrlKey || event.metaKey);
      const textEditing = target?.closest('input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]):not([type="color"]), textarea, [contenteditable]:not([contenteditable="false"])');
      if (textEditing && !((action === 'save' || action === 'palette') && (event.ctrlKey || event.metaKey))) return;
      const selectControl = target?.closest('select');
      if (selectControl && !isModGlobal) return;
      const sliderOrSeparator = target?.closest('input[type="range"], [role="slider"], [role="separator"]');
      if (sliderOrSeparator && !isPlaySpace && !isModGlobal) return;
      const focusedButton = target?.closest(controlSelector);
      const activationKey = event.key === ' ' || event.key === 'Enter';
      const playFromSelection = (action === 'play' || action === 'playTrack') && activationKey &&
        focusedButton?.matches('.rack-song-item[aria-pressed="true"], [role="tab"][aria-selected="true"]');
      const playFromPointerButton = isPlaySpace && Boolean(focusedButton) &&
        (pointerControl === focusedButton || !focusedButton!.matches(':focus-visible')) &&
        !focusedButton!.closest('[role="menu"]');
      if (!playFromSelection && !playFromPointerButton && focusedButton && activationKey) return;

      const handle = action === 'help' ? () => setOpen(true)
        : [...handlers.current].reverse().map(get => get()[action]).find(Boolean);
      if (!handle) return;
      event.preventDefault();
      if (!event.repeat || repeating.has(action)) handle();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('focusin', onFocusIn, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('focusin', onFocusIn, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [binding, open]);

  const contextValue = useMemo<ShortcutContextValue>(
    () => ({ binding, rebind, reset, open, setOpen, register }),
    [binding, rebind, reset, open, register],
  );

  return <ShortcutContext.Provider value={contextValue}>{children}</ShortcutContext.Provider>;
}

export function useShortcuts() {
  const context = useContext(ShortcutContext);
  if (!context) throw new Error('ShortcutProvider is missing');
  return context;
}

export function useShortcutActions(actions: Handlers) {
  const latest = useRef(actions);
  latest.current = actions;
  const { register } = useShortcuts();
  useLayoutEffect(() => register(() => latest.current), [register]);
}
