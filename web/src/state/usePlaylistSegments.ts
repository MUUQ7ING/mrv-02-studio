import { useMemo } from 'react';
import { expandPlaylistSegments, type ExpandedSegment } from '../../../remotion/src/utils/segments';
import type { PlaylistConfig } from '../types/studio';
import { useStudioStore } from './useStudioStore';

const segmentCache = new WeakMap<PlaylistConfig, Map<number, ExpandedSegment[]>>();

export function getCachedPlaylistSegments(playlist: PlaylistConfig, fps?: number): ExpandedSegment[] {
  const resolvedFps = Math.max(1, Number(fps || playlist.fps || 60));
  let byFps = segmentCache.get(playlist);
  if (!byFps) {
    byFps = new Map();
    segmentCache.set(playlist, byFps);
  }
  let cached = byFps.get(resolvedFps);
  if (!cached) {
    cached = expandPlaylistSegments(playlist, resolvedFps);
    byFps.set(resolvedFps, cached);
  }
  return cached;
}

export function usePlaylistSegments(fps?: number): ExpandedSegment[] {
  const { playlist } = useStudioStore();
  const resolvedFps = Math.max(1, Number(fps || playlist.fps || 60));
  return useMemo(() => getCachedPlaylistSegments(playlist, resolvedFps), [playlist, resolvedFps]);
}
