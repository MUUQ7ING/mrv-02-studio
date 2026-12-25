type Point = { x: number; y: number };
type Projection = (x: number, y: number) => Point;
export const workstationProjections = new WeakMap<HTMLElement, Projection>();

export function layoutPosition(element: HTMLElement, boundary?: HTMLElement): Point {
  let x = 0;
  let y = 0;
  for (let node: HTMLElement | null = element; node && node !== boundary; ) {
    x += node.offsetLeft;
    y += node.offsetTop;
    const parent = node.offsetParent as HTMLElement | null;
    if (parent && parent !== boundary) {
      x += parent.clientLeft;
      y += parent.clientTop;
    }
    node = parent;
  }
  return { x, y };
}

export function viewportOrigin(element: HTMLElement): Point {
  const point = layoutPosition(element);
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    point.x -= parent.scrollLeft;
    point.y -= parent.scrollTop;
  }
  return point;
}

export function facePosition(element: HTMLElement, shell: HTMLElement): Point {
  const point = layoutPosition(element, shell);
  for (let parent = element.parentElement; parent && parent !== shell; parent = parent.parentElement) {
    point.x -= parent.scrollLeft;
    point.y -= parent.scrollTop;
  }
  return point;
}

export function captureEditingCoordinates(element: HTMLElement): Projection {
  const shell = element.closest<HTMLElement>('.shell');
  const project = shell && workstationProjections.get(shell);
  if (project && shell && !document.fullscreenElement) {
    const position = facePosition(element, shell);
    return (x, y) => {
      const point = project(x, y);
      return { x: point.x - position.x, y: point.y - position.y };
    };
  }
  const rect = element.getBoundingClientRect();
  return (x, y) => ({ x: x - rect.left, y: y - rect.top });
}

export function editingRatio(element: HTMLElement, event: { clientX: number; clientY: number }, axis: 'x' | 'y') {
  const point = captureEditingCoordinates(element)(event.clientX, event.clientY);
  const size = axis === 'x' ? element.offsetWidth : element.offsetHeight;
  return Math.max(0, Math.min(1, point[axis] / Math.max(1, size)));
}

export function revealInScroller(scroller: HTMLElement, child: HTMLElement, axis: 'x' | 'y') {
  const shell = scroller.closest<HTMLElement>('.shell');
  if (!shell) return;
  const viewport = facePosition(scroller, shell);
  const item = facePosition(child, shell);
  const horizontal = axis === 'x';
  const start = item[axis] - viewport[axis] - (horizontal ? scroller.clientLeft : scroller.clientTop);
  const end = start + (horizontal ? child.offsetWidth : child.offsetHeight);
  const size = horizontal ? scroller.clientWidth : scroller.clientHeight;
  const delta = start < 0 ? start : Math.max(0, end - size);
  if (horizontal) scroller.scrollLeft += delta;
  else scroller.scrollTop += delta;
}
