"""On-demand DJ bass-swap stem splitter (lowpass / highpass at 150 Hz)."""

from __future__ import annotations

import json
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Callable, Optional

from backend import download as download_mod
from backend import preprocess as preprocess_mod

STEMS_VERSION = 1
CROSSOVER_HZ = 150
STEM_SUBPROCESS_TIMEOUT = 300


def _song_get(song, key: str, default=""):
    if isinstance(song, dict):
        return song.get(key, default)
    return getattr(song, key, default)


def stem_id_for_song(song) -> str:
    """Return a deterministic stem identifier matching Remotion's SongSegment lookup."""
    song_id = str(_song_get(song, "song_id", "") or "").strip()
    if song_id:
        return song_id
    beat_path = str(_song_get(song, "beat_path", "") or "").strip()
    if beat_path:
        stem = Path(beat_path).stem
        if stem:
            return stem
    return download_mod.song_media_stem(song)


def resolve_song_audio_source(song, base_dir: Path) -> Optional[tuple[Path, str]]:
    """Find the best available local audio/video file for *song*."""
    raw_dir = base_dir / "raw"
    for key in ("normalized_path", "file_path", "audio_path"):
        raw = str(_song_get(song, key, "") or "").strip()
        if not raw:
            continue
        resolved = download_mod.resolve_file_path(
            raw, base_dir=str(base_dir), raw_dir=str(raw_dir)
        )
        if resolved and os.path.isfile(resolved):
            path = Path(resolved).resolve()
            try:
                rel = path.relative_to(base_dir.resolve()).as_posix()
            except ValueError:
                rel = path.name
            return path, rel
    return None


def stem_paths(song, base_dir: Path) -> tuple[Path, Path, Path]:
    """Return (low_path, high_path, meta_path) under processed/stems/."""
    sid = stem_id_for_song(song)
    stems_dir = base_dir / "processed" / "stems"
    return (
        stems_dir / f"{sid}_low.m4a",
        stems_dir / f"{sid}_high.m4a",
        stems_dir / f"{sid}.json",
    )


def _write_json_atomic(target: Path, payload: dict) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent)
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_name, target)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _load_cached_meta(
    meta_path: Path,
    low_path: Path,
    high_path: Path,
    *,
    source_rel: str,
    source_mtime_ns: int,
    source_size: int,
    crossover_hz: int,
) -> Optional[dict]:
    if not (meta_path.is_file() and low_path.is_file() and high_path.is_file()):
        return None
    if low_path.stat().st_size == 0 or high_path.stat().st_size == 0:
        return None
    try:
        data = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if (
        isinstance(data, dict)
        and data.get("version") == STEMS_VERSION
        and data.get("crossover_hz") == crossover_hz
        and data.get("source") == source_rel
        and data.get("source_mtime_ns") == source_mtime_ns
        and data.get("source_size") == source_size
    ):
        return data
    return None


def split_audio_stems(
    source_path: Path,
    low_out: Path,
    high_out: Path,
    *,
    crossover_hz: int = CROSSOVER_HZ,
) -> tuple[Path, Path]:
    """Split *source_path* into lowpass and highpass AAC .m4a stems using ffmpeg."""
    ffmpeg = preprocess_mod.find_ffmpeg()
    if not ffmpeg:
        raise RuntimeError("ffmpeg executable not found")
    if not source_path.is_file():
        raise FileNotFoundError(f"Audio source not found: {source_path}")

    low_out.parent.mkdir(parents=True, exist_ok=True)
    high_out.parent.mkdir(parents=True, exist_ok=True)

    tmp_low = low_out.with_name(f".{low_out.stem}.tmp.m4a")
    tmp_high = high_out.with_name(f".{high_out.stem}.tmp.m4a")

    filter_complex = (
        f"[0:a]asplit=2[a_low][a_high];"
        f"[a_low]lowpass=f={crossover_hz}:poles=2[low];"
        f"[a_high]highpass=f={crossover_hz}:poles=2[high]"
    )
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        str(source_path),
        "-filter_complex",
        filter_complex,
        "-map",
        "[low]",
        "-vn",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        str(tmp_low),
        "-map",
        "[high]",
        "-vn",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        str(tmp_high),
    ]

    try:
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=STEM_SUBPROCESS_TIMEOUT,
        )
    except subprocess.TimeoutExpired as exc:
        tmp_low.unlink(missing_ok=True)
        tmp_high.unlink(missing_ok=True)
        raise RuntimeError(f"ffmpeg timed out splitting stems for {source_path.name}") from exc

    if (
        proc.returncode != 0
        or not tmp_low.is_file()
        or not tmp_high.is_file()
        or tmp_low.stat().st_size == 0
        or tmp_high.stat().st_size == 0
    ):
        tmp_low.unlink(missing_ok=True)
        tmp_high.unlink(missing_ok=True)
        raise RuntimeError(
            f"ffmpeg failed splitting stems for {source_path.name}: {proc.stderr.strip()}"
        )

    tmp_low.replace(low_out)
    tmp_high.replace(high_out)
    return low_out, high_out


def ensure_stems_for_song(
    song,
    base_dir: Path,
    *,
    crossover_hz: int = CROSSOVER_HZ,
    force: bool = False,
    log_fn: Optional[Callable[[str], None]] = None,
) -> Optional[dict]:
    """Ensure low/high stems exist for *song* under processed/stems/ with mtime/size caching."""
    resolved = resolve_song_audio_source(song, base_dir)
    if resolved is None:
        return None
    source_path, source_rel = resolved
    stat = source_path.stat()
    low_path, high_path, meta_path = stem_paths(song, base_dir)

    if not force:
        cached = _load_cached_meta(
            meta_path,
            low_path,
            high_path,
            source_rel=source_rel,
            source_mtime_ns=stat.st_mtime_ns,
            source_size=stat.st_size,
            crossover_hz=crossover_hz,
        )
        if cached is not None:
            return cached

    split_audio_stems(source_path, low_path, high_path, crossover_hz=crossover_hz)

    sid = stem_id_for_song(song)
    meta = {
        "version": STEMS_VERSION,
        "stem_id": sid,
        "crossover_hz": crossover_hz,
        "source": source_rel,
        "source_mtime_ns": stat.st_mtime_ns,
        "source_size": stat.st_size,
        "low": f"processed/stems/{sid}_low.m4a",
        "high": f"processed/stems/{sid}_high.m4a",
    }
    _write_json_atomic(meta_path, meta)
    if log_fn is not None:
        title = _song_get(song, "title", sid)
        log_fn(f"✓ 低频交换分轨已生成 ({crossover_hz}Hz): {title}")
    return meta


def _is_bass_swap_enabled(playlist) -> bool:
    transition = (
        playlist.get("transition")
        if isinstance(playlist, dict)
        else getattr(playlist, "transition", None)
    )
    if transition is None:
        return False
    if isinstance(transition, dict):
        return bool(transition.get("bass_swap", False))
    return bool(getattr(transition, "bass_swap", False))


def ensure_stems_for_playlist(
    playlist,
    base_dir: Path,
    *,
    force: bool = False,
    log_fn: Optional[Callable[[str], None]] = None,
) -> list[dict]:
    """Generate low/high stems for all songs in *playlist* when transition.bass_swap is enabled."""
    if not _is_bass_swap_enabled(playlist):
        return []
    songs = (
        playlist.get("songs", [])
        if isinstance(playlist, dict)
        else getattr(playlist, "songs", [])
    )
    results: list[dict] = []
    for song in songs:
        try:
            meta = ensure_stems_for_song(song, base_dir, force=force, log_fn=log_fn)
            if meta is not None:
                results.append(meta)
        except Exception as exc:
            if log_fn is not None:
                title = _song_get(song, "title", "")
                log_fn(f"低频交换分轨失败 ({title}): {exc}")
    return results
