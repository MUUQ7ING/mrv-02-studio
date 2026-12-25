"""Local-first cover-art video synthesis, Remotion audio compatibility, and pluggable AudioProvider."""

from __future__ import annotations

import importlib
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Callable, Optional, Protocol, runtime_checkable

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageOps

from backend import download as download_mod
from backend import preprocess as preprocess_mod
from backend.download import to_relative_path
from backend.preprocess import find_ffmpeg
from backend.schema import SongItem
from backend.settings import settings

LOCAL_AUDIO_EXTENSIONS = (".m4a", ".mp3", ".wav", ".flac", ".ogg", ".aac")
EXTERNAL_PROVIDER_ENV = "MRV_AUDIO_PROVIDER_MODULE"


@runtime_checkable
class AudioProvider(Protocol):
    """Protocol for resolving or providing a local audio file for a SongItem."""

    name: str

    def resolve_audio(
        self,
        song: SongItem,
        base_dir: Path,
        *,
        quality: str | None = None,
        force: bool = False,
        log_fn: Callable[[str], None] | None = None,
    ) -> tuple[Path, str]:
        ...


def _ensure_remotion_compatible_audio(audio_path: Path, log: Callable[[str], None]) -> Path:
    """Transcode FLAC to 320k AAC M4A for Remotion/Chromium playback compatibility."""
    if audio_path.suffix.lower() != ".flac":
        return audio_path
    m4a_path = audio_path.with_suffix(".m4a")
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        log("[音频兼容] 未找到 FFmpeg，保留原 FLAC 文件")
        return audio_path
    tmp_m4a = m4a_path.with_suffix(".tmp.m4a")
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(audio_path),
        "-vn",
        "-c:a",
        "aac",
        "-b:a",
        "320k",
        "-movflags",
        "+faststart",
        str(tmp_m4a),
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
    except subprocess.TimeoutExpired:
        tmp_m4a.unlink(missing_ok=True)
        log("[音频兼容] FLAC 转码 M4A 超时，保留原文件")
        return audio_path
    if res.returncode != 0 or not tmp_m4a.is_file() or tmp_m4a.stat().st_size < 4096:
        tmp_m4a.unlink(missing_ok=True)
        err_tail = res.stderr[-200:] if res.stderr else ""
        log(f"[音频兼容] FLAC 转码 M4A 失败，保留原文件: {err_tail}")
        return audio_path
    os.replace(tmp_m4a, m4a_path)
    try:
        audio_path.unlink()
    except OSError:
        pass
    log(f"[音频兼容] 已将 FLAC 转码为 Remotion 兼容格式: {m4a_path.name}")
    return m4a_path


class LocalAudioProvider:
    """Default compliant AudioProvider resolving local workspace audio assets."""

    name = "local"

    def resolve_audio(
        self,
        song: SongItem,
        base_dir: Path,
        *,
        quality: str | None = None,
        force: bool = False,
        log_fn: Callable[[str], None] | None = None,
    ) -> tuple[Path, str]:
        del quality, force
        log = log_fn or (lambda _msg: None)
        base = Path(base_dir).resolve()

        raw_audio = (song.audio_path or "").strip()
        if raw_audio:
            resolved = download_mod.resolve_file_path(
                raw_audio, base_dir=str(base), raw_dir=str(base / "raw")
            )
            if resolved:
                candidate = Path(resolved).resolve()
                if candidate.is_file() and candidate.is_relative_to(base):
                    compat = _ensure_remotion_compatible_audio(candidate, log)
                    return compat, compat.suffix.lstrip(".").lower() or "local"

        stem = download_mod.song_media_stem(song)
        audio_dir = base / "audio"
        for ext in LOCAL_AUDIO_EXTENSIONS:
            candidate = (audio_dir / f"{stem}{ext}").resolve()
            if candidate.is_file() and candidate.is_relative_to(base):
                compat = _ensure_remotion_compatible_audio(candidate, log)
                return compat, compat.suffix.lstrip(".").lower() or "local"

        raise RuntimeError(
            f"曲目《{song.title}》缺少本地音频文件（audio_path），"
            "请先上传或关联本地音频素材，或通过 MRV_AUDIO_PROVIDER_MODULE 注入外部 AudioProvider"
        )


def has_external_audio_provider() -> bool:
    return bool(os.environ.get(EXTERNAL_PROVIDER_ENV, "").strip())


def get_audio_provider() -> AudioProvider:
    """Return LocalAudioProvider by default, or load an out-of-repo provider via MRV_AUDIO_PROVIDER_MODULE."""
    spec = os.environ.get(EXTERNAL_PROVIDER_ENV, "").strip()
    if not spec:
        return LocalAudioProvider()

    module_name, _, attr_name = spec.partition(":")
    module = importlib.import_module(module_name)
    if attr_name:
        target = getattr(module, attr_name)
        provider = target() if callable(target) else target
    elif hasattr(module, "create_provider") and callable(module.create_provider):
        provider = module.create_provider()
    elif hasattr(module, "AudioProvider"):
        target = getattr(module, "AudioProvider")
        provider = target() if callable(target) else target
    else:
        raise RuntimeError(
            f"外部音频插件 {spec!r} 未导出 create_provider() 或 AudioProvider"
        )

    if not isinstance(provider, AudioProvider):
        raise TypeError(f"外部音频插件 {spec!r} 未实现 AudioProvider 协议")
    return provider


def get_audio_provider_status() -> dict:
    external_spec = os.environ.get(EXTERNAL_PROVIDER_ENV, "").strip()
    return {
        "provider": "external" if external_spec else "local",
        "external_configured": bool(external_spec),
    }


def resolve_reference_audio(
    song: SongItem | dict,
    base_dir: Path,
    *,
    log_fn: Callable[[str], None] | None = None,
    provider: AudioProvider | None = None,
) -> Optional[Path]:
    """Resolve a reference studio audio track for lyrics DTW sync via local file or external provider."""
    song_model = song if isinstance(song, SongItem) else SongItem.model_validate(song)
    active_provider = provider or get_audio_provider()
    try:
        resolved, _quality = active_provider.resolve_audio(
            song_model, base_dir, log_fn=log_fn
        )
        return resolved.resolve()
    except RuntimeError:
        return None


def _render_cover_backdrop_frame(
    cover_path: Path | None,
    out_frame: Path,
    width: int = 1920,
    height: int = 1080,
) -> Path:
    """Build a 1080p backdrop PNG with blurred darkened album art and a centered rounded square cover."""
    if cover_path and cover_path.is_file():
        with Image.open(cover_path) as src:
            rgb = src.convert("RGB")
            bg = ImageOps.fit(rgb, (width, height), method=Image.Resampling.LANCZOS)
            bg = bg.filter(ImageFilter.GaussianBlur(radius=42))
            bg = ImageEnhance.Brightness(bg).enhance(0.38)
            bg = ImageEnhance.Color(bg).enhance(1.15)
            canvas = bg.convert("RGBA")

            art_size = int(min(width, height) * 0.56)
            art = ImageOps.fit(rgb, (art_size, art_size), method=Image.Resampling.LANCZOS).convert("RGBA")
            radius = max(18, int(art_size * 0.045))

            mask = Image.new("L", (art_size, art_size), 0)
            draw = ImageDraw.Draw(mask)
            draw.rounded_rectangle((0, 0, art_size - 1, art_size - 1), radius=radius, fill=255)
            art.putalpha(mask)

            shadow_pad = 48
            shadow_canvas = Image.new(
                "RGBA", (art_size + shadow_pad * 2, art_size + shadow_pad * 2), (0, 0, 0, 0)
            )
            s_draw = ImageDraw.Draw(shadow_canvas)
            s_draw.rounded_rectangle(
                (shadow_pad, shadow_pad + 14, shadow_pad + art_size - 1, shadow_pad + art_size + 13),
                radius=radius,
                fill=(0, 0, 0, 165),
            )
            shadow_canvas = shadow_canvas.filter(ImageFilter.GaussianBlur(radius=24))

            cx = (width - art_size) // 2
            cy = (height - art_size) // 2 - int(height * 0.03)
            canvas.alpha_composite(shadow_canvas, (cx - shadow_pad, cy - shadow_pad))
            canvas.alpha_composite(art, (cx, cy))
            final_img = canvas.convert("RGB")
    else:
        final_img = Image.new("RGB", (width, height), (18, 18, 24))

    out_frame.parent.mkdir(parents=True, exist_ok=True)
    final_img.save(out_frame, format="PNG")
    return out_frame


def compose_cover_video(
    audio_path: Path,
    cover_path: Path | None,
    out_mp4: Path,
    width: int = 1920,
    height: int = 1080,
    fps: int = 30,
    log_fn: Callable[[str], None] | None = None,
) -> Path:
    """Mux a local audio file with a 1080p album-cover backdrop frame into a standard MP4."""
    log = log_fn or (lambda _msg: None)
    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("未找到 FFmpeg，无法将音频与专辑封面合成为 MP4 视频")
    if not audio_path.is_file():
        raise FileNotFoundError(f"音频文件不存在: {audio_path}")

    out_mp4.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tmp:
        frame_png = Path(tmp.name)

    tmp_mp4 = out_mp4.with_suffix(".tmp.mp4")
    try:
        _render_cover_backdrop_frame(cover_path, frame_png, width=width, height=height)
        log(f"[封面视频合成] 正在用专辑封面合成 {width}x{height} MP4...")

        cmd = [
            ffmpeg,
            "-y",
            "-loop",
            "1",
            "-framerate",
            str(fps),
            "-i",
            str(frame_png),
            "-i",
            str(audio_path),
            "-c:v",
            "libx264",
            "-tune",
            "stillimage",
            "-preset",
            "veryfast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "320k",
            "-ar",
            "48000",
            "-ac",
            "2",
            "-shortest",
            "-movflags",
            "+faststart",
            str(tmp_mp4),
        ]
        try:
            res = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=600)
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("FFmpeg 合成视频超时") from exc
        if res.returncode != 0 or not tmp_mp4.is_file():
            err_tail = (res.stderr or "").strip().splitlines()[-4:]
            raise RuntimeError(f"FFmpeg 合成视频失败: {' | '.join(err_tail)}")

        os.replace(tmp_mp4, out_mp4)
        size_mb = out_mp4.stat().st_size / (1024 * 1024)
        log(f"[封面视频合成] 完成: {out_mp4.name} ({size_mb:.2f} MB)")
        return out_mp4
    finally:
        for p in (frame_png, tmp_mp4):
            if p.is_file():
                try:
                    p.unlink()
                except OSError:
                    pass


def prepare_cover_media_for_song(
    song: SongItem,
    base_dir: Path | None = None,
    mode: str = "video",
    quality: str | None = None,
    auto_fallback: bool = True,
    force: bool = True,
    width: int = 1920,
    height: int = 1080,
    fps: int = 30,
    log_fn: Callable[[str], None] | None = None,
    provider: AudioProvider | None = None,
) -> dict:
    """Resolve audio via AudioProvider and optionally synthesize a 1080p cover-art MP4."""
    del auto_fallback
    log = log_fn or (lambda _msg: None)
    root = Path(base_dir) if base_dir is not None else settings.base_dir
    active_provider = provider or get_audio_provider()

    audio_path, actual_quality = active_provider.resolve_audio(
        song=song,
        base_dir=root,
        quality=quality,
        force=force,
        log_fn=log,
    )
    song.audio_path = to_relative_path(str(audio_path), str(root))

    cover_path = preprocess_mod.ensure_local_cover(
        song,
        root,
        size=800,
        force=False,
        log_fn=log,
    )

    result = {
        "song_id": song.song_id or song.netease_id or "",
        "quality": actual_quality,
        "audio_path": song.audio_path,
        "cover_path": song.cover_path,
        "video_path": "",
    }

    if mode == "video":
        stem = download_mod.song_media_stem(song)
        raw_mp4 = root / "raw" / f"{stem}_cover.mp4"
        if force or not raw_mp4.is_file():
            compose_cover_video(
                audio_path=audio_path,
                cover_path=cover_path,
                out_mp4=raw_mp4,
                width=width,
                height=height,
                fps=fps,
                log_fn=log,
            )
        song.file_path = to_relative_path(str(raw_mp4), str(root))
        result["video_path"] = song.file_path

    return result
