from __future__ import annotations

import asyncio
import hashlib
import json
import math
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Awaitable, Callable

from backend import beatmap as beatmap_mod
from backend import cover_video as cover_video_mod
from backend import download as download_mod
from backend import playlist_service, preprocess, schema, source_media
from backend.errors import ApiError
from backend.settings import settings
from backend.tasks import tasks

ALLOWED_VIDEO_EXTENSIONS = frozenset({".mp4", ".mov", ".mkv", ".webm", ".m4v"})
ALLOWED_AUDIO_EXTENSIONS = frozenset({".mp3", ".m4a", ".wav", ".flac", ".ogg", ".aac"})
ALLOWED_MEDIA_EXTENSIONS = ALLOWED_VIDEO_EXTENSIONS | ALLOWED_AUDIO_EXTENSIONS

MAX_VIDEO_UPLOAD_BYTES = 512 * 1024 * 1024  # 512 MB
MAX_AUDIO_UPLOAD_BYTES = 100 * 1024 * 1024  # 100 MB


def _check_magic_header(header: bytes, extension: str) -> bool:
    if len(header) < 4:
        return False
    if extension in {".mp4", ".mov", ".m4v", ".m4a"}:
        # ISO BMFF / QuickTime container boxes: ftyp / moov / mdat / wide / free
        return len(header) >= 8 and header[4:8] in {b"ftyp", b"moov", b"mdat", b"wide", b"free"}
    if extension in {".mkv", ".webm"}:
        return header.startswith(b"\x1a\x45\xdf\xa3")
    if extension == ".wav":
        return len(header) >= 12 and header[:4] == b"RIFF" and header[8:12] == b"WAVE"
    if extension == ".flac":
        return header.startswith(b"fLaC")
    if extension == ".ogg":
        return header.startswith(b"OggS")
    if extension == ".mp3":
        return header.startswith(b"ID3") or (header[0] == 0xFF and (header[1] & 0xE0) == 0xE0)
    if extension == ".aac":
        return header.startswith(b"ID3") or (header[0] == 0xFF and (header[1] & 0xF0) == 0xF0)
    return False


def inspect_uploaded_media(staged: Path, extension: str) -> None:
    """Validate uploaded media magic bytes and ffprobe stream integrity."""
    with staged.open("rb") as handle:
        header = handle.read(16)
    if not _check_magic_header(header, extension):
        raise ApiError(400, f"文件内容与扩展名 {extension} 不符，请上传有效的音视频文件")

    ffprobe = preprocess.find_ffprobe()
    if not ffprobe:
        return

    is_audio = extension in ALLOWED_AUDIO_EXTENSIONS
    select_stream = "a:0" if is_audio else "v:0"
    try:
        result = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-select_streams",
                select_stream,
                "-show_entries",
                "format=format_name,duration:stream=codec_type,duration",
                "-of",
                "json",
                str(staged),
            ],
            capture_output=True,
            check=True,
            text=True,
            timeout=20,
        )
        data = json.loads(result.stdout)
        streams = data.get("streams") or []
        container = data.get("format") or {}
        if not streams:
            raise ValueError("missing stream")
        raw_duration = streams[0].get("duration") or container.get("duration")
        if raw_duration is not None and raw_duration != "N/A":
            duration = float(raw_duration)
            if not math.isfinite(duration) or duration <= 0:
                raise ValueError("invalid duration")
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError) as exc:
        kind_label = "音频" if is_audio else "视频"
        raise ApiError(400, f"无法解析上传的{kind_label}文件，请确认文件未损坏") from exc


def _prepare_upload(index: int, is_audio: bool) -> tuple[str, tuple[str, str, str], Path]:
    playlist = schema.load_playlist(settings.playlist_file)
    if not 0 <= index < len(playlist.songs):
        raise ApiError(404, "Song index out of range")
    song_key = playlist_service.make_song_key(playlist.songs[index])
    target_dir = settings.audio_dir if is_audio else settings.raw_dir
    target_dir.mkdir(parents=True, exist_ok=True)
    return getattr(playlist, "project_id", "default"), song_key, target_dir


def _write_chunk(handle, chunk: bytes, digest: hashlib._Hash) -> None:
    handle.write(chunk)
    digest.update(chunk)


def _flush_and_sync(handle) -> None:
    handle.flush()
    os.fsync(handle.fileno())


def _commit_upload(
    index: int,
    expected_project_id: str,
    song_key: tuple[str, str, str],
    target_dir: Path,
    staged: Path,
    extension: str,
    digest_hex: str,
    *,
    is_audio: bool,
) -> tuple[str, str]:
    with playlist_service.playlist_lock:
        latest = schema.load_playlist(settings.playlist_file)
        target = playlist_service.resolve_song_index(latest.songs, index, song_key)
        if getattr(latest, "project_id", "default") != expected_project_id or target is None:
            raise ApiError(409, "目标曲目已移除或切换，请刷新后重新上传")

        song = latest.songs[target]
        identity = f"{download_mod.song_media_stem(song)}:{digest_hex}"
        stem = download_mod.media_stem(song.title, song.artist, identity)
        destination = target_dir / f"{stem}_local{extension}"
        staged.replace(destination)

        if is_audio:
            final_path = cover_video_mod._ensure_remotion_compatible_audio(destination, tasks.log)
            song.audio_path = final_path.relative_to(settings.base_dir).as_posix()
            schema.save_playlist(latest, settings.playlist_file)
            return song.title, song.audio_path

        source_media.remember_media(song)
        song.file_path = destination.relative_to(settings.base_dir).as_posix()
        stale = settings.processed_dir / preprocess.normalized_video_name(song)
        stale.unlink(missing_ok=True)
        song.normalized_path = ""
        song.media_source = "local"
        source_media.remember_media(song, "local")
        schema.save_playlist(latest, settings.playlist_file)
        return song.title, song.file_path


def _analyze_uploaded_beats(
    index: int,
    expected_project_id: str,
    song_key: tuple[str, str, str],
) -> None:
    try:
        latest = schema.load_playlist(settings.playlist_file)
        if getattr(latest, "project_id", "default") != expected_project_id:
            return
        target = playlist_service.resolve_song_index(latest.songs, index, song_key)
        if target is None:
            return
        song = latest.songs[target]
        beatmap_mod.analyze_song_beats(song, settings.base_dir, force=False, log_fn=tasks.log)
        if not song.beat_path:
            return
        with playlist_service.playlist_lock:
            refreshed = schema.load_playlist(settings.playlist_file)
            if getattr(refreshed, "project_id", "default") != expected_project_id:
                return
            save_idx = playlist_service.resolve_song_index(refreshed.songs, target, song_key)
            if save_idx is None:
                return
            refreshed_song = refreshed.songs[save_idx]
            refreshed_song.beat_path = song.beat_path
            if song.bpm is not None and refreshed_song.bpm is None:
                refreshed_song.bpm = song.bpm
            schema.save_playlist(refreshed, settings.playlist_file)
    except Exception as exc:
        tasks.log(f"本地上传节拍分析失败: {exc}")


async def save_upload(index: int, filename: str, read: Callable[[int], Awaitable[bytes]]) -> str:
    extension = Path(filename or "").suffix.lower()
    if extension not in ALLOWED_MEDIA_EXTENSIONS:
        allowed_str = ", ".join(sorted(ALLOWED_MEDIA_EXTENSIONS))
        raise ApiError(400, f"不支持的媒体格式 ({extension or '无扩展名'})，支持: {allowed_str}")

    is_audio = extension in ALLOWED_AUDIO_EXTENSIONS
    max_bytes = MAX_AUDIO_UPLOAD_BYTES if is_audio else MAX_VIDEO_UPLOAD_BYTES
    expected_project_id, song_key, target_dir = await asyncio.to_thread(_prepare_upload, index, is_audio)

    with tempfile.TemporaryDirectory(prefix=".upload-", dir=target_dir) as temporary:
        staged = Path(temporary) / f"media{extension}"
        digest = hashlib.sha256()
        total_bytes = 0
        with staged.open("wb") as handle:
            while chunk := await read(1024 * 1024):
                total_bytes += len(chunk)
                if total_bytes > max_bytes:
                    limit_mb = max_bytes // (1024 * 1024)
                    kind_label = "音频" if is_audio else "视频"
                    raise ApiError(413, f"上传{kind_label}文件过大，最大支持 {limit_mb} MB")
                await asyncio.to_thread(_write_chunk, handle, chunk, digest)
            await asyncio.to_thread(_flush_and_sync, handle)

        if total_bytes == 0:
            raise ApiError(400, "上传文件不能为空")

        await asyncio.to_thread(inspect_uploaded_media, staged, extension)

        song_title, file_path = await asyncio.to_thread(
            _commit_upload,
            index,
            expected_project_id,
            song_key,
            target_dir,
            staged,
            extension,
            digest.hexdigest(),
            is_audio=is_audio,
        )

    await asyncio.to_thread(_analyze_uploaded_beats, index, expected_project_id, song_key)
    kind_label = "音频" if is_audio else "视频"
    tasks.log(f"已导入本地{kind_label} [{song_title}]: {file_path}")
    return file_path
