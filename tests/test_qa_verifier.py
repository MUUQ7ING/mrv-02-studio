from __future__ import annotations

from backend import qa_verifier as qa_mod


def _make_beatmap(bpm: float, camelot: str, duration: float = 40.0) -> dict:
    bar_sec = 4.0 * 60.0 / bpm
    downbeats = [round(i * bar_sec, 4) for i in range(int(duration // bar_sec) + 1)]
    return {
        "version": 1,
        "duration": duration,
        "bpm": bpm,
        "beats_per_bar": 4,
        "beats": downbeats,
        "downbeats": downbeats,
        "phrases": downbeats[::4],
        "key": {"tonic": "C", "mode": "major", "camelot": camelot, "confidence": 0.9},
    }


def _sample_playlist(songs: list[dict], *, video_style: str = "cross_dissolve") -> dict:
    return {
        "project_id": "qa_test",
        "output_sequence_name": "QA Test",
        "fps": 60,
        "resolution": {"width": 1920, "height": 1080},
        "intro": {"enabled": False, "text": "", "auto_duration": True, "duration": 6.0, "bg_mode": "black", "bg_image": ""},
        "transition": {
            "video_style": video_style,
            "video_duration": 1.0,
            "audio_duration": 0.8,
            "video_beats": None,
            "audio_beats": None,
            "bass_swap": False,
            "audio_style": "equal_power",
            "sfx": "none",
        },
        "songs": songs,
    }


def test_qa_verifier_detects_beat_drift_and_snaps_back_to_tolerance():
    # 120 BPM => 1 bar = 2.0s; downbeats at 0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20...
    # cross_dissolve (r=0.4, D=1.0s):
    # Deliberately off-beat cuts: Song A ends at 14.2 (reveal = 14.2 - 0.6 = 13.6 -> -0.4s = -24f from 14.0)
    # Song B starts at 3.2 (reveal = 3.2 + 0.4 = 3.6 -> -0.4s = -24f from 4.0)
    bm_a = _make_beatmap(120.0, "8B")
    bm_b = _make_beatmap(120.0, "8B")
    pl = _sample_playlist([
        {
            "song_id": "s_a",
            "title": "Song A",
            "artist": "Artist A",
            "start": "0:02",
            "end": "0:14.2",
            "bpm": 120.0,
            "visual_effect": "cover",
            "visual_modifiers": ["beat_pulse"],
            "transition_style": "cross_dissolve",
            "reason": "120 BPM 8B 稳态推进。",
        },
        {
            "song_id": "s_b",
            "title": "Song B",
            "artist": "Artist B",
            "start": "0:03.2",
            "end": "0:18.0",
            "bpm": 120.0,
            "visual_effect": "cover",
            "visual_modifiers": ["beat_pulse", "waveform_aura"],
            "transition_style": "cross_dissolve",
            "reason": "同调 8B 无缝衔接。",
        },
    ])
    bms = {"s_a": bm_a, "s_b": bm_b}

    before = qa_mod.verify_playlist_plan(pl, beatmaps_by_song_id=bms, require_reason=True)
    assert before.passed is False
    codes = {v["code"] for v in before.violations}
    assert "beat_misaligned_out" in codes
    assert "beat_misaligned_in" in codes
    assert before.max_beat_delta_frames > 3

    snapped, repaired_count = qa_mod.snap_junctions_to_beats(pl, beatmaps_by_song_id=bms)
    assert repaired_count == 1

    after = qa_mod.verify_playlist_plan(snapped, beatmaps_by_song_id=bms, require_reason=True)
    assert after.passed is True, f"Unexpected remaining violations: {after.violations}"
    assert after.max_beat_delta_frames <= 3


def test_qa_verifier_catches_modifier_conflicts_transition_repeats_budget_and_hallucination():
    bms = {f"s_{i}": _make_beatmap(120.0, "8B") for i in range(4)}
    lyrics = {"s_0": ["Silver radio waves cross the quiet sea", "银色电波越过安静海面"]}
    pl = _sample_playlist(
        [
            {
                "song_id": "s_0",
                "title": "Track 0",
                "artist": "Synth",
                "start": "0:00",
                "end": "0:16.6",
                "bpm": 120.0,
                "visual_effect": "lyric_stage",
                # flow_lyrics conflicts with lyric_stage + 3 modifiers exceeds cap of 2
                "visual_modifiers": ["flow_lyrics", "spectrum_terrain", "waveform_aura"],
                "transition_style": "whip_pan",
                # Ungrounded quoted lyric + banned cliché
                "reason": '作为AI，我喜欢「完全编造的火星宇宙歌词」这句。',
            },
            {
                "song_id": "s_1",
                "title": "Track 1",
                "artist": "Synth",
                "start": "0:03.5",
                "end": "0:18.5",
                "bpm": 120.0,
                "visual_effect": "mv",
                "visual_modifiers": ["vinyl_sleeve"],  # vinyl_sleeve conflicts with mv
                "transition_style": "whip_pan",
                "reason": "第二首合理点评。",
            },
            {
                "song_id": "s_2",
                "title": "Track 2",
                "artist": "Synth",
                "start": "0:03.5",
                "end": "0:18.5",
                "bpm": 120.0,
                "visual_effect": "cover",
                "visual_modifiers": ["beat_pulse"],
                "transition_style": "whip_pan",
                "reason": "第三首合理点评。",
            },
            {
                "song_id": "s_3",
                "title": "Track 3",
                "artist": "Synth",
                "start": "0:03.5",
                "end": "0:18.5",
                "bpm": 120.0,
                "visual_effect": "cover",
                "visual_modifiers": ["beat_pulse"],
                "transition_style": "whip_pan",  # 3 consecutive whip_pan junctions!
                "reason": "第四首合理点评。",
            },
        ],
        video_style="whip_pan",
    )

    rep = qa_mod.verify_playlist_plan(
        pl,
        beatmaps_by_song_id=bms,
        lyrics_by_song_id=lyrics,
        target_duration_sec=40.0,  # actual ~60s -> violates ±10% budget
        require_reason=True,
    )
    codes = {v["code"] for v in rep.violations}
    assert rep.passed is False
    assert "too_many_modifiers" in codes
    assert "modifier_stage_conflict" in codes
    assert "modifier_viz_conflict" in codes
    assert "transition_repetition" in codes
    assert "duration_budget_exceeded" in codes
    assert "banned_copy_phrase" in codes
    assert "ungrounded_lyric_quote" in codes


def test_qa_verifier_rejects_short_clip_and_invalid_schema():
    bm = _make_beatmap(120.0, "8B")
    pl = _sample_playlist([
        {
            "song_id": "s_short",
            "title": "Short Clip",
            "artist": "Synth",
            "start": "0:00",
            "end": "0:02.0",  # shorter than transition(1.0s) + 2.0s = 3.0s
            "bpm": 120.0,
            "visual_effect": "cover",
            "visual_modifiers": ["beat_pulse"],
            "transition_style": "cross_dissolve",
            "reason": "短片段测试。",
        },
        {
            "song_id": "s_bad_bpm",
            "title": "Bad Schema",
            "artist": "Synth",
            "start": "0:00",
            "end": "0:16.0",
            "bpm": 999.0,  # invalid (>240)
            "visual_effect": "cover",
            "visual_modifiers": [],
            "transition_style": "cross_dissolve",
            "reason": "非法 BPM 测试。",
        },
    ])
    rep = qa_mod.verify_playlist_plan(pl, beatmaps_by_song_id={"s_short": bm, "s_bad_bpm": bm})
    codes = {v["code"] for v in rep.violations}
    assert rep.schema_valid is False
    assert "schema_invalid" in codes
    assert "clip_too_short" in codes
