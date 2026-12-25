import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

const RETRACT_DELAY_MS = 260;

export interface EdgeCompanionDockProps {
  side: 'left' | 'right';
  label: string;
  tooltip: string;
  pinned: boolean;
  hidden: boolean;
  collapseNonce?: number;
  hasActiveSignal?: boolean;
  testId?: string;
  onPinToggle: () => void;
  children: ReactNode;
}

/**
 * Viewport-edge auto-reveal drawer host for HUD (left) and FX (right) companions.
 * - Defaults to tucked cleanly off-screen with a slim edge sensor + tactile pull tab.
 * - Slides out on mouse approach to the screen edge; retracts smoothly after a short
 *   grace period on pointer leave unless pinned or actively dragging a control.
 */
export function EdgeCompanionDock({
  side,
  label,
  tooltip,
  pinned,
  hidden,
  collapseNonce = 0,
  hasActiveSignal = false,
  testId,
  onPinToggle,
  children,
}: EdgeCompanionDockProps) {
  const [hovered, setHovered] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [focusLocked, setFocusLocked] = useState(false);
  const dockRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const reveal = useCallback(() => {
    clearTimer();
    setHovered(true);
  }, [clearTimer]);

  const scheduleRetract = useCallback(() => {
    clearTimer();
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setHovered(false);
    }, RETRACT_DELAY_MS);
  }, [clearTimer]);

  useEffect(() => () => clearTimer(), [clearTimer]);

  // If unpinned explicitly via close/dock toggle, collapse immediately unless pointer is still on the trigger.
  useEffect(() => {
    if (hidden) {
      clearTimer();
      setHovered(false);
      setDragging(false);
      setFocusLocked(false);
    }
  }, [hidden, clearTimer]);

  useEffect(() => {
    if (collapseNonce > 0) {
      clearTimer();
      setHovered(false);
      setDragging(false);
      setFocusLocked(false);
    }
  }, [collapseNonce, clearTimer]);

  // Keep drawer open while dragging knobs/sliders/resize handles even if pointer leaves drawer bounds.
  useEffect(() => {
    if (!dragging) return;
    const endDrag = (event: PointerEvent) => {
      setDragging(false);
      const dock = dockRef.current;
      if (dock && !dock.contains(event.target as Node)) {
        scheduleRetract();
      }
    };
    window.addEventListener('pointerup', endDrag, true);
    window.addEventListener('pointercancel', endDrag, true);
    return () => {
      window.removeEventListener('pointerup', endDrag, true);
      window.removeEventListener('pointercancel', endDrag, true);
    };
  }, [dragging, scheduleRetract]);

  if (hidden) return null;

  const open = pinned || hovered || dragging || focusLocked;

  return (
    <>
      <div
        className={`companion-edge-sensor side-${side}`}
        data-open={open ? 'true' : 'false'}
        onPointerEnter={reveal}
        onPointerLeave={scheduleRetract}
      >
        <button
          type="button"
          className="companion-edge-tab mono"
          data-testid={testId ? `${testId}-edge-tab` : undefined}
          aria-label={tooltip}
          data-control-tooltip={tooltip}
          aria-expanded={open}
          onClick={onPinToggle}
        >
          <span
            className={pinned ? 'te-led accent' : hasActiveSignal ? 'te-led green' : 'te-led off'}
            aria-hidden="true"
          />
          <span className="companion-edge-tab-label">{label}</span>
        </button>
      </div>

      <div
        ref={dockRef}
        className={`companion-edge-dock side-${side}`}
        data-open={open ? 'true' : 'false'}
        data-pinned={pinned ? 'true' : 'false'}
        data-testid={testId}
        onPointerEnter={reveal}
        onPointerLeave={() => {
          if (!dragging && !pinned) scheduleRetract();
        }}
        onPointerDown={() => {
          clearTimer();
          setDragging(true);
        }}
        onFocusCapture={event => {
          const target = event.target instanceof Element ? event.target : null;
          if (target?.matches('input, select, textarea')) {
            clearTimer();
            setFocusLocked(true);
          }
        }}
        onBlurCapture={event => {
          const next = event.relatedTarget as Node | null;
          if (!dockRef.current?.contains(next)) {
            setFocusLocked(false);
            if (!pinned && !dragging) scheduleRetract();
          }
        }}
      >
        {children}
      </div>
    </>
  );
}
