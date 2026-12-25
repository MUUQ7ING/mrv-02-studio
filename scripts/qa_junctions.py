#!/usr/bin/env python3
"""Automated junction QA contact-sheet & static-segment detector (W5e).

Computes junction reveal frames matching `remotion/src/utils/segments.ts` and
`remotion/src/utils/beatAlign.ts`, reports beat-alignment deltas against each
song's BeatMap, renders -6..+6 (step 2) frames around each reveal via Remotion
CLI, stitches `output/qa/junctions.png` with Pillow, and optionally scans a
rendered video for unintended frozen/static spans.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import shutil
import subprocess
import sys
import tempfile
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Optional

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend import remotion_runner  # noqa: E402
from backend.settings import settings  # noqa: E402

# Keep in sync with remotion/src/utils/beatAlign.ts
REVEAL: dict[str, float] = {
    "wipe": 0.05,
    "slide": 0.05,
    "curtain_split": 0.1,
    "blur_slide": 0.35,
    "cross_dissolve": 0.4,
    "zoom_blur": 0.4,
    "cross_zoom": 0.5,
    "whip_pan": 0.5,
    "flash_white": 0.5,
    "flip": 0.5,
    "dip_to_black": 0.55,
    "light_leak": 0.45,
    "light_leak_neon": 0.45,
    "light_leak_warm": 0.45,
    "light_leak_cool": 0.45,
    "color_flood": 0.55,
    "cover_match": 0.6,
    "title_mask": 0.3,
    "none": 0.0,
    "lyric_glow": 0.0,
}

DEFAULT_VIDEO_TRANSITION_SECS = 0.6
DEFAULT_INNER_CLIP_SECS = 0.35
FRAME_OFFSETS = (-6, -4, -2, 0, 2, 4, 6)


def parse_time(raw: Any) -> float:
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val if math.isfinite(val) else 0.0
    s = str(raw or "").strip()
    if not s:
        return 0.0
    sign = -1.0 if s.startswith("-") else 1.0
    if sign < 0:
        s = s[1:].strip()
    parts = s.split(":")
    try:
        if len(parts) == 3:
            total = int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        elif len(parts) == 2:
            total = int(parts[0]) * 60 + float(parts[1])
        else:
            total = float(s)
        return sign * total if math.isfinite(total) else 0.0
    except ValueError:
        return 0.0


def get_reveal_ratio(style: str) -> float:
    return REVEAL.get(style, 0.4)


def _is_valid_bpm(bpm: Any) -> bool:
    return isinstance(bpm, (int, float)) and math.isfinite(float(bpm)) and float(bpm) > 0.0


def resolve_incoming_style(song: dict[str, Any], playlist: dict[str, Any]) -> str:
    style = song.get("transition_style")
    if style and style != "inherit":
        return str(style)
    trans = playlist.get("transition") or {}
    return str(trans.get("video_style") or "cross_dissolve")


def transition_frames(playlist: dict[str, Any], outgoing_song: dict[str, Any], fps: int) -> int:
    safe_fps = max(1, fps)
    trans = playlist.get("transition") or {}
    video_beats = trans.get("video_beats")
    bpm = outgoing_song.get("bpm")
    if (
        isinstance(video_beats, (int, float))
        and math.isfinite(float(video_beats))
        and float(video_beats) > 0.0
        and _is_valid_bpm(bpm)
    ):
        return max(1, round(((float(video_beats) * 60.0) / float(bpm)) * safe_fps))
    secs = max(0.0, float(trans.get("video_duration", DEFAULT_VIDEO_TRANSITION_SECS)))
    return round(secs * safe_fps)


def inner_clip_transition_frames(
    playlist: dict[str, Any], outgoing_song: dict[str, Any], fps: int
) -> int:
    safe_fps = max(1, fps)
    trans = playlist.get("transition") or {}
    video_beats = trans.get("video_beats")
    bpm = outgoing_song.get("bpm")
    if (
        isinstance(video_beats, (int, float))
        and math.isfinite(float(video_beats))
        and float(video_beats) > 0.0
        and _is_valid_bpm(bpm)
    ):
        inner_beats = min(float(video_beats), 1.0)
        return max(1, round(((inner_beats * 60.0) / float(bpm)) * safe_fps))
    return round(DEFAULT_INNER_CLIP_SECS * safe_fps)


def _load_beatmap(song: dict[str, Any], base_dir: Path) -> Optional[dict[str, Any]]:
    beat_path = str(song.get("beat_path") or "").strip()
    if not beat_path:
        return None
    candidate = Path(beat_path)
    if not candidate.is_absolute():
        candidate = base_dir / candidate
    if not candidate.is_file():
        return None
    try:
        data = json.loads(candidate.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def _nearest_downbeat_delta_frames(
    source_sec: float, beatmap: Optional[dict[str, Any]], fps: int
) -> Optional[int]:
    if not beatmap:
        return None
    candidates = beatmap.get("downbeats") or beatmap.get("beats") or []
    valid = [float(t) for t in candidates if isinstance(t, (int, float)) and math.isfinite(float(t))]
    if not valid:
        return None
    nearest = min(valid, key=lambda t: abs(t - source_sec))
    return int(round((source_sec - nearest) * fps))


@dataclass
class JunctionInfo:
    index: int
    song_a_title: str
    song_b_title: str
    style: str
    reveal_ratio: float
    transition_frames: int
    reveal_frame: int
    delta_a_frames: Optional[int]
    delta_b_frames: Optional[int]


def compute_junctions(
    playlist: dict[str, Any],
    *,
    fps: Optional[int] = None,
    base_dir: Optional[Path] = None,
) -> tuple[list[JunctionInfo], int]:
    """Expand playlist segments and return (junctions, total_frames)."""
    eff_fps = max(1, int(fps or playlist.get("fps") or 60))
    root = base_dir or settings.base_dir
    songs = playlist.get("songs") or []

    flat: list[dict[str, Any]] = []
    for song_idx, song in enumerate(songs):
        clips = song.get("clips") or []
        if not clips:
            clips = [{"start": song.get("start", "0:00"), "end": song.get("end", "0:30")}]
        for clip_idx, clip in enumerate(clips):
            start_s = parse_time(clip.get("start"))
            end_s = parse_time(clip.get("end"))
            secs = max(1.0, end_s - start_s)
            flat.append(
                {
                    "song": song,
                    "song_index": song_idx,
                    "clip_index": clip_idx,
                    "clip": clip,
                    "clip_start_sec": start_s,
                    "duration_frames": max(eff_fps, round(secs * eff_fps)),
                }
            )

    beatmap_cache: dict[int, Optional[dict[str, Any]]] = {}

    def get_bm(song_idx: int, song: dict[str, Any]) -> Optional[dict[str, Any]]:
        if song_idx not in beatmap_cache:
            beatmap_cache[song_idx] = _load_beatmap(song, root)
        return beatmap_cache[song_idx]

    cursor = 0
    junctions: list[JunctionInfo] = []
    for idx, item in enumerate(flat):
        start_frame = cursor
        dur = item["duration_frames"]
        nxt = flat[idx + 1] if idx + 1 < len(flat) else None

        if nxt is None:
            cursor += dur
            continue

        song_a = item["song"]
        song_b = nxt["song"]
        black_frames = 0
        trans_frames = 0
        style = "none"

        if nxt["song_index"] == item["song_index"]:
            style = "cross_dissolve"
            trans_frames = inner_clip_transition_frames(playlist, song_a, eff_fps)
        else:
            incoming_black = song_b.get("incoming_black") or {}
            black_dur = float(incoming_black.get("duration") or 0.0)
            if black_dur > 0.0:
                black_frames = max(1, round(black_dur * eff_fps))
            else:
                style = resolve_incoming_style(song_b, playlist)
                v_frames = transition_frames(playlist, song_a, eff_fps)
                if style in ("light_leak", "light_leak_neon", "none", "lyric_glow"):
                    trans_frames = 0
                else:
                    trans_frames = v_frames

        if black_frames == 0:
            r = get_reveal_ratio(style)
            if trans_frames > 0:
                reveal_frame = start_frame + dur - trans_frames + round(r * trans_frames)
            else:
                reveal_frame = start_frame + dur

            next_start_frame = start_frame + dur - trans_frames
            a_src_sec = item["clip_start_sec"] + (reveal_frame - start_frame) / eff_fps
            b_src_sec = nxt["clip_start_sec"] + (reveal_frame - next_start_frame) / eff_fps

            delta_a = _nearest_downbeat_delta_frames(
                a_src_sec, get_bm(item["song_index"], song_a), eff_fps
            )
            delta_b = _nearest_downbeat_delta_frames(
                b_src_sec, get_bm(nxt["song_index"], song_b), eff_fps
            )

            junctions.append(
                JunctionInfo(
                    index=len(junctions),
                    song_a_title=str(song_a.get("title") or f"Track {item['song_index'] + 1}"),
                    song_b_title=str(song_b.get("title") or f"Track {nxt['song_index'] + 1}"),
                    style=style,
                    reveal_ratio=r,
                    transition_frames=trans_frames,
                    reveal_frame=reveal_frame,
                    delta_a_frames=delta_a,
                    delta_b_frames=delta_b,
                )
            )

        cursor += dur - trans_frames + black_frames

    return junctions, max(eff_fps, cursor)


def _render_still(
    npx: str,
    env: dict[str, str],
    props_file: Path,
    out_png: Path,
    frame: int,
) -> Path:
    cmd = [
        npx,
        "remotion",
        "still",
        "src/index.ts",
        "MusicRecVideo",
        str(out_png),
        f"--frame={frame}",
        f"--props={props_file}",
        f"--public-dir={settings.remotion_public_dir}",
    ]
    res = subprocess.run(
        cmd,
        cwd=str(settings.remotion_dir),
        env=env,
        capture_output=True,
        text=True,
        timeout=180,
    )
    if res.returncode != 0:
        raise RuntimeError(f"remotion still failed at frame {frame}:\n{res.stdout}\n{res.stderr}")
    return out_png


def _fmt_delta(delta: Optional[int]) -> str:
    if delta is None:
        return "n/a"
    return f"{delta:+d}f"


def build_contact_sheet(
    junctions: list[JunctionInfo],
    frame_images: dict[tuple[int, int], Path],
    out_path: Path,
    *,
    thumb_width: int = 320,
) -> Path:
    """Stitch per-junction frame strips into a single annotated PNG."""
    cols = len(FRAME_OFFSETS)
    thumb_h = max(1, round(thumb_width * 9 / 16))
    pad = 8
    header_h = 34
    col_label_h = 20
    row_h = header_h + col_label_h + thumb_h + pad

    sheet_w = pad + cols * (thumb_width + pad)
    sheet_h = max(row_h, pad + len(junctions) * row_h)

    sheet = Image.new("RGB", (sheet_w, sheet_h), (18, 20, 24))
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()

    for r_idx, j in enumerate(junctions):
        y0 = pad + r_idx * row_h
        header_text = (
            f"J{j.index + 1}: {j.song_a_title} -> {j.song_b_title} | "
            f"{j.style} (r={j.reveal_ratio:.2f}, D={j.transition_frames}f) | "
            f"reveal=@{j.reveal_frame} | beat delta A:{_fmt_delta(j.delta_a_frames)} B:{_fmt_delta(j.delta_b_frames)}"
        )
        draw.rectangle([pad, y0, sheet_w - pad, y0 + header_h - 4], fill=(30, 34, 42))
        draw.text((pad + 8, y0 + 9), header_text, fill=(238, 240, 244), font=font)

        for c_idx, offset in enumerate(FRAME_OFFSETS):
            x0 = pad + c_idx * (thumb_width + pad)
            y_label = y0 + header_h
            y_img = y_label + col_label_h
            is_reveal = offset == 0
            label = f"{offset:+d}f (REVEAL)" if is_reveal else f"{offset:+d}f"
            label_color = (250, 204, 21) if is_reveal else (160, 168, 180)
            draw.text((x0 + 4, y_label + 2), label, fill=label_color, font=font)

            img_path = frame_images.get((j.index, offset))
            if img_path and img_path.is_file():
                with Image.open(img_path) as im:
                    thumb = im.convert("RGB").resize((thumb_width, thumb_h), Image.Resampling.LANCZOS)
                sheet.paste(thumb, (x0, y_img))
            else:
                draw.rectangle([x0, y_img, x0 + thumb_width, y_img + thumb_h], fill=(45, 48, 56))
                draw.text((x0 + 10, y_img + thumb_h // 2 - 6), "MISSING", fill=(220, 80, 80), font=font)

            if is_reveal:
                draw.rectangle(
                    [x0, y_img, x0 + thumb_width - 1, y_img + thumb_h - 1],
                    outline=(250, 204, 21),
                    width=2,
                )

    out_path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(out_path)
    return out_path


def detect_static_segments(
    video_path: Path,
    *,
    sample_interval: float = 0.25,
    diff_threshold: float = 1.5,
    min_duration: float = 1.0,
    width: int = 160,
    height: int = 90,
) -> list[dict[str, float]]:
    """Sample frames every *sample_interval* seconds and flag spans > *min_duration* with low diff."""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found in PATH")
    if not video_path.is_file():
        raise FileNotFoundError(f"Video not found: {video_path}")

    sample_fps = 1.0 / max(0.05, sample_interval)
    cmd = [
        ffmpeg,
        "-v",
        "error",
        "-i",
        str(video_path),
        "-vf",
        f"fps={sample_fps:.4f},scale={width}:{height}",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
    ]
    res = subprocess.run(cmd, capture_output=True, timeout=180)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg decode failed: {res.stderr.decode('utf-8', errors='replace')}")

    frame_bytes = width * height * 3
    raw = res.stdout
    n_frames = len(raw) // frame_bytes
    if n_frames < 2:
        return []

    frames = np.frombuffer(raw[: n_frames * frame_bytes], dtype=np.uint8).reshape(
        (n_frames, height, width, 3)
    )
    diffs = np.mean(
        np.abs(frames[1:].astype(np.float32) - frames[:-1].astype(np.float32)),
        axis=(1, 2, 3),
    )

    spans: list[dict[str, float]] = []
    run_start: Optional[int] = None
    run_diffs: list[float] = []

    def flush(end_idx: int) -> None:
        nonlocal run_start, run_diffs
        if run_start is None:
            return
        start_sec = run_start * sample_interval
        end_sec = end_idx * sample_interval
        dur = end_sec - start_sec
        if dur > min_duration:
            spans.append(
                {
                    "start": round(start_sec, 3),
                    "end": round(end_sec, 3),
                    "duration": round(dur, 3),
                    "mean_diff": round(float(np.mean(run_diffs)), 4),
                }
            )
        run_start = None
        run_diffs = []

    for i, d in enumerate(diffs):
        if float(d) < diff_threshold:
            if run_start is None:
                run_start = i
                run_diffs = [float(d)]
            else:
                run_diffs.append(float(d))
        else:
            flush(i)
    flush(len(diffs))
    return spans


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Render junction reveal QA strips and detect frozen/static video segments."
    )
    parser.add_argument(
        "--playlist",
        type=Path,
        default=settings.playlist_file,
        help="Path to playlist.json (default: project playlist.json).",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=settings.output_dir / "qa",
        help="Directory for QA output artifacts (default: output/qa).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Compute and print junction reveal frames & beat deltas without invoking Remotion.",
    )
    parser.add_argument(
        "--video",
        type=Path,
        default=None,
        help="Optional rendered video file to scan for frozen/static spans (>1s).",
    )
    parser.add_argument(
        "--fps",
        type=int,
        default=None,
        help="Override playlist FPS.",
    )
    parser.add_argument(
        "--thumb-width",
        type=int,
        default=320,
        help="Thumbnail width in pixels for junctions.png (default: 320).",
    )
    parser.add_argument(
        "--diff-threshold",
        type=float,
        default=1.5,
        help="Mean RGB pixel diff threshold for static-segment detection (default: 1.5).",
    )
    parser.add_argument(
        "--min-freeze-sec",
        type=float,
        default=1.0,
        help="Minimum duration in seconds to flag a static segment (default: 1.0).",
    )
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    if not args.playlist.is_file():
        print(f"Playlist file not found: {args.playlist}", file=sys.stderr)
        return 1

    playlist = json.loads(args.playlist.read_text(encoding="utf-8"))
    junctions, total_frames = compute_junctions(
        playlist, fps=args.fps, base_dir=settings.base_dir
    )

    print(
        f"Playlist: {args.playlist} | {len(playlist.get('songs') or [])} songs | "
        f"{len(junctions)} junctions | total_frames={total_frames}"
    )
    for j in junctions:
        print(
            f"  [J{j.index + 1}] {j.song_a_title} -> {j.song_b_title} | "
            f"style={j.style} r={j.reveal_ratio:.2f} D={j.transition_frames}f "
            f"reveal_frame={j.reveal_frame} "
            f"deltaA={_fmt_delta(j.delta_a_frames)} deltaB={_fmt_delta(j.delta_b_frames)}"
        )

    if args.dry_run:
        if args.video is not None:
            print(f"[dry-run] Skipping static-segment scan for {args.video}")
        print("[dry-run] Skipping Remotion still rendering and contact-sheet stitching.")
        return 0

    args.output_dir.mkdir(parents=True, exist_ok=True)
    summary_path = args.output_dir / "junctions.json"
    summary_path.write_text(
        json.dumps([asdict(j) for j in junctions], ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    if junctions:
        remotion_runner.ensure_public_links()
        env = remotion_runner.remotion_env()
        npx = remotion_runner.npx_cmd()
        frame_images: dict[tuple[int, int], Path] = {}
        with tempfile.TemporaryDirectory(prefix="mrv_qa_") as tmp:
            tmp_dir = Path(tmp)
            props_file = tmp_dir / "props.json"
            props_file.write_text(
                json.dumps({"playlist": playlist}, ensure_ascii=False), encoding="utf-8"
            )
            for j in junctions:
                for offset in FRAME_OFFSETS:
                    target_frame = max(0, min(total_frames - 1, j.reveal_frame + offset))
                    still_png = tmp_dir / f"j{j.index}_{offset:+d}.png"
                    _render_still(npx, env, props_file, still_png, target_frame)
                    frame_images[(j.index, offset)] = still_png

            sheet_path = build_contact_sheet(
                junctions,
                frame_images,
                args.output_dir / "junctions.png",
                thumb_width=args.thumb_width,
            )
            print(f"Wrote QA contact sheet: {sheet_path}")
    else:
        print("No junctions found; skipped contact-sheet rendering.")

    if args.video is not None:
        spans = detect_static_segments(
            args.video,
            diff_threshold=args.diff_threshold,
            min_duration=args.min_freeze_sec,
        )
        print(f"Static-segment scan ({args.video}): {len(spans)} span(s) > {args.min_freeze_sec}s")
        for s in spans:
            print(
                f"  FREEZE {s['start']:.2f}s .. {s['end']:.2f}s "
                f"(dur={s['duration']:.2f}s, mean_diff={s['mean_diff']:.3f})"
            )

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
