"""Tests for DSP audio transitions and BPM/Camelot auto-selection."""

from __future__ import annotations

import json
import math
import subprocess
import wave
from pathlib import Path

import numpy as np
import pytest

from backend import audio_transitions as at
from backend import preprocess as preprocess_mod
from backend.schema import PlaylistConfig, SongItem, TransitionConfig


def test_camelot_and_bpm_compatibility():
    assert at.are_keys_compatible("8A", "8A") is True
    assert at.are_keys_compatible("8A", "8B") is True
    assert at.are_keys_compatible("8A", "9A") is True
    assert at.are_keys_compatible("12B", "1B") is True
    assert at.are_keys_compatible("8A", "3A") is False
    assert at.are_keys_compatible("8A", "9B") is False
    assert at.are_keys_compatible(None, "8A") is False

    assert at.bpm_distance_ratio(120.0, 120.0) == pytest.approx(0.0)
    assert at.bpm_distance_ratio(75.0, 150.0) == pytest.approx(0.0)
    assert at.bpm_distance_ratio(120.0, 126.0) == pytest.approx(6.0 / 126.0)
    assert at.bpm_distance_ratio(None, 120.0) is None


def test_resolve_audio_transition_mode_auto_and_overrides():
    # Close BPM + compatible key -> bass_swap
    assert at.resolve_audio_transition_mode(
        "auto", "equal_power", out_bpm=124.0, in_bpm=126.0, out_key="8A", in_key="9A"
    ) == "bass_swap"
    # Moderate BPM or non-harmonic -> filter_sweep
    assert at.resolve_audio_transition_mode(
        "auto", "equal_power", out_bpm=120.0, in_bpm=130.0, out_key="8A", in_key="3A"
    ) == "filter_sweep"
    # Large BPM jump -> echo_out
    assert at.resolve_audio_transition_mode(
        "auto", "equal_power", out_bpm=90.0, in_bpm=135.0, out_key="8A", in_key="8A"
    ) == "echo_out"
    # Missing BPM -> echo_out
    assert at.resolve_audio_transition_mode("auto", "equal_power") == "echo_out"
    # Manual override wins over global
    assert at.resolve_audio_transition_mode("beat_cut", "echo_out") == "beat_cut"
    # Inherit uses global
    assert at.resolve_audio_transition_mode("inherit", "filter_sweep") == "filter_sweep"
    # Legacy bass_swap flag
    assert at.resolve_audio_transition_mode("inherit", "equal_power", legacy_bass_swap=True) == "bass_swap"


def _sine_stereo(freq_hz: float, duration_sec: float, amp: float = 0.5) -> np.ndarray:
    n = int(round(duration_sec * at.SAMPLE_RATE))
    t = np.arange(n, dtype=np.float32) / at.SAMPLE_RATE
    wave = (amp * np.sin(2.0 * math.pi * freq_hz * t)).astype(np.float32)
    return np.column_stack([wave, wave])


def test_dsp_renderers_produce_clean_bounded_audio():
    out_sig = _sine_stereo(220.0, 1.2, amp=0.6)
    in_sig = _sine_stereo(440.0, 1.2, amp=0.6)

    tail = at.render_echo_out_tail(out_sig, bpm=128.0, tail_sec=2.0)
    assert tail.shape == (int(round(2.0 * at.SAMPLE_RATE)), 2)
    assert np.all(np.isfinite(tail))
    assert float(np.max(np.abs(tail))) <= 1.0
    start_rms = float(np.sqrt(np.mean(tail[: at.SAMPLE_RATE // 2] ** 2)))
    end_rms = float(np.sqrt(np.mean(tail[-at.SAMPLE_RATE // 2 :] ** 2)))
    assert start_rms > 0.01
    assert end_rms < start_rms * 0.5

    sweep = at.render_filter_sweep_bridge(out_sig, in_sig, reveal_ratio=0.5)
    assert sweep.shape == out_sig.shape
    assert np.all(np.isfinite(sweep))
    assert float(np.max(np.abs(sweep))) <= 1.0
    assert float(np.sqrt(np.mean(sweep ** 2))) > 0.05

    # Bass swap: outgoing is 60Hz sub-bass, incoming is 60Hz sub-bass + 2kHz chime
    sub_out = _sine_stereo(60.0, 1.0, amp=0.7)
    hi_in = _sine_stereo(2000.0, 1.0, amp=0.5)
    swap = at.render_bass_swap_bridge(sub_out, hi_in, reveal_ratio=0.5)
    assert swap.shape == sub_out.shape
    assert np.all(np.isfinite(swap))
    assert float(np.max(np.abs(swap))) <= 1.0


def test_render_playlist_audio_transitions_writes_and_caches_manifest(tmp_path: Path):
    raw_dir = tmp_path / "raw"
    raw_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg = preprocess_mod.find_ffmpeg() or "ffmpeg"
    for name, freq in (("a.m4a", 220), ("b.m4a", 330)):
        subprocess.run(
            [
                ffmpeg, "-y", "-v", "error",
                "-f", "lavfi", "-i", f"sine=frequency={freq}:duration=4:sample_rate=48000",
                "-ac", "2", "-c:a", "aac", "-b:a", "128k",
                str(raw_dir / name),
            ],
            check=True,
        )

    playlist = PlaylistConfig(
        transition=TransitionConfig(audio_style="echo_out", audio_duration=0.8),
        songs=[
            SongItem(song_id="song_a", title="A", artist="X", start="0:00", end="0:03", audio_path="raw/a.m4a", bpm=120.0),
            SongItem(song_id="song_b", title="B", artist="Y", start="0:00", end="0:03", audio_path="raw/b.m4a", bpm=95.0),
        ],
    )

    first = at.render_playlist_audio_transitions(playlist, tmp_path)
    assert first["status"] == "ok"
    assert first["rendered"] == 1
    assert first["cached"] == 0
    manifest_path = tmp_path / "processed" / "audio_transitions" / "manifest.json"
    assert manifest_path.is_file()
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert len(manifest["entries"]) == 1
    entry = next(iter(manifest["entries"].values()))
    assert entry["mode"] == "echo_out"
    assert entry["kind"] == "tail"
    assert entry["duration_sec"] == pytest.approx(at.ECHO_TAIL_SEC)
    assert (tmp_path / entry["path"]).is_file()

    second = at.render_playlist_audio_transitions(playlist, tmp_path)
    assert second["rendered"] == 0
    assert second["cached"] == 1


@pytest.mark.parametrize(("style", "mode", "in_start", "starts", "frames", "before_cut"), [
    ("light_leak", "beat_cut", "0:02", (2.983333333, 1.983333333), 1, 1),
    ("light_leak", "beat_cut", "0:00", (3, 0), 1, 0),
    ("light_leak", "equal_power", "0:02", (2.2, 1.2), 48, 48),
    ("cross_dissolve", "equal_power", "0:02", (1.6, 1.2), 48, 48),
    ("cross_dissolve", "bass_swap", "0:02", (1.6, 1.2), 48, 48),
    ("light_leak", "equal_power", "0:00", (3, 0), 48, 0),
])
def test_bridge_uses_the_source_time_at_its_playback_position(tmp_path, monkeypatch, style, mode, in_start, starts, frames, before_cut):
    path = tmp_path / "source.wav"
    path.touch()
    monkeypatch.setattr(at.stems_mod, "resolve_song_audio_source", lambda *_: (path, path.name))
    monkeypatch.setattr(at, "_audio_duration_frames", lambda *_: 240)
    decoded = []

    def decode(_path, start, duration):
        decoded.append((start, duration))
        level = 0.5 if len(decoded) == 1 else 0.2
        return np.full((round(duration * at.SAMPLE_RATE), 2), level, dtype=np.float32)

    monkeypatch.setattr(at, "_decode_audio_slice", decode)
    playlist = PlaylistConfig(
        fps=60,
        transition=TransitionConfig(video_duration=0.6, audio_duration=0.8),
        songs=[
            SongItem(song_id="a", title="A", artist="Artist A", start="0:00", end="0:03"),
            SongItem(song_id="b", title="B", artist="Artist B", start=in_start, end="0:05",
                     transition_style=style, audio_transition=mode),
        ],
    )
    entry = at.render_playlist_audio_transitions(playlist, tmp_path)["junctions"][0]["asset"]
    assert entry["duration_frames"] == frames
    assert entry["before_cut_frames"] == before_cut
    assert [item[0] for item in decoded] == pytest.approx(starts)
    with wave.open(str(tmp_path / entry["path"])) as wav:
        assert wav.getnframes() == frames * at.SAMPLE_RATE // 60
        pcm = np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2").reshape(-1, 2) / 32767
    assert pcm[0] == pytest.approx([0.5, 0.5], abs=1e-4)
    assert pcm[-1] == pytest.approx([0.2, 0.2], abs=1e-4)


def test_audio_transition_cache_lru_eviction(tmp_path: Path):
    import os

    cache_dir = tmp_path / "processed" / "audio_transitions"
    cache_dir.mkdir(parents=True)

    f_old = cache_dir / "oldest.wav"
    f_mid = cache_dir / "middle.wav"
    f_new = cache_dir / "newest.wav"
    f_protected = cache_dir / "protected_old.wav"
    for p in (f_old, f_mid, f_new, f_protected):
        p.write_bytes(b"\x00" * 1000)

    os.utime(f_protected, (1000, 1000))
    os.utime(f_old, (2000, 2000))
    os.utime(f_mid, (3000, 3000))
    os.utime(f_new, (4000, 4000))

    # Budget is 2200 bytes (4000 total): must keep protected_old + newest, evict oldest + middle
    evicted = at.prune_audio_transition_cache(
        cache_dir,
        max_bytes=2200,
        keep_files={f_protected},
    )
    assert evicted == ["oldest.wav", "middle.wav"]
    assert f_protected.is_file()
    assert f_new.is_file()
    assert not f_old.exists()
    assert not f_mid.exists()
