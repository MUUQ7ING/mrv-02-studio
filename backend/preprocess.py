"""Media preprocessing utilities: 1:1 cover extraction and -14 LUFS loudness normalization."""

from __future__ import annotations

import colorsys
from io import BytesIO
from ipaddress import ip_address
import os
import re
import shutil
import socket
import subprocess
import tempfile
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse

from PIL import Image, ImageOps
import requests

from backend import download as download_mod
from backend import http_client
from backend import qq_music as qq_music_mod
from backend.netease import parse_time_str, search_netease_cover_url
from backend.schema import PaletteConfig, SongItem

NETEASE_HEADERS = http_client.NETEASE_HEADERS


def find_ffmpeg() -> str | None:
    """Locate ffmpeg executable across Windows, macOS, and PATH."""
    env_path = os.environ.get("FFMPEG_PATH", "").strip()
    if env_path and Path(env_path).is_file():
        return env_path

    which_path = shutil.which("ffmpeg") or shutil.which("ffmpeg.exe")
    if which_path:
        return which_path

    for candidate in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"):
        if Path(candidate).is_file():
            return candidate
    return None


def find_ffprobe() -> str | None:
    """Locate ffprobe executable across Windows, macOS, and PATH."""
    env_path = os.environ.get("FFPROBE_PATH", "").strip()
    if env_path and Path(env_path).is_file():
        return env_path

    which_path = shutil.which("ffprobe") or shutil.which("ffprobe.exe")
    if which_path:
        return which_path

    for candidate in ("/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"):
        if Path(candidate).is_file():
            return candidate
    return None


def _is_disallowed_ip(addr) -> bool:
    return bool(
        addr.is_private
        or addr.is_loopback
        or addr.is_link_local
        or addr.is_reserved
        or addr.is_multicast
        or addr.is_unspecified
    )


def _is_safe_cover_url(url: str) -> bool:
    parsed = urlparse((url or "").strip())
    if parsed.scheme not in {"http", "https"}:
        return False
    host = (parsed.hostname or "").strip().lower().rstrip(".")
    if not host or host == "localhost" or host.endswith((".localhost", ".local")):
        return False
    try:
        return not _is_disallowed_ip(ip_address(host))
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, None)
    except OSError:
        return False
    for info in infos:
        try:
            if _is_disallowed_ip(ip_address(info[4][0])):
                return False
        except ValueError:
            return False
    return True


def fetch_netease_cover(
    song: SongItem,
    out_cover: Path,
    size: int = 600,
    force: bool = False,
) -> Path | None:
    """Fetch official album cover from NetEase Cloud Music and save as 1:1 PNG."""
    if not force and out_cover.is_file():
        return out_cover

    cover_url = (song.cover_url or "").strip()
    if not cover_url:
        cover_url = search_netease_cover_url(song.title, song.artist, song.album) or ""
        if cover_url:
            song.cover_url = cover_url

    if not cover_url or not _is_safe_cover_url(cover_url):
        return None

    try:
        # Request high-res square image from NetEase CDN (other hosts like QQ y.gtimg.cn don't use ?param=)
        dl_url = f"{cover_url}?param={size}y{size}" if ("music.126.net" in cover_url and "?" not in cover_url) else cover_url
        resp = http_client.get(dl_url, headers=NETEASE_HEADERS, timeout=15)
        resp.raise_for_status()
        if getattr(resp, "url", None) and not _is_safe_cover_url(resp.url):
            return None
        out_cover.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(BytesIO(resp.content)) as img:
            square = ImageOps.fit(
                img.convert("RGB"),
                (size, size),
                method=Image.Resampling.LANCZOS,
            )
            square.save(out_cover, format="PNG")
        return out_cover
    except Exception:
        return None


def extract_square_cover(
    video_path: Path,
    out_cover: Path,
    timestamp_sec: float = 5.0,
    size: int = 600,
    force: bool = False,
) -> Path | None:
    """Extract a video frame and center-crop it into a 1:1 square PNG cover."""
    if not force and out_cover.is_file():
        return out_cover

    ffmpeg = find_ffmpeg()
    if not ffmpeg or not video_path.is_file():
        return None

    out_cover.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tmp:
        tmp_jpg = Path(tmp.name)

    try:
        cmd = [
            ffmpeg,
            "-y",
            "-ss",
            f"{max(0.0, timestamp_sec):.2f}",
            "-i",
            str(video_path),
            "-frames:v",
            "1",
            "-q:v",
            "2",
            str(tmp_jpg),
        ]
        try:
            proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
        except subprocess.TimeoutExpired:
            return None
        if proc.returncode != 0 or not tmp_jpg.is_file():
            return None

        with Image.open(tmp_jpg) as img:
            square = ImageOps.fit(
                img.convert("RGB"),
                (size, size),
                method=Image.Resampling.LANCZOS,
            )
            square.save(out_cover, format="PNG")
        return out_cover
    finally:
        if tmp_jpg.is_file():
            try:
                tmp_jpg.unlink()
            except OSError:
                pass


def normalize_loudness(
    video_path: Path,
    out_video: Path,
    target_lufs: float = -14.0,
    force: bool = False,
) -> Path | None:
    """Normalize audio to EBU R128 (-14 LUFS, 48kHz stereo) while stream-copying video."""
    if not force and out_video.is_file():
        return out_video

    ffmpeg = find_ffmpeg()
    if not ffmpeg or not video_path.is_file():
        return None

    out_video.parent.mkdir(parents=True, exist_ok=True)
    tmp_out = out_video.with_suffix(".tmp.mp4")

    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(video_path),
        "-c:v",
        "copy",
        "-af",
        f"loudnorm=I={target_lufs}:TP=-1.5:LRA=11",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "aac",
        "-b:a",
        "256k",
        str(tmp_out),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    except subprocess.TimeoutExpired:
        if tmp_out.is_file():
            tmp_out.unlink(missing_ok=True)
        return None
    if proc.returncode != 0 or not tmp_out.is_file():
        if tmp_out.is_file():
            tmp_out.unlink(missing_ok=True)
        return None

    tmp_out.replace(out_video)
    return out_video


def normalized_video_name(song: SongItem) -> str:
    raw_stem = Path(song.file_path).stem
    if re.search(r"--[0-9a-f]{12}(?:_local|_cover)?$", raw_stem):
        return f"{raw_stem}_norm.mp4"
    identity = f"{download_mod.song_media_stem(song)}:{song.file_path}"
    stem = download_mod.media_stem(song.title, song.artist, identity)
    suffix = "_cover_norm.mp4" if raw_stem.endswith("_cover") else "_norm.mp4"
    return stem + suffix


def _rgb_to_hex(rgb: tuple[int, int, int]) -> str:
    r, g, b = (max(0, min(255, int(c))) for c in rgb)
    return f"#{r:02x}{g:02x}{b:02x}"


def extract_image_palette(img: Image.Image) -> PaletteConfig | None:
    """Extract a 3-color palette ({bg, primary, accent}) from a PIL image via Pillow quantize(5)."""
    try:
        rgb_img = img.convert("RGB").resize((128, 128), Image.Resampling.BILINEAR)
        quantized = rgb_img.quantize(colors=5, method=Image.Quantize.MEDIANCUT)
        raw_palette = quantized.getpalette() or []
        color_counts = quantized.getcolors(maxcolors=256) or []
    except Exception:
        return None

    swatches: list[tuple[int, tuple[int, int, int], float, float]] = []
    for count, pal_idx in color_counts:
        base = pal_idx * 3
        if base + 2 >= len(raw_palette):
            continue
        r, g, b = raw_palette[base], raw_palette[base + 1], raw_palette[base + 2]
        lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
        _, sat, val = colorsys.rgb_to_hsv(r / 255.0, g / 255.0, b / 255.0)
        # Prefer saturated colors with usable brightness for accents
        swatches.append((count, (r, g, b), lum, sat * (0.35 + 0.65 * val)))

    if not swatches:
        return None

    # bg: darkest color by perceived luminance
    bg_swatch = min(swatches, key=lambda item: (item[2], -item[0]))
    # accent: most vivid/saturated color (weighted by value so near-black doesn't win)
    accent_candidates = [s for s in swatches if s is not bg_swatch] or swatches
    accent_swatch = max(accent_candidates, key=lambda item: (item[3], item[2], item[0]))
    # primary: most dominant remaining color
    primary_candidates = [s for s in swatches if s is not bg_swatch and s is not accent_swatch]
    if not primary_candidates:
        primary_candidates = [s for s in swatches if s is not bg_swatch] or swatches
    primary_swatch = max(primary_candidates, key=lambda item: item[0])

    return PaletteConfig(
        bg=_rgb_to_hex(bg_swatch[1]),
        primary=_rgb_to_hex(primary_swatch[1]),
        accent=_rgb_to_hex(accent_swatch[1]),
    )


def extract_cover_palette(cover_path: Path) -> PaletteConfig | None:
    """Extract a 3-color palette ({bg, primary, accent}) from a cover image via Pillow quantize(5)."""
    if not cover_path or not cover_path.is_file():
        return None
    try:
        with Image.open(cover_path) as img:
            return extract_image_palette(img)
    except Exception:
        return None


def ensure_local_cover(
    song: SongItem,
    project_root: Path,
    *,
    size: int = 800,
    force: bool = False,
    log_fn: Callable[[str], None] | None = None,
) -> Path | None:
    """Ensure `song.cover_path` points to a local 1:1 PNG cover in `covers/`, downloading if missing."""
    log = log_fn or (lambda _msg: None)
    if not force and song.cover_path:
        cand = Path(song.cover_path)
        if not cand.is_absolute():
            cand = project_root / cand
        if cand.is_file():
            if song.palette is None:
                palette = extract_cover_palette(cand)
                if palette is not None:
                    song.palette = palette
            return cand

    qq_id = (song.qq_music_id or "").strip()
    if qq_id and not song.cover_url:
        try:
            match = qq_music_mod.get_song(qq_id)
            if match and match.get("cover_url"):
                song.cover_url = match["cover_url"]
        except Exception as exc:
            log(f"[QQ 音乐封面] {exc}")

    base_slug = download_mod.song_media_stem(song)
    cover_out = project_root / "covers" / f"{base_slug}.png"
    res_cover = (
        fetch_netease_cover(song, cover_out, size=size, force=force)
        if (song.cover_url or not qq_id)
        else None
    )
    if res_cover is None and not qq_id:
        query = f"{song.title} {song.artist}".strip()
        if query:
            try:
                for match in qq_music_mod.search_songs(query):
                    fallback_url = (match.get("cover_url") or "").strip()
                    if fallback_url:
                        song.cover_url = fallback_url
                        res_cover = fetch_netease_cover(song, cover_out, size=size, force=force)
                        if res_cover and res_cover.is_file():
                            log(f"[INFO] 网易云封面不可用，已用 QQ 音乐封面兜底: {song.title}")
                            break
            except Exception as exc:
                log(f"[QQ 音乐封面兜底] {exc}")
    if res_cover and res_cover.is_file():
        try:
            song.cover_path = res_cover.relative_to(project_root).as_posix()
        except ValueError:
            song.cover_path = str(res_cover)
        if force or song.palette is None:
            palette = extract_cover_palette(res_cover)
            if palette is not None:
                song.palette = palette
        return res_cover
    return None


def preprocess_song(
    song: SongItem,
    project_root: Path,
    force: bool = False,
    log_fn: Callable[[str], None] | None = None,
) -> tuple[bool, bool]:
    """Run cover extraction and loudness normalization for a single song.

    Returns (cover_updated, audio_normalized).
    """
    log = log_fn or (lambda _msg: None)
    norm_out = project_root / "processed" / normalized_video_name(song)

    prev_cover = song.cover_path
    cover_ok = False
    if force or not song.cover_path or not (project_root / song.cover_path).is_file():
        res_cover = ensure_local_cover(song, project_root, size=600, force=force, log_fn=log)
        if res_cover:
            cover_ok = force or (song.cover_path != prev_cover)
            log(f"✓ 网易云官方封面已下载 (1:1): {song.cover_path}")
        else:
            log(f"✗ 未在网易云匹配到封面（可后续手动指定）: {song.title}")
    elif song.palette is None:
        ensure_local_cover(song, project_root, size=600, force=False, log_fn=log)

    raw_rel = song.file_path.strip()
    if not raw_rel:
        log(f"跳过响度统一（无本地视频）: {song.title}")
        return cover_ok, False

    raw_path = (
        Path(raw_rel)
        if Path(raw_rel).is_absolute()
        else (project_root / raw_rel)
    )
    if not raw_path.is_file():
        log(f"跳过响度统一（文件不存在）: {raw_path}")
        return cover_ok, False

    if not force and song.normalized_path and (project_root / song.normalized_path).is_file():
        return cover_ok, True

    norm_ok = False
    res_norm = normalize_loudness(raw_path, norm_out, force=force)
    if res_norm:
        song.normalized_path = norm_out.relative_to(project_root).as_posix()
        norm_ok = True
        log(f"✓ 响度已统一 (-14 LUFS): {song.normalized_path}")
    else:
        log(f"✗ 响度统一失败: {song.title}")

    return cover_ok, norm_ok
