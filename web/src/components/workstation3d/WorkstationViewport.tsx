import { useLayoutEffect, useRef, type RefObject } from 'react';
import { createWorkstationScene, initialPose } from './scene';

export default function WorkstationViewport({ shellRef, onReady, onFailure, resetRef }: {
  shellRef: RefObject<HTMLDivElement | null>;
  onReady: () => void;
  onFailure: () => void;
  resetRef?: RefObject<() => void>;
}) {
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const internalResetRef = useRef<() => void>(() => {});
  const activeResetRef = resetRef ?? internalResetRef;

  useLayoutEffect(() => {
    const shell = shellRef.current;
    const canvasHost = canvasHostRef.current;
    const surface = surfaceRef.current;
    if (!shell || !canvasHost || !surface) return;

    const canvas = document.createElement('canvas');
    canvas.className = 'workstation-model';
    canvas.dataset.testid = 'workstation-model';
    canvas.setAttribute('aria-hidden', 'true');
    canvasHost.replaceChildren(canvas);

    // Reset outer document/container scroll on 3D mount so viewport coordinates start aligned
    window.scrollTo(0, 0);
    for (let parent = shell.parentElement; parent; parent = parent.parentElement) {
      if (parent.scrollTop) parent.scrollTop = 0;
      if (parent.scrollLeft) parent.scrollLeft = 0;
    }

    const listeners = new AbortController();
    const { signal } = listeners;
    let scene;
    try {
      scene = createWorkstationScene(canvas, shell, () => {
        if (!signal.aborted) invalidate();
      });
    } catch {
      listeners.abort();
      canvas.remove();
      onFailure();
      return;
    }
    let pose = { ...initialPose };
    let frame = 0;
    let ready = false;
    let failed = false;
    let drag: { pointer: number; x: number; y: number; pan: boolean; target: HTMLElement } | undefined;
    let tween: {
      start: number;
      duration: number;
      from: typeof pose;
      to: typeof pose;
    } | null = null;
    const invalidate = () => {
      if (frame || failed || signal.aborted) return;
      frame = requestAnimationFrame(now => {
        frame = 0;
        if (tween) {
          const t = Math.min(1, (now - tween.start) / tween.duration);
          const ease = 1 - Math.pow(1 - t, 3);
          if (t >= 1) {
            pose = { ...tween.to };
            tween = null;
          } else {
            pose = {
              yaw: tween.from.yaw + (tween.to.yaw - tween.from.yaw) * ease,
              pitch: tween.from.pitch + (tween.to.pitch - tween.from.pitch) * ease,
              zoom: tween.from.zoom + (tween.to.zoom - tween.from.zoom) * ease,
              x: tween.from.x + (tween.to.x - tween.from.x) * ease,
              y: tween.from.y + (tween.to.y - tween.from.y) * ease,
            };
          }
        }
        try {
          scene.render(pose, innerWidth, innerHeight, Boolean(drag || tween));
          if (!ready) {
            ready = true;
            shell.dataset.workstation3d = '';
            onReady();
          }
          if (tween) invalidate();
        } catch {
          tween = null;
          failed = true;
          onFailure();
        }
      });
    };
    const reset = () => {
      const target = { yaw: 0, pitch: 0, zoom: 1, x: 0, y: 0 };
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const dist =
        Math.abs(pose.yaw) + Math.abs(pose.pitch) +
        Math.abs(pose.zoom - 1) * 40 + Math.abs(pose.x) * 0.1 + Math.abs(pose.y) * 0.1;
      if (reducedMotion || dist < 0.5) {
        tween = null;
        pose = target;
      } else {
        tween = { start: performance.now(), duration: 200, from: { ...pose }, to: target };
      }
      invalidate();
    };
    activeResetRef.current = reset;
    const orbit = (x: number, y: number) => {
      tween = null;
      pose.yaw = (((pose.yaw + x + 180) % 360) + 360) % 360 - 180;
      pose.pitch = Math.max(-85, Math.min(85, pose.pitch + y));
      invalidate();
    };
    const start = (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary || !(event.currentTarget instanceof HTMLElement)) return;
      tween = null;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.focus({ preventScroll: true });
      drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, pan: event.shiftKey, target: event.currentTarget };
      try {
        drag.target.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events may not hold an active pointer capture id
      }
      surface.dataset.dragging = '';
      shell.dataset.workstationOrbiting = '';
    };
    const move = (event: PointerEvent) => {
      if (drag?.pointer !== event.pointerId) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      drag.x = event.clientX;
      drag.y = event.clientY;
      if (drag.pan) {
        pose.x = Math.max(-innerWidth / 2, Math.min(innerWidth / 2, pose.x + dx));
        pose.y = Math.max(-innerHeight / 2, Math.min(innerHeight / 2, pose.y + dy));
        invalidate();
      } else orbit(dx / 5, dy / 5);
    };
    const finish = (event: PointerEvent) => {
      if (drag?.pointer !== event.pointerId) return;
      const target = drag.target;
      drag = undefined;
      if (target.hasPointerCapture?.(event.pointerId)) {
        try {
          target.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore if capture was already released
        }
      }
      delete surface.dataset.dragging;
      delete shell.dataset.workstationOrbiting;
      invalidate();
    };
    const zoom = (event: WheelEvent) => {
      event.preventDefault();
      pose.zoom = Math.max(0.7, Math.min(1.15, pose.zoom - event.deltaY * (event.deltaMode ? 0.02 : 0.001)));
      invalidate();
    };
    const keyboard = (event: KeyboardEvent) => {
      if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home'].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Home') reset();
      else orbit(event.key === 'ArrowLeft' ? -4 : event.key === 'ArrowRight' ? 4 : 0,
        event.key === 'ArrowUp' ? -4 : event.key === 'ArrowDown' ? 4 : 0);
    };
    const contextLost = (event: Event) => {
      event.preventDefault();
      if (signal.aborted) return;
      failed = true;
      onFailure();
    };
    const brand = shell.querySelector<HTMLElement>('.brand-plate');
    for (const handle of [surface, brand]) {
      if (!handle) continue;
      handle.addEventListener('pointerdown', start, { capture: true, signal });
      handle.addEventListener('pointermove', move, { capture: true, signal });
      handle.addEventListener('pointerup', finish, { capture: true, signal });
      handle.addEventListener('pointercancel', finish, { capture: true, signal });
      handle.addEventListener('lostpointercapture', finish, { signal });
      handle.addEventListener('wheel', zoom, { passive: false, signal });
      handle.addEventListener('keydown', keyboard, { capture: true, signal });
    }
    const ignoredPlaybackSubtree = '.screen-stage, .meter-strip, .monitor-time, .tape-waveform, .scrubber-head, .sequence-tape, .rack-list';
    const onScroll = (event: Event) => {
      if (event.target instanceof Element && event.target.closest(ignoredPlaybackSubtree)) return;
      invalidate();
    };
    const onWindowPointerEnd = (event: PointerEvent) => {
      if (drag?.pointer === event.pointerId) {
        finish(event);
        return;
      }
      invalidate();
    };
    canvas.addEventListener('webglcontextlost', contextLost, { signal });
    window.addEventListener('resize', invalidate, { signal });
    window.addEventListener('scroll', onScroll, { capture: true, passive: true, signal });
    shell.addEventListener('pointerdown', invalidate, { capture: true, signal });
    window.addEventListener('pointerup', onWindowPointerEnd, { signal });
    window.addEventListener('pointercancel', onWindowPointerEnd, { signal });
    shell.addEventListener('keydown', invalidate, { signal });
    shell.addEventListener('keyup', invalidate, { signal });
    const resize = new ResizeObserver(invalidate);
    resize.observe(shell);
    const changes = new MutationObserver(records => {
      if (records.some(record => {
        if (record.target === document.documentElement) return true;
        if (!(record.target instanceof Element)) return false;
        if (record.target.closest(ignoredPlaybackSubtree)) return false;
        if (record.type === 'childList') {
          return [...record.addedNodes, ...record.removedNodes].some(node => node instanceof Element);
        }
        if (record.attributeName === 'style') {
          return record.target.matches('.workspace, .trim-grid, .full-edit, .side-stack, .rack, .knob-dial, .scrubber-handle, .fx-modifier-fader');
        }
        return record.target.matches(
          '.workspace, .trim-grid, .full-edit, .side-stack, .rack, .knob-dial, .knob-grip, button, [role="tab"], .scrubber-handle, .fx-encoder-menu',
        );
      })) invalidate();
    });
    changes.observe(shell, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'aria-pressed', 'aria-selected', 'aria-label', 'hidden'] });
    changes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    invalidate();

    return () => {
      cancelAnimationFrame(frame);
      frame = 0;
      activeResetRef.current = () => {};
      listeners.abort();
      resize.disconnect();
      changes.disconnect();
      delete shell.dataset.workstation3d;
      delete shell.dataset.workstationOrbiting;
      delete shell.dataset.workstationBackside;
      scene.dispose();
      canvas.width = 0;
      canvas.height = 0;
      canvas.remove();
    };
  }, [shellRef, onReady, onFailure, activeResetRef]);

  return (
    <>
      <div ref={surfaceRef} className="workstation-orbit-surface" data-testid="workstation-orbit"
        role="group" tabIndex={0} aria-label="旋转 3D 工作台，按 Home 回到正面" />
      <div ref={canvasHostRef} style={{ display: 'contents' }} aria-hidden="true" />
    </>
  );
}
