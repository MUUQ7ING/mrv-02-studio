import { useEffect, useRef } from 'react';

export function ControlTooltip() {
  const tooltipRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const tooltip = tooltipRef.current;
    if (!tooltip?.showPopover) return;
    let current: HTMLElement | undefined;

    const close = () => {
      if (!current) return;
      current = undefined;
      if (tooltip.matches(':popover-open')) {
        try {
          tooltip.hidePopover();
        } catch {
          // ignore WebKit InvalidStateError
        }
      }
    };

    const open = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return;
      const control = target.closest<HTMLElement>('button, a[data-control-tooltip], [data-control-tooltip]');
      const label = control?.dataset.controlTooltip
        ?? control?.querySelector<HTMLElement>('[data-control-tooltip]')?.dataset.controlTooltip;
      if (!control || !label) {
        close();
        return;
      }
      if (control === current && tooltip.textContent === label) return;

      current = control;
      tooltip.textContent = label;
      if (!tooltip.matches(':popover-open')) {
        try {
          tooltip.showPopover();
        } catch {
          // ignore WebKit InvalidStateError
        }
      }
      const rect = control.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = tooltip;
      const gap = 8;
      const edge = 8;
      const above = rect.top - height - gap;
      const below = rect.bottom + gap;
      const placeAbove = above >= edge && (
        Boolean(control.closest('.monitor-module-header')) || below + height > window.innerHeight - edge
      );
      const center = rect.left + rect.width / 2;
      const left = Math.min(
        Math.max(edge, center - width / 2),
        Math.max(edge, window.innerWidth - width - edge),
      );
      tooltip.dataset.side = placeAbove ? 'above' : 'below';
      tooltip.style.top = `${placeAbove ? above : below}px`;
      tooltip.style.left = `${left}px`;
      tooltip.style.setProperty('--tooltip-arrow-x', `${center - left}px`);
    };

    const leave = (event: PointerEvent | FocusEvent) => {
      if (current?.contains(event.target as Node) && !current.contains(event.relatedTarget as Node)) close();
    };
    const hover = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') open(event.target);
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches(':focus-visible')) open(event.target);
    };
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };

    const listeners = new AbortController();
    const { signal } = listeners;
    document.addEventListener('pointerover', hover, { signal });
    document.addEventListener('pointerout', leave, { signal });
    document.addEventListener('focusin', focus, { signal });
    document.addEventListener('focusout', leave, { signal });
    document.addEventListener('pointerdown', close, { signal });
    document.addEventListener('keydown', dismiss, { signal });
    document.addEventListener('scroll', close, { signal, capture: true });
    document.addEventListener('fullscreenchange', close, { signal });
    window.addEventListener('resize', close, { signal });
    return () => {
      listeners.abort();
      close();
    };
  }, []);

  return <div ref={tooltipRef} className="control-tooltip" popover="manual" role="tooltip" />;
}
