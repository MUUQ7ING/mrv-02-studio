from __future__ import annotations

import json
import sys
import wave
from pathlib import Path

import numpy as np
import pytest

from backend import beatmap as beatmap_mod
from backend import lyrics_sync as lyrics_sync_mod
from backend.schema import SongItem

SR = 22050

# Ten harmonically distinct triads (Hz) so each 1.6s segment has an unambiguous chroma signature
_CHORD_PROGRESSION = (
    (261.63, 329.63, 392.00),  # C major
    (293.66, 349.23, 440.00),  # D minor
    (329.63, 415.30, 493.88),  # E major
    (349.23, 440.00, 523.25),  # F major
    (392.00, 493.88, 587.33),  # G major
    (220.00, 261.63, 329.63),  # A minor
    (246.94, 311.13, 369.99),  # B major
    (277.18, 349.23, 415.30),  # C# major
    (311.13, 369.99, 466.16),  # Eb minor
    (233.08, 293.66, 349.23),  # Bb major
)


def _synth_melodic_track(segment_sec: float = 1.6, sr: int = SR) -> np.ndarray:
    """Synthesize a deterministic 16-second harmonic track (zero network/external files)."""
    seg_samples = int(round(segment_sec * sr))
    t = np.arange(seg_samples, dtype=np.float32) / sr
    # Gentle fade in/out envelope per chord to avoid broadband click artifacts
    env = np.ones(seg_samples, dtype=np.float32)
    fade = min(int(0.04 * sr), seg_samples // 4)
    env[:fade] = np.linspace(0.0, 1.0, fade, dtype=np.float32)
    env[-fade:] = np.linspace(1.0, 0.0, fade, dtype=np.float32)

    chunks: list[np.ndarray] = []
    for chord in _CHORD_PROGRESSION:
        sig = np.zeros(seg_samples, dtype=np.float32)
        for freq in chord:
            sig += (
                0.55 * np.sin(2.0 * np.pi * freq * t)
                + 0.25 * np.sin(2.0 * np.pi * (2.0 * freq) * t)
            ).astype(np.float32)
        chunks.append((sig / len(chord)) * 0.6 * env)
    return np.concatenate(chunks)


def _write_wav(path: Path, samples: np.ndarray, sr: int = SR) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(samples * 32767.0, -32768, 32767).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def _seed_lyrics_file(path: Path, times: list[float]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "lines": [
            {"time": t, "orig": f"Synthetic line {idx + 1}", "trans": f"合成歌词第 {idx + 1} 行"}
            for idx, t in enumerate(times)
        ],
        "has_translation": True,
    }
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")


def test_sync_worker_respects_ffmpeg_path_env(monkeypatch):
    import scripts.sync_mv_lyrics_worker as worker

    monkeypatch.delenv("FFMPEG_PATH", raising=False)
    assert worker.resolve_ffmpeg() == "ffmpeg"

    monkeypatch.setenv("FFMPEG_PATH", "/opt/portable/bin/ffmpeg")
    assert worker.resolve_ffmpeg() == "/opt/portable/bin/ffmpeg"

    captured_cmd: list[str] = []

    class FakeProc:
        returncode = 0
        stdout = np.array([0.25, -0.5], dtype="<f4").tobytes()
        stderr = b""

    def fake_run(cmd, **kwargs):
        captured_cmd.extend(cmd)
        return FakeProc()

    monkeypatch.setattr(worker.subprocess, "run", fake_run)
    samples = worker.decode_mono_float32("dummy.wav")
    assert captured_cmd[0] == "/opt/portable/bin/ffmpeg"
    assert samples.size == 2


def test_lyrics_sync_linear_offset_mode(tmp_path, monkeypatch):
    ref_audio = _synth_melodic_track()
    shift_sec = 2.4
    intro_silence = np.zeros(int(round(shift_sec * SR)), dtype=np.float32)
    mv_audio = np.concatenate([intro_silence, ref_audio])

    ref_wav = tmp_path / "audio" / "studio.wav"
    mv_wav = tmp_path / "raw" / "mv_linear.wav"
    lrc_file = tmp_path / "lyrics" / "track.json"
    _write_wav(ref_wav, ref_audio)
    _write_wav(mv_wav, mv_audio)

    lyric_times = [2.2, 4.0, 5.6, 7.2, 9.0, 10.6, 12.2, 13.8]
    _seed_lyrics_file(lrc_file, lyric_times)

    song = SongItem(
        song_id="sync_lin_01",
        title="Linear Shift Track",
        artist="Synth",
        audio_path="audio/studio.wav",
        file_path="raw/mv_linear.wav",
        lyrics_path="lyrics/track.json",
    )
    # Run the real scripts/sync_mv_lyrics_worker.py subprocess in the current venv
    monkeypatch.setattr(beatmap_mod, "_find_beat_this_python", lambda _base: Path(sys.executable))

    result = lyrics_sync_mod.sync_song_lyrics_to_mv(song, tmp_path, auto_download_audio=False)
    assert result["mode"] == "offset"
    assert abs(result["offset"] - shift_sec) <= 0.35, f"Expected offset ~{shift_sec}s, got {result}"
    assert abs(result["lyrics_offset"] - shift_sec) <= 0.35
    assert result["std"] <= 0.28

    saved = json.loads(lrc_file.read_text(encoding="utf-8"))
    assert [ln["time"] for ln in saved["lines"]] == pytest.approx(lyric_times, abs=1e-3)


def test_lyrics_sync_nonlinear_silence_break_warp_and_idempotency(tmp_path, monkeypatch):
    ref_audio = _synth_melodic_track()  # 16.0s total (10 segments x 1.6s)
    split_sec = 8.0
    break_sec = 4.0
    split_idx = int(round(split_sec * SR))
    mid_silence = np.zeros(int(round(break_sec * SR)), dtype=np.float32)

    mv_warped = np.concatenate([ref_audio[:split_idx], mid_silence, ref_audio[split_idx:]])
    mv_linear = np.concatenate([np.zeros(int(round(2.0 * SR)), dtype=np.float32), ref_audio])

    ref_wav = tmp_path / "audio" / "studio.wav"
    mv_warp_wav = tmp_path / "raw" / "mv_warp.wav"
    mv_lin_wav = tmp_path / "raw" / "mv_lin.wav"
    lrc_file = tmp_path / "lyrics" / "track_warp.json"
    _write_wav(ref_wav, ref_audio)
    _write_wav(mv_warp_wav, mv_warped)
    _write_wav(mv_lin_wav, mv_linear)

    lyric_times = [2.4, 4.0, 5.6, 6.8, 9.2, 10.8, 12.4, 13.8]
    _seed_lyrics_file(lrc_file, lyric_times)

    song = SongItem(
        song_id="sync_warp_01",
        title="Cinematic Break Track",
        artist="Synth",
        audio_path="audio/studio.wav",
        file_path="raw/mv_warp.wav",
        lyrics_path="lyrics/track_warp.json",
    )
    monkeypatch.setattr(beatmap_mod, "_find_beat_this_python", lambda _base: Path(sys.executable))

    # 1. First sync against MV with 4s mid-song dialogue/silence break -> warp mode
    res1 = lyrics_sync_mod.sync_song_lyrics_to_mv(song, tmp_path, auto_download_audio=False)
    assert res1["mode"] == "warp"
    assert res1["lyrics_offset"] == 0.0
    assert res1["std"] > 0.28

    saved1 = json.loads(lrc_file.read_text(encoding="utf-8"))
    assert saved1["mv_synced"] is True
    assert saved1["mv_sync_mode"] == "warp"
    lines1 = saved1["lines"]
    assert len(lines1) == len(lyric_times)

    for orig_t, ln in zip(lyric_times, lines1):
        assert ln["orig_time"] == pytest.approx(orig_t, abs=1e-3)
        expected_t = orig_t if orig_t < split_sec else orig_t + break_sec
        assert abs(ln["time"] - expected_t) <= 0.45, (
            f"Line at orig={orig_t}s expected ~{expected_t}s, got {ln['time']}s"
        )

    # 2. Re-running sync MUST be idempotent (always aligns from orig_time, zero compounding drift)
    res2 = lyrics_sync_mod.sync_song_lyrics_to_mv(song, tmp_path, auto_download_audio=False)
    assert res2["mode"] == "warp"
    saved2 = json.loads(lrc_file.read_text(encoding="utf-8"))
    for ln1, ln2 in zip(lines1, saved2["lines"]):
        assert ln2["orig_time"] == ln1["orig_time"]
        assert abs(ln2["time"] - ln1["time"]) <= 0.01

    # 3. Switching to a linear-shifted MV restores orig_time cleanly and switches to offset mode
    song.file_path = "raw/mv_lin.wav"
    res3 = lyrics_sync_mod.sync_song_lyrics_to_mv(song, tmp_path, auto_download_audio=False)
    assert res3["mode"] == "offset"
    assert abs(res3["lyrics_offset"] - 2.0) <= 0.35
    saved3 = json.loads(lrc_file.read_text(encoding="utf-8"))
    assert saved3["mv_sync_mode"] == "offset"
    for orig_t, ln3 in zip(lyric_times, saved3["lines"]):
        assert ln3["time"] == pytest.approx(orig_t, abs=1e-3)
