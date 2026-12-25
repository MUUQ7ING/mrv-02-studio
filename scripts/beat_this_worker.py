#!/usr/bin/env python3
"""Standalone CPJKU/beat_this inference worker (runs inside .venv-beats).

Usage:
  .venv-beats/bin/python scripts/beat_this_worker.py <audio_path> [<audio_path> ...]
  .venv-beats/bin/python scripts/beat_this_worker.py --batch-stdin

Outputs one JSON object per line:
  {"path": "...", "beats": [...], "downbeats": [...], "device": "mps"}
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import numpy as np

SAMPLE_RATE = 22050


def resolve_ffmpeg() -> str:
    return os.environ.get("FFMPEG_PATH", "").strip() or "ffmpeg"


def decode_mono_float32(path: str, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    proc = subprocess.run(
        [
            resolve_ffmpeg(),
            "-v",
            "error",
            "-i",
            path,
            "-vn",
            "-ac",
            "1",
            "-ar",
            str(sample_rate),
            "-f",
            "f32le",
            "-acodec",
            "pcm_f32le",
            "pipe:1",
        ],
        capture_output=True,
        timeout=90,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        err = proc.stderr.decode("utf-8", errors="replace").strip()
        raise RuntimeError(f"ffmpeg decode failed for {path}: {err}")
    return np.frombuffer(proc.stdout, dtype="<f4").copy()


def select_device() -> str:
    import torch

    if torch.backends.mps.is_available():
        return "mps"
    if torch.cuda.is_available():
        return "cuda"
    return "cpu"


def build_tracker(device: str) -> Any:
    from beat_this.inference import Audio2Beats

    return Audio2Beats(checkpoint_path="final0", device=device, dbn=False)


def detect_pychorus_candidates(audio: np.ndarray, sample_rate: int = SAMPLE_RATE) -> list[dict]:
    """Detect repeating chorus segments using pychorus (0 MB weights, ~1s/track)."""
    try:
        import librosa
        from pychorus.helpers import (
            OVERLAP_PERCENT_MARGIN,
            SMOOTHING_SIZE_SEC,
            TimeLagSimilarityMatrix,
            TimeTimeSimilarityMatrix,
            count_overlapping_lines,
            detect_lines,
            local_maxima_rows,
        )
    except Exception:
        return []

    dur = float(audio.size) / float(sample_rate)
    if dur < 20.0:
        return []

    # Use hop_length=4096 (~5.4 fps) matching pychorus's intended resolution
    chroma = librosa.feature.chroma_stft(y=audio, sr=sample_rate, n_fft=16384, hop_length=4096)
    n_frames = chroma.shape[1]
    if n_frames < 20:
        return []
    chroma_sr = n_frames / dur

    tt = TimeTimeSimilarityMatrix(chroma, sample_rate)
    tl = TimeLagSimilarityMatrix(chroma, sample_rate)
    tl.denoise(tt.matrix, max(1, int(SMOOTHING_SIZE_SEC * chroma_sr)))
    candidate_rows = local_maxima_rows(tl.matrix)

    lines = []
    used_clip_len = 15.0
    for clip_len in (15.0, 10.0):
        clip_samples = clip_len * chroma_sr
        lines = detect_lines(tl.matrix, candidate_rows, clip_samples)
        if lines:
            used_clip_len = clip_len
            break
    if not lines:
        return []

    clip_samples = used_clip_len * chroma_sr
    line_scores = count_overlapping_lines(
        lines,
        OVERLAP_PERCENT_MARGIN * clip_samples,
        clip_samples,
    )
    ranked = sorted(line_scores.items(), key=lambda kv: (-kv[1], kv[0].start))
    out: list[dict] = []
    max_score = max((sc for _, sc in ranked), default=1) or 1
    for line, sc in ranked:
        s_sec = max(0.0, float(line.start) / chroma_sr)
        e_sec = min(dur, float(line.end) / chroma_sr)
        if e_sec - s_sec < 8.0:
            continue
        # Deduplicate heavily overlapping lines (>50% overlap)
        overlaps = False
        for kept in out:
            inter = min(e_sec, kept["end"]) - max(s_sec, kept["start"])
            if inter > 0 and inter / min(e_sec - s_sec, kept["end"] - kept["start"]) > 0.5:
                overlaps = True
                break
        if overlaps:
            continue
        norm_score = round(min(1.0, (sc + 1.0) / (max_score + 1.0)), 4)
        out.append({"start": round(s_sec, 3), "end": round(e_sec, 3), "score": norm_score})
        if len(out) >= 5:
            break
    return out


def main(argv: list[str]) -> int:
    batch_stdin = "--batch-stdin" in argv
    chorus_only = "--chorus-only" in argv
    paths = [a for a in argv if a not in ("--batch-stdin", "--chorus-only")]
    if batch_stdin:
        for line in sys.stdin:
            p = line.strip()
            if p:
                paths.append(p)
    if not paths:
        return 0

    device = "cpu" if chorus_only else select_device()
    tracker = None if chorus_only else build_tracker(device)
    cpu_tracker: Any = None

    for raw_path in paths:
        path = str(Path(raw_path))
        try:
            audio = decode_mono_float32(path, SAMPLE_RATE)
            used_device = device
            beats: list[float] = []
            downbeats: list[float] = []
            if tracker is not None:
                try:
                    raw_b, raw_d = tracker(audio, SAMPLE_RATE)
                except Exception:
                    if device == "cpu":
                        raise
                    if cpu_tracker is None:
                        cpu_tracker = build_tracker("cpu")
                    used_device = "cpu"
                    raw_b, raw_d = cpu_tracker(audio, SAMPLE_RATE)
                beats = [round(float(t), 4) for t in raw_b]
                downbeats = [round(float(t), 4) for t in raw_d]
            choruses = detect_pychorus_candidates(audio, SAMPLE_RATE)
            payload = {
                "path": raw_path,
                "beats": beats,
                "downbeats": downbeats,
                "chorus_candidates": choruses,
                "device": used_device,
            }
        except Exception as exc:
            payload = {
                "path": raw_path,
                "error": str(exc),
            }
        sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
        sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
