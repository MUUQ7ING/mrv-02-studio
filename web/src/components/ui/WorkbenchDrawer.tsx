import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { IconKey } from './IconKey';

export interface WorkbenchDrawerProps {
  id: string;
  heading: string;
  ariaLabel: string;
  closeLabel: string;
  className?: string;
  testId?: string;
  dataRendering?: boolean;
  headerActions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Shared top-right workbench drawer primitive used by both Logs and Batch Tools.
 * Provides unified positioning, stacking, unfold animation, header chrome,
 * Escape dismissal, and outside-click dismissal.
 */
export function WorkbenchDrawer({
  id,
  heading,
  ariaLabel,
  closeLabel,
  className,
  testId,
  dataRendering,
  headerActions,
  onClose,
  children,
}: WorkbenchDrawerProps) {
  const drawerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      if (drawerRef.current?.contains(target)) return;
      // Let topbar toggle buttons handle their own toggle/switch without double-firing.
      if (target.closest('.workbench-top-controls')) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [onClose]);

  const portalTarget = document.getElementById('workbench-island-drawer-slot') ?? document.body;

  return createPortal(
    <section
      ref={drawerRef}
      id={id}
      role="region"
      aria-label={ariaLabel}
      data-testid={testId}
      data-rendering={dataRendering || undefined}
      className={className ? `workbench-drawer ${className}` : 'workbench-drawer'}
    >
      <div className="workbench-drawer-head">
        <strong>{heading}</strong>
        <div className="workbench-drawer-actions">
          {headerActions}
          <IconKey size="xs" icon="close" label={closeLabel} onClick={onClose} />
        </div>
      </div>
      {children}
    </section>,
    portalTarget,
  );
}
