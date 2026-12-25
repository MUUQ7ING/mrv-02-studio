import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

export function FxMenuReadout<T extends string>({ label, readout, index, testId, current, options, onSelect, multiple = false, pending, displayClassName }: {
  label: string;
  readout: string;
  index: string;
  testId: string;
  current: T;
  options: Array<{ value: T; label: string; checked: boolean }>;
  onSelect: (value: T, source: 'pointer' | 'keyboard') => void;
  multiple?: boolean;
  pending?: boolean;
  displayClassName?: string;
}) {
  const id = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLButtonElement>('[data-current="true"]')?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  const moveOption = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = Array.from(event.currentTarget.querySelectorAll('button'));
    const currentIndex = items.findIndex(item => item === document.activeElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : event.key === 'ArrowDown' ? currentIndex + 1 : event.key === 'ArrowUp' ? currentIndex - 1 : null;
    if (next === null) return;
    event.preventDefault();
    items[Math.max(0, Math.min(items.length - 1, next))]?.focus();
  };

  return (
    <div className="fx-encoder-screen"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (!open || event.key !== 'Escape') return;
        event.preventDefault();
        close();
      }}
    >
      <div ref={trigger} role="button" tabIndex={0}
        className={`fx-encoder-readout fx-encoder-trigger${displayClassName ? ` ${displayClassName}` : ''}`}
        data-pending={pending} data-value={current} data-testid={testId} title={readout} aria-label={`${label} · ${readout}`}
        aria-haspopup="menu" aria-expanded={open} aria-controls={id} onClick={() => setOpen(shown => !shown)}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          if (!event.repeat) setOpen(shown => !shown);
        }}>
        <span className="fx-encoder-index">{index}</span>
        <span className="fx-encoder-name">{readout}</span>
      </div>
      <div id={id} ref={menu} role="menu" aria-label={label} className="fx-encoder-menu" hidden={!open} onKeyDown={moveOption}>
        {options.map(option => (
          <button key={option.value} type="button" role={multiple ? 'menuitemcheckbox' : 'menuitemradio'} aria-checked={option.checked}
            data-current={option.value === current} tabIndex={-1}
            onClick={event => {
              close();
              onSelect(option.value, event.detail > 0 ? 'pointer' : 'keyboard');
            }}>
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}
