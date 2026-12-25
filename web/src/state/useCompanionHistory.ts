import { useCallback, useEffect, useRef, useState } from 'react';
import type { FxEdit } from './fxPreset';
import type { HudDraft } from './hudPreset';
import { DEFAULT_COALESCE_WINDOW_MS, MAX_HISTORY_ENTRIES, type HistoryState } from './historyStore';

export interface DraftSnapshot {
  fx: Map<symbol, FxEdit>;
  hud: Map<symbol | null, HudDraft>;
}

type TimelineEntry =
  | { kind: 'playlist' }
  | {
      kind: 'draft';
      before: DraftSnapshot;
      after: DraftSnapshot;
      coalesceKey?: string;
      at: number;
    };

function cloneValue<T>(value: T): T {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T);
}

function cloneFxMap(map: Map<symbol, FxEdit>): Map<symbol, FxEdit> {
  const next = new Map<symbol, FxEdit>();
  for (const [key, value] of map.entries()) {
    next.set(key, {
      selection: value.selection,
      preset: cloneValue(value.preset),
    });
  }
  return next;
}

function cloneHudMap(map: Map<symbol | null, HudDraft>): Map<symbol | null, HudDraft> {
  const next = new Map<symbol | null, HudDraft>();
  for (const [key, value] of map.entries()) {
    next.set(key, {
      scope: value.scope,
      songToken: value.songToken,
      params: cloneValue(value.params),
    });
  }
  return next;
}

function snapshotDrafts(fx: Map<symbol, FxEdit>, hud: Map<symbol | null, HudDraft>): DraftSnapshot {
  return {
    fx: cloneFxMap(fx),
    hud: cloneHudMap(hud),
  };
}

function snapshotsEqual(a: DraftSnapshot, b: DraftSnapshot): boolean {
  if (a.fx.size !== b.fx.size || a.hud.size !== b.hud.size) return false;
  for (const [key, valA] of a.fx.entries()) {
    const valB = b.fx.get(key);
    if (!valB || JSON.stringify(valA.preset) !== JSON.stringify(valB.preset)) return false;
  }
  for (const [key, valA] of a.hud.entries()) {
    const valB = b.hud.get(key);
    if (!valB || valA.scope !== valB.scope || JSON.stringify(valA.params) !== JSON.stringify(valB.params)) {
      return false;
    }
  }
  return true;
}

function trimPast(entries: TimelineEntry[]): TimelineEntry[] {
  return entries.length > MAX_HISTORY_ENTRIES
    ? entries.slice(entries.length - MAX_HISTORY_ENTRIES)
    : entries;
}

export function useUnifiedHistory({
  historyState,
  playlistUndo,
  playlistRedo,
  fxDrafts,
  hudDrafts,
  setFxDrafts,
  setHudDrafts,
}: {
  historyState: HistoryState;
  playlistUndo: () => void;
  playlistRedo: () => void;
  fxDrafts: Map<symbol, FxEdit>;
  hudDrafts: Map<symbol | null, HudDraft>;
  setFxDrafts: React.Dispatch<React.SetStateAction<Map<symbol, FxEdit>>>;
  setHudDrafts: React.Dispatch<React.SetStateAction<Map<symbol | null, HudDraft>>>;
}) {
  const [timeline, setTimeline] = useState<{ past: TimelineEntry[]; future: TimelineEntry[] }>({
    past: [],
    future: [],
  });

  const fxDraftsRef = useRef(fxDrafts);
  fxDraftsRef.current = fxDrafts;
  const hudDraftsRef = useRef(hudDrafts);
  hudDraftsRef.current = hudDrafts;
  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  const isReplayingPlaylistRef = useRef(false);
  const txDepthRef = useRef(0);
  const txStartRef = useRef<DraftSnapshot | null>(null);
  const txDirtyRef = useRef(false);
  const prevHistoryRef = useRef<{
    pastLen: number;
    futureLen: number;
    present: HistoryState['present'];
  }>({
    pastLen: historyState.past.length,
    futureLen: historyState.future.length,
    present: historyState.present,
  });

  // Synchronize external playlist history pushes / resets into the unified timeline.
  useEffect(() => {
    const prev = prevHistoryRef.current;
    const nextPastLen = historyState.past.length;
    const nextFutureLen = historyState.future.length;
    const nextPresent = historyState.present;
    prevHistoryRef.current = {
      pastLen: nextPastLen,
      futureLen: nextFutureLen,
      present: nextPresent,
    };

    if (isReplayingPlaylistRef.current) {
      isReplayingPlaylistRef.current = false;
      return;
    }

    // Project switch / reload clears playlist history: clear draft timeline too.
    if (nextPastLen === 0 && nextFutureLen === 0 && (prev.pastLen > 0 || prev.futureLen > 0)) {
      setTimeline({ past: [], future: [] });
      return;
    }

    // A new playlist snapshot was pushed (including coalesced edits when pastLen stays equal but future clears).
    if (nextPastLen > prev.pastLen) {
      const added = nextPastLen - prev.pastLen;
      setTimeline((cur) => {
        const nextPast = [...cur.past];
        for (let i = 0; i < added; i += 1) {
          nextPast.push({ kind: 'playlist' });
        }
        return { past: trimPast(nextPast), future: [] };
      });
    } else if (nextPresent !== prev.present && nextFutureLen === 0 && prev.futureLen > 0) {
      setTimeline((cur) => ({ past: cur.past, future: [] }));
    }
  }, [historyState.future.length, historyState.past.length, historyState.present]);

  const beginDraftTransaction = useCallback(() => {
    if (txDepthRef.current === 0) {
      txStartRef.current = snapshotDrafts(fxDraftsRef.current, hudDraftsRef.current);
      txDirtyRef.current = false;
    }
    txDepthRef.current += 1;
  }, []);

  const commitDraftTransaction = useCallback(() => {
    if (txDepthRef.current === 0) return;
    txDepthRef.current -= 1;
    if (txDepthRef.current > 0) return;
    const before = txStartRef.current;
    const dirty = txDirtyRef.current;
    txStartRef.current = null;
    txDirtyRef.current = false;
    if (!dirty || !before) return;
    const after = snapshotDrafts(fxDraftsRef.current, hudDraftsRef.current);
    if (snapshotsEqual(before, after)) return;
    const now = Date.now();
    setTimeline((cur) => ({
      past: trimPast([...cur.past, { kind: 'draft', before, after, at: now }]),
      future: [],
    }));
  }, []);

  const recordDraftChange = useCallback(
    (
      beforeFx: Map<symbol, FxEdit>,
      beforeHud: Map<symbol | null, HudDraft>,
      afterFx: Map<symbol, FxEdit>,
      afterHud: Map<symbol | null, HudDraft>,
      coalesceKey?: string,
    ) => {
      if (txDepthRef.current > 0) {
        if (txStartRef.current === null) {
          txStartRef.current = snapshotDrafts(beforeFx, beforeHud);
        }
        txDirtyRef.current = true;
        return;
      }
      const before = snapshotDrafts(beforeFx, beforeHud);
      const after = snapshotDrafts(afterFx, afterHud);
      if (snapshotsEqual(before, after)) return;
      const now = Date.now();
      setTimeline((cur) => {
        const last = cur.past[cur.past.length - 1];
        if (
          coalesceKey !== undefined &&
          last &&
          last.kind === 'draft' &&
          last.coalesceKey === coalesceKey &&
          now - last.at <= DEFAULT_COALESCE_WINDOW_MS
        ) {
          const merged: TimelineEntry = {
            ...last,
            after,
            at: now,
          };
          return {
            past: [...cur.past.slice(0, -1), merged],
            future: [],
          };
        }
        return {
          past: trimPast([...cur.past, { kind: 'draft', before, after, coalesceKey, at: now }]),
          future: [],
        };
      });
    },
    [],
  );

  // Called when companion drafts are committed into playlist (Apply or Save):
  // prune draft entries so Undoing immediately reverts the committed playlist change
  // instead of resurrecting pre-apply drafts.
  const pruneDraftHistory = useCallback((keyPrefix?: string) => {
    setTimeline((cur) => ({
      past: cur.past.filter(
        (entry) =>
          entry.kind === 'playlist' ||
          (keyPrefix !== undefined && entry.coalesceKey !== undefined && !entry.coalesceKey.startsWith(keyPrefix)),
      ),
      future: [],
    }));
  }, []);

  const canUndo = timeline.past.length > 0 || historyState.canUndo;
  const canRedo = timeline.future.length > 0 || historyState.canRedo;

  const undo = useCallback(() => {
    const cur = timelineRef.current;
    if (cur.past.length === 0) {
      if (historyState.canUndo) {
        isReplayingPlaylistRef.current = true;
        playlistUndo();
        if (fxDraftsRef.current.size > 0) setFxDrafts(new Map());
        if (hudDraftsRef.current.size > 0) setHudDrafts(new Map());
      }
      return;
    }

    const entry = cur.past[cur.past.length - 1];
    const nextPast = cur.past.slice(0, -1);
    const nextFuture = [entry, ...cur.future];
    timelineRef.current = { past: nextPast, future: nextFuture };
    setTimeline({ past: nextPast, future: nextFuture });

    if (entry.kind === 'draft') {
      setFxDrafts(cloneFxMap(entry.before.fx));
      setHudDrafts(cloneHudMap(entry.before.hud));
    } else {
      isReplayingPlaylistRef.current = true;
      playlistUndo();
    }
  }, [historyState.canUndo, playlistUndo, setFxDrafts, setHudDrafts]);

  const redo = useCallback(() => {
    const cur = timelineRef.current;
    if (cur.future.length === 0) {
      if (historyState.canRedo) {
        isReplayingPlaylistRef.current = true;
        playlistRedo();
      }
      return;
    }

    const entry = cur.future[0];
    const nextFuture = cur.future.slice(1);
    const nextPast = trimPast([...cur.past, entry]);
    timelineRef.current = { past: nextPast, future: nextFuture };
    setTimeline({ past: nextPast, future: nextFuture });

    if (entry.kind === 'draft') {
      setFxDrafts(cloneFxMap(entry.after.fx));
      setHudDrafts(cloneHudMap(entry.after.hud));
    } else {
      isReplayingPlaylistRef.current = true;
      playlistRedo();
    }
  }, [historyState.canRedo, playlistRedo, setFxDrafts, setHudDrafts]);

  return {
    canUndo,
    canRedo,
    undo,
    redo,
    recordDraftChange,
    pruneDraftHistory,
    beginDraftTransaction,
    commitDraftTransaction,
  };
}
