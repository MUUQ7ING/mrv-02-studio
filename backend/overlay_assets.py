from __future__ import annotations

import asyncio
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
from typing import Awaitable, Callable

from PIL import Image

from backend import preprocess as preprocess_mod
from backend.errors import ApiError
from backend.settings import settings


IMAGE_FORMATS = {"PNG": ("image", ".png"), "JPEG": ("image", ".jpg"),
                 "WEBP": ("image", ".webp"), "GIF": ("gif", ".gif")}
UPLOAD_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4"}
MAX_OVERLAY_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB


def inspect_media(staged: Path, extension: str) -> tuple[str, str, float | None]:
    if extension != ".mp4":
        try:
            with Image.open(staged) as image:
                kind, suffix = IMAGE_FORMATS[image.format]
                if suffix != (".jpg" if extension == ".jpeg" else extension):
                    raise ValueError()
                image.verify()
        except (OSError, ValueError, KeyError, SyntaxError, Image.DecompressionBombError) as exc:
            raise ApiError(400, "无法读取图片，或文件内容与扩展名不符") from exc
        return kind, suffix, None

    try:
        ffprobe = preprocess_mod.find_ffprobe() or "ffprobe"
        result = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries",
             "format=format_name,duration:stream=duration", "-of", "json", str(staged)],
            capture_output=True, check=True, text=True, timeout=20,
        )
        data = json.loads(result.stdout)
        stream = data["streams"][0]
        container = data["format"]
        duration = float(stream.get("duration") or container["duration"])
        with staged.open("rb") as handle:
            has_ftyp = handle.read(8)[4:8] == b"ftyp"
        if not has_ftyp or "mp4" not in container["format_name"].split(",") or not math.isfinite(duration) or duration <= 0:
            raise ValueError()
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError) as exc:
        raise ApiError(400, "无法读取 MP4 视频") from exc
    return "video", ".mp4", duration


def _write_chunk(handle, chunk: bytes, digest: hashlib._Hash) -> None:
    handle.write(chunk)
    digest.update(chunk)


async def save_upload(filename: str, read: Callable[[int], Awaitable[bytes]]) -> dict:
    extension = Path(filename).suffix.lower()
    if extension not in UPLOAD_EXTENSIONS:
        raise ApiError(400, "请选择 PNG、JPEG、WebP、GIF 或 MP4")

    directory = settings.overlays_dir
    await asyncio.to_thread(directory.mkdir, parents=True, exist_ok=True)
    digest = hashlib.sha256()
    total_bytes = 0
    with tempfile.TemporaryDirectory(prefix=".upload-", dir=directory) as temporary:
        staged = Path(temporary) / f"asset{extension}"
        with staged.open("wb") as handle:
            while chunk := await read(1024 * 1024):
                total_bytes += len(chunk)
                if total_bytes > MAX_OVERLAY_UPLOAD_BYTES:
                    raise ApiError(413, "叠加素材文件不能超过 50 MB")
                await asyncio.to_thread(_write_chunk, handle, chunk, digest)
        if total_bytes == 0:
            raise ApiError(400, "上传文件不能为空")
        kind, suffix, duration = await asyncio.to_thread(inspect_media, staged, extension)
        destination = directory / (digest.hexdigest() + suffix)
        await asyncio.to_thread(os.replace, staged, destination)
    return {"kind": kind, "path": destination.relative_to(settings.base_dir).as_posix(), "media_duration": duration}


def asset_exists(filename: str) -> bool:
    root = settings.overlays_dir.resolve()
    asset = (root / filename).resolve()
    return asset.is_relative_to(root) and asset.is_file()


def check_assets(playlist: dict) -> None:
    missing = []
    for song in playlist.get("songs", []):
        for index, clip in enumerate(song.get("clips") or [], 1):
            for layer in clip.get("overlays") or []:
                if layer.get("kind") == "blur":
                    continue
                name = Path(layer["path"]).name
                if not asset_exists(name):
                    missing.append(f"{song['title']} · 片段 {index} · {layer.get('label') or name}")
    if missing:
        raise ApiError(400, "缺少叠加素材：" + "；".join(dict.fromkeys(missing)))
