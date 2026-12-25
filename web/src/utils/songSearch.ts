export const UNTITLED_SONG = '未命名曲目';
export const UNKNOWN_ARTIST = '未知歌手';

export function songSearchQuery(song: { title: string; artist: string }) {
  const title = song.title.trim();
  const artist = song.artist.trim();
  if (!title || title === UNTITLED_SONG) return '';
  return artist && artist !== UNKNOWN_ARTIST ? `${title} ${artist}` : title;
}

export function getDirectVideoUrl(value: string): string {
  const text = value.trim();
  if (!/^https?:\/\//i.test(text) || /\s/.test(text)) return '';
  try {
    return new URL(text).hostname ? text : '';
  } catch {
    return '';
  }
}
