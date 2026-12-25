import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';

const arrowOffsets: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-16, 0],
  ArrowRight: [16, 0],
  ArrowUp: [0, -16],
  ArrowDown: [0, 16],
};

export function useWorkstationMove() {
  const handle = useRef<HTMLDivElement>(null);
  const offset = useRef({ x: 0, y: 0 });
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  const move = useCallback((x: number, y: number) => {
    const shell = handle.current?.closest<HTMLElement>('.shell');
    if (!shell || shell.hasAttribute('data-workstation3d')) return;

    const rect = shell.getBoundingClientRect();
    const left = rect.left - offset.current.x;
    const workbenchScroll = shell.closest<HTMLElement>('.fx-workbench')?.scrollTop ?? 0;
    const top = rect.top + workbenchScroll - offset.current.y;
    const viewport = document.documentElement;
    const nextX = Math.max(-left, Math.min(x, viewport.clientWidth - left - rect.width));
    const nextY = Math.max(-top, Math.min(y, viewport.clientHeight - top - rect.height - 8));
    offset.current = { x: nextX, y: nextY };
    shell.style.setProperty('--workstation-x', `${nextX}px`);
    shell.style.setProperty('--workstation-y', `${nextY}px`);
  }, []);

  useLayoutEffect(() => {
    const shell = handle.current?.closest('.shell');
    if (!shell) return;

    const fit = () => move(offset.current.x, offset.current.y);
    const observer = new ResizeObserver(fit);
    observer.observe(shell);
    const viewObserver = new MutationObserver(fit);
    viewObserver.observe(shell, { attributeFilter: ['data-workstation3d'] });
    window.addEventListener('resize', fit);
    return () => {
      observer.disconnect();
      viewObserver.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [move]);

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    drag.current = {
      pointerId: event.pointerId,
      x: event.clientX - offset.current.x,
      y: event.clientY - offset.current.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (start?.pointerId !== event.pointerId) return;
    move(event.clientX - start.x, event.clientY - start.y);
  };

  const onLostPointerCapture = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const direction = arrowOffsets[event.key];
    if (!direction && event.key !== 'Home') return;

    event.preventDefault();
    event.stopPropagation();
    if (direction) move(offset.current.x + direction[0], offset.current.y + direction[1]);
    else move(0, 0);
  };

  return {
    ref: handle,
    onPointerDown,
    onPointerMove,
    onLostPointerCapture,
    onKeyDown,
    onDoubleClick: () => move(0, 0),
  };
}
