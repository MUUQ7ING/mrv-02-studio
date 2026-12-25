"""
download.py — Phase 1: 下载 MV / 视频素材（最高高清画质 1080p+），自动写回 playlist.json

借鉴与整合了 video-downloader 项目的最高画质策略：
  - 自动调用 deno/ejs 求解 YouTube JS 校验，解锁完整 1080p/4K 码率与格式
  - 优先下载 H.264(AVC) + AAC 最佳轨并无损混流封装为标准 MP4，Premiere Pro 剪辑最流畅
  - 自动备选 VP9/AV1 + Opus 高清轨，由 FFmpeg 后台自动封装

用法：
    python download.py                                    # 下载未完成的歌曲
    python download.py --force                            # 强制重新下载（覆盖之前的低画质）
    python download.py --quality 1080                     # 指定画质（默认 1080，可选 720, 1080, best）
    python download.py --only "Our Love Is Alive"         # 针对指定单曲下载
    python download.py --netease "https://music.163.com/..." # 一键解析网易云并下载
"""

import argparse
import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
import time
from pathlib import Path
from typing import TYPE_CHECKING, Callable
from urllib.parse import parse_qs, urlsplit

from backend import preprocess
from backend.netease import import_netease_playlist
from backend.settings import settings

if TYPE_CHECKING:
    import yt_dlp as yt_dlp


def _yt_dlp():
    mod = globals().get("yt_dlp")
    if mod is None:
        import importlib

        mod = importlib.import_module("yt_dlp")
        globals()["yt_dlp"] = mod
    return mod


def __getattr__(name: str):
    if name == "yt_dlp":
        return _yt_dlp()
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

BASE_DIR = str(settings.base_dir)
PLAYLIST = str(settings.playlist_file)
RAW_DIR = str(settings.raw_dir)

# Cache the first working browser for Bilibili cookies during this process
_CACHED_BILI_BROWSER: str | None = None
YOUTUBE_COOKIES_FILENAME = "youtube_cookies.txt"
_BILI_COOKIE_CANDIDATE_FILES = ("cookies.txt", "bilibili_cookies.txt")
_BILI_DEFAULT_BROWSERS = ("edge", "chrome", "firefox")


def is_bilibili_url(url: str) -> bool:
    """Return True if the URL points to Bilibili."""
    lower = (url or "").lower()
    return "bilibili.com" in lower or "b23.tv" in lower


def _is_cookie_load_error(err: Exception) -> bool:
    """Detect browser cookie extraction failures (locked DB, DPAPI, missing profile)."""
    msg = str(err).lower()
    keywords = (
        "could not copy",
        "cookie",
        "dpapi",
        "failed to decrypt",
        "cannot find",
        "database is locked",
        "permission denied",
        "app-bound",
    )
    return any(k in msg for k in keywords)


def _is_risk_control_error(err: Exception) -> bool:
    """Detect Bilibili HTTP 412 risk-control errors."""
    msg = str(err).lower()
    return "412" in msg or "precondition failed" in msg


def _find_local_cookie_file(explicit_file: str | None = None) -> str | None:
    """Locate a Netscape cookies.txt file from explicit arg, env var, config_dir, or base_dir."""
    candidates = []
    if explicit_file:
        candidates.append(explicit_file)
    env_file = os.environ.get("BILI_COOKIES_FILE", "").strip()
    if env_file:
        candidates.append(env_file)
    candidates.append(str(settings.bili_cookies_file))
    for root in (settings.config_dir, settings.base_dir):
        for name in _BILI_COOKIE_CANDIDATE_FILES:
            candidates.append(str(root / name))

    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def to_relative_path(path: str, base_dir: str | None = None) -> str:
    """Convert a path inside base_dir to a portable forward-slash relative path."""
    if not path:
        return ""
    resolved_base = str(settings.base_dir) if base_dir is None else base_dir
    norm_path = os.path.abspath(path)
    norm_base = os.path.abspath(resolved_base)
    try:
        rel = os.path.relpath(norm_path, norm_base)
        if not rel.startswith(".."):
            return rel.replace("\\", "/")
    except ValueError:
        pass
    return path.replace("\\", "/")


def resolve_file_path(
    file_path: str,
    base_dir: str | None = None,
    raw_dir: str | None = None,
) -> str:
    """Resolve relative, current-OS absolute, or cross-OS legacy file_path to an existing local path."""
    if not file_path:
        return ""
    if os.path.isabs(file_path) and os.path.isfile(file_path):
        return file_path
    resolved_base = str(settings.base_dir) if base_dir is None else base_dir
    resolved_raw = str(settings.raw_dir) if raw_dir is None else raw_dir
    normalized = file_path.replace("\\", "/")
    if not os.path.isabs(file_path) and not re.match(r"^[A-Za-z]:/", normalized):
        candidate = os.path.normpath(os.path.join(resolved_base, *normalized.split("/")))
        if os.path.isfile(candidate):
            return candidate
        return candidate
    basename = normalized.rsplit("/", 1)[-1]
    if basename:
        raw_candidate = os.path.join(resolved_raw, basename)
        if os.path.isfile(raw_candidate):
            return raw_candidate
    return file_path


def slug(title: str, artist: str) -> str:
    """Generate safe filename slug from artist and title."""
    return re.sub(r"[^\w\-]", "_", f"{artist}_{title}")


def media_stem(title: str, artist: str, identity: str = "") -> str:
    digest = hashlib.sha256(json.dumps([title, artist, identity], ensure_ascii=False).encode()).hexdigest()[:12]
    stem = slug(title, artist).encode()[:160].decode(errors="ignore")
    return f"{stem}--{digest}"


def video_identity(url: str) -> str:
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", url):
        return f"youtube:{url}"
    try:
        parsed = urlsplit(url)
        host = (parsed.hostname or "").lower()
    except ValueError:
        return url
    if host in {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}:
        parts = parsed.path.strip("/").split("/")
        video_id = (
            parts[0] if host == "youtu.be"
            else parts[1] if len(parts) == 2 and parts[0] in {"shorts", "embed", "live"}
            else parse_qs(parsed.query).get("v", [""])[0]
        )
        if video_id:
            return f"youtube:{video_id}"
    return url


def song_media_stem(song) -> str:
    qq_id = getattr(song, "qq_music_id", None)
    identity = (f"qq_music:{qq_id}" if qq_id else
                f"netease:{song.netease_id}" if song.netease_id else video_identity(song.youtube_url))
    return media_stem(song.title, song.artist, identity or song.album)


def build_mv_search_query(title: str, artist: str) -> str:
    """Build a clean YouTube MV search query from track title and artist."""
    clean_title = title.split("(")[0].split("（")[0].strip()[:40]
    return f"{clean_title} {artist} official MV"


def search_youtube_entries(
    query: str,
    limit: int = 1,
    *,
    ydl_cls=None,
) -> list[dict]:
    """Search YouTube via yt-dlp and return raw flat playlist entries."""
    opts = {
        "quiet": True,
        "no_warnings": True,
        "extract_flat": True,
        "remote_components": ["ejs:github"],
    }
    youtube_dl = ydl_cls or _yt_dlp().YoutubeDL
    with youtube_dl(opts) as ydl:
        info = ydl.extract_info(f"ytsearch{limit}:{query}", download=False)
        return list((info or {}).get("entries") or [])


def search_youtube_candidates(
    query: str,
    limit: int = 5,
    *,
    ydl_cls=None,
) -> list[dict]:
    """Search YouTube and return normalized candidate dicts for the UI."""
    results: list[dict] = []
    for entry in search_youtube_entries(query, limit=limit, ydl_cls=ydl_cls):
        video_id = entry.get("id") or ""
        duration = entry.get("duration")
        duration_str = (
            f"{int(duration) // 60}:{int(duration) % 60:02d}"
            if duration
            else "--:--"
        )
        video_url = entry.get("url")
        if not video_url or "http" not in video_url:
            video_url = f"https://www.youtube.com/watch?v={video_id}"
        thumbnail = (
            f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg" if video_id else ""
        )
        results.append(
            {
                "id": video_id,
                "title": entry.get("title", "未知标题"),
                "uploader": entry.get("uploader", "未知作者"),
                "duration_str": duration_str,
                "url": video_url,
                "thumbnail": thumbnail,
                "platform": "youtube",
            }
        )
    return results


def search_youtube(query: str) -> str | None:
    """Search YouTube and return the top matching video URL."""
    entries = search_youtube_entries(query, limit=1)
    if entries:
        return entries[0].get("url") or entries[0].get("webpage_url")
    return None


VALID_VIDEO_QUALITIES = ("480", "720", "1080", "1440", "2160", "best")


def normalize_video_quality(quality: str | None) -> str:
    raw = str(quality or "1080").strip().lower().removesuffix("p")
    return raw if raw in VALID_VIDEO_QUALITIES else "1080"


def get_format_selector(quality: str = "1080", prefer_sdr: bool = True) -> str:
    normalized = normalize_video_quality(quality)
    height_filter = "" if normalized == "best" else f"[height<={normalized}]"

    branches: list[str] = []
    if prefer_sdr:
        branches.append(
            f"bestvideo{height_filter}[dynamic_range=SDR][vcodec!^=av01]+bestaudio[acodec^=mp4a]"
        )
        branches.append(
            f"bestvideo{height_filter}[dynamic_range=SDR][vcodec!^=av01]+bestaudio"
        )
    branches.append(f"bestvideo{height_filter}[vcodec!^=av01]+bestaudio[acodec^=mp4a]")
    branches.append(f"bestvideo{height_filter}[vcodec!^=av01]+bestaudio")
    branches.append(f"bestvideo{height_filter}+bestaudio")
    if height_filter:
        branches.append(f"best{height_filter}")
    branches.append("best")
    return "/".join(branches)


def get_format_sort(quality: str = "1080", prefer_sdr: bool = True) -> list[str]:
    normalized = normalize_video_quality(quality)
    sort_keys: list[str] = []
    if prefer_sdr:
        sort_keys.append("+hdr")
    sort_keys.append("res" if normalized == "best" else f"res:{normalized}")
    sort_keys.extend(["fps", "vcodec:h264", "tbr", "acodec:aac"])
    return sort_keys


def _run_yt_dlp_with_retry(
    url: str,
    base_opts: dict,
    max_attempts: int = 2,
    log_fn: Callable[[str], None] | None = None,
) -> None:
    """
    Execute yt-dlp download. On transient network/403/412 failures, re-creates YoutubeDL
    after a short backoff so Bilibili playurl and signed CDN URLs are freshly resolved.
    """
    log = log_fn or print
    last_err: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            opts = dict(base_opts)
            if "ffmpeg_location" not in opts:
                ffmpeg_bin = preprocess.find_ffmpeg()
                if ffmpeg_bin:
                    ffprobe_name = "ffprobe.exe" if os.name == "nt" else "ffprobe"
                    ff_parent = Path(ffmpeg_bin).parent
                    opts["ffmpeg_location"] = str(ff_parent) if (ff_parent / ffprobe_name).is_file() else ffmpeg_bin
            with _yt_dlp().YoutubeDL(opts) as ydl:
                ydl.download([url])
            return
        except Exception as err:
            last_err = err
            # Propagate cookie extraction errors immediately so caller can fall back
            if _is_cookie_load_error(err):
                raise
            if _is_risk_control_error(err):
                log("[B站风控] 触发 HTTP 412 风控，请稍等 1-2 分钟后重试或检查登录 Cookie")
                if attempt < max_attempts:
                    time.sleep(5)
                    continue
                raise RuntimeError(
                    "触发 B 站 412 风控，请稍等 1-2 分钟后重试或检查 Cookie"
                ) from err
            if attempt < max_attempts:
                log(f"[重试 {attempt}/{max_attempts - 1}] 重新解析播放地址并重试: {err}")
                time.sleep(3)
                continue
            raise
    if last_err:
        raise last_err


def download_progress_hook(
    log: Callable[[str], None], progress_fn: Callable[[int], None] | None = None,
) -> Callable[[dict], None]:
    last_update = float("-inf")

    def report(data: dict) -> None:
        nonlocal last_update
        status = data.get("status")
        now = time.monotonic()
        if status not in {"downloading", "finished"} or (status == "downloading" and now - last_update < 2):
            return
        last_update = now
        downloaded = data.get("downloaded_bytes") or 0
        total = data.get("total_bytes") or data.get("total_bytes_estimate")
        fragment = data.get("fragment_index")
        fragments = data.get("fragment_count")
        percent = None
        if status == "finished":
            percent = 100
        elif fragment is not None and fragments:
            percent = min(99, int(fragment * 100 / fragments))
        elif total:
            percent = min(99, int(downloaded * 100 / total))

        info = data.get("info_dict") or {}
        title = info.get("title") or "视频"
        track = "音频" if info.get("vcodec") == "none" else "视频"
        if percent is not None and progress_fn is not None:
            progress_fn(percent)
        speed = data.get("speed")
        detail = f"{percent}%" if percent is not None else f"{downloaded / 1048576:.1f} MB"
        if speed:
            detail += f" · {speed / 1024:.0f} KB/s"
        log(f"下载{track} · {title} · {detail}")

    return report


def download_mv(
    url: str,
    out_path: str,
    quality: str = "1080",
    cookies_browser: str | None = None,
    cookies_file: str | None = None,
    prefer_sdr: bool = True,
    log_fn: Callable[[str], None] | None = None,
    progress_fn: Callable[[int], None] | None = None,
) -> bool:
    """
    Download video with high quality (60fps & SDR preferred for Premiere Pro) and merge into MP4.
    For Bilibili URLs, automatically uses cookies.txt or browser cookies when available
    to unlock 1080p60/4K streams, falling back gracefully to guest mode if cookies cannot be read.
    """
    global _CACHED_BILI_BROWSER
    log = log_fn or print

    fmt = get_format_selector(quality, prefer_sdr=prefer_sdr)
    fmt_sort = get_format_sort(quality, prefer_sdr=prefer_sdr)
    node_path = shutil.which("node") or shutil.which(
        "node", path="/opt/homebrew/bin:/usr/local/bin"
    )
    opts: dict = {
        "format": fmt,
        "format_sort": fmt_sort,
        "outtmpl": out_path,
        "merge_output_format": "mp4",
        "remote_components": ["ejs:github"],
        "quiet": False,
        "retries": 3,
        "fragment_retries": 3,
        "concurrent_fragment_downloads": 4,
        "http_chunk_size": 10 * 1024 * 1024,
        "buffersize": 1024 * 1024,
        "socket_timeout": 20,
    }
    if log_fn is not None:
        opts["progress_hooks"] = [download_progress_hook(log, progress_fn)]
        opts["noprogress"] = True
    if node_path:
        opts["js_runtimes"] = {"node": {"path": node_path}}

    if not is_bilibili_url(url):
        resolved_yt_cookie = next((
            candidate for candidate in (
                cookies_file,
                str(settings.youtube_cookies_file),
                str(settings.base_dir / YOUTUBE_COOKIES_FILENAME),
                str(settings.bili_cookies_file),
                str(settings.base_dir / "cookies.txt"),
            )
            if candidate and os.path.isfile(candidate)
        ), None)
        if resolved_yt_cookie:
            log(f"[YouTube] 使用本地 Cookie 文件: {os.path.basename(resolved_yt_cookie)}")
        elif cookies_browser and cookies_browser.lower() not in ("none", "off", "false", "0"):
            opts["cookiesfrombrowser"] = (cookies_browser.lower(),)
        try:
            if resolved_yt_cookie:
                with tempfile.TemporaryDirectory() as temp_dir:
                    cookie_copy = os.path.join(temp_dir, "cookies.txt")
                    shutil.copyfile(resolved_yt_cookie, cookie_copy)
                    _run_yt_dlp_with_retry(url, {**opts, "cookiefile": cookie_copy}, max_attempts=2, log_fn=log)
            else:
                _run_yt_dlp_with_retry(url, opts, max_attempts=2, log_fn=log)
            return os.path.isfile(out_path)
        except Exception as yt_err:
            err_lower = str(yt_err).lower()
            if "sign in to confirm" in err_lower or "not a bot" in err_lower:
                log(
                    "[YouTube] 当前网络 IP 触发了 YouTube 人机验证。"
                    "如已在浏览器登录，可通过 Batch 导入 YouTube cookies.txt 后重试。"
                )
            raise

    # Bilibili-specific headers to prevent CDN 403
    opts["http_headers"] = {"Referer": "https://www.bilibili.com/"}

    # 1. Prefer explicit or local cookies.txt if present
    resolved_file = _find_local_cookie_file(cookies_file)
    if resolved_file:
        log(f"[B站] 使用本地 Cookie 文件: {os.path.basename(resolved_file)}")
        file_opts = dict(opts, cookiefile=resolved_file)
        _run_yt_dlp_with_retry(url, file_opts, max_attempts=2, log_fn=log)
        return os.path.isfile(out_path)

    # 2. Otherwise try browser cookies unless explicitly disabled
    browser_pref = (
        cookies_browser
        if cookies_browser is not None
        else os.environ.get("BILI_COOKIES_BROWSER", "").strip()
    )
    if browser_pref.lower() in ("none", "off", "false", "0"):
        _run_yt_dlp_with_retry(url, opts, max_attempts=2, log_fn=log)
        return os.path.isfile(out_path)

    if browser_pref:
        browsers_to_try = [browser_pref.lower()]
    elif _CACHED_BILI_BROWSER:
        browsers_to_try = [_CACHED_BILI_BROWSER]
    else:
        browsers_to_try = list(_BILI_DEFAULT_BROWSERS)

    for browser in browsers_to_try:
        try:
            browser_opts = dict(opts, cookiesfrombrowser=(browser,))
            log(f"[B站] 尝试读取 {browser} 浏览器 Cookie 解锁高清/60帧...")
            _run_yt_dlp_with_retry(url, browser_opts, max_attempts=2, log_fn=log)
            _CACHED_BILI_BROWSER = browser
            return os.path.isfile(out_path)
        except Exception as err:
            if _is_cookie_load_error(err):
                log(f"[B站] 读取 {browser} Cookie 失败（可能浏览器正在运行或加密限制），尝试下一方式...")
                continue
            raise

    # 3. Graceful fallback to guest mode when browser cookies are unavailable
    log(
        "[B站] 未能读取浏览器 Cookie，已回退为游客下载（画质可能受限于 480P/30fps；"
        "如需 1080P60 请关闭浏览器重试，或导出 cookies.txt 放到项目根目录）"
    )
    _run_yt_dlp_with_retry(url, opts, max_attempts=2, log_fn=log)
    return os.path.isfile(out_path)


def main():
    parser = argparse.ArgumentParser(description="高清 MV 素材下载工具")
    parser.add_argument("--only", default="", help="只下载包含此歌名的歌曲")
    parser.add_argument("--netease", default="", help="网易云歌单链接，先解析再下载")
    parser.add_argument("--limit", type=int, default=10, help="网易云歌单歌曲数量上限")
    parser.add_argument("--quality", default="1080", choices=list(VALID_VIDEO_QUALITIES), help="视频画质 (默认 1080)")
    parser.add_argument("--force", action="store_true", help="强制重新下载（覆盖已有文件）")
    parser.add_argument(
        "--cookies-browser",
        default=None,
        help="B站 Cookie 来源浏览器 (如 edge, chrome, firefox；传 none 禁用)",
    )
    parser.add_argument(
        "--cookies-file",
        default=None,
        help="Netscape 格式 cookies.txt 路径（默认自动检测项目根目录下的 cookies.txt）",
    )
    parser.add_argument(
        "--allow-hdr",
        action="store_true",
        help="允许下载 HDR 流（默认优先 SDR 以防 Premiere Pro Rec.709 序列偏色）",
    )
    parser.add_argument(
        "--netease-fallback",
        action="store_true",
        help="当 YouTube/B站 搜索或下载 MV 失败时，自动使用网易云音源 + 专辑封面合成 1080p MP4",
    )
    parser.add_argument(
        "--netease-quality",
        default="flac",
        help="网易云兜底音源期望音质 (如 flac, 320k, 128k，默认 flac 自动降级)",
    )
    args = parser.parse_args()

    playlist_path = str(settings.playlist_file)
    raw_dir = str(settings.raw_dir)
    os.makedirs(raw_dir, exist_ok=True)

    if args.netease:
        print(f"[网易云] 正在从链接解析歌单: {args.netease}")
        try:
            count, name = import_netease_playlist(args.netease, limit=args.limit, output_path=playlist_path)
            print(f"[网易云] 成功解析《{name}》，已导入 {count} 首歌曲。\n")
        except Exception as e:
            print(f"[ERROR] 解析网易云歌单失败: {e}")
            sys.exit(1)

    with open(playlist_path, encoding="utf-8") as f:
        data = json.load(f)

    changed = False
    bili_downloads = 0
    for song in data["songs"]:
        title, artist = song["title"], song["artist"]
        if args.only and args.only.lower() not in title.lower():
            continue

        existing_path = resolve_file_path(song.get("file_path", ""))
        if existing_path and os.path.isfile(existing_path) and not args.force:
            print(f"[SKIP] 已存在: {title} (使用 --force 可重新以 1080p 高清覆盖)")
            continue

        url = song.get("youtube_url") or ""
        if not url:
            query = build_mv_search_query(title, artist)
            print(f"[搜索] {query} ...")
            url = search_youtube(query)

        if not url:
            if args.netease_fallback:
                print(f"[兜底] 未找到 MV，尝试用本地音频 + 封面合成: {title}")
                try:
                    from backend.cover_video import prepare_cover_media_for_song
                    from backend.schema import SongItem

                    song_model = SongItem.model_validate(song)
                    res = prepare_cover_media_for_song(
                        song_model,
                        base_dir=settings.base_dir,
                        mode="video",
                        quality=args.netease_quality,
                        force=args.force,
                    )
                    song["netease_id"] = song_model.netease_id
                    song["audio_path"] = res["audio_path"]
                    song["file_path"] = res["video_path"]
                    if song_model.cover_path:
                        song["cover_path"] = song_model.cover_path
                    changed = True
                    print(f"[OK] 封面合成完成: {res['video_path']}")
                except Exception as ne:
                    print(f"[ERROR] 封面合成兜底失败 ({title}): {ne}")
            else:
                print(f"[WARN] 找不到: {title}，跳过")
            continue

        # Throttle consecutive Bilibili requests to avoid HTTP 412 risk control
        stem = media_stem(title, artist, video_identity(url))
        out_path = os.path.join(raw_dir, stem + ".mp4")
        if args.force and os.path.isfile(out_path):
            os.remove(out_path)

        if is_bilibili_url(url) and bili_downloads > 0:
            time.sleep(2.0)

        print(f"[下载高清 {args.quality}p] {title} → {out_path}")
        try:
            if download_mv(
                url,
                out_path,
                quality=args.quality,
                cookies_browser=args.cookies_browser,
                cookies_file=args.cookies_file,
                prefer_sdr=not args.allow_hdr,
            ):
                if is_bilibili_url(url):
                    bili_downloads += 1
                song["file_path"] = to_relative_path(out_path)
                changed = True
                print(f"[OK] {out_path}")
        except Exception as e:
            print(f"[ERROR] {title}: {e}")

    if changed:
        with open(playlist_path, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
        print("\n[完成] playlist.json 已更新，可在 Remotion Studio 预览或导出成片。")


if __name__ == "__main__":
    main()
