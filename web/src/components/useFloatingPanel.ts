import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

export interface FloatingPanelOptions {
  storageKey: string;
  cssVarPrefix: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
  maxWidthViewportRatio: number;
  minHeight: number;
}

export function downloadJsonFile(data: unknown, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function useFloatingPanel({
  storageKey,
  cssVarPrefix,
  defaultWidth,
  minWidth,
  maxWidth,
  maxWidthViewportRatio,
  minHeight,
}: FloatingPanelOptions) {
  const clampWidth = useCallback((value: number) => {
    const maxAllowed = typeof window === 'undefined'
      ? maxWidth
      : Math.max(minWidth, Math.min(maxWidth, Math.round(window.innerWidth * maxWidthViewportRatio)));
    return Math.max(minWidth, Math.min(maxAllowed, Math.round(value)));
  }, [maxWidth, maxWidthViewportRatio, minWidth]);

  const clampHeight = useCallback((value: number) => {
    const maxAllowed = typeof window === 'undefined'
      ? 1040
      : Math.max(minHeight, window.innerHeight - 32);
    return Math.max(minHeight, Math.min(maxAllowed, Math.round(value)));
  }, [minHeight]);

  const [panelSize, setPanelSize] = useState<{ width: number; height: number | null }>(() => {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (Array.isArray(raw) && raw.length === 2 && Number.isFinite(raw[0])) {
        return {
          width: clampWidth(Number(raw[0])),
          height: typeof raw[1] === 'number' && Number.isFinite(raw[1]) ? clampHeight(raw[1]) : null,
        };
      }
    } catch {
      return { width: defaultWidth, height: null };
    }
    return { width: defaultWidth, height: null };
  });

  const [resizing, setResizing] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moved, setMoved] = useState(false);
  const asideRef = useRef<HTMLElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; startWidth: number; startHeight: number } | null>(null);
  const moveOffsetRef = useRef({ x: 0, y: 0 });
  const moveDragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  const applyMove = useCallback((x: number, y: number) => {
    const aside = asideRef.current;
    if (!aside) return;
    if (x === 0 && y === 0) {
      moveOffsetRef.current = { x: 0, y: 0 };
      aside.style.removeProperty(`--${cssVarPrefix}-x`);
      aside.style.removeProperty(`--${cssVarPrefix}-y`);
      setMoved(false);
      return;
    }
    const rect = aside.getBoundingClientRect();
    const left = rect.left - moveOffsetRef.current.x;
    const top = rect.top - moveOffsetRef.current.y;
    const viewport = document.documentElement;
    const nextX = Math.max(-left, Math.min(x, viewport.clientWidth - left - rect.width));
    const nextY = Math.max(-top, Math.min(y, viewport.clientHeight - top - rect.height - 8));
    moveOffsetRef.current = { x: nextX, y: nextY };
    aside.style.setProperty(`--${cssVarPrefix}-x`, `${nextX}px`);
    aside.style.setProperty(`--${cssVarPrefix}-y`, `${nextY}px`);
    setMoved(nextX !== 0 || nextY !== 0);
  }, [cssVarPrefix]);

  const persistSize = useCallback((width: number, height: number | null) => {
    const next = { width: clampWidth(width), height: height === null ? null : clampHeight(height) };
    setPanelSize(next);
    try {
      if (next.width === defaultWidth && next.height === null) {
        localStorage.removeItem(storageKey);
      } else {
        localStorage.setItem(storageKey, JSON.stringify([next.width, next.height]));
      }
    } catch {
      return;
    }
  }, [clampHeight, clampWidth, defaultWidth, storageKey]);

  useLayoutEffect(() => {
    const aside = asideRef.current;
    const host = aside?.parentElement;
    if (!host || !aside) return;
    host.style.setProperty(`--${cssVarPrefix}-width`, `${panelSize.width}px`);
    if (panelSize.height !== null) {
      aside.style.setProperty(`--${cssVarPrefix}-height`, `${panelSize.height}px`);
    } else {
      aside.style.removeProperty(`--${cssVarPrefix}-height`);
    }
    return () => {
      host.style.removeProperty(`--${cssVarPrefix}-width`);
      aside.style.removeProperty(`--${cssVarPrefix}-height`);
    };
  }, [cssVarPrefix, panelSize]);

  useLayoutEffect(() => {
    const onWindowResize = () => {
      if (moveOffsetRef.current.x !== 0 || moveOffsetRef.current.y !== 0) {
        applyMove(moveOffsetRef.current.x, moveOffsetRef.current.y);
      }
      setPanelSize(current => {
        const nextWidth = clampWidth(current.width);
        const nextHeight = current.height === null ? null : clampHeight(current.height);
        if (nextWidth === current.width && nextHeight === current.height) return current;
        return { width: nextWidth, height: nextHeight };
      });
    };
    window.addEventListener('resize', onWindowResize);
    return () => window.removeEventListener('resize', onWindowResize);
  }, [applyMove, clampHeight, clampWidth]);

  const moveHandlers = {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || !event.isPrimary) return;
      if ((event.target as Element).closest('button')) return;
      moveDragRef.current = {
        pointerId: event.pointerId,
        x: event.clientX - moveOffsetRef.current.x,
        y: event.clientY - moveOffsetRef.current.y,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      setMoving(true);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const drag = moveDragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      applyMove(event.clientX - drag.x, event.clientY - drag.y);
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      if (moveDragRef.current?.pointerId !== event.pointerId) return;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      moveDragRef.current = null;
      setMoving(false);
    },
    onPointerCancel: (event: PointerEvent<HTMLElement>) => {
      if (moveDragRef.current?.pointerId !== event.pointerId) return;
      moveDragRef.current = null;
      setMoving(false);
    },
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => {
      if (moveDragRef.current?.pointerId !== event.pointerId) return;
      moveDragRef.current = null;
      setMoving(false);
    },
    onDoubleClick: () => applyMove(0, 0),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      const offsets: Partial<Record<string, readonly [number, number]>> = {
        ArrowLeft: [-16, 0],
        ArrowRight: [16, 0],
        ArrowUp: [0, -16],
        ArrowDown: [0, 16],
      };
      const delta = offsets[event.key];
      if (!delta && event.key !== 'Home') return;
      event.preventDefault();
      event.stopPropagation();
      if (delta) applyMove(moveOffsetRef.current.x + delta[0], moveOffsetRef.current.y + delta[1]);
      else applyMove(0, 0);
    },
  };

  const resizeHandlers = {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      const aside = asideRef.current;
      if (!aside || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startWidth: aside.offsetWidth,
        startHeight: aside.offsetHeight,
      };
      setResizing(true);
    },
    onPointerMove: (event: PointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      setPanelSize({
        width: clampWidth(drag.startWidth + (event.clientX - drag.startX)),
        height: clampHeight(drag.startHeight + (event.clientY - drag.startY)),
      });
    },
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      dragRef.current = null;
      setResizing(false);
      persistSize(
        drag.startWidth + (event.clientX - drag.startX),
        drag.startHeight + (event.clientY - drag.startY),
      );
    },
    onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
      dragRef.current = null;
      setResizing(false);
      persistSize(
        drag.startWidth + (event.clientX - drag.startX),
        drag.startHeight + (event.clientY - drag.startY),
      );
    },
    onDoubleClick: () => persistSize(defaultWidth, null),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      const aside = asideRef.current;
      if (!aside) return;
      if (event.key === 'Home') {
        event.preventDefault();
        persistSize(defaultWidth, null);
        return;
      }
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const step = event.shiftKey ? 32 : 24;
      persistSize(
        aside.offsetWidth + (event.key === 'ArrowRight' ? step : event.key === 'ArrowLeft' ? -step : 0),
        aside.offsetHeight + (event.key === 'ArrowDown' ? step : event.key === 'ArrowUp' ? -step : 0),
      );
    },
  };

  return {
    asideRef,
    resizing,
    moving,
    moved,
    moveHandlers,
    resizeHandlers,
  };
}
