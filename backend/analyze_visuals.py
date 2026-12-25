"""analyze_visuals.py — Per-region brightness analysis and static-cover detection.

1. Samples 8 frames across each song's [start, end] clip to compute perceived luminance (0..255)
   in three UI text zones (top-left #index, top-right reason, bottom floating glass bar).
   Flags zones with bright/high-key backgrounds (L >= 175 or p85 >= 210) so the MOGRT boosts
   dark drop-shadow strength while keeping crisp white serif typography.
2. Automatically detects static-cover MVs via dual criteria:
   - Low native frame rate (<= 10 fps), OR
   - Low inter-frame pixel Mean Absolute Difference (MAD < 2.5) across 5 sampled frames.
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Callable

import numpy as np

from PIL import Image
from backend.preprocess import extract_cover_palette, extract_image_palette, find_ffmpeg, find_ffprobe, parse_time_str
from backend.schema import SongItem, load_playlist, save_playlist

# Sampled analysis resolution (16:9 scaled down for ultra-fast numpy analysis)
AN_W, AN_H = 320, 180


def probe_video_fps(media_path: Path) -> float:
    """Return native video FPS using ffprobe, or 30.0 on failure."""
    ffprobe = find_ffprobe()
    if not ffprobe:
        return 30.0
    try:
        cmd = [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=r_frame_rate",
            "-of",
            "csv=p=0",
            str(media_path),
        ]
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            check=False,
            timeout=15,
        )
        if proc.returncode != 0:
            return 30.0
        out = proc.stdout.strip()
        if "/" in out:
            num, den = out.split("/", 1)
            d = float(den)
            return float(num) / d if d > 0 else 30.0
        return float(out)
    except Exception:
        return 30.0


def sample_clip_frames(
    ffmpeg: str,
    media_path: Path,
    start_sec: float,
    dur_sec: float,
    num_samples: int = 8,
) -> list[np.ndarray]:
    """Extract evenly spaced RGB frames at 320x180 across [start_sec, start_sec + dur_sec] in one pass."""
    frames: list[np.ndarray] = []
    if dur_sec <= 0.2 or num_samples <= 0:
        return frames
    sample_fps = num_samples / float(dur_sec)
    cmd = [
        ffmpeg,
        "-y",
        "-ss",
        f"{max(0.0, start_sec):.3f}",
        "-t",
        f"{dur_sec:.3f}",
        "-i",
        str(media_path),
        "-vf",
        (
            f"fps={sample_fps:.6f},"
            f"scale={AN_W}:{AN_H}:force_original_aspect_ratio=decrease,"
            f"pad={AN_W}:{AN_H}:(ow-iw)/2:(oh-ih)/2"
        ),
        "-frames:v",
        str(num_samples),
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
    ]
    try:
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            check=False,
            timeout=60,
        )
    except subprocess.TimeoutExpired:
        return frames
    if proc.returncode != 0 or not proc.stdout:
        return frames
    frame_size = AN_W * AN_H * 3
    count = min(num_samples, len(proc.stdout) // frame_size)
    for idx in range(count):
        chunk = proc.stdout[idx * frame_size : (idx + 1) * frame_size]
        arr = np.frombuffer(chunk, dtype=np.uint8).reshape((AN_H, AN_W, 3))
        frames.append(arr)
    return frames


def extract_frames_palette(frames: list[np.ndarray]):
    """Extract a dominant MV palette from sampled RGB24 video frames."""
    if not frames:
        return None
    try:
        stacked = np.concatenate(frames, axis=0)
        return extract_image_palette(Image.fromarray(stacked, mode="RGB"))
    except Exception:
        return None


def analyze_brightness_and_static(
    ffmpeg: str,
    media_path: Path,
    start_sec: float,
    dur_sec: float,
    frames: list[np.ndarray] | None = None,
) -> tuple[dict[str, bool], bool, float]:
    """Analyze 3 UI regions for bright highlights and determine whether the video is a static-cover MV.

    Returns (detected_bright_dict, is_static_mv, mad_score).
    """
    fps = probe_video_fps(media_path)
    if frames is None:
        frames = sample_clip_frames(ffmpeg, media_path, start_sec, dur_sec, num_samples=8)
    if not frames:
        return {"index": False, "reason": False, "bottom": False}, (fps <= 10.5), 0.0

    # Perceived luminance L = 0.299R + 0.587G + 0.114B
    lums = [
        (0.299 * f[:, :, 0] + 0.587 * f[:, :, 1] + 0.114 * f[:, :, 2]).astype(np.float32)
        for f in frames
    ]

    # Region bounding boxes scaled to 320x180 (factor 1/6 of 1920x1080)
    # Index:  X=0..260,    Y=0..180    -> x=0..44,   y=0..30
    # Reason: X=1150..1920,Y=0..280    -> x=192..320,y=0..47
    # Bottom: X=220..1892, Y=870..1056 -> x=37..315, y=145..176
    def is_zone_bright(y0: int, y1: int, x0: int, x1: int) -> bool:
        means = [float(np.mean(L[y0:y1, x0:x1])) for L in lums]
        p85s = [float(np.percentile(L[y0:y1, x0:x1], 85)) for L in lums]
        avg_mean = sum(means) / len(means)
        avg_p85 = sum(p85s) / len(p85s)
        # Trigger strong shadow when overall zone is bright OR has bright white patches
        return avg_mean >= 165.0 or avg_p85 >= 215.0

    detected_bright = {
        "index": is_zone_bright(0, 30, 0, 44),
        "reason": is_zone_bright(0, 47, 192, 320),
        "bottom": is_zone_bright(145, 176, 37, 315),
    }

    # Static-cover MV detection: low fps OR low inter-frame MAD across sampled frames
    mads = []
    for i in range(1, len(lums)):
        mads.append(float(np.mean(np.abs(lums[i] - lums[i - 1]))))
    avg_mad = sum(mads) / len(mads) if mads else 0.0
    is_static = (fps <= 10.5) or (avg_mad < 2.5)

    return detected_bright, is_static, round(avg_mad, 2)


def analyze_song_visuals(
    song: SongItem,
    project_root: Path,
    log: Callable[[str], None] | None = None,
) -> dict:
    """Run brightness, static-cover analysis, and cover palette backfill for a single song."""
    palette_updated = False
    cover_palette = None
    if song.cover_path:
        cover_path = Path(song.cover_path)
        if not cover_path.is_absolute():
            cover_path = project_root / cover_path
        if cover_path.is_file():
            cover_palette = extract_cover_palette(cover_path)

    if song.palette is None and cover_palette is not None:
        song.palette = cover_palette
        palette_updated = True
        if log:
            log(f"Extracted cover palette for {song.title}: {cover_palette.model_dump()}")

    ffmpeg = find_ffmpeg()
    if not ffmpeg:
        return {"title": song.title, "palette": song.palette.model_dump()} if palette_updated and song.palette else {}

    src_rel = song.normalized_path or song.file_path
    if not src_rel:
        return {"title": song.title, "palette": song.palette.model_dump()} if palette_updated and song.palette else {}
    src_path = Path(src_rel)
    if not src_path.is_absolute():
        src_path = project_root / src_path
    if not src_path.is_file():
        return {"title": song.title, "palette": song.palette.model_dump()} if palette_updated and song.palette else {}

    start_sec = parse_time_str(song.start)
    end_sec = parse_time_str(song.end)
    dur_sec = max(1.0, end_sec - start_sec)

    frames = sample_clip_frames(ffmpeg, src_path, start_sec, dur_sec, num_samples=8)
    bright, is_static, mad = analyze_brightness_and_static(ffmpeg, src_path, start_sec, dur_sec, frames=frames)
    song.detected_bright = bright

    is_cover_mv = (
        getattr(song, "media_source", "") == "cover_audio"
        or str(song.file_path or "").endswith("_cover.mp4")
        or str(song.normalized_path or "").endswith("_cover_norm.mp4")
    )
    if is_cover_mv or (is_static and cover_palette is not None):
        if cover_palette is not None:
            song.palette = cover_palette
            palette_updated = True
            if log:
                log(f"Using cover palette for static/cover MV {song.title}: {cover_palette.model_dump()}")
    else:
        mv_palette = extract_frames_palette(frames)
        if mv_palette is not None:
            song.palette = mv_palette
            palette_updated = True
            if log:
                log(f"Extracted MV palette for {song.title}: {mv_palette.model_dump()}")

    summary = {
        "title": song.title,
        "bright": bright,
        "is_static": is_static,
        "mad": mad,
    }
    if song.palette is not None:
        summary["palette"] = song.palette.model_dump()
    if log:
        log(f"Analyzed {song.title}: bright={bright}, static={is_static} (MAD={mad})")
    return summary


def main():
    project_root = Path(__file__).resolve().parent.parent
    playlist_path = project_root / "playlist.json"
    playlist = load_playlist(playlist_path)

    for idx, song in enumerate(playlist.songs, 1):
        print(f"[{idx}/{len(playlist.songs)}] Analyzing visuals for {song.artist} - {song.title} ...")
        analyze_song_visuals(song, project_root, log=print)

    save_playlist(playlist, playlist_path)
    print("Visual analysis saved to playlist.json.")


if __name__ == "__main__":
    main()
