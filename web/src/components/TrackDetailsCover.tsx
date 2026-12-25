import { useEffect, useState } from 'react';
import { fetchNeteaseCoverApi } from '../api/client';
import type { SongItem } from '../types/studio';
import { coverSrc } from '../utils/time';
import { SafeImage } from './ui/SafeImage';

export function TrackDetailsCover({ song }: { song: SongItem }) {
  const savedCover = coverSrc(song);
  const songId = song.qq_music_id ? '' : song.netease_id;
  const [lookup, setLookup] = useState<{ songId: string; url: string } | null>(null);

  useEffect(() => {
    if (savedCover || !songId) return;
    const controller = new AbortController();
    void fetchNeteaseCoverApi(songId, controller.signal).then(({ cover_url }) => {
      if (!controller.signal.aborted) setLookup({ songId, url: cover_url });
    }).catch(() => {});
    return () => controller.abort();
  }, [savedCover, songId]);

  return (
    <SafeImage
      src={savedCover || (lookup?.songId === songId ? lookup.url : '')}
      alt={`${song.title} 封面`}
      fallback={<span>1:1 COVER</span>}
    />
  );
}
