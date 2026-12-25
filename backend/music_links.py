import re
from urllib.parse import parse_qs, urljoin, urlsplit

import requests

from backend import netease, qq_music
from backend.errors import ApiError


NETEASE_HOSTS = {"music.163.com", "y.music.163.com", "163cn.tv"}
QQ_HOSTS = {"y.qq.com", "i.y.qq.com", "c6.y.qq.com"}


def resolve_song(url: str) -> dict:
    for _ in range(4):
        try:
            parsed = urlsplit(url)
            host = parsed.hostname
            if (
                parsed.scheme not in ("http", "https")
                or parsed.username is not None
                or parsed.port is not None
                or host not in (NETEASE_HOSTS | QQ_HOSTS)
            ):
                raise ValueError
        except ValueError as exc:
            raise ApiError(422, "请输入网易云音乐或 QQ 音乐的单曲链接") from exc

        query = parse_qs(parsed.query)
        if host in NETEASE_HOSTS:
            page = urlsplit(parsed.fragment) if parsed.fragment.startswith("/") else parsed
            match = re.fullmatch(r"/(?:m/)?song(?:/([0-9]+))?/?", page.path)
            song_id = (match.group(1) or parse_qs(page.query).get("id", [""])[0]) if match else ""
            if re.fullmatch(r"[0-9]{1,20}", song_id):
                song, provider = netease.get_song(song_id), "netease"
                break
            can_redirect = host == "163cn.tv"
        else:
            match = re.search(r"/(?:songDetail/|song/)([a-zA-Z0-9]+)(?:\.html)?/?$", parsed.path)
            song_id = match.group(1) if match else (query.get("songmid") or query.get("songid") or [""])[0]
            if re.fullmatch(r"[a-zA-Z0-9]{1,32}", song_id):
                song, provider = qq_music.get_song(song_id), "qq_music"
                break
            can_redirect = host == "c6.y.qq.com" or parsed.path.startswith("/n/ryqq/share/")

        if not can_redirect or parsed.scheme != "https":
            raise ApiError(422, "链接里没有找到单曲 ID，请复制单曲页面的链接")
        try:
            response = requests.get(url, allow_redirects=False, timeout=5, stream=True)
            with response:
                target = response.headers.get("Location") if response.is_redirect else None
        except requests.RequestException as exc:
            raise RuntimeError("音乐分享链接暂不可用，请稍后重试") from exc
        if not target:
            raise ApiError(422, "分享链接未跳转到单曲页面，请复制展开后的链接")
        url = urljoin(url, target)
    else:
        raise ApiError(422, "分享链接跳转次数过多")

    if not song or not song["title"]:
        raise ApiError(404, "找不到这首歌的资料")
    return {"song": song, "provider": provider}
