export type IndexOrder = 'asc' | 'desc';

export function resolveDisplayIndex(
  songIndex: number,
  totalSongs: number,
  indexOrder?: IndexOrder,
  explicitDisplayIndex?: number | null,
): number {
  if (typeof explicitDisplayIndex === 'number' && Number.isFinite(explicitDisplayIndex)) {
    return explicitDisplayIndex;
  }
  if (indexOrder === 'desc' && totalSongs > 0) {
    return Math.max(1, totalSongs - songIndex);
  }
  return songIndex + 1;
}

export function formatTrackIndex(n: number): string {
  return String(n).padStart(2, '0');
}
