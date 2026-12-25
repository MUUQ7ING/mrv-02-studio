import base64
import binascii
from html import unescape
import re

import requests

from backend import music_search


def _search_song_matches(query: str, limit: int) -> list[dict[str, str]]:
    try:
        response = requests.get(
            "https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp",
            params={"w": query, "p": 1, "n": limit, "format": "json", "platform": "yqq"},
            headers={"Referer": "https://y.qq.com/"},
            timeout=10,
        )
        response.raise_for_status()
        result = response.json()
        if result["code"] != 0:
            raise ValueError("QQ Music search failed")
        tracks = result["data"]["song"]["list"]
    except (requests.RequestException, KeyError, TypeError, ValueError) as exc:
        raise RuntimeError("QQ 音乐搜索暂不可用，请稍后重试") from exc

    matches = []
    for track in tracks:
        mid = track.get("songmid") or ""
        if not re.fullmatch(r"[A-Za-z0-9]+", mid) or not track.get("songname"):
            continue
        album_mid = track.get("albummid") or ""
        cover_url = (
            f"https://y.gtimg.cn/music/photo_new/T002R300x300M000{album_mid}.jpg"
            if re.fullmatch(r"[A-Za-z0-9]+", album_mid) else ""
        )
        matches.append({
            "id": mid,
            "title": track["songname"],
            "artist": " / ".join(singer["name"] for singer in track.get("singer", []) if singer.get("name")),
            "album": track.get("albumname") or "",
            "cover_url": cover_url,
        })
    return matches


def search_songs(query: str) -> list[dict[str, str]]:
    return music_search.search(query, _search_song_matches)


def fetch_lyrics(song_mid: str) -> tuple[str, str]:
    def decode(value: str) -> str:
        if value and "[" not in value:
            try:
                value = base64.b64decode(value, validate=True).decode("utf-8")
            except (binascii.Error, UnicodeError):
                return ""
        return unescape(value)

    try:
        response = requests.get(
            "https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg",
            params={"songmid": song_mid, "format": "json", "nobase64": 1},
            headers={"Referer": "https://y.qq.com/"},
            timeout=10,
        )
        response.raise_for_status()
        payload = response.json()
        if payload.get("code") == 0:
            return decode(payload.get("lyric") or ""), decode(payload.get("trans") or "")
    except (requests.RequestException, ValueError, TypeError, AttributeError):
        pass
    return "", ""


def get_song(song_id: str) -> dict[str, str] | None:
    try:
        response = requests.get(
            "https://c.y.qq.com/v8/fcg-bin/fcg_play_single_song.fcg",
            params={"songid" if song_id.isdecimal() else "songmid": song_id, "format": "json"},
            headers={"Referer": "https://y.qq.com/"},
            timeout=10,
        )
        response.raise_for_status()
        payload = response.json()
    except (requests.RequestException, ValueError) as exc:
        raise RuntimeError("QQ 音乐歌曲资料暂不可用，请稍后重试") from exc

    for track in payload.get("data") or []:
        mid = track.get("mid") or ""
        if song_id not in (mid, str(track.get("id"))) or not mid:
            continue
        album = track.get("album") or {}
        album_mid = album.get("mid") or ""
        return {
            "id": mid,
            "title": track.get("title") or track.get("name") or "",
            "artist": " / ".join(singer["name"] for singer in track.get("singer", []) if singer.get("name")),
            "album": album.get("title") or album.get("name") or "",
            "cover_url": (
                f"https://y.gtimg.cn/music/photo_new/T002R300x300M000{album_mid}.jpg"
                if re.fullmatch(r"[A-Za-z0-9]+", album_mid) else ""
            ),
        }
    return None
