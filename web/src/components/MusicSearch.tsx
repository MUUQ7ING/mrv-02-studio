import { CandidatePicker } from './CandidatePicker';
import { Icon } from './ui/Icon';
import { IconKey } from './ui/IconKey';
import { useEffect, useRef, useState } from 'react';
import { fetchNeteaseCoverApi, resolveMusicLinkApi, searchMusicSongs } from '../api/client';
import { useStudioStore } from '../state/useStudioStore';
import type { MusicSearchProvider, MusicSongMatch, SongItem } from '../types/studio';
import { getDirectVideoUrl, songSearchQuery } from '../utils/songSearch';
import { SafeImage } from './ui/SafeImage';
import { Segmented } from './ui/Segmented';
import { TactileButton } from './ui/TactileButton';

function CandidateCover({ match, provider }: { match: MusicSongMatch; provider: MusicSearchProvider }) {
  const [cover, setCover] = useState<string>();
  useEffect(() => {
    if (match.cover_url || provider !== 'netease') return;
    const controller = new AbortController();
    void fetchNeteaseCoverApi(match.id, controller.signal).then(result => {
      if (!controller.signal.aborted) setCover(result.cover_url);
    }).catch(() => {});
    return () => controller.abort();
  }, [match.cover_url, match.id, provider]);

  return <SafeImage src={match.cover_url || cover} alt={`${match.title} 封面`} fallback={<span>—</span>} />;
}

export function MusicSearch({ song, onBound, autoFocus = false }: { song: SongItem; onBound?: () => void; autoFocus?: boolean }) {
  const { bindMusicSong } = useStudioStore();
  const [provider, setProvider] = useState<MusicSearchProvider>(song.qq_music_id ? 'qq_music' : 'netease');
  const [query, setQuery] = useState<string>();
  const [result, setResult] = useState<{ song: SongItem; matches: MusicSongMatch[]; provider: MusicSearchProvider }>();
  const [loading, setLoading] = useState(false);
  const [binding, setBinding] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const keyword = query ?? songSearchQuery(song).slice(0, 160);

  const musicUrl = getDirectVideoUrl(keyword);

  useEffect(() => () => request.current?.abort(), []);

  const search = async () => {
    const text = keyword.trim();
    if (!text || binding) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setResult(undefined);
    setError('');
    setLoading(true);
    try {
      if (musicUrl) {
        const resolved = await resolveMusicLinkApi(musicUrl, controller.signal);
        if (!controller.signal.aborted) {
          setProvider(resolved.provider);
          setResult({ song, matches: [resolved.song], provider: resolved.provider });
        }
      } else {
        if (text.length > 160) throw new Error('搜索关键词请控制在 160 字以内');
        const { songs } = await searchMusicSongs(provider, text, controller.signal);
        if (!controller.signal.aborted) setResult({ song, matches: songs, provider });
      }
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : '歌曲搜索失败');
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  };

  const bind = async (match: MusicSongMatch) => {
    if (!result || binding) return;
    setBinding(true);
    const controller = new AbortController();
    request.current = controller;
    try {
      const coverUrl = match.cover_url || (result.provider === 'netease' ? (await fetchNeteaseCoverApi(match.id, controller.signal).catch(() => null))?.cover_url : undefined);
      if (controller.signal.aborted) return;
      const saved = await bindMusicSong(result.provider, { ...match, cover_url: coverUrl }, result.song);
      if (saved) {
        setResult(undefined);
        onBound?.();
      }
    } finally {
      if (!controller.signal.aborted) setBinding(false);
    }
  };

  return (
    <div className="music-search" data-testid="music-search">
      <Segmented<MusicSearchProvider>
        value={provider}
        options={[
          { value: 'netease', label: 'NETEASE', tooltip: '在网易云音乐中搜索' },
          { value: 'qq_music', label: 'QQ', tooltip: '在 QQ 音乐中搜索' },
        ]}
        onChange={next => {
          if (binding || next === provider) return;
          request.current?.abort();
          setProvider(next);
          setResult(undefined);
          setError('');
          setLoading(false);
        }}
      />
      <form className="netease-search-form" onSubmit={event => { event.preventDefault(); void search(); }}>
        <input
          type="search"
          autoFocus={autoFocus}
          className="te-input"
          aria-label="音乐搜索关键词"
          placeholder="歌名或艺人"
          value={keyword}
          maxLength={160}
          onChange={event => setQuery(event.target.value)}
        />
        <TactileButton
          size="xs"
          type="submit"
          aria-label={musicUrl ? '解析音乐链接' : '搜索歌曲'}
          title={musicUrl ? '解析该音乐链接并绑定曲目' : '按关键词搜索歌曲'}
          disabled={loading || binding || !keyword.trim()}
        >
          <Icon name={musicUrl ? 'link' : 'search'} size={15} />
        </TactileButton>
      </form>
      {loading && <p className="netease-search-message" role="status">正在搜索…</p>}
      {error && <p className="netease-search-message" role="alert">{error}</p>}
      {result && (result.matches.length ? (
        <CandidatePicker
          items={result.matches}
          label="音乐搜索结果"
          kind="music"
          summarize={match => ({
            id: match.id,
            title: match.title,
            image: match.cover_url,
            caption: match.artist,
            detail: [match.artist, match.album].filter(Boolean).join(' · '),
          })}
          detailImage={match => <CandidateCover key={match.id} match={match} provider={result.provider} />}
          actions={match => (
            <IconKey
              icon={binding ? 'clock' : 'bind'}
              size="xs"
              label={`绑定 ${match.title}`}
              disabled={binding}
              onClick={() => void bind(match)}
            />
          )}
        />
      ) : <p className="netease-search-message" role="status">没有找到匹配歌曲，试试加上艺人名。</p>)}
    </div>
  );
}
