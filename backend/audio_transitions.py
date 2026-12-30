"""DSP audio transition renderer & BPM/Camelot auto-selector for MRV-02.

Renders deterministic, studio-grade DJ audio transitions between adjacent songs:
- equal_power:  Equal-power sin/cos crossfade
- beat_cut:     Short, de-clicked cut at the shared edit point
- echo_out:     Tempo-synced stereo ping-pong delay + damped reverb tail (wet tail)
- filter_sweep: Smooth logarithmic HPF-out / LPF-in SVF sweep bridge
- bass_swap:    160 Hz crossover low-end swap at the edit point + equal-power highs
- auto:         Deterministic selection from outgoing/incoming BPM & Camelot key
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import subprocess
import tempfile
import wave
from pathlib import Path
from typing import Callable, Optional

import numpy as np

from backend import preprocess as preprocess_mod
from backend import stems as stems_mod

AUDIO_TRANSITION_VERSION = 3
SAMPLE_RATE = 48000
CHANNELS = 2
SUBPROCESS_TIMEOUT = 120
ECHO_TAIL_SEC = 2.4
ECHO_CAPTURE_SEC = 1.2
CROSSOVER_HZ = 160.0
CUT_BLEND_SEC = 0.010
DEFAULT_AUDIO_CACHE_MAX_BYTES = 256 * 1024 * 1024  # 256 MB

VALID_AUDIO_STYLES = frozenset({
    "auto",
    "equal_power",
    "echo_out",
    "filter_sweep",
    "bass_swap",
    "beat_cut",
})


def parse_time_sec(value: str | float | int | None) -> float:
    if value is None:
        return 0.0
    if isinstance(value, (int, float)):
        return max(0.0, float(value))
    text = str(value).strip()
    if not text:
        return 0.0
    parts = text.split(":")
    try:
        if len(parts) == 1:
            return max(0.0, float(parts[0]))
        if len(parts) == 2:
            return max(0.0, int(parts[0]) * 60.0 + float(parts[1]))
        if len(parts) == 3:
            return max(0.0, int(parts[0]) * 3600.0 + int(parts[1]) * 60.0 + float(parts[2]))
    except ValueError:
        return 0.0
    return 0.0


def parse_camelot(code: str | None) -> tuple[int, str] | None:
    if not code:
        return None
    text = str(code).strip().upper()
    if len(text) < 2 or text[-1] not in ("A", "B"):
        return None
    try:
        num = int(text[:-1])
    except ValueError:
        return None
    if not (1 <= num <= 12):
        return None
    return num, text[-1]


def are_keys_compatible(key_a: str | None, key_b: str | None) -> bool:
    """Return True if two Camelot keys are harmonically compatible."""
    a = parse_camelot(key_a)
    b = parse_camelot(key_b)
    if a is None or b is None:
        return False
    num_a, mode_a = a
    num_b, mode_b = b
    if num_a == num_b:
        return True  # identical or relative major/minor (e.g. 8A <-> 8B)
    if mode_a == mode_b:
        diff = (num_a - num_b) % 12
        return diff in (1, 11)  # adjacent fifth on Camelot wheel
    return False


def bpm_distance_ratio(bpm_a: float | None, bpm_b: float | None) -> float | None:
    """Return minimum normalized BPM distance allowing 0.5x / 1x / 2x half/double-time."""
    if bpm_a is None or bpm_b is None:
        return None
    if not (40.0 <= bpm_a <= 240.0 and 40.0 <= bpm_b <= 240.0):
        return None
    best = 1.0
    for mult in (0.5, 1.0, 2.0):
        scaled = bpm_b * mult
        ratio = abs(bpm_a - scaled) / max(bpm_a, scaled)
        if ratio < best:
            best = ratio
    return best


def resolve_audio_transition_mode(
    requested_style: str | None,
    global_style: str | None,
    *,
    out_bpm: float | None = None,
    in_bpm: float | None = None,
    out_key: str | None = None,
    in_key: str | None = None,
    legacy_bass_swap: bool = False,
) -> str:
    """Resolve effective audio transition mode (must match Remotion's TS logic)."""
    req = (requested_style or "inherit").strip()
    glob = (global_style or "equal_power").strip()
    effective = req if req and req != "inherit" else glob
    if effective not in VALID_AUDIO_STYLES:
        effective = "equal_power"
    if effective == "equal_power" and legacy_bass_swap:
        return "bass_swap"
    if effective != "auto":
        return effective

    dist = bpm_distance_ratio(out_bpm, in_bpm)
    harmonic = are_keys_compatible(out_key, in_key)
    if dist is not None and dist <= 0.06 and harmonic:
        return "bass_swap"
    if dist is not None and dist <= 0.14:
        return "filter_sweep"
    return "echo_out"


def _song_get(song, key: str, default=None):
    if isinstance(song, dict):
        return song.get(key, default)
    return getattr(song, key, default)


def _load_song_beat_info(song, base_dir: Path) -> tuple[float | None, str | None]:
    bpm = _song_get(song, "bpm", None)
    key_camelot: str | None = None
    beat_path = str(_song_get(song, "beat_path", "") or "").strip()
    if beat_path:
        full = base_dir / beat_path
        if full.is_file():
            try:
                data = json.loads(full.read_text(encoding="utf-8"))
                if bpm is None and isinstance(data.get("bpm"), (int, float)):
                    bpm = float(data["bpm"])
                key_obj = data.get("key")
                if isinstance(key_obj, dict) and key_obj.get("camelot"):
                    key_camelot = str(key_obj["camelot"])
            except (OSError, json.JSONDecodeError):
                pass
    return (float(bpm) if isinstance(bpm, (int, float)) and bpm > 0 else None, key_camelot)


def _soft_limit(samples: np.ndarray, threshold: float = 0.94) -> np.ndarray:
    """Gentle soft limiter preventing digital clipping while staying transparent below threshold."""
    out = np.nan_to_num(samples, nan=0.0, posinf=0.0, neginf=0.0).astype(np.float32, copy=False)
    peak = float(np.max(np.abs(out))) if out.size else 0.0
    if peak <= threshold:
        return out
    above = np.abs(out) > threshold
    sign = np.sign(out[above])
    excess = (np.abs(out[above]) - threshold) / (1.0 - threshold)
    out = out.copy()
    out[above] = sign * (threshold + (1.0 - threshold) * np.tanh(excess))
    return out


def _one_pole_lowpass(signal: np.ndarray, cutoff_hz: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """Simple, deterministic 1-pole low-pass filter for stereo (N, 2) float32 array."""
    if signal.shape[0] == 0:
        return signal
    rc = 1.0 / (2.0 * math.pi * max(20.0, min(cutoff_hz, sr * 0.45)))
    dt = 1.0 / sr
    alpha = dt / (rc + dt)
    out = np.empty_like(signal, dtype=np.float32)
    y = np.zeros(signal.shape[1], dtype=np.float64)
    a = float(alpha)
    one_minus_a = 1.0 - a
    for i in range(signal.shape[0]):
        y = a * signal[i] + one_minus_a * y
        out[i] = y
    return out


def _biquad_lowpass_lr2(signal: np.ndarray, cutoff_hz: float, sr: int = SAMPLE_RATE) -> np.ndarray:
    """2-pole Butterworth low-pass filter for stereo (N, 2) float32 array."""
    n = signal.shape[0]
    if n == 0:
        return signal.copy()
    w0 = 2.0 * math.pi * max(20.0, min(cutoff_hz, sr * 0.45)) / sr
    cos_w0 = math.cos(w0)
    alpha = math.sin(w0) / math.sqrt(2.0)  # Q = 1/sqrt(2) Butterworth
    a0 = 1.0 + alpha
    b0 = ((1.0 - cos_w0) * 0.5) / a0
    b1 = (1.0 - cos_w0) / a0
    b2 = b0
    a1 = (-2.0 * cos_w0) / a0
    a2 = (1.0 - alpha) / a0

    out = np.empty((n, signal.shape[1]), dtype=np.float32)
    x1 = np.zeros(signal.shape[1], dtype=np.float64)
    x2 = np.zeros(signal.shape[1], dtype=np.float64)
    y1 = np.zeros(signal.shape[1], dtype=np.float64)
    y2 = np.zeros(signal.shape[1], dtype=np.float64)
    for i in range(n):
        x0 = signal[i].astype(np.float64)
        y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        out[i] = y0
        x2, x1 = x1, x0
        y2, y1 = y1, y0
    return out


def _svf_sweep(
    signal: np.ndarray,
    *,
    start_hz: float,
    end_hz: float,
    mode: str,  # "highpass" | "lowpass"
    q: float = 0.85,
    sr: int = SAMPLE_RATE,
    block_size: int = 128,
) -> np.ndarray:
    """Block-interpolated 2-pole State-Variable Filter (Chamberlin/Cytomic) with log frequency sweep."""
    n = signal.shape[0]
    if n == 0:
        return signal.copy()
    ch = signal.shape[1]
    out = np.empty((n, ch), dtype=np.float32)
    ic1 = np.zeros(ch, dtype=np.float64)
    ic2 = np.zeros(ch, dtype=np.float64)
    k = 1.0 / max(0.5, q)
    log_start = math.log(max(25.0, min(start_hz, sr * 0.45)))
    log_end = math.log(max(25.0, min(end_hz, sr * 0.45)))
    is_hp = mode == "highpass"

    for start in range(0, n, block_size):
        end = min(n, start + block_size)
        frac = (start + 0.5 * (end - start)) / max(1, n)
        fc = math.exp(log_start + (log_end - log_start) * frac)
        g = math.tan(math.pi * fc / sr)
        a1 = 1.0 / (1.0 + g * (g + k))
        a2 = g * a1
        a3 = g * a2
        for i in range(start, end):
            v0 = signal[i].astype(np.float64)
            v3 = v0 - ic2
            v1 = a1 * ic1 + a2 * v3
            v2 = ic2 + a2 * ic1 + a3 * v3
            ic1 = 2.0 * v1 - ic1
            ic2 = 2.0 * v2 - ic2
            out[i] = (v0 - k * v1 - v2) if is_hp else v2
    return out


def render_echo_out_tail(
    out_slice: np.ndarray,
    *,
    bpm: float | None = None,
    tail_sec: float = ECHO_TAIL_SEC,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    """Render wet-only BPM-synced stereo ping-pong echo + damped reverb tail.

    `out_slice` is the outgoing audio ending right at `revealFrame`.
    The returned array starts at `revealFrame` and decays cleanly over `tail_sec`.
    """
    tail_samples = max(1, int(round(tail_sec * sr)))
    wet = np.zeros((tail_samples, CHANNELS), dtype=np.float64)
    if out_slice.shape[0] == 0:
        return wet.astype(np.float32)

    if bpm and 40.0 <= bpm <= 240.0:
        beat_sec = 60.0 / bpm
        delay_sec = 0.5 * beat_sec if beat_sec > 0.55 else 0.75 * beat_sec
        delay_sec = max(0.18, min(0.55, delay_sec))
    else:
        delay_sec = 0.375
    delay_samples = max(1, int(round(delay_sec * sr)))

    # Take the final ~1 beat window as echo source with smooth cosine windowing
    src_len = min(out_slice.shape[0], max(delay_samples, int(round(0.45 * sr))))
    echo_src = out_slice[-src_len:].astype(np.float32, copy=True)
    fade_in = min(int(0.04 * sr), src_len // 3)
    fade_out = min(int(0.02 * sr), src_len // 4)
    if fade_in > 0:
        t = np.linspace(0.0, 1.0, fade_in, dtype=np.float32)[:, None]
        echo_src[:fade_in] *= 0.5 * (1.0 - np.cos(math.pi * t))
    if fade_out > 0:
        t = np.linspace(0.0, 1.0, fade_out, dtype=np.float32)[:, None]
        echo_src[-fade_out:] *= 0.5 * (1.0 + np.cos(math.pi * t))

    # 5 stereo ping-pong taps with progressive warm low-pass damping
    tap_buf = echo_src
    for tap_idx in range(1, 6):
        cutoff = max(900.0, 6500.0 * (0.68 ** (tap_idx - 1)))
        tap_buf = _one_pole_lowpass(tap_buf, cutoff, sr=sr)
        gain = 0.54 * (0.55 ** (tap_idx - 1))
        # Ping-pong pan L/R
        if tap_idx % 2 == 1:
            pan = np.array([0.85, 0.35], dtype=np.float64)
        else:
            pan = np.array([0.35, 0.85], dtype=np.float64)
        offset = (tap_idx - 1) * delay_samples
        if offset >= tail_samples:
            break
        copy_len = min(tap_buf.shape[0], tail_samples - offset)
        wet[offset : offset + copy_len] += tap_buf[:copy_len] * (gain * pan)

    # Lush damped stereo reverb wash (4 prime-length multitap diffused reflections)
    reverb_src = _one_pole_lowpass(echo_src, 3600.0, sr=sr)
    reverb_delays_ms = (29, 43, 61, 83, 113, 149, 197, 257)
    for idx, d_ms in enumerate(reverb_delays_ms):
        off = int(round((d_ms / 1000.0) * sr))
        if off >= tail_samples:
            continue
        decay = 0.16 * (0.82 ** idx)
        stereo = np.array([1.0, 0.65] if idx % 2 == 0 else [0.65, 1.0], dtype=np.float64)
        copy_len = min(reverb_src.shape[0], tail_samples - off)
        wet[off : off + copy_len] += reverb_src[:copy_len] * (decay * stereo)

    # Smooth exponential tail envelope + anti-click attack & release
    env_t = np.linspace(0.0, 1.0, tail_samples, dtype=np.float64)[:, None]
    wet *= np.exp(-2.2 * env_t)
    attack = min(int(0.015 * sr), tail_samples // 4)
    release = min(int(0.25 * sr), tail_samples // 3)
    if attack > 0:
        a = np.linspace(0.0, 1.0, attack, dtype=np.float64)[:, None]
        wet[:attack] *= np.sin(0.5 * math.pi * a)
    if release > 0:
        r = np.linspace(0.0, 1.0, release, dtype=np.float64)[:, None]
        wet[-release:] *= np.cos(0.5 * math.pi * r)

    return _soft_limit(wet.astype(np.float32))


def render_filter_sweep_bridge(
    out_slice: np.ndarray,
    in_slice: np.ndarray,
    *,
    reveal_ratio: float = 0.5,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    """Render smooth HPF-out / LPF-in filter sweep crossfade bridge."""
    n = min(out_slice.shape[0], in_slice.shape[0])
    if n == 0:
        return np.zeros((0, CHANNELS), dtype=np.float32)
    out_buf = out_slice[:n]
    in_buf = in_slice[:n]

    # Outgoing sweeps high-pass 60Hz -> 2400Hz while fading out with equal-power curve
    out_filt = _svf_sweep(out_buf, start_hz=60.0, end_hz=2400.0, mode="highpass", q=0.85, sr=sr)
    # Incoming sweeps low-pass 450Hz -> 19000Hz while fading in with equal-power curve
    in_filt = _svf_sweep(in_buf, start_hz=450.0, end_hz=19000.0, mode="lowpass", q=0.8, sr=sr)

    t = np.linspace(0.0, 1.0, n, dtype=np.float32)[:, None]
    out_gain = np.cos(0.5 * math.pi * t)
    in_gain = np.sin(0.5 * math.pi * t)
    mixed = out_filt * out_gain + in_filt * in_gain
    return _soft_limit(mixed)


def render_bass_swap_bridge(
    out_slice: np.ndarray,
    in_slice: np.ndarray,
    *,
    reveal_ratio: float = 0.5,
    crossover_hz: float = CROSSOVER_HZ,
    sr: int = SAMPLE_RATE,
) -> np.ndarray:
    """Render 160 Hz crossover bass-swap bridge (lows swap cleanly at reveal point)."""
    n = min(out_slice.shape[0], in_slice.shape[0])
    if n == 0:
        return np.zeros((0, CHANNELS), dtype=np.float32)
    out_buf = out_slice[:n]
    in_buf = in_slice[:n]

    out_low = _biquad_lowpass_lr2(out_buf, crossover_hz, sr=sr)
    out_high = out_buf - out_low
    in_low = _biquad_lowpass_lr2(in_buf, crossover_hz, sr=sr)
    in_high = in_buf - in_low

    t = np.linspace(0.0, 1.0, n, dtype=np.float32)[:, None]
    # Mids & highs: smooth equal-power crossfade across the entire window
    highs = out_high * np.cos(0.5 * math.pi * t) + in_high * np.sin(0.5 * math.pi * t)

    # Lows: crisp 30ms equal-power swap centered at reveal_sample
    reveal_sample = max(0, min(n - 1, int(round(n * max(0.05, min(0.95, reveal_ratio))))))
    swap_half = max(1, min(int(0.015 * sr), n // 6))
    s0 = max(0, reveal_sample - swap_half)
    s1 = min(n, reveal_sample + swap_half)
    low_out_gain = np.ones((n, 1), dtype=np.float32)
    low_in_gain = np.zeros((n, 1), dtype=np.float32)
    if s1 > s0:
        st = np.linspace(0.0, 1.0, s1 - s0, dtype=np.float32)[:, None]
        low_out_gain[s0:s1] = np.cos(0.5 * math.pi * st)
        low_in_gain[s0:s1] = np.sin(0.5 * math.pi * st)
    low_out_gain[s1:] = 0.0
    low_in_gain[s1:] = 1.0

    lows = out_low * low_out_gain + in_low * low_in_gain
    return _soft_limit(highs + lows)


def _decode_audio_slice(src_path: Path, start_sec: float, duration_sec: float) -> np.ndarray:
    expected_samples = max(1, int(round(duration_sec * SAMPLE_RATE)))
    ffmpeg_bin = preprocess_mod.find_ffmpeg() or "ffmpeg"
    cmd = [
        ffmpeg_bin,
        "-v", "error",
        "-ss", f"{max(0.0, start_sec):.9f}",
        "-t", f"{duration_sec:.9f}",
        "-i", str(src_path),
        "-vn",
        "-ac", str(CHANNELS),
        "-ar", str(SAMPLE_RATE),
        "-f", "f32le",
        "pipe:1",
    ]
    proc = subprocess.run(cmd, capture_output=True, timeout=SUBPROCESS_TIMEOUT)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.decode("utf-8", errors="ignore").strip() or "ffmpeg decode failed")
    raw = np.frombuffer(proc.stdout, dtype=np.float32)
    usable = (raw.size // CHANNELS) * CHANNELS
    arr = raw[:usable].reshape(-1, CHANNELS) if usable > 0 else np.zeros((0, CHANNELS), dtype=np.float32)
    if arr.shape[0] < expected_samples:
        pad = np.zeros((expected_samples - arr.shape[0], CHANNELS), dtype=np.float32)
        arr = np.vstack([arr, pad])
    elif arr.shape[0] > expected_samples:
        arr = arr[:expected_samples]
    return arr


def _encode_audio_wav(samples: np.ndarray, target_path: Path) -> None:
    """Write PCM without codec priming at the handoff to the original audio."""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    fd, name = tempfile.mkstemp(prefix=f".{target_path.stem}_", suffix=".wav", dir=target_path.parent)
    try:
        with os.fdopen(fd, "wb") as output, wave.open(output, "wb") as wav:
            wav.setnchannels(CHANNELS)
            wav.setsampwidth(2)
            wav.setframerate(SAMPLE_RATE)
            pcm = np.rint(np.clip(samples, -1, 1) * 32767).astype("<i2")
            wav.writeframes(pcm.tobytes())
        os.replace(name, target_path)
    finally:
        Path(name).unlink(missing_ok=True)


def _write_json_atomic(target: Path, payload: dict) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"
    fd, tmp_name = tempfile.mkstemp(prefix=f".{target.name}.", suffix=".tmp", dir=str(target.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp_name, target)
    except Exception:
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise


def _song_clips(song) -> list:
    clips = _song_get(song, "clips", None) or []
    if clips:
        return list(clips)
    return [{"start": _song_get(song, "start", "0:00"), "end": _song_get(song, "end", "0:30")}]


def _round_frame(value: float) -> int:
    return math.floor(value + 0.5)


def _transition_frames(transition, axis: str, bpm: float | None, fps: int, default: float) -> int:
    """Match the Remotion time and beat units for each transition axis."""
    beats = _song_get(transition, f"{axis}_beats", None)
    if (
        isinstance(beats, (int, float)) and math.isfinite(beats) and beats > 0
        and isinstance(bpm, (int, float)) and math.isfinite(bpm) and bpm > 0
    ):
        return max(1, _round_frame(beats * 60 / bpm * fps))
    seconds = _song_get(transition, f"{axis}_duration", default)
    return _round_frame(max(0, seconds if seconds is not None else default) * fps)


def _render_cut_blend(out_slice: np.ndarray, in_slice: np.ndarray, *, before_cut: bool) -> np.ndarray:
    samples = min(len(out_slice), round(CUT_BLEND_SEC * SAMPLE_RATE))
    angles = np.linspace(0, math.pi / 2, samples, dtype=np.float32)[:, None]
    window = slice(-samples, None) if before_cut else slice(None, samples)
    blend = out_slice[window] * np.cos(angles) ** 2 + in_slice[window] * np.sin(angles) ** 2
    if before_cut:
        return np.concatenate((out_slice[:-samples], blend))
    return np.concatenate((blend, in_slice[samples:]))


def _audio_duration_frames(path: Path, fps: int) -> int:
    ffprobe = preprocess_mod.find_ffprobe()
    if not ffprobe:
        return 0
    try:
        probe = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "a:0", "-show_entries",
             "stream=duration:format=duration", "-of", "json", str(path)],
            capture_output=True, check=True, timeout=10,
        )
        info = json.loads(probe.stdout)
        if not info.get("streams"):
            return 0
        duration = info["streams"][0].get("duration") or info.get("format", {}).get("duration")
        if duration == "N/A":
            duration = info.get("format", {}).get("duration")
        return math.floor(float(duration) * fps)
    except (OSError, ValueError, TypeError, OverflowError, subprocess.SubprocessError):
        return 0


def junction_cache_key(
    out_song_id: str,
    in_song_id: str,
    out_end_sec: float,
    in_start_sec: float,
    mode: str,
    window_sec: float,
) -> str:
    return (
        f"{out_song_id}__{in_song_id}__{_round_frame(out_end_sec * 1000)}"
        f"__{_round_frame(in_start_sec * 1000)}__{mode}__{_round_frame(window_sec * 1000)}"
    )


def _configured_audio_cache_max_bytes() -> int:
    raw = os.environ.get("MRV_AUDIO_CACHE_MAX_MB", "").strip()
    if raw:
        try:
            mb = float(raw)
            if math.isfinite(mb) and mb > 0:
                return int(mb * 1024 * 1024)
        except ValueError:
            pass
    return DEFAULT_AUDIO_CACHE_MAX_BYTES


def prune_audio_transition_cache(
    cache_dir: Path,
    *,
    max_bytes: int | None = None,
    keep_files: set[Path] | None = None,
) -> list[str]:
    """Evict least-recently-used WAV files in *cache_dir* until total bytes <= *max_bytes*."""
    if not cache_dir.is_dir():
        return []
    limit = _configured_audio_cache_max_bytes() if max_bytes is None else max(0, int(max_bytes))
    protected = {p.resolve() for p in (keep_files or set())}

    entries: list[tuple[int, str, Path, int]] = []
    total_bytes = 0
    for wav_file in cache_dir.glob("*.wav"):
        try:
            st = wav_file.stat()
        except OSError:
            continue
        if not wav_file.is_file():
            continue
        total_bytes += st.st_size
        entries.append((st.st_mtime_ns, wav_file.name, wav_file, st.st_size))

    if total_bytes <= limit:
        return []

    entries.sort(key=lambda item: (item[0], item[1]))
    evicted: list[str] = []
    for _mtime, name, path, size in entries:
        if total_bytes <= limit:
            break
        if path.resolve() in protected:
            continue
        try:
            path.unlink()
            total_bytes -= size
            evicted.append(name)
        except OSError:
            continue
    return evicted


def render_playlist_audio_transitions(
    playlist,
    base_dir: Path,
    *,
    force: bool = False,
    log_fn: Optional[Callable[[str], None]] = None,
    max_cache_bytes: int | None = None,
) -> dict:
    """Pre-render all needed DSP audio transition bridges/tails for *playlist* and write manifest.json."""
    songs = list(_song_get(playlist, "songs", None) or [])
    tr = _song_get(playlist, "transition", None)
    global_audio_style = str(_song_get(tr, "audio_style", "equal_power") or "equal_power")
    legacy_bass_swap = bool(_song_get(tr, "bass_swap", False))

    fps = max(1, _song_get(playlist, "fps", 60) or 60)
    out_dir = base_dir / "processed" / "audio_transitions"
    manifest_path = out_dir / "manifest.json"
    entries: dict[str, dict] = {}
    rendered_count = 0
    cached_count = 0
    junction_summaries: list[dict] = []

    for i in range(len(songs) - 1):
        out_song = songs[i]
        in_song = songs[i + 1]

        # Skip if incoming song has a black interlude
        incoming_black = _song_get(in_song, "incoming_black", None)
        if incoming_black and float(_song_get(incoming_black, "duration", 0) or 0) > 0:
            continue

        # Explicit A/B dual-track audio_overlap is mixed live across the full overlap span in Remotion.
        in_overlap = float(_song_get(in_song, "audio_overlap", 0) or 0)
        if in_overlap > 0:
            continue

        out_bpm, out_key = _load_song_beat_info(out_song, base_dir)
        in_bpm, in_key = _load_song_beat_info(in_song, base_dir)
        requested = str(_song_get(in_song, "audio_transition", "inherit") or "inherit")
        mode = resolve_audio_transition_mode(
            requested,
            global_audio_style,
            out_bpm=out_bpm,
            in_bpm=in_bpm,
            out_key=out_key,
            in_key=in_key,
            legacy_bass_swap=legacy_bass_swap,
        )

        out_clips = _song_clips(out_song)
        in_clips = _song_clips(in_song)
        out_end_sec = parse_time_sec(_song_get(out_clips[-1], "end", "0:30"))
        in_start_sec = parse_time_sec(_song_get(in_clips[0], "start", "0:00"))
        out_start_sec = parse_time_sec(_song_get(out_clips[-1], "start", "0:00"))
        in_end_sec = parse_time_sec(_song_get(in_clips[0], "end", "0:30"))
        out_frames = max(fps, _round_frame((out_end_sec - out_start_sec) * fps))
        in_frames = max(fps, _round_frame((in_end_sec - in_start_sec) * fps))
        out_start_frame = _round_frame(out_start_sec * fps)
        in_start_frame = _round_frame(in_start_sec * fps)
        track_bpm = _song_get(out_song, "bpm", None)
        audio_frames = _transition_frames(tr, "audio", track_bpm, fps, 0.8)
        window_sec = audio_frames / fps
        style = _song_get(in_song, "transition_style", None)
        if not style or style == "inherit":
            style = _song_get(tr, "video_style", None) or "cross_dissolve"
        overlap = 0
        if style not in ("none", "lyric_glow", "light_leak", "light_leak_neon"):
            overlap = _transition_frames(tr, "video", track_bpm, fps, 0.6)
        # Video overlap locates the shared edit point in the outgoing source.
        # It does not constrain the music window.
        out_cut_frame = out_start_frame + out_frames - overlap

        out_sid = stems_mod.stem_id_for_song(out_song)
        in_sid = stems_mod.stem_id_for_song(in_song)
        key = junction_cache_key(out_sid, in_sid, out_end_sec, in_start_sec, mode, window_sec)
        summary = {
            "junction_index": i,
            "outgoing_song_id": out_sid,
            "incoming_song_id": in_sid,
            "requested": requested,
            "resolved_mode": mode,
            "out_bpm": out_bpm,
            "in_bpm": in_bpm,
            "out_key": out_key,
            "in_key": in_key,
        }
        junction_summaries.append(summary)

        manual_fade = (
            _song_get(out_song, "audio_fade_out", None) is not None
            or _song_get(in_song, "audio_fade_in", None) is not None
        )
        if out_cut_frame <= out_start_frame or (audio_frames == 0 and mode != "beat_cut"):
            continue
        if mode == "equal_power" and manual_fade:
            continue
        out_src = stems_mod.resolve_song_audio_source(out_song, base_dir)
        in_src = stems_mod.resolve_song_audio_source(in_song, base_dir)
        if out_src is None or (mode != "echo_out" and in_src is None):
            continue

        out_path, _ = out_src
        in_path = in_src[0] if in_src is not None else None
        out_stat = out_path.stat()
        in_stat = in_path.stat() if in_path is not None else None

        kind = "tail" if mode == "echo_out" else "bridge"
        requested_frames = audio_frames
        if mode == "beat_cut":
            requested_frames = math.ceil(CUT_BLEND_SEC * fps)
        elif kind == "tail":
            requested_frames = max(requested_frames, _round_frame(ECHO_TAIL_SEC * fps))

        before_cut = 0
        duration_frames = min(requested_frames, in_frames)
        if kind == "bridge":
            before_cut = min(requested_frames, out_cut_frame - out_start_frame, in_start_frame)
            after_cut = 0
            if before_cut < requested_frames:
                # Close to the incoming file's start, use the outgoing file's
                # remaining material on the other side of the same edit point.
                out_available = _audio_duration_frames(out_path, fps) - out_cut_frame
                after_cut = min(requested_frames - before_cut, in_frames, max(0, out_available))
            duration_frames = before_cut + after_cut
            if duration_frames == 0:
                continue

        dur_sec = duration_frames / fps
        reveal_ratio = before_cut / duration_frames
        digest_input = (
            f"v{AUDIO_TRANSITION_VERSION}|{key}|{out_stat.st_mtime_ns}:{out_stat.st_size}"
            f"|{in_stat.st_mtime_ns if in_stat else 0}:{in_stat.st_size if in_stat else 0}"
            f"|{fps}|{out_cut_frame}|{in_start_frame}|{before_cut}|{duration_frames}|{out_bpm or 0:.2f}"
        )
        file_hash = hashlib.sha1(digest_input.encode("utf-8")).hexdigest()[:16]
        rel_path = f"processed/audio_transitions/{file_hash}.wav"
        audio_file = base_dir / rel_path

        if not force and audio_file.is_file() and audio_file.stat().st_size > 0:
            cached_count += 1
            try:
                os.utime(audio_file, None)
            except OSError:
                pass
        else:
            if log_fn:
                log_fn(f"渲染音频过渡 [{mode}]: {_song_get(out_song, 'title', '')} → {_song_get(in_song, 'title', '')}")
            if kind == "tail":
                cut_sec = out_cut_frame / fps
                cap_start = max(0.0, cut_sec - ECHO_CAPTURE_SEC)
                out_pcm = _decode_audio_slice(out_path, cap_start, cut_sec - cap_start)
                rendered = render_echo_out_tail(out_pcm, bpm=out_bpm, tail_sec=dur_sec)
            else:
                assert in_path is not None
                out_pcm = _decode_audio_slice(out_path, (out_cut_frame - before_cut) / fps, dur_sec)
                in_pcm = _decode_audio_slice(in_path, (in_start_frame - before_cut) / fps, dur_sec)
                if mode == "beat_cut":
                    rendered = _render_cut_blend(out_pcm, in_pcm, before_cut=before_cut > 0)
                elif mode == "filter_sweep":
                    rendered = render_filter_sweep_bridge(out_pcm, in_pcm, reveal_ratio=reveal_ratio)
                elif mode == "bass_swap":
                    rendered = render_bass_swap_bridge(out_pcm, in_pcm, reveal_ratio=reveal_ratio)
                else:
                    t = np.linspace(0, math.pi / 2, len(out_pcm), dtype=np.float32)[:, None]
                    rendered = _soft_limit(out_pcm * np.cos(t) + in_pcm * np.sin(t))
            _encode_audio_wav(rendered, audio_file)
            rendered_count += 1

        entry = {
            "path": rel_path,
            "mode": mode,
            "kind": kind,
            "duration_sec": round(dur_sec, 4),
            "window_sec": round(window_sec, 4),
            "reveal_ratio": round(reveal_ratio, 4),
            "duration_frames": duration_frames,
            "fps": fps,
            "before_cut_frames": before_cut,
            "out_cut_frame": out_cut_frame,
        }
        entries[key] = entry
        summary["asset"] = entry

    manifest = {"version": AUDIO_TRANSITION_VERSION, "entries": entries}
    _write_json_atomic(manifest_path, manifest)
    active_wavs = {(base_dir / e["path"]).resolve() for e in entries.values() if e.get("path")}
    evicted = prune_audio_transition_cache(out_dir, max_bytes=max_cache_bytes, keep_files=active_wavs)
    if evicted and log_fn:
        log_fn(f"[音频过渡缓存] LRU 清理 {len(evicted)} 个历史过渡缓存文件")
    return {
        "status": "ok",
        "rendered": rendered_count,
        "cached": cached_count,
        "total_assets": len(entries),
        "evicted": len(evicted),
        "junctions": junction_summaries,
    }
