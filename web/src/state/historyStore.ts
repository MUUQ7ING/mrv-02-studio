import type { PlaylistConfig } from '../types/studio';
import { createExternalStore } from './externalStore';
import { equalPlaylistValue } from './playlistChanges';

export const MAX_HISTORY_ENTRIES = 50;
export const DEFAULT_COALESCE_WINDOW_MS = 600;

export interface HistoryState {
  past: PlaylistConfig[];
  present: PlaylistConfig | null;
  future: PlaylistConfig[];
  canUndo: boolean;
  canRedo: boolean;
}

const EMPTY_HISTORY: HistoryState = {
  past: [],
  present: null,
  future: [],
  canUndo: false,
  canRedo: false,
};

function clonePlaylist(playlist: PlaylistConfig): PlaylistConfig {
  return typeof structuredClone === 'function'
    ? structuredClone(playlist)
    : (JSON.parse(JSON.stringify(playlist)) as PlaylistConfig);
}

function structuralSignature(playlist: PlaylistConfig): string {
  const songs = playlist.songs || [];
  return songs.map((song, idx) => `${song.song_id || idx}:${(song.clips || []).length}`).join('|');
}

function createState(
  past: PlaylistConfig[],
  present: PlaylistConfig | null,
  future: PlaylistConfig[],
  maxEntries: number,
): HistoryState {
  const trimmedPast = past.length > maxEntries ? past.slice(past.length - maxEntries) : past;
  const trimmedFuture = future.length > maxEntries ? future.slice(0, maxEntries) : future;
  return {
    past: trimmedPast,
    present,
    future: trimmedFuture,
    canUndo: trimmedPast.length > 0,
    canRedo: trimmedFuture.length > 0,
  };
}

export function createHistoryStore(
  maxEntries = MAX_HISTORY_ENTRIES,
  coalesceWindowMs = DEFAULT_COALESCE_WINDOW_MS,
) {
  const store = createExternalStore<HistoryState>(EMPTY_HISTORY);
  let transactionDepth = 0;
  let transactionStart: PlaylistConfig | null = null;
  let lastPushAt = 0;
  let lastCoalesceKey: string | undefined;
  let lastStructuralSig: string | null = null;

  const resetCoalesce = (playlist: PlaylistConfig | null) => {
    lastPushAt = 0;
    lastCoalesceKey = undefined;
    lastStructuralSig = playlist ? structuralSignature(playlist) : null;
  };

  return {
    subscribe: store.subscribe,
    getSnapshot: store.getSnapshot,
    get canUndo() {
      return store.getSnapshot().canUndo;
    },
    get canRedo() {
      return store.getSnapshot().canRedo;
    },
    pushSnapshot(playlist: PlaylistConfig, coalesceKey?: string) {
      const current = store.getSnapshot();
      if (transactionDepth > 0) {
        if (transactionStart === null) {
          transactionStart = current.present ? clonePlaylist(current.present) : clonePlaylist(playlist);
        }
        store.set(createState(current.past, playlist, current.future, maxEntries));
        return;
      }
      if (current.present === null) {
        const cloned = clonePlaylist(playlist);
        resetCoalesce(cloned);
        store.set(createState([], cloned, [], maxEntries));
        return;
      }
      if (equalPlaylistValue(current.present, playlist)) {
        return;
      }
      const now = Date.now();
      const nextSig = structuralSignature(playlist);
      const canCoalesce =
        coalesceWindowMs > 0 &&
        current.past.length > 0 &&
        lastPushAt > 0 &&
        now - lastPushAt <= coalesceWindowMs &&
        nextSig === lastStructuralSig &&
        (coalesceKey === undefined || coalesceKey === lastCoalesceKey);

      if (canCoalesce) {
        lastPushAt = now;
        store.set(createState(current.past, playlist, [], maxEntries));
        return;
      }

      const snapshotForPast = clonePlaylist(current.present);
      lastPushAt = now;
      lastCoalesceKey = coalesceKey;
      lastStructuralSig = nextSig;
      store.set(createState([...current.past, snapshotForPast], playlist, [], maxEntries));
    },
    replacePresent(playlist: PlaylistConfig) {
      const cloned = clonePlaylist(playlist);
      const current = store.getSnapshot();
      resetCoalesce(cloned);
      store.set(createState(current.past, cloned, current.future, maxEntries));
    },
    beginTransaction() {
      if (transactionDepth === 0) {
        const present = store.getSnapshot().present;
        transactionStart = present ? clonePlaylist(present) : null;
        lastPushAt = 0;
        lastCoalesceKey = undefined;
      }
      transactionDepth += 1;
    },
    commitTransaction() {
      if (transactionDepth <= 0) return;
      transactionDepth -= 1;
      if (transactionDepth > 0) return;
      const start = transactionStart;
      transactionStart = null;
      const current = store.getSnapshot();
      resetCoalesce(current.present);
      if (start && current.present && !equalPlaylistValue(start, current.present)) {
        store.set(createState([...current.past, start], clonePlaylist(current.present), [], maxEntries));
      }
    },
    undo(): PlaylistConfig | null {
      transactionDepth = 0;
      transactionStart = null;
      const current = store.getSnapshot();
      if (current.past.length === 0 || current.present === null) return null;
      const previous = current.past[current.past.length - 1];
      const nextPast = current.past.slice(0, -1);
      const nextFuture = [clonePlaylist(current.present), ...current.future];
      resetCoalesce(previous);
      store.set(createState(nextPast, previous, nextFuture, maxEntries));
      return clonePlaylist(previous);
    },
    redo(): PlaylistConfig | null {
      transactionDepth = 0;
      transactionStart = null;
      const current = store.getSnapshot();
      if (current.future.length === 0 || current.present === null) return null;
      const next = current.future[0];
      const nextPast = [...current.past, clonePlaylist(current.present)];
      const nextFuture = current.future.slice(1);
      resetCoalesce(next);
      store.set(createState(nextPast, next, nextFuture, maxEntries));
      return clonePlaylist(next);
    },
    clear() {
      transactionDepth = 0;
      transactionStart = null;
      resetCoalesce(null);
      store.set(EMPTY_HISTORY);
    },
  };
}

export type HistoryStore = ReturnType<typeof createHistoryStore>;
