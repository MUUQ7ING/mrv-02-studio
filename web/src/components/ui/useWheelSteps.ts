import { useEffect, useRef, type RefObject } from 'react';

export function useWheelSteps(
  viewport: RefObject<HTMLDivElement | null>,
  enabled: boolean,
  onStep: (step: number) => void,
  resetKey: unknown,
) {
  const trigger = useRef(onStep);
  trigger.current = onStep;
  useEffect(() => {
    const element = viewport.current;
    if (!enabled || !element) return;
    let accumulated = 0;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) return;
      const delta = event.deltaY || event.deltaX;
      if (!delta) return;
      event.preventDefault();
      event.stopPropagation();
      accumulated += delta * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1);
      if (Math.abs(accumulated) < 32) return;
      trigger.current(Math.sign(accumulated));
      accumulated = 0;
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [enabled, resetKey, viewport]);
}
