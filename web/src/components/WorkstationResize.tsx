import { captureEditingCoordinates } from './workstation3d/coordinates';
import { useLayoutEffect, useRef } from 'react';

const storageKey = 'mrv_workstation_size';

export function WorkstationResize() {
  const grip = useRef<HTMLButtonElement>(null);
  const drag = useRef<{ x: number; y: number; width: number; height: number; local: ReturnType<typeof captureEditingCoordinates> } | null>(null);
  const shell = () => grip.current?.closest<HTMLElement>('.shell');
  const resize = (width: number, height: number) => {
    const node = shell();
    if (!node) return;
    const w = Math.max(Math.min(1100, innerWidth - 24), Math.min(width, innerWidth - 24));
    const h = Math.max(Math.min(700, innerHeight - 24), Math.min(height, innerHeight - 24));
    node.style.setProperty('--workstation-width', `${w}px`);
    node.style.setProperty('--workstation-height', `${h}px`);
    localStorage.setItem(storageKey, JSON.stringify([w, h]));
  };

  useLayoutEffect(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) || 'null');
      if (Array.isArray(saved) && saved.length === 2 && saved.every(value => Number.isFinite(value))) {
        shell()?.style.setProperty('--workstation-width', `${saved[0]}px`);
        shell()?.style.setProperty('--workstation-height', `${saved[1]}px`);
      }
    } catch {
      localStorage.removeItem(storageKey);
    }
  }, []);

  return (
    <button ref={grip} type="button" className="workstation-resize" aria-label="调整工作台尺寸"
      data-control-tooltip="拖拽调整工作台大小，双击复位"
      onPointerDown={event => {
        const node = shell();
        if (!node || event.button !== 0) return;
        const local = captureEditingCoordinates(node);
        drag.current = { ...local(event.clientX, event.clientY), width: node.offsetWidth, height: node.offsetHeight, local };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const start = drag.current;
        if (!start) return;
        const point = start.local(event.clientX, event.clientY);
        resize(start.width + 2 * (point.x - start.x), start.height + 2 * (point.y - start.y));
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onDoubleClick={() => {
        shell()?.style.removeProperty('--workstation-width');
        shell()?.style.removeProperty('--workstation-height');
        localStorage.removeItem(storageKey);
      }}
      onKeyDown={event => {
        const node = shell();
        if (!node || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.stopPropagation();
        event.preventDefault();
        resize(node.offsetWidth + (event.key === 'ArrowRight' ? 24 : event.key === 'ArrowLeft' ? -24 : 0),
          node.offsetHeight + (event.key === 'ArrowDown' ? 24 : event.key === 'ArrowUp' ? -24 : 0));
      }}
    />
  );
}
