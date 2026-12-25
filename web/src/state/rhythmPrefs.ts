import { useCallback, useSyncExternalStore } from 'react';

const SNAP_STORAGE_KEY = 'mrv_snap_to_beat';

const listeners = new Set<() => void>();

function readSnapPreference(): boolean {
  try {
    const raw = localStorage.getItem(SNAP_STORAGE_KEY);
    return raw !== 'false';
  } catch {
    return true;
  }
}

let cachedSnap = readSnapPreference();

function emitChange() {
  for (const listener of listeners) {
    listener();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (event.key !== SNAP_STORAGE_KEY && event.key !== null) return;
    const next = readSnapPreference();
    if (next !== cachedSnap) {
      cachedSnap = next;
      emitChange();
    }
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSnapToBeat(): boolean {
  return cachedSnap;
}

export function setSnapToBeat(next: boolean): void {
  const normalized = Boolean(next);
  if (normalized === cachedSnap) return;
  cachedSnap = normalized;
  try {
    localStorage.setItem(SNAP_STORAGE_KEY, normalized ? 'true' : 'false');
  } catch {
    // Ignore storage errors in restricted environments.
  }
  emitChange();
}

export function useSnapToBeat(): [boolean, (next: boolean) => void] {
  const snapToBeat = useSyncExternalStore(subscribe, getSnapToBeat, () => true);
  const setSnap = useCallback((next: boolean) => {
    setSnapToBeat(next);
  }, []);
  return [snapToBeat, setSnap];
}
