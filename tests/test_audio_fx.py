"""Tests for W5a (DJ Bass Swap stems) and W5d (Transition SFX generation)."""

from __future__ import annotations

import importlib.util
import math
import wave
from pathlib import Path

import numpy as np
import pytest

from backend import beatmap as beatmap_mod
from backend import schema as schema_mod
from backend import stems as stems_mod

ROOT_DIR = Path(__file__).resolve().parent.parent


def _load_generate_sfx_module():
    script_path = ROOT_DIR / "scripts" / "generate_sfx.py"
    spec = importlib.util.spec_from_file_location("generate_sfx", script_path)
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write_dual_tone_wav(
    path: Path,
    *,
    duration_sec: float = 2.0,
    sample_rate: int = 44100,
    low_hz: float = 60.0,
    high_hz: float = 1200.0,
) -> Path:
    """Synthesize a clean mono WAV with equal-amplitude low (60 Hz) and high (1200 Hz) tones."""
    path.parent.mkdir(parents=True, exist_ok=True)
    n_samples = int(duration_sec * sample_rate)
    t = np.arange(n_samples, dtype=np.float64) / sample_rate
    signal = 0.35 * np.sin(2.0 * math.pi * low_hz * t) + 0.35 * np.sin(2.0 * math.pi * high_hz * t)
    pcm16 = np.clip(signal * 32767.0, -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm16.tobytes())
    return path


def _band_energy(samples: np.ndarray, sr: int, center_hz: float, bw_hz: float = 25.0) -> float:
    window = np.hanning(samples.size).astype(np.float32)
    spec = np.abs(np.fft.rfft(samples * window))
    freqs = np.fft.rfftfreq(samples.size, d=1.0 / sr)
    mask = (freqs >= center_hz - bw_hz) & (freqs <= center_hz + bw_hz)
    return float(np.sum(spec[mask] ** 2))


def test_generate_sfx_creates_valid_idempotent_m4a_files(tmp_path):
    sfx_mod = _load_generate_sfx_module()
    out_dir = tmp_path / "sfx"

    paths = sfx_mod.ensure_sfx_files(out_dir, force=True)
    assert set(paths.keys()) == {"whoosh", "riser", "impact"}

    mtimes: dict[str, int] = {}
    for name, path in paths.items():
        assert path.is_file(), f"Missing generated SFX file: {name}"
        assert path.stat().st_size > 1000, f"SFX file unexpectedly tiny: {name}"
        samples = beatmap_mod.decode_mono_float(path, sample_rate=22050)
        assert samples.size > 4000, f"SFX audio too short: {name}"
        rms = float(np.sqrt(np.mean(samples.astype(np.float64) ** 2)))
        assert rms > 1e-3, f"SFX audio appears silent: {name}"
        mtimes[name] = path.stat().st_mtime_ns

    # Calling again with force=False should be a fast no-op (mtime unchanged).
    paths_cached = sfx_mod.ensure_sfx_files(out_dir, force=False)
    for name, path in paths_cached.items():
        assert path.stat().st_mtime_ns == mtimes[name]


def test_stems_split_separates_low_and_high_frequencies_with_cache(isolated_env, monkeypatch):
    audio_rel = "audio/dual_tone.wav"
    audio_path = _write_dual_tone_wav(isolated_env / audio_rel)

    song = schema_mod.SongItem(
        song_id="song_bass_swap_01",
        title="Dual Tone",
        artist="Synth",
        audio_path=audio_rel,
        start="0:00",
        end="0:02",
    )

    meta = stems_mod.ensure_stems_for_song(song, isolated_env)
    assert meta is not None
    assert meta["stem_id"] == "song_bass_swap_01"
    assert meta["crossover_hz"] == 150

    low_path = isolated_env / meta["low"]
    high_path = isolated_env / meta["high"]
    assert low_path.is_file() and low_path.stat().st_size > 1000
    assert high_path.is_file() and high_path.stat().st_size > 1000

    # Verify spectral separation around 60 Hz vs 1200 Hz.
    sr = 22050
    low_pcm = beatmap_mod.decode_mono_float(low_path, sample_rate=sr)
    high_pcm = beatmap_mod.decode_mono_float(high_path, sample_rate=sr)

    low_60 = _band_energy(low_pcm, sr, 60.0)
    low_1200 = _band_energy(low_pcm, sr, 1200.0)
    assert low_60 > low_1200 * 10.0, f"Low stem should attenuate 1200 Hz (60Hz={low_60}, 1200Hz={low_1200})"

    high_60 = _band_energy(high_pcm, sr, 60.0)
    high_1200 = _band_energy(high_pcm, sr, 1200.0)
    assert high_1200 > high_60 * 10.0, f"High stem should attenuate 60 Hz (60Hz={high_60}, 1200Hz={high_1200})"

    # Cache hit: split_audio_stems must NOT be called when source is unchanged.
    def _fail_if_called(*_args, **_kwargs):
        raise AssertionError("split_audio_stems should not run on cache hit")

    monkeypatch.setattr(stems_mod, "split_audio_stems", _fail_if_called)
    cached_meta = stems_mod.ensure_stems_for_song(song, isolated_env)
    assert cached_meta == meta

    # Cache invalidation: modifying the source file triggers re-split.
    called = {"count": 0}
    real_split = stems_mod.split_audio_stems

    # Restore original via reload-free reference captured before monkeypatch isn't needed;
    # just verify _fail_if_called triggers when source size changes.
    _write_dual_tone_wav(audio_path, duration_sec=2.2)
    with pytest.raises(AssertionError, match="should not run on cache hit"):
        stems_mod.ensure_stems_for_song(song, isolated_env)
    assert called["count"] == 0 and real_split is not None


def test_stems_for_playlist_is_on_demand_only(isolated_env):
    audio_rel = "audio/on_demand.wav"
    _write_dual_tone_wav(isolated_env / audio_rel, duration_sec=1.0)

    song = schema_mod.SongItem(
        song_id="song_ondemand_01",
        title="On Demand",
        artist="Tester",
        audio_path=audio_rel,
        start="0:00",
        end="0:01",
    )

    playlist_off = schema_mod.PlaylistConfig(
        transition=schema_mod.TransitionConfig(bass_swap=False),
        songs=[song],
    )
    assert stems_mod.ensure_stems_for_playlist(playlist_off, isolated_env) == []
    low_path, high_path, meta_path = stems_mod.stem_paths(song, isolated_env)
    assert not low_path.exists()
    assert not high_path.exists()
    assert not meta_path.exists()

    playlist_on = schema_mod.PlaylistConfig(
        transition=schema_mod.TransitionConfig(bass_swap=True),
        songs=[song],
    )
    results = stems_mod.ensure_stems_for_playlist(playlist_on, isolated_env)
    assert len(results) == 1
    assert low_path.is_file()
    assert high_path.is_file()
    assert meta_path.is_file()
