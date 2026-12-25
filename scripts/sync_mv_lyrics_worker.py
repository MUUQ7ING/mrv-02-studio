#!/usr/bin/env python3
"""Standalone groupmm/synctoolbox MrMsDTW audio-to-audio lyrics alignment worker.

Runs inside `.venv-beats`. Maps studio-track lyric timestamps (`ref_audio`) onto
an MV audio track (`mv_audio`) even when the MV has cinematic intros, dialogue
breaks, trimmed verses/bridges, or slight tempo edits.

Usage:
  echo '{"times": [12.5, 16.0, ...]}' | .venv-beats/bin/python scripts/sync_mv_lyrics_worker.py <ref_audio> <mv_audio>

Outputs JSON on stdout:
  {
    "mode": "offset" | "warp",
    "offset": 3.0,
    "std": 0.067,
    "mapped_times": [15.5, 19.0, ...],
    "ref_duration": 210.4,
    "mv_duration": 214.2
  }
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import numpy as np

SAMPLE_RATE = 22050
FEAT_RATE = 50
CENS_DOWNSAMPLE = 5
LINEAR_STD_THRESHOLD_SEC = 0.28
CHROMA_MIN_HZ = 65.0
CHROMA_MAX_HZ = 4200.0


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


def extract_cens(audio: np.ndarray) -> np.ndarray:
    from synctoolbox.feature.chroma import (
        pitch_to_chroma,
        quantize_chroma,
        quantized_chroma_to_CENS,
    )
    from synctoolbox.feature.pitch import audio_to_pitch_features

    f_pitch = audio_to_pitch_features(
        f_audio=audio,
        Fs=SAMPLE_RATE,
        feature_rate=FEAT_RATE,
        verbose=False,
    )
    f_chroma = pitch_to_chroma(f_pitch=f_pitch)
    f_q = quantize_chroma(f_chroma)
    f_cens, _ = quantized_chroma_to_CENS(f_q, 21, CENS_DOWNSAMPLE, FEAT_RATE)
    return f_cens


def _extract_cens_numpy(audio: np.ndarray) -> np.ndarray:
    """Lightweight pure-NumPy 10 Hz smoothed chroma fallback when synctoolbox is unavailable."""
    y = np.asarray(audio, dtype=np.float32)
    n_fft = 2048
    hop = max(1, int(round(SAMPLE_RATE / FEAT_RATE)))
    pad = n_fft // 2
    y_pad = np.pad(y, (pad, pad), mode="constant")
    if y_pad.size < n_fft:
        y_pad = np.pad(y_pad, (0, n_fft - y_pad.size), mode="constant")

    frames = np.lib.stride_tricks.sliding_window_view(y_pad, n_fft)[::hop]
    window = np.hanning(n_fft).astype(np.float32)
    power = np.abs(np.fft.rfft(frames * window, axis=1)).astype(np.float64) ** 2

    freqs = np.fft.rfftfreq(n_fft, d=1.0 / SAMPLE_RATE)
    mask = (freqs >= CHROMA_MIN_HZ) & (freqs <= CHROMA_MAX_HZ)
    active_freqs = freqs[mask]
    midi = 69.0 + 12.0 * np.log2(active_freqs / 440.0)
    pitch_classes = np.round(midi).astype(np.int64) % 12
    proj = np.zeros((active_freqs.size, 12), dtype=np.float64)
    proj[np.arange(active_freqs.size), pitch_classes] = 1.0

    chroma = power[:, mask] @ proj  # (T, 12)
    l1 = np.sum(chroma, axis=1, keepdims=True)
    energy_floor = max(1e-8, 1e-4 * float(np.max(l1))) if l1.size else 1e-8
    active = l1[:, 0] > energy_floor
    norm_chroma = np.zeros_like(chroma)
    norm_chroma[active] = chroma[active] / l1[active]

    # CENS-like quantization + Hann temporal smoothing + downsampling to 10 Hz
    quant = np.zeros_like(norm_chroma)
    for thresh, weight in ((0.05, 1.0), (0.10, 1.0), (0.20, 1.0), (0.40, 1.0)):
        quant += (norm_chroma >= thresh).astype(np.float64) * weight

    win_len = 21
    k = np.hanning(win_len)
    k = k / max(float(np.sum(k)), 1e-12)
    smoothed = np.vstack([np.convolve(quant[:, c], k, mode="same") for c in range(12)])
    ds = smoothed[:, ::CENS_DOWNSAMPLE]
    norms = np.linalg.norm(ds, axis=0, keepdims=True)
    active_ds = norms[0] > 1e-6
    out = np.zeros_like(ds)
    out[:, active_ds] = ds[:, active_ds] / norms[:, active_ds]
    return out


def _sync_via_numpy_dtw(f_ref: np.ndarray, f_mv: np.ndarray) -> np.ndarray:
    """Standard DTW fallback returning a strictly monotonic (2, K) frame warping path."""
    n = f_ref.shape[1]
    m = f_mv.shape[1]
    if n == 0 or m == 0:
        raise RuntimeError("Empty chroma sequence for DTW alignment")

    ref_active = np.linalg.norm(f_ref, axis=0) > 1e-6
    mv_active = np.linalg.norm(f_mv, axis=0) > 1e-6
    sim = np.clip(f_ref.T @ f_mv, 0.0, 1.0)
    cost = 1.0 - sim
    both_silent = (~ref_active[:, None]) & (~mv_active[None, :])
    one_silent = ref_active[:, None] ^ mv_active[None, :]
    cost[both_silent] = 0.05
    cost[one_silent] = 1.0

    # Step weights mirror synctoolbox: (1, 0): 1.5, (0, 1): 1.5, (1, 1): 2.0
    dp = np.full((n, m), np.inf, dtype=np.float64)
    back = np.zeros((n, m), dtype=np.int8)  # 0=diag, 1=up(i-1,j), 2=left(i,j-1)
    dp[0, 0] = cost[0, 0]
    for i in range(1, n):
        dp[i, 0] = dp[i - 1, 0] + 1.5 * cost[i, 0]
        back[i, 0] = 1
    for j in range(1, m):
        dp[0, j] = dp[0, j - 1] + 1.5 * cost[0, j]
        back[0, j] = 2

    for i in range(1, n):
        row_c = cost[i]
        prev_dp = dp[i - 1]
        cur_dp = dp[i]
        cur_back = back[i]
        for j in range(1, m):
            c_val = row_c[j]
            d_diag = prev_dp[j - 1] + 2.0 * c_val
            d_up = prev_dp[j] + 1.5 * c_val
            d_left = cur_dp[j - 1] + 1.5 * c_val
            if d_diag <= d_up and d_diag <= d_left:
                cur_dp[j] = d_diag
                cur_back[j] = 0
            elif d_up <= d_left:
                cur_dp[j] = d_up
                cur_back[j] = 1
            else:
                cur_dp[j] = d_left
                cur_back[j] = 2

    path_i: list[int] = []
    path_j: list[int] = []
    i, j = n - 1, m - 1
    while True:
        path_i.append(i)
        path_j.append(j)
        if i == 0 and j == 0:
            break
        step = int(back[i, j])
        if step == 0:
            i -= 1
            j -= 1
        elif step == 1:
            i -= 1
        else:
            j -= 1
    path_i.reverse()
    path_j.reverse()

    # Collapse repeated ref frames cleanly into a strictly increasing warping path
    mono_i: list[float] = []
    mono_j: list[float] = []
    idx = 0
    total = len(path_i)
    while idx < total:
        cur_i = path_i[idx]
        end = idx + 1
        while end < total and path_i[end] == cur_i:
            end += 1
        # When jumping across an MV break at a single ref frame, use midpoint of span
        avg_j = float(np.median(path_j[idx:end]))
        if not mono_i:
            mono_i.append(float(cur_i))
            mono_j.append(avg_j)
        elif cur_i > mono_i[-1]:
            mono_i.append(float(cur_i))
            mono_j.append(max(mono_j[-1] + 1e-6, avg_j))
        idx = end

    return np.vstack([np.asarray(mono_i, dtype=np.float64), np.asarray(mono_j, dtype=np.float64)])


def align_audio_times(ref_path: str, mv_path: str, times: list[float]) -> dict:
    y_ref = decode_mono_float32(ref_path, SAMPLE_RATE)
    y_mv = decode_mono_float32(mv_path, SAMPLE_RATE)
    ref_dur = float(y_ref.size) / SAMPLE_RATE
    mv_dur = float(y_mv.size) / SAMPLE_RATE

    eff_rate = FEAT_RATE / CENS_DOWNSAMPLE
    try:
        from synctoolbox.dtw.mrmsdtw import sync_via_mrmsdtw
        from synctoolbox.dtw.utils import make_path_strictly_monotonic

        f_ref = extract_cens(y_ref)
        f_mv = extract_cens(y_mv)
        wp = sync_via_mrmsdtw(
            f_chroma1=f_ref,
            f_chroma2=f_mv,
            input_feature_rate=eff_rate,
            step_weights=np.array([1.5, 1.5, 2.0]),
            threshold_rec=10**6,
            verbose=False,
        )
        wp_mono = make_path_strictly_monotonic(wp)
        engine = "synctoolbox"
    except ImportError:
        f_ref = _extract_cens_numpy(y_ref)
        f_mv = _extract_cens_numpy(y_mv)
        wp_mono = _sync_via_numpy_dtw(f_ref, f_mv)
        engine = "numpy_dtw"

    t_ref = wp_mono[0] / eff_rate
    t_mv = wp_mono[1] / eff_rate

    if times:
        in_arr = np.asarray(times, dtype=np.float64)
        mapped_arr = np.interp(in_arr, t_ref, t_mv)
        # Only measure linearity over lines inside the studio track body
        valid_mask = (in_arr >= 2.0) & (in_arr <= max(2.0, ref_dur - 2.0))
        eval_diffs = (mapped_arr - in_arr)[valid_mask] if np.any(valid_mask) else (mapped_arr - in_arr)
        median_offset = float(np.median(eval_diffs))
        # Robust spread (IQR/1.349 + 90th-percentile deviation) so a single intro/outro quirk doesn't false-trigger warp
        abs_dev = np.abs(eval_diffs - median_offset)
        p90_dev = float(np.percentile(abs_dev, 90)) if abs_dev.size > 0 else 0.0
        std_dev = float(np.std(eval_diffs)) if eval_diffs.size > 0 else 0.0
        mode = "offset" if (std_dev <= LINEAR_STD_THRESHOLD_SEC and p90_dev <= 0.45) else "warp"
        mapped_times = [round(max(0.0, float(t)), 3) for t in mapped_arr]
    else:
        diffs = t_mv - t_ref
        median_offset = float(np.median(diffs))
        std_dev = float(np.std(diffs))
        mode = "offset" if std_dev <= LINEAR_STD_THRESHOLD_SEC else "warp"
        mapped_times = []

    return {
        "mode": mode,
        "offset": round(median_offset, 2),
        "std": round(std_dev, 3),
        "mapped_times": mapped_times,
        "ref_duration": round(ref_dur, 2),
        "mv_duration": round(mv_dur, 2),
        "engine": engine,
    }


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        sys.stderr.write("Usage: sync_mv_lyrics_worker.py <ref_audio> <mv_audio>\n")
        return 2
    ref_path = str(Path(argv[0]))
    mv_path = str(Path(argv[1]))
    times: list[float] = []
    if not sys.stdin.isatty():
        raw = sys.stdin.read().strip()
        if raw:
            payload = json.loads(raw)
            if isinstance(payload, dict) and isinstance(payload.get("times"), list):
                times = [float(x) for x in payload["times"]]
    try:
        res = align_audio_times(ref_path, mv_path, times)
    except Exception as exc:
        res = {"error": str(exc)}
    sys.stdout.write(json.dumps(res, ensure_ascii=False) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
