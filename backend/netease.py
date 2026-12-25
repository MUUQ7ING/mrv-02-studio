"""
netease.py — Parse NetEase Cloud Music (网易云音乐) playlists into playlist.json

Usage:
    python netease.py "https://music.163.com/playlist?id=3778678"
    python netease.py "3778678" --limit 5
    python netease.py "分享歌单... https://163cn.tv/abc" --duration 45 --append
"""

import argparse
import json
import os
import re
import sys
from pathlib import Path
from typing import NamedTuple
from urllib.parse import urlparse
import requests

from backend import http_client
from backend import music_search
from backend.logging_setup import get_logger
from backend.schema import DEFAULT_PLAYLIST_PATH, save_playlist as save_playlist_model

_LOGGER = get_logger("netease")

PLAYLIST_FILE = str(DEFAULT_PLAYLIST_PATH)
MAX_PLAYLIST_TRACKS = 500

HEADERS = http_client.NETEASE_HEADERS


def extract_playlist_id(text_or_url: str) -> str | None:
    """Extract NetEase playlist ID from URL, share text, or pure ID string."""
    text = text_or_url.strip()

    if text.isdigit():
        return text

    url_match = re.search(r"https?://[^\s]+", text)
    url = url_match.group(0) if url_match else text

    parsed = urlparse(url)
    if parsed.scheme in {"http", "https"} and (parsed.hostname or "").lower() in {
        "163cn.tv",
        "163.lu",
        "y.music.163.com",
    }:
        try:
            resp = http_client.head(url, headers=HEADERS, allow_redirects=True, timeout=8)
            url = resp.url
        except Exception:
            pass

    m = re.search(r"playlist[/?].*?id=(\d+)", url)
    if m:
        return m.group(1)

    m = re.search(r"id=(\d+)", url)
    if m:
        return m.group(1)

    return None


def _fetch_song_details_by_ids(track_ids: list[int], cookies: dict | None = None) -> dict[int, dict]:
    by_id: dict[int, dict] = {}
    url = "https://music.163.com/api/v3/song/detail"
    for offset in range(0, len(track_ids), 200):
        chunk = track_ids[offset:offset + 200]
        if not chunk:
            continue
        payload = json.dumps([{"id": tid} for tid in chunk], separators=(",", ":"))
        try:
            resp = http_client.post(url, data={"c": payload}, headers=HEADERS, cookies=cookies, timeout=12)
            data = resp.json()
            for song in data.get("songs") or []:
                if isinstance(song, dict) and song.get("id") is not None:
                    by_id[int(song["id"])] = song
        except Exception as e:
            _LOGGER.warning("NetEase song detail batch failed: %s", e)
    return by_id


def _hydrate_playlist_tracks(
    tracks: list[dict],
    track_ids_raw: list[dict] | None,
    limit: int,
    cookies: dict | None,
) -> list[dict]:
    all_ids: list[int] = []
    for item in track_ids_raw or []:
        if isinstance(item, dict) and item.get("id") is not None:
            all_ids.append(int(item["id"]))
        elif isinstance(item, int):
            all_ids.append(item)
    if not all_ids:
        return tracks
    target_ids = all_ids[:limit if limit > 0 else MAX_PLAYLIST_TRACKS]
    existing_by_id: dict[int, dict] = {}
    for t in tracks:
        if isinstance(t, dict) and t.get("id") is not None:
            existing_by_id[int(t["id"])] = t
    missing_ids = [tid for tid in target_ids if tid not in existing_by_id]
    if missing_ids:
        existing_by_id.update(_fetch_song_details_by_ids(missing_ids, cookies=cookies))
    hydrated = [existing_by_id[tid] for tid in target_ids if tid in existing_by_id]
    return hydrated or tracks


def fetch_playlist_data(playlist_id: str, limit: int = 0) -> dict:
    cookies = None
    v6_url = "https://music.163.com/api/v6/playlist/detail"
    try:
        resp = http_client.post(
            v6_url,
            data={"id": playlist_id, "n": 100000, "s": 8},
            headers=HEADERS,
            cookies=cookies,
            timeout=10,
        )
        data = resp.json()
        if data.get("code") == 200 and data.get("playlist"):
            pl = data["playlist"]
            tracks = _hydrate_playlist_tracks(
                pl.get("tracks") or [],
                pl.get("trackIds"),
                limit=limit,
                cookies=cookies,
            )
            return {
                "name": pl.get("name", "网易云歌单"),
                "description": pl.get("description", ""),
                "tracks": tracks,
            }
    except Exception as e:
        _LOGGER.warning("NetEase playlist API v6 failed: %s", e)

    url1 = f"https://music.163.com/api/playlist/detail?id={playlist_id}"
    try:
        resp = http_client.get(url1, headers=HEADERS, cookies=cookies, timeout=10)
        data = resp.json()
        if data.get("code") == 200 and data.get("result"):
            res = data["result"]
            tracks = _hydrate_playlist_tracks(
                res.get("tracks") or [],
                res.get("trackIds"),
                limit=limit,
                cookies=cookies,
            )
            return {
                "name": res.get("name", "网易云歌单"),
                "description": res.get("description", ""),
                "tracks": tracks,
            }
    except Exception as e:
        _LOGGER.warning("NetEase playlist API v1 fallback failed: %s", e)

    url2 = f"https://music.163.com/api/v1/playlist/detail?id={playlist_id}"
    try:
        resp = http_client.get(url2, headers=HEADERS, cookies=cookies, timeout=10)
        data = resp.json()
        if data.get("code") == 200 and data.get("playlist"):
            pl = data["playlist"]
            tracks = _hydrate_playlist_tracks(
                pl.get("tracks") or [],
                pl.get("trackIds"),
                limit=limit,
                cookies=cookies,
            )
            return {
                "name": pl.get("name", "网易云歌单"),
                "description": pl.get("description", ""),
                "tracks": tracks,
            }
    except Exception as e:
        _LOGGER.error("NetEase playlist API v2 fallback failed: %s", e)

    raise RuntimeError(f"无法获取网易云歌单 (ID: {playlist_id}) 的数据，请检查网络或歌单是否为公开。")


def format_seconds(seconds: float) -> str:
    """Format seconds into MM:SS string."""
    m = int(seconds) // 60
    s = int(seconds) % 60
    return f"{m}:{s:02d}"


def parse_time_str(value: str | float | int) -> float:
    """Parse 'MM:SS', 'HH:MM:SS', or numeric seconds into float seconds."""
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value or "0").strip()
    if not text:
        return 0.0
    parts = text.split(":")
    try:
        if len(parts) == 1:
            return float(parts[0])
        if len(parts) == 2:
            return float(parts[0]) * 60 + float(parts[1])
        if len(parts) == 3:
            return float(parts[0]) * 3600 + float(parts[1]) * 60 + float(parts[2])
    except ValueError:
        return 0.0
    return 0.0


def convert_tracks_to_songs(
    tracks: list[dict],
    limit: int = 10,
    default_start: str = "0:45",
    clip_duration: float = 45.0,
) -> list[dict]:
    """Convert NetEase tracks to playlist.json song structures."""
    songs = []
    selected = tracks[:limit] if limit > 0 else tracks

    start_sec = parse_time_str(default_start)

    for t in selected:
        title = (t.get("name") or "").strip()
        raw_artists = t.get("artists") or t.get("ar") or []
        artists_list = [(a.get("name") or "").strip() for a in raw_artists if isinstance(a, dict)]
        artist = " / ".join(filter(None, artists_list)) or "未知艺人"
        album_obj = t.get("album") or t.get("al") or {}
        album = (album_obj.get("name") or "").strip()
        cover_url = (album_obj.get("picUrl") or "").strip()

        dur_ms = t.get("duration") or t.get("dt") or 0
        dur_sec = dur_ms / 1000.0 if dur_ms > 0 else 240.0

        cur_start = start_sec
        if cur_start + clip_duration > dur_sec:
            cur_start = max(0.0, dur_sec - clip_duration)
        cur_end = cur_start + clip_duration

        songs.append({
            "title": title,
            "artist": artist,
            "album": album,
            "netease_id": str(t.get("id", "") or ""),
            "cover_url": cover_url,
            "youtube_url": "",
            "start": format_seconds(cur_start),
            "end": format_seconds(cur_end),
            "file_path": "",
            "template": "annual",
            "reason": "",
        })

    return songs


NETEASE_PLACEHOLDER_PIC = "5639395138885805"


def _search_netease_tracks(query: str, limit: int) -> list[dict]:
    try:
        response = http_client.post(
            "https://music.163.com/api/cloudsearch/pc",
            data={"s": query, "type": 1, "limit": limit, "offset": 0},
            headers=HEADERS,
            timeout=10,
        )
        response.raise_for_status()
        payload = response.json()
    except (requests.RequestException, ValueError) as exc:
        raise RuntimeError("网易云音乐搜索暂不可用，请稍后重试") from exc

    if not isinstance(payload, dict) or payload.get("code") != 200:
        raise RuntimeError("网易云音乐搜索暂不可用，请稍后重试")
    result = payload.get("result")
    tracks = result.get("songs") if isinstance(result, dict) else None
    return [track for track in tracks if isinstance(track, dict)] if isinstance(tracks, list) else []


def _track_search_matches(track: dict) -> list[dict[str, str]]:
    matches = []
    original = track.get("originSongSimpleData")
    sources = [(track, "artists", "album")]
    if isinstance(original, dict):
        sources.append((original, "artists", "albumMeta"))
    for source, artist_key, album_key in sources:
        song_id = str(source.get("id") or source.get("songId") or "")
        title = (source.get("name") or "").strip()
        if not song_id.isdecimal() or not title:
            continue
        artists = [
            (artist.get("name") or "").strip()
            for artist in source.get(artist_key) or source.get("ar") or []
            if isinstance(artist, dict)
        ]
        album = source.get(album_key) or source.get("al") or {}
        match = {
            "id": song_id,
            "title": title,
            "artist": " / ".join(filter(None, artists)),
            "album": (album.get("name") or "").strip() if isinstance(album, dict) else "",
        }
        if isinstance(album, dict):
            cover_url = album.get("picUrl") or album.get("coverUrl")
            if isinstance(cover_url, str) and cover_url.startswith(("https://", "http://")) and NETEASE_PLACEHOLDER_PIC not in cover_url:
                match["cover_url"] = cover_url
        matches.append(match)
    return matches


def _search_song_matches(query: str, limit: int) -> list[dict[str, str]]:
    return [match for track in _search_netease_tracks(query, limit) for match in _track_search_matches(track)]


def search_netease_songs(query: str, limit: int = 8) -> list[dict[str, str]]:
    return music_search.search(query, _search_song_matches, limit)


def get_song(song_id: str) -> dict[str, str] | None:
    try:
        response = http_client.get(
            "https://music.163.com/api/song/detail/",
            params={"id": song_id, "ids": f"[{song_id}]"},
            headers=HEADERS,
            timeout=10,
        )
        response.raise_for_status()
        songs = response.json().get("songs") or []
    except (requests.RequestException, ValueError) as exc:
        raise RuntimeError("网易云歌曲资料暂不可用，请稍后重试") from exc
    return next((match for song in songs for match in _track_search_matches(song)
                 if match["id"] == song_id), None)


def fetch_song_cover_url(song_id: int | str) -> str | None:
    """Fetch official album cover URL for a NetEase song ID via song/detail."""
    try:
        resp = http_client.get(
            "https://music.163.com/api/song/detail/",
            params={"id": str(song_id), "ids": f"[{song_id}]"},
            headers=HEADERS,
            timeout=10,
        )
        resp.raise_for_status()
        songs = resp.json().get("songs") or []
        if songs:
            pic_url = ((songs[0].get("album") or {}).get("picUrl") or "").strip()
            if pic_url and NETEASE_PLACEHOLDER_PIC not in pic_url:
                return pic_url
    except Exception:
        pass
    return None


def search_netease_cover_url(
    title: str,
    artist: str = "",
    album: str = "",
) -> str | None:
    """Search NetEase Cloud Music by title/artist/album and return official album picUrl."""
    clean_artist = artist.split("/")[0].split(",")[0].strip()
    queries = []
    if title and clean_artist:
        queries.append(f"{title} {clean_artist}")
    if title:
        queries.append(title)

    for q in queries:
        try:
            songs = _search_netease_tracks(q, 5)
            if not songs:
                continue

            best = songs[0]
            album_lower = album.lower().strip()
            artist_lower = clean_artist.lower()
            for cand in songs:
                c_album = ((cand.get("album") or {}).get("name") or "").lower()
                c_artists = " ".join(
                    a.get("name", "").lower() for a in (cand.get("artists") or [])
                )
                if album_lower and album_lower in c_album:
                    best = cand
                    break
                if artist_lower and artist_lower in c_artists:
                    best = cand
                    break

            pic_url = ((best.get("album") or {}).get("picUrl") or "").strip()
            if pic_url and NETEASE_PLACEHOLDER_PIC not in pic_url:
                return pic_url

            song_id = best.get("id")
            if song_id:
                detail_url = fetch_song_cover_url(song_id)
                if detail_url:
                    return detail_url
        except Exception:
            continue
    return None


def search_netease_song_id(
    title: str,
    artist: str = "",
    album: str = "",
) -> str | None:
    """Search NetEase Cloud Music by title/artist/album and return the best matching song ID."""
    clean_artist = artist.split("/")[0].split(",")[0].strip()
    queries = []
    if title and clean_artist:
        queries.append(f"{title} {clean_artist}")
    if title:
        queries.append(title)

    for q in queries:
        try:
            songs = _search_netease_tracks(q, 5)
            if not songs:
                continue

            best = songs[0]
            album_lower = album.lower().strip()
            artist_lower = clean_artist.lower()
            for cand in songs:
                c_album = ((cand.get("album") or {}).get("name") or "").lower()
                c_artists = " ".join(
                    a.get("name", "").lower() for a in (cand.get("artists") or [])
                )
                if album_lower and album_lower in c_album:
                    best = cand
                    break
                if artist_lower and artist_lower in c_artists:
                    best = cand
                    break

            sid = best.get("id")
            if sid:
                return str(sid)
        except Exception:
            continue
    return None


class NeteaseLyricTracks(NamedTuple):
    original: str = ""
    translation: str = ""
    word_timing: str = ""
    word_translation: str = ""


def fetch_netease_lyric_tracks(song_id: int | str, *, include_word_timing: bool = True) -> NeteaseLyricTracks:
    params = {"id": str(song_id), "lv": -1, "tv": -1}
    if include_word_timing:
        params.update(yv=-1, ytv=-1)
    try:
        resp = http_client.get(
            "https://music.163.com/api/song/lyric",
            params=params,
            headers=HEADERS,
            timeout=10,
        )
        resp.raise_for_status()
        data = resp.json()
        if data.get("code") != 200:
            return NeteaseLyricTracks()
        return NeteaseLyricTracks(*(
            ((data.get(key) or {}).get("lyric") or "").strip()
            for key in ("lrc", "tlyric", "yrc", "ytlrc")
        ))
    except (requests.RequestException, ValueError, AttributeError):
        return NeteaseLyricTracks()


def fetch_netease_lyrics_full(song_id: int | str) -> tuple[str, str, str]:
    """Fetch original LRC, Chinese translation LRC, and YRC word-level lyrics from NetEase."""
    tracks = fetch_netease_lyric_tracks(song_id)
    return tracks.original, tracks.translation, tracks.word_timing


def fetch_netease_lyrics(song_id: int | str) -> tuple[str, str]:
    """Fetch original LRC and Chinese translation LRC from NetEase Cloud Music."""
    orig_lrc, trans_lrc, _ = fetch_netease_lyrics_full(song_id)
    return orig_lrc, trans_lrc


def import_netease_playlist(
    input_str: str,
    limit: int = 0,
    default_start: str = "0:45",
    clip_duration: float = 45.0,
    append: bool = False,
    output_path: Path | str = PLAYLIST_FILE,
) -> tuple[int, str]:
    """
    Main function to fetch NetEase playlist and save to playlist.json.
    Returns (added_count, playlist_name).
    """
    pid = extract_playlist_id(input_str)
    if not pid:
        raise ValueError(f"无法识别网易云歌单链接或 ID: '{input_str}'")

    _LOGGER.info("Fetching NetEase playlist", extra={"playlist_id": pid})
    pl_data = fetch_playlist_data(pid, limit=limit)
    pl_name = pl_data["name"]
    tracks = pl_data["tracks"]

    _LOGGER.info("Fetched NetEase playlist", extra={"playlist_name": pl_name, "track_count": len(tracks)})

    new_songs = convert_tracks_to_songs(
        tracks,
        limit=limit if limit > 0 else MAX_PLAYLIST_TRACKS,
        default_start=default_start,
        clip_duration=clip_duration,
    )

    if os.path.isfile(output_path):
        with open(output_path, "r", encoding="utf-8") as f:
            try:
                config = json.load(f)
            except Exception:
                config = {}
    else:
        config = {}

    if not isinstance(config, dict):
        config = {}

    config.setdefault("_comment", "音乐推荐视频歌单配置 — 由 download.py 下载素材后自动补全 file_path")
    config.setdefault("output_sequence_name", pl_name)
    config.setdefault("resolution", {"width": 1920, "height": 1080})
    config.setdefault("fps", 30)

    if append and "songs" in config and isinstance(config["songs"], list):
        existing_keys = {
            ((s.get("title") or "").strip().lower(), (s.get("artist") or "").strip().lower())
            for s in config["songs"]
            if isinstance(s, dict)
        }
        added = 0
        for song in new_songs:
            key = (song["title"].strip().lower(), song["artist"].strip().lower())
            if key not in existing_keys:
                config["songs"].append(song)
                existing_keys.add(key)
                added += 1
            else:
                _LOGGER.debug("Skipping duplicate track during import: %s", song["title"])
    else:
        config["output_sequence_name"] = pl_name
        config["songs"] = new_songs
        added = len(new_songs)

    save_playlist_model(config, output_path)

    return added, pl_name


def main():
    parser = argparse.ArgumentParser(description="网易云音乐歌单自动解析与配置生成工具")
    parser.add_argument("url", help="网易云歌单链接、分享文本或歌单ID (例如 https://music.163.com/playlist?id=3778678 或 3778678)")
    parser.add_argument("--limit", type=int, default=0, help=f"最多导入歌曲数 (默认 0，导入至多 {MAX_PLAYLIST_TRACKS} 首)")
    parser.add_argument("--start", default="0:45", help="默认片段截取起始时间 (例如 0:45)")
    parser.add_argument("--duration", type=float, default=45.0, help="每个片段默认截取时长 (秒，默认 45)")
    parser.add_argument("--append", action="store_true", help="追加到已有 playlist.json，不覆盖原有歌曲")
    parser.add_argument("--out", default=PLAYLIST_FILE, help="输出文件路径 (默认 playlist.json)")

    args = parser.parse_args()

    try:
        added_count, pl_name = import_netease_playlist(
            input_str=args.url,
            limit=args.limit,
            default_start=args.start,
            clip_duration=args.duration,
            append=args.append,
            output_path=args.out,
        )
        print(f"\n[完成] 成功导入 {added_count} 首歌曲到 {args.out} (歌单: 《{pl_name}》)！")
        print("💡 下一步：你可以打开 playlist.json 调整裁剪时间戳或推荐语，然后运行 python download.py 开始下载素材。")
    except Exception as e:
        print(f"\n[错误] {e}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
