import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, RotateCcw, Search } from 'lucide-react';
import { loadSystemFonts, type SystemFont } from '../../api/client';
import { TactileButton } from './TactileButton';
import './font-picker.css';

/** One list per page load: every picker shares it, and a failed read can be tried again. */
let request: Promise<SystemFont[]> | null = null;

function systemFonts(): Promise<SystemFont[]> {
  request ??= loadSystemFonts().catch(error => {
    request = null;
    throw error;
  });
  return request;
}

/** Any font installed on this computer, each shown in its own face. `value` is '' while a preset is in use. */
export function FontPicker({ value, fallbackLabel, onChange }: {
  value: string;
  fallbackLabel: string;
  onChange: (family: string) => void;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [fonts, setFonts] = useState<SystemFont[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const needed = open || Boolean(value);
  useEffect(() => {
    if (!needed || fonts || failed) return;
    let cancelled = false;
    systemFonts()
      .then(result => { if (!cancelled) setFonts(result); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [needed, fonts, failed]);

  const matches = useMemo(() => {
    const words = query.trim().toLowerCase();
    return (fonts ?? []).filter(font =>
      !words || font.label.toLowerCase().includes(words) || font.family.toLowerCase().includes(words));
  }, [fonts, query]);

  const selected = fonts?.find(font => font.family === value);
  const missing = Boolean(value && fonts && !selected);

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [open, fonts]);

  const show = () => {
    setQuery('');
    setCursor(Math.max(0, (fonts ?? []).findIndex(font => font.family === value)));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    root.current?.querySelector('button')?.focus();
  };
  const move = (to: number) => {
    const next = Math.max(0, Math.min(matches.length - 1, to));
    setCursor(next);
    list.current?.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: 'nearest' });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown') move(cursor + 1);
    else if (event.key === 'ArrowUp') move(cursor - 1);
    else if (event.key === 'Enter' && matches[cursor]) onChange(matches[cursor].family);
    else if (event.key === 'Escape') close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <div ref={root} className="font-picker" data-testid="hud-font-picker">
      <TactileButton
        size="sm"
        className="fx-mod-chip font-picker-trigger"
        active={Boolean(value)}
        aria-expanded={open}
        aria-controls={listId}
        data-testid="hud-font-picker-trigger"
        title="从这台电脑装的字体里选"
        onClick={open ? close : show}
      >
        <span className="font-picker-name" style={value ? { fontFamily: `"${value}"` } : undefined}>
          {value ? selected?.label ?? value : '更多字体'}
        </span>
        <ChevronDown size={13} strokeWidth={2} aria-hidden="true" className={open ? 'is-open' : undefined} />
      </TactileButton>

      {missing && (
        <p className="fx-companion-missing" role="status">这台电脑没装这款字体，画面会用{fallbackLabel}代替</p>
      )}

      {open && (
        <div className="font-picker-panel">
          <label className="font-picker-search">
            <Search size={12} strokeWidth={2} aria-hidden="true" />
            <input
              ref={search}
              role="combobox"
              aria-label="搜索字体"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={matches[cursor] ? `${listId}-${cursor}` : undefined}
              placeholder="搜索字体"
              value={query}
              data-testid="hud-font-search"
              onChange={event => { setQuery(event.target.value); setCursor(0); }}
              onKeyDown={onKeyDown}
            />
          </label>
          <div ref={list} id={listId} role="listbox" aria-label="这台电脑的字体" className="font-picker-list">
            {failed ? (
              <div className="font-picker-note">
                <span>没读到这台电脑的字体</span>
                <TactileButton size="xs" title="重新读取字体" onClick={() => setFailed(false)}>
                  <RotateCcw size={11} strokeWidth={2} aria-hidden="true" />
                  <span>RETRY</span>
                </TactileButton>
              </div>
            ) : !fonts ? (
              <div className="font-picker-note">正在读取字体…</div>
            ) : matches.length === 0 ? (
              <div className="font-picker-note">{query.trim() ? '没有找到这款字体' : '这台电脑没有可用的字体'}</div>
            ) : matches.map((font, index) => (
              <div key={font.family} role="presentation">
                {(index === 0 || matches[index - 1].chinese !== font.chinese) && (
                  <div className="font-picker-heading" role="presentation">
                    {font.chinese ? '含简体中文' : `不含简体中文，中文用${fallbackLabel}`}
                  </div>
                )}
                <button
                  type="button"
                  id={`${listId}-${index}`}
                  role="option"
                  tabIndex={-1}
                  aria-selected={font.family === value}
                  data-cursor={index === cursor || undefined}
                  className="font-picker-option"
                  data-font={font.family}
                  // The list stays open and the search keeps focus, so fonts can be tried one after another.
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => { setCursor(index); onChange(font.family); }}
                >
                  <span style={{ fontFamily: `"${font.family}"` }}>{font.label}</span>
                  {font.family === value && <Check size={12} strokeWidth={2.4} aria-hidden="true" />}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
