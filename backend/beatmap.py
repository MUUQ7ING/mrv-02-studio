"""Pure-NumPy beat map analyzer (tempo, beats, downbeats, phrases, drops/breaks, highlights, key)."""

from __future__ import annotations

import json
import math
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Callable, Optional

import numpy as np

from backend import download as download_mod
from backend import preprocess as preprocess_mod
from backend.settings import settings
from backend import waveform as waveform_mod

BEATMAP_VERSION = 1
SAMPLE_RATE = 22050
N_FFT = 2048
HOP_LENGTH = 512
LOW_BAND_HZ = 150.0
MIN_BPM = 60.0
MAX_BPM = 200.0
PRIOR_BPM = 120.0
PRIOR_SIGMA = 0.45  # in log2(BPM) units
BEATS_PER_BAR = 4
PHRASE_BARS = 8
DROP_ENERGY_RATIO = 1.8
BREAK_ENERGY_RATIO = 0.55
DP_TIGHTNESS = 100.0
ONSET_LATENCY_FRAMES = 0.75
CHROMA_MIN_HZ = 65.0
CHROMA_MAX_HZ = 4200.0
MAX_HIGHLIGHTS = 3

# Krumhansl-Schmuckler (1990) key profiles (C=0 .. B=11)
_KS_MAJOR_PROFILE = np.array(
    [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    dtype=np.float64,
)
_KS_MINOR_PROFILE = np.array(
    [6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
    dtype=np.float64,
)
_PITCH_CLASSES = ("C", "C#", "D", "Eb", "E", "F", "F#", "G", "Ab", "A", "Bb", "B")
_CAMELOT_MAJOR = ("8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B")
_CAMELOT_MINOR = ("5A", "12A", "7A", "2A", "9A", "4A", "11A", "6A", "1A", "8A", "3A", "10A")


def decode_mono_float(path: str | Path, *, sample_rate: int = SAMPLE_RATE) -> np.ndarray:
    """Decode audio stream from *path* into mono float32 samples at *sample_rate*."""
    raw = waveform_mod.decode_pcm_bytes(
        str(path),
        sample_rate=sample_rate,
        channels=1,
        codec="pcm_f32le",
        sample_fmt="f32le",
        timeout=60,
    )
    if not raw:
        raise RuntimeError(f"ffmpeg failed to decode audio from {path}")
    samples = np.frombuffer(raw, dtype="<f4")
    if samples.size == 0:
        raise RuntimeError(f"Decoded audio is empty: {path}")
    return samples.astype(np.float32, copy=False)


def _compute_stft_features(
    y: np.ndarray,
    *,
    sr: int = SAMPLE_RATE,
    n_fft: int = N_FFT,
    hop_length: int = HOP_LENGTH,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    """Return (onset_env, low_flux, log_mag, mag) from center-padded STFT."""
    y_f = np.asarray(y, dtype=np.float32)
    pad = n_fft // 2
    y_pad = np.pad(y_f, (pad, pad), mode="constant")
    if y_pad.size < n_fft:
        y_pad = np.pad(y_pad, (0, n_fft - y_pad.size), mode="constant")

    frames = np.lib.stride_tricks.sliding_window_view(y_pad, n_fft)[::hop_length]
    window = np.hanning(n_fft).astype(np.float32)
    mag = np.abs(np.fft.rfft(frames * window, axis=1))
    log_mag = np.log1p(100.0 * mag)

    n_frames = log_mag.shape[0]
    onset_env = np.zeros(n_frames, dtype=np.float64)
    low_flux = np.zeros(n_frames, dtype=np.float64)

    if n_frames > 1:
        diff = np.maximum(0.0, log_mag[1:] - log_mag[:-1])
        onset_env[1:] = diff.mean(axis=1)
        freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
        low_mask = freqs < LOW_BAND_HZ
        if np.any(low_mask):
            low_flux[1:] = diff[:, low_mask].mean(axis=1)

    return onset_env, low_flux, log_mag, mag


def _log_gaussian_prior(bpms: np.ndarray) -> np.ndarray:
    return np.exp(-0.5 * (np.log2(bpms / PRIOR_BPM) / PRIOR_SIGMA) ** 2)


def _interp_ac(ac: np.ndarray, lags: np.ndarray) -> np.ndarray:
    n = ac.size
    valid = (lags >= 0.0) & (lags < n - 1)
    out = np.zeros_like(lags, dtype=np.float64)
    if not np.any(valid):
        return out
    lv = lags[valid]
    idx = np.floor(lv).astype(np.int64)
    frac = lv - idx
    out[valid] = (1.0 - frac) * ac[idx] + frac * ac[idx + 1]
    return out


def _estimate_tempo(
    onset_env: np.ndarray,
    *,
    sr: int = SAMPLE_RATE,
    hop_length: int = HOP_LENGTH,
) -> tuple[float, float]:
    """Estimate (bpm, confidence) via FFT autocorrelation + log-Gaussian prior + half/double check."""
    n = onset_env.size
    if n < 8:
        return PRIOR_BPM, 0.0

    env_zm = onset_env - float(np.mean(onset_env))
    if float(np.max(np.abs(env_zm))) <= 1e-12:
        return PRIOR_BPM, 0.0

    n_fft_ac = 1 << (2 * n - 1).bit_length()
    spec = np.fft.rfft(env_zm, n=n_fft_ac)
    ac = np.fft.irfft(spec * np.conj(spec), n=n_fft_ac)[:n]
    if ac[0] <= 1e-12:
        return PRIOR_BPM, 0.0
    ac = ac / ac[0]

    fps_env = sr / hop_length

    # Coarse search on 0.25 BPM grid using harmonic autocorrelation sum (k=1..4)
    grid_bpms = np.arange(MIN_BPM, MAX_BPM + 0.01, 0.25, dtype=np.float64)
    periods = 60.0 * fps_env / grid_bpms
    prior = _log_gaussian_prior(grid_bpms)

    harm_weights = (1.0, 0.5, 0.25, 0.2)
    raw_score = np.zeros_like(grid_bpms)
    weight_sum = np.zeros_like(grid_bpms)
    for k, w in enumerate(harm_weights, start=1):
        lags = k * periods
        in_range = lags < (n * 0.6)
        raw_score += np.where(in_range, w * np.maximum(0.0, _interp_ac(ac, lags)), 0.0)
        weight_sum += np.where(in_range, w, 0.0)
    raw_score = np.divide(raw_score, np.maximum(weight_sum, 1e-6))

    weighted_score = raw_score * prior
    best_idx = int(np.argmax(weighted_score))
    best_bpm = float(grid_bpms[best_idx])

    # Half / double tempo disambiguation
    def _single_ac(bpm_val: float) -> float:
        p = 60.0 * fps_env / bpm_val
        if p >= n - 1:
            return 0.0
        return float(max(0.0, _interp_ac(ac, np.array([p]))[0]))

    def _prior_scalar(bpm_val: float) -> float:
        return float(math.exp(-0.5 * (math.log2(bpm_val / PRIOR_BPM) / PRIOR_SIGMA) ** 2))

    base_ac = _single_ac(best_bpm)
    base_weighted = base_ac * _prior_scalar(best_bpm)

    double_bpm = best_bpm * 2.0
    if double_bpm <= MAX_BPM:
        dbl_ac = _single_ac(double_bpm)
        # Half-time trap (e.g. 75/87 BPM vs true 150/174 BPM in Dubstep/DnB/Hardstyle):
        # kick-snare 2-beat cycles make half-time AC stronger, so relax threshold below 95 BPM.
        dbl_ratio = 0.45 if best_bpm < 92.0 else 0.85
        if dbl_ac >= dbl_ratio * base_ac and dbl_ac * _prior_scalar(double_bpm) > base_weighted:
            best_bpm = double_bpm
            base_ac = dbl_ac
            base_weighted = dbl_ac * _prior_scalar(double_bpm)

    half_bpm = best_bpm * 0.5
    if half_bpm >= MIN_BPM:
        hlf_ac = _single_ac(half_bpm)
        if hlf_ac > 1.35 * base_ac and hlf_ac * _prior_scalar(half_bpm) > base_weighted:
            best_bpm = half_bpm

    # Fine refinement ±1.5 BPM at 0.05 BPM steps using up to 8 harmonics
    lo = max(MIN_BPM, best_bpm - 1.5)
    hi = min(MAX_BPM, best_bpm + 1.5)
    fine_bpms = np.arange(lo, hi + 1e-6, 0.05, dtype=np.float64)
    fine_periods = 60.0 * fps_env / fine_bpms
    fine_score = np.zeros_like(fine_bpms)
    fine_w = np.zeros_like(fine_bpms)
    for k in range(1, 9):
        w = 1.0 / k
        lags = k * fine_periods
        in_range = lags < (n * 0.6)
        fine_score += np.where(in_range, w * np.maximum(0.0, _interp_ac(ac, lags)), 0.0)
        fine_w += np.where(in_range, w, 0.0)
    fine_score = np.divide(fine_score, np.maximum(fine_w, 1e-6))
    best_bpm = float(fine_bpms[int(np.argmax(fine_score))])

    confidence = float(np.clip(_single_ac(best_bpm), 0.0, 1.0))
    return round(best_bpm, 2), round(confidence, 4)


def _track_beats_dp(
    onset_env: np.ndarray,
    bpm: float,
    *,
    sr: int = SAMPLE_RATE,
    hop_length: int = HOP_LENGTH,
    tightness: float = DP_TIGHTNESS,
) -> list[float]:
    """Ellis (2007) dynamic programming beat tracker with parabolic peak refinement."""
    n = onset_env.size
    if n < 2 or bpm <= 0:
        return []

    fps_env = sr / hop_length
    period = 60.0 * fps_env / bpm
    if period < 2.0:
        return []

    std = float(np.std(onset_env))
    if std <= 1e-12:
        # Silent or flat audio: emit regular grid
        step_sec = 60.0 / bpm
        duration = n * hop_length / sr
        t = 0.0
        out: list[float] = []
        while t < duration:
            out.append(round(t, 4))
            t += step_sec
        return out

    local_score = onset_env / std

    min_step = max(1, int(round(0.5 * period)))
    max_step = max(min_step + 1, int(round(2.0 * period)))
    deltas = np.arange(min_step, max_step + 1, dtype=np.float64)
    penalties = -tightness * (np.log(deltas / period) ** 2)

    cumscore = np.zeros(n, dtype=np.float64)
    backlink = np.full(n, -1, dtype=np.int64)

    for t in range(n):
        if t < min_step:
            cumscore[t] = local_score[t]
            continue
        start = max(0, t - max_step)
        end = t - min_step + 1
        # deltas for prev in [start, end): d = t - prev, descending from t - start down to min_step
        d_count = end - start
        # penalties[0] corresponds to d = min_step, penalties[d_count - 1] to d = min_step + d_count - 1
        pen = penalties[d_count - 1 :: -1]
        candidates = cumscore[start:end] + pen
        best_offset = int(np.argmax(candidates))
        best_val = float(candidates[best_offset])
        if best_val > 0.0:
            cumscore[t] = local_score[t] + best_val
            backlink[t] = start + best_offset
        else:
            cumscore[t] = local_score[t]

    tail_start = max(0, n - int(round(2.0 * period)))
    last_beat = tail_start + int(np.argmax(cumscore[tail_start:]))

    beat_frames: list[int] = []
    cur = last_beat
    while cur >= 0:
        beat_frames.append(cur)
        cur = int(backlink[cur])
    beat_frames.reverse()

    # Sub-frame parabolic refinement on onset_env + spectral-flux latency compensation
    refined_times: list[float] = []
    for idx in beat_frames:
        f = float(idx)
        if 0 < idx < n - 1:
            y0, y1, y2 = onset_env[idx - 1], onset_env[idx], onset_env[idx + 1]
            denom = y0 - 2.0 * y1 + y2
            if y1 >= y0 and y1 >= y2 and abs(denom) > 1e-12:
                delta = 0.5 * (y0 - y2) / denom
                f += float(np.clip(delta, -0.5, 0.5))
        refined_times.append(round(max(0.0, (f + ONSET_LATENCY_FRAMES) * hop_length / sr), 4))

    return refined_times


def _percentile_normalize(values: np.ndarray) -> list[float]:
    if values.size == 0:
        return []
    p5 = float(np.percentile(values, 5))
    p95 = float(np.percentile(values, 95))
    if p95 > p5 + 1e-12:
        norm = np.clip((values - p5) / (p95 - p5), 0.0, 1.0)
    elif float(np.max(values)) > 1e-12:
        norm = np.full(values.size, 0.5, dtype=np.float64)
    else:
        norm = np.zeros(values.size, dtype=np.float64)
    return [round(float(v), 4) for v in norm]


def _detect_downbeats(
    beats: list[float],
    low_flux: np.ndarray,
    *,
    sr: int = SAMPLE_RATE,
    hop_length: int = HOP_LENGTH,
    beats_per_bar: int = BEATS_PER_BAR,
) -> list[float]:
    if not beats:
        return []
    if len(beats) < beats_per_bar:
        return [beats[0]]

    fps_env = sr / hop_length
    n_frames = low_flux.size
    beat_low = np.zeros(len(beats), dtype=np.float64)
    for i, t in enumerate(beats):
        f = int(round(t * fps_env - ONSET_LATENCY_FRAMES))
        lo = max(0, f - 1)
        hi = min(n_frames, f + 2)
        if hi > lo:
            beat_low[i] = float(np.max(low_flux[lo:hi]))

    best_phase = 0
    best_score = -1.0
    for phase in range(beats_per_bar):
        subset = beat_low[phase::beats_per_bar]
        if subset.size == 0:
            continue
        score = float(np.mean(subset))
        if score > best_score:
            best_score = score
            best_phase = phase

    return beats[best_phase::beats_per_bar]


def _compute_bar_stats(
    y: np.ndarray,
    downbeats: list[float],
    duration: float,
    bpm: float,
    log_mag: np.ndarray,
    *,
    sr: int = SAMPLE_RATE,
    hop_length: int = HOP_LENGTH,
) -> tuple[list[float], list[float], list[float], list[float]]:
    """Return (bar_energy, drops, breaks, phrases)."""
    n_bars = len(downbeats)
    if n_bars == 0:
        return [], [], [], []

    bar_sec_est = BEATS_PER_BAR * 60.0 / max(bpm, 1.0)
    fps_env = sr / hop_length
    n_samples = y.size
    n_frames = log_mag.shape[0]

    raw_rms = np.zeros(n_bars, dtype=np.float64)
    bar_specs = np.zeros((n_bars, log_mag.shape[1]), dtype=np.float64)

    for i, start_t in enumerate(downbeats):
        end_t = downbeats[i + 1] if i + 1 < n_bars else min(duration, start_t + bar_sec_est)
        s0 = max(0, min(n_samples, int(round(start_t * sr))))
        s1 = max(s0 + 1, min(n_samples, int(round(end_t * sr))))
        if s1 > s0:
            seg = y[s0:s1]
            raw_rms[i] = float(np.sqrt(np.mean(seg * seg)))

        f0 = max(0, min(n_frames - 1, int(round(start_t * fps_env))))
        f1 = max(f0 + 1, min(n_frames, int(round(end_t * fps_env))))
        bar_specs[i] = np.mean(log_mag[f0:f1], axis=0)

    bar_energy = _percentile_normalize(raw_rms)

    # Drops and breaks based on adjacent bar raw RMS ratios
    drops: list[float] = []
    breaks: list[float] = []
    floor = max(1e-6, 0.01 * float(np.median(raw_rms)))
    for i in range(1, n_bars):
        prev_e = raw_rms[i - 1]
        curr_e = raw_rms[i]
        if max(prev_e, curr_e) <= floor:
            continue
        ratio = curr_e / max(prev_e, floor)
        if ratio >= DROP_ENERGY_RATIO:
            drops.append(downbeats[i])
        elif ratio <= BREAK_ENERGY_RATIO:
            breaks.append(downbeats[i])

    # 8-bar phrase boundaries snapped to energy + spectral novelty peaks
    novelty = np.zeros(n_bars, dtype=np.float64)
    for i in range(1, n_bars):
        e_diff = abs(bar_energy[i] - bar_energy[i - 1])
        a = bar_specs[i - 1]
        b = bar_specs[i]
        denom = float(np.linalg.norm(a) * np.linalg.norm(b))
        spec_nov = 1.0 - float(np.dot(a, b) / denom) if denom > 1e-12 else 0.0
        novelty[i] = e_diff + 2.0 * max(0.0, spec_nov)

    phrases = [downbeats[0]]
    cur = 0
    while cur + PHRASE_BARS < n_bars:
        target = cur + PHRASE_BARS
        win_lo = max(cur + max(2, PHRASE_BARS // 2), target - 2)
        win_hi = min(n_bars - 1, target + 2)
        best_j = target
        best_val = -1.0
        for j in range(win_lo, win_hi + 1):
            # Slight preference for exact 8-bar grid when novelty is flat
            val = float(novelty[j]) + 0.05 * (1.0 - abs(j - target) / 3.0)
            if val > best_val:
                best_val = val
                best_j = j
        phrases.append(downbeats[best_j])
        cur = best_j

    return bar_energy, drops, breaks, phrases


def _compute_frame_chroma(
    mag: np.ndarray,
    *,
    sr: int = SAMPLE_RATE,
    n_fft: int = N_FFT,
) -> np.ndarray:
    """Project STFT magnitude frames onto 12 pitch classes (C=0 .. B=11)."""
    n_frames = mag.shape[0]
    if n_frames == 0:
        return np.zeros((0, 12), dtype=np.float64)

    freqs = np.fft.rfftfreq(n_fft, d=1.0 / sr)
    mask = (freqs >= CHROMA_MIN_HZ) & (freqs <= CHROMA_MAX_HZ)
    if not np.any(mask):
        return np.zeros((n_frames, 12), dtype=np.float64)

    active_freqs = freqs[mask]
    midi = 69.0 + 12.0 * np.log2(active_freqs / 440.0)
    pitch_classes = np.round(midi).astype(np.int64) % 12

    proj = np.zeros((active_freqs.size, 12), dtype=np.float64)
    proj[np.arange(active_freqs.size), pitch_classes] = 1.0

    power = np.asarray(mag[:, mask], dtype=np.float64) ** 2
    return power @ proj


def _l2_normalize_rows(mat: np.ndarray) -> np.ndarray:
    if mat.size == 0:
        return mat
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    return np.divide(mat, np.where(norms > 1e-12, norms, 1.0))


def _compute_bar_chroma(
    frame_chroma: np.ndarray,
    beats: list[float],
    downbeats: list[float],
    duration: float,
    bpm: float,
    *,
    sr: int = SAMPLE_RATE,
    hop_length: int = HOP_LENGTH,
) -> np.ndarray:
    """Compute beat-synchronous chroma aggregated per bar, L2-normalized."""
    n_bars = len(downbeats)
    n_frames = frame_chroma.shape[0]
    if n_bars == 0 or n_frames == 0:
        return np.zeros((n_bars, 12), dtype=np.float64)

    fps_env = sr / hop_length
    beat_sec_est = 60.0 / max(bpm, 1.0)
    bar_sec_est = BEATS_PER_BAR * beat_sec_est

    # 1. Beat-synchronous 12-dim chroma
    n_beats = len(beats)
    beat_chroma = np.zeros((n_beats, 12), dtype=np.float64)
    for i, start_t in enumerate(beats):
        end_t = beats[i + 1] if i + 1 < n_beats else min(duration, start_t + beat_sec_est)
        f0 = max(0, min(n_frames - 1, int(round(start_t * fps_env))))
        f1 = max(f0 + 1, min(n_frames, int(round(end_t * fps_env))))
        beat_chroma[i] = np.mean(frame_chroma[f0:f1], axis=0)
    beat_chroma = _l2_normalize_rows(beat_chroma)

    # 2. Aggregate beat chroma per bar
    beats_arr = np.asarray(beats, dtype=np.float64)
    bar_chroma = np.zeros((n_bars, 12), dtype=np.float64)
    for b, start_t in enumerate(downbeats):
        end_t = downbeats[b + 1] if b + 1 < n_bars else min(duration, start_t + bar_sec_est)
        if n_beats > 0:
            i0 = int(np.searchsorted(beats_arr, start_t - 0.02, side="left"))
            i1 = int(np.searchsorted(beats_arr, end_t - 0.02, side="left"))
            if i1 > i0:
                bar_chroma[b] = np.mean(beat_chroma[i0:i1], axis=0)
                continue
        f0 = max(0, min(n_frames - 1, int(round(start_t * fps_env))))
        f1 = max(f0 + 1, min(n_frames, int(round(end_t * fps_env))))
        bar_chroma[b] = np.mean(frame_chroma[f0:f1], axis=0)

    return _l2_normalize_rows(bar_chroma)


def _detect_highlights(
    bar_chroma: np.ndarray,
    bar_energy: list[float],
    downbeats: list[float],
    phrases: list[float],
    drops: list[float],
    duration: float,
    bpm: float,
) -> list[dict[str, float]]:
    """Find up to 3 top 8- or 16-bar repeated high-energy/drop sections aligned to phrases/downbeats."""
    n_bars = len(downbeats)
    if n_bars < PHRASE_BARS or bar_chroma.shape[0] != n_bars or len(bar_energy) != n_bars:
        return []

    bar_sec_est = BEATS_PER_BAR * 60.0 / max(bpm, 1.0)
    ssm = np.clip(bar_chroma @ bar_chroma.T, 0.0, 1.0)
    energy_arr = np.asarray(bar_energy, dtype=np.float64)
    is_phrase = [any(abs(d - p) <= 0.05 for p in phrases) for d in downbeats]
    is_exact_drop = [any(abs(d - dr) <= 0.12 for dr in drops) for d in downbeats]

    lengths = [PHRASE_BARS]
    if n_bars >= PHRASE_BARS * 2:
        lengths.append(PHRASE_BARS * 2)

    candidates: list[tuple[float, int, int, float, float]] = []
    for length in lengths:
        max_start = n_bars - length
        for i in range(max_start + 1):
            # Non-overlapping repetition scores via diagonal mean of bar SSM
            rep_matches: list[tuple[float, int]] = []
            for j in range(max_start + 1):
                if abs(j - i) < length:
                    continue
                diag = float(np.mean(np.diagonal(ssm[i : i + length, j : j + length])))
                rep_matches.append((diag, j))

            if rep_matches:
                rep_matches.sort(key=lambda item: item[0], reverse=True)
                best_rep = rep_matches[0][0]
                chosen_js: list[int] = []
                for sim, j in rep_matches:
                    if sim < 0.72:
                        break
                    if all(abs(j - prev_j) >= length for prev_j in chosen_js):
                        chosen_js.append(j)
                rep_factor = min(1.0, best_rep * (1.0 + 0.1 * min(len(chosen_js), 2)))
            else:
                rep_factor = 0.0

            seg_e = energy_arr[i : i + length]
            sec_energy = float(np.mean(seg_e))
            # Penalize sections that contain long quiet stretches (e.g. half verse + half chorus)
            min_half_e = float(min(np.mean(seg_e[: length // 2]), np.mean(seg_e[length // 2 :])))
            consistency = min_half_e / max(sec_energy, 1e-6)

            # Energy lift relative to the 4 bars immediately preceding this section
            pre_lo = max(0, i - 4)
            pre_energy = float(np.mean(energy_arr[pre_lo:i])) if i > pre_lo else sec_energy
            lift_bonus = 0.18 * max(0.0, sec_energy - pre_energy)

            # Strongly reward starting directly ON a detected Drop downbeat
            drop_bonus = 0.45 if is_exact_drop[i] else 0.0
            # Penalize buildup sections that end right before a Drop (or swallow a Drop mid-section)
            buildup_penalty = 0.0
            end_bar = i + length
            if any(is_exact_drop[b] for b in range(max(0, end_bar - 1), min(n_bars, end_bar + 3))):
                buildup_penalty += 0.28
            if not is_exact_drop[i] and any(is_exact_drop[b] for b in range(i + 1, min(n_bars, end_bar - 1))):
                buildup_penalty += 0.22

            phrase_bonus = (0.10 if is_phrase[i] else 0.0) + (
                0.04 if (end_bar < n_bars and is_phrase[end_bar]) else 0.0
            )
            # Prefer full 16-bar choruses/drops on full-length tracks when both halves stay energetic
            length_bonus = (
                0.12
                if (length == PHRASE_BARS * 2 and duration >= 60.0 and sec_energy >= 0.55 and consistency >= 0.72)
                else 0.0
            )

            start_t = float(downbeats[i])
            end_t = (
                float(downbeats[end_bar])
                if end_bar < n_bars
                else min(duration, float(downbeats[-1]) + bar_sec_est)
            )
            # Mildly discourage pure intro / outro fade regions on full-length songs
            edge_penalty = 0.0
            if duration >= 75.0:
                if start_t < duration * 0.08:
                    edge_penalty += 0.12
                if end_t > duration * 0.95:
                    edge_penalty += 0.08

            raw_score = (
                sec_energy * (0.35 + 0.65 * rep_factor)
                + lift_bonus
                + drop_bonus
                + phrase_bonus
                + length_bonus
                - buildup_penalty
                - edge_penalty
            )
            if end_t > start_t:
                candidates.append((raw_score, i, i + length, start_t, end_t))

    candidates.sort(key=lambda item: (-item[0], item[1]))
    selected: list[tuple[float, int, int, float, float]] = []
    for cand in candidates:
        _, s_bar, e_bar, _, _ = cand
        if any(not (e_bar <= prev_s or s_bar >= prev_e) for _, prev_s, prev_e, _, _ in selected):
            continue
        selected.append(cand)
        if len(selected) >= MAX_HIGHLIGHTS:
            break

    max_raw = max((c[0] for c in selected), default=1.0)
    norm_div = max(1.0, max_raw)
    return [
        {
            "start": round(start_t, 4),
            "end": round(end_t, 4),
            "score": round(float(np.clip(raw_score / norm_div, 0.0, 1.0)), 4),
        }
        for raw_score, _s, _e, start_t, end_t in selected
    ]


def _detect_key(frame_chroma: np.ndarray) -> Optional[dict]:
    """Estimate musical key and Camelot code via Krumhansl-Schmuckler template correlation."""
    if frame_chroma.size == 0:
        return None
    full_chroma = np.mean(frame_chroma, axis=0)
    if float(np.sum(full_chroma)) <= 1e-12:
        return None
    chroma_zm = full_chroma - float(np.mean(full_chroma))
    chroma_norm = float(np.linalg.norm(chroma_zm))
    if chroma_norm <= 1e-12:
        return None

    best_r = -2.0
    best_tonic = 0
    best_mode = "major"

    for mode, profile in (("major", _KS_MAJOR_PROFILE), ("minor", _KS_MINOR_PROFILE)):
        prof_zm = profile - float(np.mean(profile))
        prof_norm = float(np.linalg.norm(prof_zm))
        if prof_norm <= 1e-12:
            continue
        for tonic in range(12):
            rotated = np.roll(prof_zm, tonic)
            r = float(np.dot(chroma_zm, rotated) / (chroma_norm * prof_norm))
            if r > best_r:
                best_r = r
                best_tonic = tonic
                best_mode = mode

    if best_r <= 0.0:
        return None

    camelot = _CAMELOT_MAJOR[best_tonic] if best_mode == "major" else _CAMELOT_MINOR[best_tonic]
    return {
        "tonic": _PITCH_CLASSES[best_tonic],
        "mode": best_mode,
        "camelot": camelot,
        "confidence": round(float(np.clip(best_r, 0.0, 1.0)), 4),
    }


def _find_beat_this_python(base_dir: Path) -> Optional[Path]:
    """Locate the optional `.venv-beats` Python interpreter for CPJKU/beat_this."""
    if os.environ.get("MRV_DISABLE_BEAT_THIS") == "1":
        return None
    env_py = os.environ.get("BEAT_THIS_PYTHON", "").strip()
    candidates = []
    if env_py:
        candidates.append(Path(env_py))
    repo_root = Path(__file__).resolve().parent.parent
    for root in (settings.config_dir, base_dir, settings.app_dir, repo_root):
        candidates.append(root / ".venv-beats" / "bin" / "python")
        candidates.append(root / ".venv-beats" / "Scripts" / "python.exe")
    for cand in candidates:
        if cand.is_file():
            return cand
    return None


def _find_beat_this_worker() -> Optional[Path]:
    repo_root = Path(__file__).resolve().parent.parent
    return next(
        (
            candidate
            for candidate in (
                settings.app_dir / "scripts" / "beat_this_worker.py",
                repo_root / "scripts" / "beat_this_worker.py",
            )
            if candidate.is_file()
        ),
        None,
    )


def _worker_subprocess_env() -> dict[str, str]:
    env = os.environ.copy()
    if not env.get("FFMPEG_PATH", "").strip():
        ffmpeg = preprocess_mod.find_ffmpeg()
        if ffmpeg:
            env["FFMPEG_PATH"] = ffmpeg
    return env


def _parse_beat_this_payload(data: object) -> Optional[tuple[list[float], list[float], list[dict]]]:
    if not isinstance(data, dict) or data.get("error"):
        return None
    beats = [float(t) for t in data.get("beats") or [] if math.isfinite(float(t))]
    downbeats = [float(t) for t in data.get("downbeats") or [] if math.isfinite(float(t))]
    choruses = [
        c
        for c in (data.get("chorus_candidates") or [])
        if isinstance(c, dict) and "start" in c and "end" in c
    ]
    if len(beats) >= 2:
        return beats, downbeats, choruses
    return None


def _run_beat_this(
    source_path: Path, base_dir: Path
) -> Optional[tuple[list[float], list[float], list[dict]]]:
    """Run CPJKU/beat_this + pychorus via `.venv-beats` worker script."""
    py = _find_beat_this_python(base_dir)
    if py is None:
        return None
    worker = _find_beat_this_worker()
    if worker is None:
        return None
    try:
        proc = subprocess.run(
            [str(py), str(worker), str(source_path)],
            capture_output=True,
            text=True,
            env=_worker_subprocess_env(),
            timeout=120,
            check=False,
        )
    except Exception:
        return None
    if proc.returncode != 0:
        return None
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            data = json.loads(line)
        except json.JSONDecodeError:
            continue
        parsed = _parse_beat_this_payload(data)
        if parsed is not None:
            return parsed
    return None


def _run_beat_this_batch(
    source_paths: list[Path], base_dir: Path
) -> dict[str, tuple[list[float], list[float], list[dict]]]:
    """Run CPJKU/beat_this + pychorus for multiple files in ONE `--batch-stdin` subprocess.

    Amortizes PyTorch and neural checkpoint cold-start overhead across a whole playlist.
    """
    unique_paths: list[str] = []
    seen: set[str] = set()
    for path in source_paths:
        resolved = str(Path(path).resolve())
        if resolved not in seen:
            seen.add(resolved)
            unique_paths.append(resolved)
    if not unique_paths:
        return {}

    py = _find_beat_this_python(base_dir)
    if py is None:
        return {}
    worker = _find_beat_this_worker()
    if worker is None:
        return {}

    try:
        proc = subprocess.run(
            [str(py), str(worker), "--batch-stdin"],
            input="\n".join(unique_paths) + "\n",
            capture_output=True,
            text=True,
            env=_worker_subprocess_env(),
            timeout=max(120, 60 * len(unique_paths)),
            check=False,
        )
    except Exception:
        return {}

    results: dict[str, tuple[list[float], list[float], list[dict]]] = {}
    for line in (proc.stdout or "").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            data = json.loads(line)
        except json.JSONDecodeError:
            continue
        parsed = _parse_beat_this_payload(data)
        if parsed is None:
            continue
        raw_path = str(data.get("path") or "").strip()
        if not raw_path:
            continue
        results[raw_path] = parsed
        try:
            results[str(Path(raw_path).resolve())] = parsed
        except OSError:
            pass
    return results


def _merge_pychorus_highlights(
    pychorus_candidates: list[dict],
    base_highlights: list[dict],
    downbeats: list[float],
    bar_energy: list[float],
    drops: list[float],
    duration: float,
    bpm: float,
) -> list[dict]:
    """Snap pychorus repeating-chorus segments to downbeats and merge with drop/energy highlights."""
    if not pychorus_candidates:
        return base_highlights

    db_arr = np.asarray(downbeats, dtype=np.float64) if downbeats else np.array([], dtype=np.float64)
    bar_sec = (BEATS_PER_BAR * 60.0 / bpm) if bpm > 0 else 2.0

    def _snap_to_downbeat(t: float) -> float:
        if db_arr.size == 0:
            return round(max(0.0, min(duration, t)), 4)
        idx = int(np.argmin(np.abs(db_arr - t)))
        return round(float(db_arr[idx]), 4)

    def _span_energy(s: float, e: float) -> float:
        if not bar_energy or db_arr.size == 0:
            return 0.5
        vals = [
            bar_energy[i]
            for i in range(min(len(bar_energy), db_arr.size))
            if s - 0.2 <= db_arr[i] < e
        ]
        return float(np.mean(vals)) if vals else 0.5

    merged: list[dict] = []
    for cand in pychorus_candidates:
        raw_s = float(cand.get("start", 0.0))
        raw_e = float(cand.get("end", 0.0))
        raw_sc = float(cand.get("score", 0.7))
        if not (math.isfinite(raw_s) and math.isfinite(raw_e)) or raw_e <= raw_s:
            continue
        s = _snap_to_downbeat(raw_s)
        # Keep highlight duration musical (15s..35s)
        target_dur = max(15.0, min(35.0, raw_e - raw_s))
        e = _snap_to_downbeat(min(duration, s + target_dur))
        if e - s < 10.0:
            e = round(min(duration, s + max(15.0, 8.0 * bar_sec)), 4)
        if e - s < 8.0:
            continue
        mean_e = _span_energy(s, e)
        near_drop = any(abs(d - s) <= max(1.5, bar_sec) for d in drops)
        score = 0.55 * max(0.0, min(1.0, raw_sc)) + 0.35 * mean_e + (0.20 if near_drop else 0.0)
        merged.append({"start": round(s, 4), "end": round(e, 4), "score": score})

    for h in base_highlights:
        merged.append({
            "start": float(h["start"]),
            "end": float(h["end"]),
            "score": float(h.get("score", 0.5)) * 0.85,
        })

    merged.sort(key=lambda item: (-item["score"], item["start"]))
    selected: list[dict] = []
    for item in merged:
        s, e = item["start"], item["end"]
        overlaps = False
        for kept in selected:
            inter = min(e, kept["end"]) - max(s, kept["start"])
            if inter > 0 and inter / max(1e-6, min(e - s, kept["end"] - kept["start"])) > 0.45:
                overlaps = True
                break
        if overlaps:
            continue
        selected.append(item)
        if len(selected) >= MAX_HIGHLIGHTS:
            break

    if not selected:
        return base_highlights
    max_sc = max(item["score"] for item in selected) or 1.0
    return [
        {
            "start": round(item["start"], 4),
            "end": round(item["end"], 4),
            "score": round(min(1.0, max(0.0, item["score"] / max_sc)), 4),
        }
        for item in selected
    ]


def _infer_bpm_from_beats(
    beats: list[float],
    clip_start: Optional[float] = None,
    clip_end: Optional[float] = None,
) -> tuple[float, float]:
    """Derive (bpm, confidence) from neural beat timestamps, preferring the selected clip."""
    if len(beats) < 2:
        return PRIOR_BPM, 0.0
    selected = beats
    if clip_start is not None and clip_end is not None and (clip_end - clip_start) >= 4.0:
        in_clip = [t for t in beats if clip_start <= t <= clip_end]
        if len(in_clip) >= 4:
            selected = in_clip
    dts = np.diff(np.asarray(selected, dtype=np.float64))
    valid = dts[(dts >= 0.2) & (dts <= 2.0)]
    if valid.size == 0:
        valid = dts[dts > 0.05]
    if valid.size == 0:
        return PRIOR_BPM, 0.0
    # beat_this timestamps are quantized to 50fps (20ms); raw median snaps BPM to
    # coarse 20ms steps (e.g. 128 BPM -> 0.46s -> 130.43). Trimmed mean around the
    # median averages out frame quantization while remaining robust to tempo breaks.
    med = float(np.median(valid))
    inliers = valid[np.abs(valid - med) <= max(0.06, 0.12 * med)]
    avg_dt = float(np.mean(inliers)) if inliers.size > 0 else med
    bpm = round(60.0 / avg_dt, 2)
    iqr = float(np.percentile(valid, 75) - np.percentile(valid, 25))
    conf = round(max(0.5, min(0.99, 1.0 - (iqr / max(avg_dt, 1e-6)))), 3)
    return bpm, conf


def _infer_beats_per_bar(beats: list[float], downbeats: list[float]) -> int:
    if len(downbeats) < 2 or len(beats) < 4:
        return BEATS_PER_BAR
    beat_arr = np.asarray(beats, dtype=np.float64)
    counts = []
    for i in range(len(downbeats) - 1):
        c = int(np.sum((beat_arr >= downbeats[i] - 0.05) & (beat_arr < downbeats[i + 1] - 0.05)))
        if 2 <= c <= 6:
            counts.append(c)
    if not counts:
        return BEATS_PER_BAR
    med = int(round(float(np.median(counts))))
    return med if med in (3, 4) else BEATS_PER_BAR


def _clean_neural_events(
    beats: list[float],
    downbeats: list[float],
    effective_bpm: float,
    onset_env: np.ndarray,
    low_flux: np.ndarray,
    *,
    sr: int = SAMPLE_RATE,
) -> tuple[list[float], list[float]]:
    """Remove double-triggered peaks from beat_this (dbn=False) using a refractory window.

    When two neural peaks fall within the refractory window (e.g. 100ms apart on a
    wide kick/swell), keeps the stronger onset peak and snaps downbeats onto beats
    so no ghost duplicate triangles appear on the waveform.
    """
    if not beats or effective_bpm <= 0:
        return beats, downbeats

    fps_env = sr / HOP_LENGTH
    n_frames = onset_env.size
    beat_period = 60.0 / effective_bpm

    def _peak_score(t: float, env: np.ndarray) -> float:
        f = int(round(t * fps_env - ONSET_LATENCY_FRAMES))
        lo = max(0, f - 1)
        hi = min(n_frames, f + 2)
        return float(np.max(env[lo:hi])) if hi > lo else 0.0

    # 1. Deduplicate beats closer than 0.55 * beat_period (min 0.22s)
    min_beat_gap = max(0.22, 0.55 * beat_period)
    sorted_beats = sorted(beats)
    clean_beats: list[float] = []
    for t in sorted_beats:
        if clean_beats and (t - clean_beats[-1]) < min_beat_gap:
            if _peak_score(t, onset_env) > _peak_score(clean_beats[-1], onset_env):
                clean_beats[-1] = t
        else:
            clean_beats.append(t)

    # 2. Snap downbeats to nearest cleaned beat within 80ms, then deduplicate within 1.5 * beat_period
    min_bar_gap = max(0.60, 1.5 * beat_period)
    beat_arr = np.asarray(clean_beats, dtype=np.float64)
    snapped_dbs: list[float] = []
    for db in sorted(downbeats):
        if beat_arr.size > 0:
            idx = int(np.argmin(np.abs(beat_arr - db)))
            if abs(float(beat_arr[idx]) - db) <= 0.08:
                db = float(beat_arr[idx])
        snapped_dbs.append(db)

    clean_dbs: list[float] = []
    for db in sorted(snapped_dbs):
        if clean_dbs and (db - clean_dbs[-1]) < min_bar_gap:
            if _peak_score(db, low_flux) > _peak_score(clean_dbs[-1], low_flux):
                clean_dbs[-1] = db
        else:
            clean_dbs.append(db)

    return [round(t, 4) for t in clean_beats], [round(t, 4) for t in clean_dbs]


def _rescale_neural_beats(
    beats: list[float],
    downbeats: list[float],
    target_bpm: float,
    neural_bpm: float,
    duration: float,
) -> Optional[tuple[list[float], list[float], float]]:
    """Adapt neural beats/downbeats for 1x, 2x, or 0.5x target BPM.

    Returns (scaled_beats, scaled_downbeats, effective_bpm) when target_bpm matches
    1x / 2x / 0.5x of neural_bpm, or None if the user specified an unrelated manual BPM.
    """
    if neural_bpm <= 0 or target_bpm <= 0 or len(beats) < 2:
        return None
    ratio = target_bpm / neural_bpm
    if abs(ratio - 1.0) <= 0.04:
        return beats, downbeats, round(neural_bpm, 2)
    if abs(ratio - 2.0) <= 0.06:
        doubled: list[float] = []
        for i, t in enumerate(beats):
            doubled.append(t)
            if i + 1 < len(beats):
                mid = 0.5 * (t + beats[i + 1])
                if 0.0 <= mid <= duration:
                    doubled.append(round(mid, 4))
        return doubled, downbeats, round(neural_bpm * 2.0, 2)
    if abs(ratio - 0.5) <= 0.06:
        # Time-aware halving: keep downbeats and enforce min spacing of ~0.72 * new_period
        new_bpm = round(neural_bpm * 0.5, 2)
        min_gap = 0.72 * (60.0 / new_bpm)
        db_set = {round(d, 2) for d in downbeats}
        halved: list[float] = []
        for t in sorted(beats):
            if not halved or (t - halved[-1]) >= min_gap:
                halved.append(t)
            elif round(t, 2) in db_set and round(halved[-1], 2) not in db_set:
                halved[-1] = t
        return halved, downbeats, new_bpm
    return None


def analyze_samples(
    y: np.ndarray,
    *,
    sr: int = SAMPLE_RATE,
    bpm: Optional[float] = None,
    beat_shift: float = 0.0,
    clip_start: Optional[float] = None,
    clip_end: Optional[float] = None,
    source: str = "",
    source_mtime_ns: int = 0,
    source_size: int = 0,
    precomputed_beats: Optional[list[float]] = None,
    precomputed_downbeats: Optional[list[float]] = None,
    precomputed_choruses: Optional[list[dict]] = None,
) -> dict:
    """Run full beat map analysis on mono float32 audio samples.

    When *precomputed_beats* (e.g. from CPJKU/beat_this) are provided and *bpm* is
    either None or within 1x/2x/0.5x of the neural tempo, neural beats & downbeats
    are used directly (with optional 2x/0.5x grid scaling and beat_shift) while
    downstream energy/drops/highlights/key are computed on top of those exact beats.
    """
    y_f = np.asarray(y, dtype=np.float32)
    duration = round(float(y_f.size) / sr, 4)

    onset_env, low_flux, log_mag, mag = _compute_stft_features(y_f, sr=sr)

    fps_env = sr / HOP_LENGTH
    n_frames = onset_env.size
    shift = float(beat_shift or 0.0)
    beats_per_bar = BEATS_PER_BAR
    used_neural = False

    if precomputed_beats and len(precomputed_beats) >= 2:
        raw_beats = [float(t) for t in precomputed_beats if 0.0 <= float(t) <= duration]
        raw_downbeats = [float(t) for t in (precomputed_downbeats or []) if 0.0 <= float(t) <= duration]
        neural_bpm, neural_conf = _infer_bpm_from_beats(raw_beats, clip_start, clip_end)
        if bpm is None:
            scaled = (raw_beats, raw_downbeats, neural_bpm)
            bpm_confidence = neural_conf
        else:
            scaled = _rescale_neural_beats(raw_beats, raw_downbeats, float(bpm), neural_bpm, duration)
            bpm_confidence = neural_conf if scaled is not None else 1.0
        if scaled is not None:
            used_neural = True
            s_beats, s_downbeats, effective_bpm = scaled
            s_beats, s_downbeats = _clean_neural_events(
                s_beats, s_downbeats, effective_bpm, onset_env, low_flux, sr=sr
            )
            shift_sec = shift * (60.0 / effective_bpm) if (shift != 0.0 and effective_bpm > 0) else 0.0
            beats = [round(t + shift_sec, 4) for t in s_beats if 0.0 <= (t + shift_sec) <= duration]
            downbeats = [round(t + shift_sec, 4) for t in s_downbeats if 0.0 <= (t + shift_sec) <= duration]
            if not downbeats:
                downbeats = _detect_downbeats(beats, low_flux, sr=sr)
            beats_per_bar = _infer_beats_per_bar(beats, downbeats)

    if not used_neural:
        tempo_env = onset_env
        if (
            bpm is None
            and clip_start is not None
            and clip_end is not None
            and (clip_end - clip_start) >= 4.0
        ):
            f_start = max(0, min(n_frames, int(round(max(0.0, clip_start) * fps_env))))
            f_end = max(f_start, min(n_frames, int(round(min(duration, clip_end) * fps_env))))
            if (f_end - f_start) >= int(round(4.0 * fps_env)):
                tempo_env = onset_env[f_start:f_end]

        if bpm is not None:
            effective_bpm = round(float(bpm), 2)
            bpm_confidence = 1.0
        else:
            effective_bpm, bpm_confidence = _estimate_tempo(tempo_env, sr=sr)

        beats = _track_beats_dp(onset_env, effective_bpm, sr=sr)

        # Apply beat_shift (in beats, -0.5..0.5)
        if shift != 0.0 and beats and effective_bpm > 0:
            shift_sec = shift * (60.0 / effective_bpm)
            beats = [round(t + shift_sec, 4) for t in beats if 0.0 <= (t + shift_sec) <= duration]

        downbeats = _detect_downbeats(beats, low_flux, sr=sr)

    raw_strength = np.zeros(len(beats), dtype=np.float64)
    for i, t in enumerate(beats):
        f = int(round(t * fps_env - ONSET_LATENCY_FRAMES))
        lo = max(0, f - 1)
        hi = min(n_frames, f + 2)
        if hi > lo:
            raw_strength[i] = float(np.max(onset_env[lo:hi]))
    strength = _percentile_normalize(raw_strength)

    bar_energy, drops, breaks, phrases = _compute_bar_stats(
        y_f, downbeats, duration, effective_bpm, log_mag, sr=sr
    )
    frame_chroma = _compute_frame_chroma(mag, sr=sr)
    bar_chroma = _compute_bar_chroma(
        frame_chroma, beats, downbeats, duration, effective_bpm, sr=sr
    )
    highlights = _detect_highlights(
        bar_chroma, bar_energy, downbeats, phrases, drops, duration, effective_bpm
    )
    if precomputed_choruses:
        highlights = _merge_pychorus_highlights(
            precomputed_choruses,
            highlights,
            downbeats,
            bar_energy,
            drops,
            duration,
            effective_bpm,
        )
    key_info = _detect_key(frame_chroma)

    return {
        "version": BEATMAP_VERSION,
        "source": source,
        "source_mtime_ns": source_mtime_ns,
        "source_size": source_size,
        "clip_start": round(float(clip_start), 3) if clip_start is not None else None,
        "clip_end": round(float(clip_end), 3) if clip_end is not None else None,
        "duration": duration,
        "bpm": effective_bpm,
        "bpm_confidence": bpm_confidence,
        "beats": beats,
        "downbeats": downbeats,
        "beats_per_bar": beats_per_bar,
        "strength": strength,
        "phrases": phrases,
        "bar_energy": bar_energy,
        "drops": drops,
        "breaks": breaks,
        "highlights": highlights,
        "key": key_info,
    }


def _resolve_song_audio_source(song, base_dir: Path) -> Optional[tuple[Path, str]]:
    """Find the best available local media/audio file for *song* (matching waveform priority)."""
    get = song.get if isinstance(song, dict) else lambda k, d="": getattr(song, k, d)
    raw_dir = base_dir / "raw"
    for key in ("normalized_path", "file_path", "audio_path"):
        raw = str(get(key) or "").strip()
        if not raw:
            continue
        resolved = download_mod.resolve_file_path(raw, base_dir=str(base_dir), raw_dir=str(raw_dir))
        if resolved and os.path.isfile(resolved):
            path = Path(resolved).resolve()
            try:
                rel = path.relative_to(base_dir.resolve()).as_posix()
            except ValueError:
                rel = path.name
            return path, rel
    return None


def _beat_output_path(song, base_dir: Path) -> tuple[Path, str]:
    song_id = (
        song.get("song_id") if isinstance(song, dict) else getattr(song, "song_id", None)
    )
    stem = str(song_id).strip() if song_id else download_mod.song_media_stem(song)
    rel = f"processed/beats/{stem}.json"
    return base_dir / rel, rel


def _write_json_atomic(target: Path, payload: dict) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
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


def load_cached_beatmap(
    beat_file: Path,
    *,
    source_rel: str,
    source_mtime_ns: int,
    source_size: int,
    clip_start: Optional[float] = None,
    clip_end: Optional[float] = None,
) -> Optional[dict]:
    if not beat_file.is_file():
        return None
    try:
        data = json.loads(beat_file.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    norm_start = round(float(clip_start), 3) if clip_start is not None else None
    norm_end = round(float(clip_end), 3) if clip_end is not None else None
    if (
        isinstance(data, dict)
        and data.get("version") == BEATMAP_VERSION
        and data.get("source") == source_rel
        and data.get("source_mtime_ns") == source_mtime_ns
        and data.get("source_size") == source_size
        and "clip_start" in data
        and "clip_end" in data
        and data.get("clip_start") == norm_start
        and data.get("clip_end") == norm_end
    ):
        return data
    return None


def _song_clip_bounds(song) -> tuple[Optional[float], Optional[float]]:
    raw_clips = song.get("clips") if isinstance(song, dict) else getattr(song, "clips", None)
    if raw_clips and len(raw_clips) > 0:
        first_clip = raw_clips[0]
        raw_start = first_clip.get("start") if isinstance(first_clip, dict) else getattr(first_clip, "start", None)
        raw_end = first_clip.get("end") if isinstance(first_clip, dict) else getattr(first_clip, "end", None)
    else:
        raw_start = song.get("start") if isinstance(song, dict) else getattr(song, "start", None)
        raw_end = song.get("end") if isinstance(song, dict) else getattr(song, "end", None)
    clip_start = preprocess_mod.parse_time_str(raw_start) if raw_start else None
    clip_end = preprocess_mod.parse_time_str(raw_end) if raw_end else None
    return clip_start, clip_end


def analyze_song_beats(
    song,
    base_dir: Path,
    *,
    bpm: Optional[float] = None,
    beat_shift: Optional[float] = None,
    force: bool = False,
    log_fn: Optional[Callable[[str], None]] = None,
    precomputed_neural: Optional[tuple[list[float], list[float]] | tuple[list[float], list[float], list[dict]]] = None,
    allow_neural_spawn: bool = True,
) -> Optional[dict]:
    """Analyze beats for *song*, write `processed/beats/<song_id>.json`, and update `song.beat_path`."""
    resolved = _resolve_song_audio_source(song, base_dir)
    if resolved is None:
        return None
    source_path, source_rel = resolved
    stat = source_path.stat()
    out_path, out_rel = _beat_output_path(song, base_dir)

    effective_bpm: Optional[float] = bpm
    effective_shift = beat_shift if beat_shift is not None else (
        song.get("beat_shift", 0.0) if isinstance(song, dict) else getattr(song, "beat_shift", 0.0)
    )

    clip_start, clip_end = _song_clip_bounds(song)

    if not force:
        cached = load_cached_beatmap(
            out_path,
            source_rel=source_rel,
            source_mtime_ns=stat.st_mtime_ns,
            source_size=stat.st_size,
            clip_start=clip_start,
            clip_end=clip_end,
        )
        if cached is not None:
            if isinstance(song, dict):
                song["beat_path"] = out_rel
                if song.get("bpm") is None and cached.get("bpm") is not None:
                    song["bpm"] = cached["bpm"]
            else:
                song.beat_path = out_rel
                if song.bpm is None and cached.get("bpm") is not None:
                    song.bpm = cached["bpm"]
            return cached

    samples = decode_mono_float(source_path, sample_rate=SAMPLE_RATE)

    neural_beats: Optional[list[float]] = None
    neural_downbeats: Optional[list[float]] = None
    neural_choruses: Optional[list[dict]] = None
    if precomputed_neural is not None:
        neural = precomputed_neural
    elif allow_neural_spawn:
        neural = _run_beat_this(source_path, base_dir)
    else:
        neural = None
    if neural is not None:
        neural_beats = neural[0]
        neural_downbeats = neural[1]
        if len(neural) >= 3:
            neural_choruses = neural[2]

    beatmap = analyze_samples(
        samples,
        sr=SAMPLE_RATE,
        bpm=effective_bpm,
        beat_shift=float(effective_shift or 0.0),
        clip_start=clip_start,
        clip_end=clip_end,
        source=source_rel,
        source_mtime_ns=stat.st_mtime_ns,
        source_size=stat.st_size,
        precomputed_beats=neural_beats,
        precomputed_downbeats=neural_downbeats,
        precomputed_choruses=neural_choruses,
    )
    _write_json_atomic(out_path, beatmap)

    if isinstance(song, dict):
        song["beat_path"] = out_rel
        song["bpm"] = beatmap["bpm"]
        if beat_shift is not None:
            song["beat_shift"] = float(beat_shift)
    else:
        song.beat_path = out_rel
        song.bpm = beatmap["bpm"]
        if beat_shift is not None:
            song.beat_shift = float(beat_shift)

    if log_fn:
        title = song.get("title", "") if isinstance(song, dict) else getattr(song, "title", "")
        log_fn(
            f"节拍分析完成 [{title}]: {beatmap['bpm']} BPM "
            f"(置信度 {beatmap['bpm_confidence']:.2f}, {len(beatmap['beats'])} 拍)"
        )
    return beatmap


def analyze_songs_beats_batch(
    songs,
    base_dir: Path,
    *,
    force: bool = False,
    log_fn: Optional[Callable[[str], None]] = None,
) -> list[Optional[dict]]:
    """Batch-analyze beats for *songs*, reusing one `beat_this_worker.py --batch-stdin` process."""
    song_list = list(songs)
    results: list[Optional[dict]] = [None] * len(song_list)
    pending: list[tuple[int, object, Path]] = []

    for idx, song in enumerate(song_list):
        resolved = _resolve_song_audio_source(song, base_dir)
        if resolved is None:
            continue
        source_path, source_rel = resolved
        if not force:
            stat = source_path.stat()
            out_path, out_rel = _beat_output_path(song, base_dir)
            clip_start, clip_end = _song_clip_bounds(song)
            cached = load_cached_beatmap(
                out_path,
                source_rel=source_rel,
                source_mtime_ns=stat.st_mtime_ns,
                source_size=stat.st_size,
                clip_start=clip_start,
                clip_end=clip_end,
            )
            if cached is not None:
                if isinstance(song, dict):
                    song["beat_path"] = out_rel
                    if song.get("bpm") is None and cached.get("bpm") is not None:
                        song["bpm"] = cached["bpm"]
                else:
                    song.beat_path = out_rel
                    if song.bpm is None and cached.get("bpm") is not None:
                        song.bpm = cached["bpm"]
                results[idx] = cached
                continue
        pending.append((idx, song, source_path))

    if not pending:
        return results

    neural_by_path = _run_beat_this_batch([p for _, _, p in pending], base_dir)
    for idx, song, source_path in pending:
        key = str(source_path.resolve())
        precomputed = neural_by_path.get(key) or neural_by_path.get(str(source_path))
        results[idx] = analyze_song_beats(
            song,
            base_dir,
            force=force,
            log_fn=log_fn,
            precomputed_neural=precomputed,
            allow_neural_spawn=False,
        )
    return results
