"""18 deterministic CC0/synthetic multi-genre playlist scenarios for Playlist Director Agent Evals."""

from __future__ import annotations

import copy
import json
import statistics
import time
from typing import Any, Optional

from backend import ai_runtime as ai_runtime_mod
from backend import director_agent as director_mod
from backend import qa_verifier as qa_mod


def _make_synthetic_beatmap(
    *,
    bpm: float,
    camelot: str,
    duration: float = 48.0,
    mean_energy: float = 0.6,
    highlight_start_bar: int = 2,
    highlight_bars: int = 8,
) -> dict[str, Any]:
    beat_sec = 60.0 / bpm
    bar_sec = 4.0 * beat_sec
    beats: list[float] = []
    downbeats: list[float] = []
    t = 0.0
    idx = 0
    while t <= duration + 1e-6:
        r_t = round(t, 4)
        beats.append(r_t)
        if idx % 4 == 0:
            downbeats.append(r_t)
        idx += 1
        t = idx * beat_sec

    phrases = downbeats[::4] if downbeats else [0.0]
    bar_energy = [
        round(min(1.0, max(0.15, mean_energy + (0.08 if i % 4 == 2 else -0.05))), 3)
        for i in range(len(downbeats))
    ]
    h_start = downbeats[min(highlight_start_bar, max(0, len(downbeats) - 2))] if downbeats else 0.0
    h_end_idx = min(len(downbeats) - 1, highlight_start_bar + highlight_bars)
    h_end = downbeats[h_end_idx] if downbeats else min(duration, h_start + 16.0)
    if h_end - h_start < 10.0:
        h_end = min(duration, h_start + max(12.0, 4.0 * bar_sec))

    mode = "minor" if camelot.endswith("A") else "major"
    return {
        "version": 1,
        "source": "synthetic",
        "source_mtime_ns": 0,
        "source_size": 0,
        "duration": duration,
        "bpm": bpm,
        "bpm_confidence": 0.96,
        "beats": beats,
        "downbeats": downbeats,
        "beats_per_bar": 4,
        "strength": [0.85 for _ in beats],
        "phrases": phrases,
        "bar_energy": bar_energy,
        "drops": [h_start],
        "breaks": [],
        "highlights": [{"start": round(h_start, 4), "end": round(h_end, 4), "score": 0.94}],
        "key": {"tonic": "C", "mode": mode, "camelot": camelot, "confidence": 0.9},
    }


def _make_scenario(
    scenario_id: str,
    name: str,
    *,
    energy_arc: str,
    instruction: str,
    tracks: list[dict[str, Any]],
    target_duration_sec: Optional[float] = None,
    inject_first_pass_fault: Optional[str] = None,
    inject_schema_fault: bool = False,
) -> dict[str, Any]:
    songs: list[dict[str, Any]] = []
    beatmaps: dict[str, dict[str, Any]] = {}
    lyrics: dict[str, list[str]] = {}

    for idx, tr in enumerate(tracks):
        sid = tr["song_id"]
        bpm = float(tr["bpm"])
        camelot = str(tr["camelot"])
        energy = float(tr.get("energy", 0.6))
        has_mv = bool(tr.get("has_mv", False))
        tr_lyrics = list(tr.get("lyrics") or [
            f"Midnight signal pulse across the {tr['title']} horizon",
            f"霓虹节拍穿越 {tr['title']} 的夜色回声",
        ])

        bm = _make_synthetic_beatmap(
            bpm=bpm,
            camelot=camelot,
            duration=float(tr.get("duration", 52.0)),
            mean_energy=energy,
            highlight_start_bar=int(tr.get("hl_bar", 2)),
            highlight_bars=int(tr.get("hl_bars", 8)),
        )
        beatmaps[sid] = bm
        lyrics[sid] = tr_lyrics
        songs.append({
            "song_id": sid,
            "title": tr["title"],
            "artist": tr.get("artist", "MRV Synth Lab"),
            "album": tr.get("album", "CC0 Eval Suite"),
            "youtube_url": "",
            "media_source": "local" if has_mv else "netease_cover",
            "file_path": f"raw/{sid}.mp4" if has_mv else f"raw/{sid}_cover.mp4",
            "normalized_path": f"processed/{sid}_norm.mp4" if has_mv else "",
            "lyrics_path": f"lyrics/{sid}.json",
            "start": "0:00",
            "end": "0:20",
            "bpm": bpm,
            "visual_effect": "mv" if has_mv else "cover",
            "visual_modifiers": [],
            "transition_style": "inherit",
            "audio_transition": "inherit",
            "reason": "",
        })

    playlist = {
        "project_id": f"eval_{scenario_id}",
        "output_sequence_name": name,
        "fps": 60,
        "resolution": {"width": 1920, "height": 1080},
        "intro": {"enabled": True, "text": "", "auto_duration": True, "duration": 6.0, "bg_mode": "black", "bg_image": ""},
        "transition": {
            "video_style": "cross_dissolve",
            "video_duration": 0.6,
            "audio_duration": 0.8,
            "video_beats": 1.0,
            "audio_beats": 2.0,
            "bass_swap": False,
            "audio_style": "auto",
            "sfx": "none",
        },
        "songs": songs,
    }
    return {
        "scenario_id": scenario_id,
        "name": name,
        "energy_arc": energy_arc,
        "instruction": instruction,
        "target_duration_sec": target_duration_sec,
        "playlist": playlist,
        "beatmaps": beatmaps,
        "lyrics": lyrics,
        "inject_first_pass_fault": inject_first_pass_fault,
        "inject_schema_fault": inject_schema_fault,
    }


def build_director_scenarios() -> list[dict[str, Any]]:
    """Return 18 diverse deterministic playlist scenarios for Track A evaluation."""
    return [
        _make_scenario(
            "s01_demo_mirror_3",
            "CC0 Demo 3-Track Build-Up",
            energy_arc="build_up",
            instruction="保持 8B->8B->9B 和声递进，节奏克制高级",
            tracks=[
                {"song_id": "demo-midnight-telemetry", "title": "Midnight Telemetry", "bpm": 128, "camelot": "9B", "energy": 0.82},
                {"song_id": "demo-signal-horizon", "title": "Signal Horizon", "bpm": 120, "camelot": "8B", "energy": 0.52},
                {"song_id": "demo-amber-transit", "title": "Amber Transit", "bpm": 124, "camelot": "8B", "energy": 0.66},
            ],
        ),
        _make_scenario(
            "s02_edm_buildup_5",
            "EDM Festival 5-Track Build-Up",
            energy_arc="build_up",
            instruction="从深邃渐进推到高潮副歌，控制总时长约 85 秒",
            target_duration_sec=85.0,
            inject_first_pass_fault="transition_repetition",
            tracks=[
                {"song_id": "edm-5", "title": "Solar Peak", "bpm": 132, "camelot": "10A", "energy": 0.90},
                {"song_id": "edm-1", "title": "Warm Sub", "bpm": 118, "camelot": "8A", "energy": 0.45},
                {"song_id": "edm-3", "title": "Pulse Grid", "bpm": 126, "camelot": "9A", "energy": 0.72},
                {"song_id": "edm-2", "title": "Neon Drift", "bpm": 122, "camelot": "8A", "energy": 0.58},
                {"song_id": "edm-4", "title": "Laser Horizon", "bpm": 128, "camelot": "9A", "energy": 0.80},
            ],
        ),
        _make_scenario(
            "s03_citypop_chill_4",
            "Late Night City-Pop Chill Wave",
            energy_arc="chill_wave",
            instruction="深夜兜风氛围，双语推荐语克制优雅",
            tracks=[
                {"song_id": "cp-1", "title": "Bayshore 1984", "bpm": 106, "camelot": "5B", "energy": 0.58},
                {"song_id": "cp-2", "title": "Velvet Escalator", "bpm": 96, "camelot": "4B", "energy": 0.40},
                {"song_id": "cp-3", "title": "Glass Rain", "bpm": 102, "camelot": "5B", "energy": 0.48},
                {"song_id": "cp-4", "title": "Harbor Neon", "bpm": 98, "camelot": "4B", "energy": 0.44},
            ],
        ),
        _make_scenario(
            "s04_rock_peak_middle_6",
            "Anime Rock Peak-Middle 6-Track",
            energy_arc="peak_middle",
            instruction="开场稳进，中段双吉他爆裂，尾声收束",
            inject_first_pass_fault="modifier_stage_conflict",
            tracks=[
                {"song_id": "rk-1", "title": "Static Dawn", "bpm": 124, "camelot": "6A", "energy": 0.50},
                {"song_id": "rk-2", "title": "Overdrive Sky", "bpm": 172, "camelot": "7A", "energy": 0.94},
                {"song_id": "rk-3", "title": "Afterglow Echo", "bpm": 116, "camelot": "6A", "energy": 0.42},
                {"song_id": "rk-4", "title": "Crimson Rail", "bpm": 164, "camelot": "7A", "energy": 0.88},
                {"song_id": "rk-5", "title": "Paper Lantern", "bpm": 134, "camelot": "6A", "energy": 0.62},
                {"song_id": "rk-6", "title": "Last Train Home", "bpm": 120, "camelot": "5A", "energy": 0.46},
            ],
        ),
        _make_scenario(
            "s05_halftime_dnb_4",
            "Half/Double-Time DnB & Halftime 4-Track",
            energy_arc="build_up",
            instruction="利用 87/174 BPM 倍速兼容无缝衔接",
            tracks=[
                {"song_id": "dnb-1", "title": "Liquid Pulse", "bpm": 174, "camelot": "2A", "energy": 0.88},
                {"song_id": "dnb-2", "title": "Sub Gravity", "bpm": 87, "camelot": "2A", "energy": 0.55},
                {"song_id": "dnb-3", "title": "Breakneck", "bpm": 172, "camelot": "3A", "energy": 0.92},
                {"song_id": "dnb-4", "title": "Halfstep Haze", "bpm": 86, "camelot": "2B", "energy": 0.50},
            ],
        ),
        _make_scenario(
            "s06_key_scramble_6",
            "Incompatible Key Scramble 6-Track",
            energy_arc="build_up",
            instruction="修复初始调性断层，拉高 Camelot 兼容率",
            tracks=[
                {"song_id": "ks-1", "title": "Key C1", "bpm": 120, "camelot": "1A", "energy": 0.48},
                {"song_id": "ks-2", "title": "Key F#4", "bpm": 126, "camelot": "7A", "energy": 0.72},
                {"song_id": "ks-3", "title": "Key G2", "bpm": 122, "camelot": "2A", "energy": 0.56},
                {"song_id": "ks-4", "title": "Key C#5", "bpm": 128, "camelot": "8A", "energy": 0.80},
                {"song_id": "ks-5", "title": "Key D3", "bpm": 124, "camelot": "3A", "energy": 0.64},
                {"song_id": "ks-6", "title": "Key Ab6", "bpm": 130, "camelot": "9A", "energy": 0.86},
            ],
        ),
        _make_scenario(
            "s07_held_karp_10",
            "Held-Karp Exact DP 10-Track Set",
            energy_arc="build_up",
            instruction="10 首长歌单全局最优和声排布",
            tracks=[
                {"song_id": f"hk10-{i}", "title": f"Synth {i}", "bpm": bpm, "camelot": key, "energy": e}
                for i, (bpm, key, e) in enumerate([
                    (128, "10A", 0.82), (114, "6A", 0.42), (122, "8A", 0.62), (132, "11A", 0.90),
                    (116, "6A", 0.48), (126, "9A", 0.74), (118, "7A", 0.52), (130, "10A", 0.86),
                    (120, "7A", 0.58), (124, "8A", 0.68),
                ])
            ],
        ),
        _make_scenario(
            "s08_held_karp_max_12",
            "Held-Karp Exact DP 12-Track Boundary",
            energy_arc="build_up",
            instruction="12 首精确 DP 极限规模验证",
            tracks=[
                {"song_id": f"hk12-{i}", "title": f"Track {i}", "bpm": 112 + (i * 7) % 24, "camelot": f"{(i * 5) % 12 + 1}A", "energy": round(0.4 + ((i * 3) % 6) * 0.1, 2)}
                for i in range(12)
            ],
        ),
        _make_scenario(
            "s09_large_2opt_14",
            "Large 14-Track Greedy+2opt Set",
            energy_arc="build_up",
            instruction="超过 12 首自动切换 2-opt 路由",
            tracks=[
                {"song_id": f"lg14-{i}", "title": f"Club {i}", "bpm": 116 + (i * 5) % 20, "camelot": f"{(i * 4) % 12 + 1}B", "energy": round(0.45 + (i % 5) * 0.11, 2)}
                for i in range(14)
            ],
        ),
        _make_scenario(
            "s10_tight_budget_5",
            "Tight 75s Duration Budget 5-Track",
            energy_arc="build_up",
            instruction="严格把控总时长在 75 秒左右",
            target_duration_sec=75.0,
            inject_schema_fault=True,
            tracks=[
                {"song_id": f"tb-{i}", "title": f"Sprint {i}", "bpm": 120 + i * 2, "camelot": f"{8 + (i // 2)}B", "energy": 0.5 + i * 0.08}
                for i in range(5)
            ],
        ),
        _make_scenario(
            "s11_mv_cover_mixed_4",
            "Mixed MV + Cover Stage Guardrail",
            energy_arc="peak_middle",
            instruction="实拍 MV 与封面舞台混合编排，避免黑胶叠加到 MV 上",
            inject_first_pass_fault="mv_vinyl_conflict",
            tracks=[
                {"song_id": "mx-1", "title": "Neon Reel", "bpm": 118, "camelot": "4A", "energy": 0.55, "has_mv": True},
                {"song_id": "mx-2", "title": "Vinyl Static", "bpm": 124, "camelot": "5A", "energy": 0.78, "has_mv": False},
                {"song_id": "mx-3", "title": "Cinema Cut", "bpm": 122, "camelot": "5A", "energy": 0.72, "has_mv": True},
                {"song_id": "mx-4", "title": "Analog Dusk", "bpm": 116, "camelot": "4A", "energy": 0.45, "has_mv": False},
            ],
        ),
        _make_scenario(
            "s12_hallucination_guard_4",
            "Lyric Quote Grounding Guardrail",
            energy_arc="chill_wave",
            instruction="引用歌词时必须严格忠实于原词，禁止臆造",
            inject_first_pass_fault="ungrounded_lyric_quote",
            tracks=[
                {
                    "song_id": "hg-1", "title": "Paper Satellite", "bpm": 100, "camelot": "7B", "energy": 0.48,
                    "lyrics": ["Silver radio waves cross the quiet sea", "银色电波越过安静海面"],
                },
                {
                    "song_id": "hg-2", "title": "Copper Sky", "bpm": 104, "camelot": "7B", "energy": 0.56,
                    "lyrics": ["Copper clouds fade above the station lights", "铜色云层消散在车站灯火之上"],
                },
                {
                    "song_id": "hg-3", "title": "Dawn Cassette", "bpm": 108, "camelot": "8B", "energy": 0.62,
                    "lyrics": ["Rewind the morning tape before the rain", "在雨落之前倒带清晨磁带"],
                },
                {
                    "song_id": "hg-4", "title": "Quiet Harbor", "bpm": 98, "camelot": "7A", "energy": 0.44,
                    "lyrics": ["Lantern reflections drift beside the pier", "灯影在码头边缓慢漂移"],
                },
            ],
        ),
        _make_scenario(
            "s13_banned_cliche_guard_4",
            "Copy Boilerplate Guardrail",
            energy_arc="build_up",
            instruction="写克制、信息密度高的音乐制作人点评，禁止空洞套话",
            inject_first_pass_fault="banned_copy_phrase",
            tracks=[
                {"song_id": "bc-1", "title": "Modular One", "bpm": 116, "camelot": "3B", "energy": 0.52},
                {"song_id": "bc-2", "title": "Filter Gate", "bpm": 120, "camelot": "4B", "energy": 0.64},
                {"song_id": "bc-3", "title": "Clock Sync", "bpm": 124, "camelot": "4B", "energy": 0.74},
                {"song_id": "bc-4", "title": "Resonance", "bpm": 128, "camelot": "5B", "energy": 0.84},
            ],
        ),
        _make_scenario(
            "s14_ambient_slow_3",
            "Late Night Ambient 3-Track",
            energy_arc="chill_wave",
            instruction="极简低速氛围编排",
            tracks=[
                {"song_id": "am-1", "title": "Fog Window", "bpm": 84, "camelot": "11A", "energy": 0.34},
                {"song_id": "am-2", "title": "Rain Tape", "bpm": 78, "camelot": "10A", "energy": 0.28},
                {"song_id": "am-3", "title": "Blue Horizon", "bpm": 82, "camelot": "11A", "energy": 0.32},
            ],
        ),
        _make_scenario(
            "s15_synthwave_drive_5",
            "Synthwave Night Drive 5-Track",
            energy_arc="build_up",
            instruction="复古合成器公路夜景合辑，总长约 95 秒",
            target_duration_sec=95.0,
            tracks=[
                {"song_id": "sw-1", "title": "Turbo Grid", "bpm": 116, "camelot": "9A", "energy": 0.82},
                {"song_id": "sw-2", "title": "Sunset Overpass", "bpm": 104, "camelot": "8A", "energy": 0.50},
                {"song_id": "sw-3", "title": "Chrome Mirage", "bpm": 112, "camelot": "9A", "energy": 0.72},
                {"song_id": "sw-4", "title": "Arcade Dusk", "bpm": 108, "camelot": "8A", "energy": 0.60},
                {"song_id": "sw-5", "title": "Outrun Zero", "bpm": 118, "camelot": "10A", "energy": 0.88},
            ],
        ),
        _make_scenario(
            "s16_jpop_multilingual_5",
            "Multilingual J-Pop 5-Track",
            energy_arc="peak_middle",
            instruction="中英日三语歌词混排，高潮集中在第 3 首",
            inject_schema_fault=True,
            tracks=[
                {"song_id": "jp-1", "title": "夜明けの信号", "bpm": 132, "camelot": "6B", "energy": 0.62, "lyrics": ["夜明けの信号が青に変わる"]},
                {"song_id": "jp-2", "title": "星屑ドライブ", "bpm": 148, "camelot": "7B", "energy": 0.88, "lyrics": ["星屑のハイウェイを駆け抜ける"]},
                {"song_id": "jp-3", "title": "琥珀の雨", "bpm": 126, "camelot": "6B", "energy": 0.54, "lyrics": ["琥珀色の雨が窓を叩く"]},
                {"song_id": "jp-4", "title": "ネオン交差点", "bpm": 144, "camelot": "7B", "energy": 0.82, "lyrics": ["ネオンの交差点で君を探す"]},
                {"song_id": "jp-5", "title": "終電メトロ", "bpm": 130, "camelot": "5B", "energy": 0.58, "lyrics": ["終電のメトロに揺られて帰る"]},
            ],
        ),
        _make_scenario(
            "s17_house_club_6",
            "Deep/Tech House 6-Track Club Mix",
            energy_arc="build_up",
            instruction="严格 DJ 谐波递进与 bass_swap 低频交接",
            tracks=[
                {"song_id": "hs-1", "title": "Velvet Kick", "bpm": 122, "camelot": "4A", "energy": 0.58},
                {"song_id": "hs-2", "title": "Sub Warehouse", "bpm": 126, "camelot": "6A", "energy": 0.82},
                {"song_id": "hs-3", "title": "Hi-Hat Shine", "bpm": 124, "camelot": "5A", "energy": 0.68},
                {"song_id": "hs-4", "title": "Acid Dawn", "bpm": 128, "camelot": "7A", "energy": 0.90},
                {"song_id": "hs-5", "title": "Chord Stab", "bpm": 123, "camelot": "4A", "energy": 0.62},
                {"song_id": "hs-6", "title": "Groove Lock", "bpm": 125, "camelot": "5A", "energy": 0.76},
            ],
        ),
        _make_scenario(
            "s18_indie_acoustic_4",
            "Indie Acoustic 4-Track Showcase",
            energy_arc="chill_wave",
            instruction="温暖细腻的独立民谣推荐合辑，总时长约 80 秒",
            target_duration_sec=80.0,
            tracks=[
                {"song_id": "in-1", "title": "Cedar Porch", "bpm": 92, "camelot": "1B", "energy": 0.38},
                {"song_id": "in-2", "title": "Warm Strings", "bpm": 100, "camelot": "2B", "energy": 0.52},
                {"song_id": "in-3", "title": "Autumn Postcard", "bpm": 96, "camelot": "1B", "energy": 0.44},
                {"song_id": "in-4", "title": "Timber Echo", "bpm": 102, "camelot": "2B", "energy": 0.50},
            ],
        ),
    ]


def _make_offline_director_mock_post(scenario: dict[str, Any]):
    """Deterministic OpenAI-compatible mock server exercising full ai_runtime + QA self-repair."""
    call_counter = {"n": 0, "schema_fault_done": False}
    fault = scenario.get("inject_first_pass_fault")
    schema_fault = bool(scenario.get("inject_schema_fault", False))
    tracks_by_id = {s["song_id"]: s for s in scenario["playlist"]["songs"]}
    beatmaps = scenario["beatmaps"]

    class _FakeResp:
        def __init__(self, status_code: int, payload: dict[str, Any]):
            self.status_code = status_code
            self._payload = payload

        def json(self) -> dict[str, Any]:
            return self._payload

    def _build_clean_plan(song_ids: list[str]) -> dict[str, Any]:
        transitions = ("blur_slide", "light_leak", "cross_dissolve", "zoom_blur", "whip_pan")
        out_songs = []
        for idx, sid in enumerate(song_ids):
            tr = tracks_by_id[sid]
            bm = beatmaps[sid]
            has_mv = tr["media_source"] == "local"
            key = bm["key"]["camelot"]
            bpm = int(round(bm["bpm"]))
            stage = "mv" if has_mv else ("lyric_stage" if idx == 0 else "cover")
            mods = (
                ["beat_pulse", "background_particles"]
                if stage in ("mv", "lyric_stage")
                else ["beat_pulse", "waveform_aura" if idx % 2 == 1 else "spectrum_terrain"]
            )
            out_songs.append({
                "song_id": sid,
                "visual_effect": stage,
                "visual_modifiers": mods,
                "transition_style": transitions[idx % len(transitions)],
                "reason": f"{bpm} BPM · {key} 强拍推进，编曲层次与节拍切点高度契合。",
            })
        return {
            "intro_text": f"MRV-02 · {scenario['name']}",
            "outro_text": "MRV-02 Studio · Deterministic Cut",
            "global_video_style": "blur_slide",
            "songs": out_songs,
        }

    def _fake_post(_url: str, **kwargs):
        call_counter["n"] += 1
        body = kwargs.get("json") or {}
        messages = body.get("messages") or []
        user_text = str(messages[-1].get("content") or "")
        all_text = "\n".join(str(m.get("content") or "") for m in messages)

        # Extract ordered song_ids from prompt XML or repair payload
        import re as _re

        ids = _re.findall(r'song_id="([^"]+)"', all_text)
        if not ids:
            ids = _re.findall(r'"song_id":\s*"([^"]+)"', all_text)
        ordered_ids = list(dict.fromkeys(sid for sid in ids if sid in tracks_by_id)) or list(tracks_by_id)

        p_tok = max(320, len(all_text) // 4)
        # 1. Simulate first-attempt malformed JSON to test ai_runtime Validation-Error Repair Retry
        if schema_fault and not call_counter["schema_fault_done"] and "修复" not in user_text:
            call_counter["schema_fault_done"] = True
            return _FakeResp(
                200,
                {
                    "choices": [{"message": {"content": '{"songs": [{"song_id": "", "visual_effect": "invalid_stage"}]}'}}],
                    "usage": {"prompt_tokens": p_tok, "completion_tokens": 45},
                },
            )

        plan = _build_clean_plan(ordered_ids)
        is_qa_repair = "QA 校验器诊断违例" in user_text
        if not is_qa_repair and fault:
            if fault == "transition_repetition" and len(plan["songs"]) >= 4:
                for item in plan["songs"]:
                    item["transition_style"] = "whip_pan"
            elif fault == "modifier_stage_conflict":
                plan["songs"][0]["visual_effect"] = "lyric_stage"
                plan["songs"][0]["visual_modifiers"] = ["flow_lyrics", "beat_pulse"]
            elif fault == "mv_vinyl_conflict":
                mv_item = next((s for s in plan["songs"] if tracks_by_id[s["song_id"]]["media_source"] == "local"), plan["songs"][0])
                mv_item["visual_effect"] = "mv"
                mv_item["visual_modifiers"] = ["vinyl_sleeve", "beat_pulse"]
            elif fault == "ungrounded_lyric_quote":
                plan["songs"][0]["reason"] = '这首歌最打动人的是「完全不存在于原词里的虚构银河诗句」这一幕。'
            elif fault == "banned_copy_phrase":
                plan["songs"][0]["reason"] = "作为AI，这是一首非常好听的歌，强烈推荐大家去听。"

        content = json.dumps(plan, ensure_ascii=False)
        c_tok = max(120, len(content) // 3)
        return _FakeResp(
            200,
            {
                "choices": [{"message": {"content": content}}],
                "usage": {"prompt_tokens": p_tok, "completion_tokens": c_tok},
            },
        )

    return _fake_post


def _run_pure_llm_baseline(
    scenario: dict[str, Any],
    *,
    mode: str,
    cfg: dict[str, Any],
) -> dict[str, Any]:
    """Unconstrained single-shot LLM baseline without MIR Held-Karp DP or QA beat-snapper."""
    t0 = time.perf_counter()
    playlist = copy.deepcopy(scenario["playlist"])
    beatmaps = scenario["beatmaps"]
    lyrics = scenario["lyrics"]
    songs = playlist["songs"]
    before_harm = qa_mod.compute_harmonic_metrics(songs, beatmaps_by_song_id=beatmaps)

    if mode == "live" and ai_runtime_mod.is_runtime_configured(cfg):
        sys_p = (
            "You are a music video editor. Output JSON with keys `order` (list of song_ids), "
            "`songs` (list of {song_id, start, end, visual_effect, visual_modifiers, transition_style, reason})."
        )
        summary_lines = [
            f"- {s['song_id']}: {s['title']} ({s['bpm']} BPM, key={beatmaps[s['song_id']]['key']['camelot']})"
            for s in songs
        ]
        user_p = f"Goal: {scenario['instruction']} (arc={scenario['energy_arc']})\nTracks:\n" + "\n".join(summary_lines)
        raw_cfg = {**cfg}
        endpoint = f"{str(raw_cfg['base_url']).rstrip('/')}/chat/completions"
        headers = {"Content-Type": "application/json"}
        if raw_cfg.get("api_key"):
            headers["Authorization"] = f"Bearer {raw_cfg['api_key']}"
        parsed_raw = None
        p_tok, c_tok = 0, 0
        try:
            resp = ai_runtime_mod.http_client.post(
                endpoint,
                headers=headers,
                json={"model": raw_cfg["model"], "messages": [{"role": "system", "content": sys_p}, {"role": "user", "content": user_p}], "temperature": 0.5, "max_tokens": 1600},
                timeout=35.0,
            )
            if resp.status_code == 200:
                body = resp.json()
                txt, p_tok, c_tok = ai_runtime_mod._extract_content_and_usage(body)
                parsed_raw = ai_runtime_mod.extract_json_object(txt)
        except Exception:
            parsed_raw = None

        if isinstance(parsed_raw, dict) and isinstance(parsed_raw.get("songs"), list):
            by_id = {s["song_id"]: s for s in songs}
            new_order = [sid for sid in (parsed_raw.get("order") or []) if sid in by_id]
            if len(new_order) == len(songs):
                songs[:] = [by_id[sid] for sid in new_order]
            patch_by_id = {str(item.get("song_id") or ""): item for item in parsed_raw["songs"] if isinstance(item, dict)}
            for s in songs:
                p = patch_by_id.get(s["song_id"])
                if not p:
                    continue
                for k in ("start", "end", "visual_effect", "visual_modifiers", "transition_style", "reason"):
                    if k in p and p[k] is not None:
                        s[k] = p[k]
        est_cost = ai_runtime_mod.estimate_cost_usd(raw_cfg["model"], p_tok, c_tok, base_url=raw_cfg["base_url"])
    else:
        # Offline deterministic unconstrained baseline (naive fixed clips, no Held-Karp DP, no beat snap, occasional unconstrained faults)
        fault = scenario.get("inject_first_pass_fault")
        for idx, s in enumerate(songs):
            s["start"] = "0:03.3"  # Arbitrary off-beat cut typical of pure LLM timestamps
            s["end"] = "0:21.7"
            s["visual_effect"] = "cover"
            s["visual_modifiers"] = ["beat_pulse", "waveform_aura"]
            s["transition_style"] = "cross_dissolve"
            s["reason"] = f"{s['title']} 氛围感不错，适合放在这段推荐合辑中。"
            if idx == 0 and fault == "modifier_stage_conflict":
                s["visual_effect"] = "lyric_stage"
                s["visual_modifiers"] = ["flow_lyrics", "beat_pulse"]
            elif idx == 0 and fault == "ungrounded_lyric_quote":
                s["reason"] = '「完全不存在于原词里的虚构银河诗句」令人难忘。'
            elif idx == 0 and fault == "banned_copy_phrase":
                s["reason"] = "作为AI，这是一首非常好听的歌。"
        p_tok = 980 + 85 * len(songs)
        c_tok = 260 + 65 * len(songs)
        est_cost = ai_runtime_mod.estimate_cost_usd("deepseek-chat", p_tok, c_tok)

    report = qa_mod.verify_playlist_plan(
        playlist,
        beatmaps_by_song_id=beatmaps,
        lyrics_by_song_id=lyrics,
        target_duration_sec=scenario["target_duration_sec"],
        require_reason=True,
    )
    after_harm = report.harmonic_metrics
    latency_ms = max(1, int(round((time.perf_counter() - t0) * 1000.0)))
    beat_fail = any(v["code"] in ("beat_misaligned_out", "beat_misaligned_in") for v in report.violations)
    copy_fail = any(v["code"] in ("banned_copy_phrase", "ungrounded_lyric_quote", "empty_reason") for v in report.violations)
    return {
        "scenario_id": scenario["scenario_id"],
        "schema_valid": report.schema_valid and not any(v["code"].startswith("invalid_") or v["code"].endswith("_conflict") for v in report.violations),
        "qa_passed": report.passed,
        "beat_aligned": not beat_fail,
        "max_beat_delta_frames": report.max_beat_delta_frames,
        "copy_grounded": not copy_fail,
        "camelot_compat_before": before_harm["camelot_compat"],
        "camelot_compat_after": after_harm["camelot_compat"],
        "bpm_jump_median_before": before_harm["bpm_jump_median"],
        "bpm_jump_median_after": after_harm["bpm_jump_median"],
        "prompt_tokens": p_tok,
        "completion_tokens": c_tok,
        "estimated_cost_usd": est_cost,
        "latency_ms": latency_ms,
    }


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round((pct / 100.0) * (len(ordered) - 1)))))
    return round(float(ordered[idx]), 2)


def _aggregate_director_rows(rows: list[dict[str, Any]]) -> dict[str, Any]:
    n = max(1, len(rows))
    return {
        "scenarios": len(rows),
        "schema_pass_rate": round(sum(1 for r in rows if r["schema_valid"]) / n, 4),
        "qa_full_pass_rate": round(sum(1 for r in rows if r["qa_passed"]) / n, 4),
        "qa_beat_align_pass_rate": round(sum(1 for r in rows if r["beat_aligned"]) / n, 4),
        "max_beat_delta_p95_frames": _percentile([r["max_beat_delta_frames"] for r in rows], 95),
        "camelot_compat_before": round(statistics.mean(r["camelot_compat_before"] for r in rows), 4),
        "camelot_compat_after": round(statistics.mean(r["camelot_compat_after"] for r in rows), 4),
        "bpm_jump_median_before": round(statistics.mean(r["bpm_jump_median_before"] for r in rows), 2),
        "bpm_jump_median_after": round(statistics.mean(r["bpm_jump_median_after"] for r in rows), 2),
        "copy_grounding_score": round(sum(1 for r in rows if r["copy_grounded"]) / n, 4),
        "avg_prompt_tokens": round(statistics.mean(r["prompt_tokens"] for r in rows), 1),
        "avg_completion_tokens": round(statistics.mean(r["completion_tokens"] for r in rows), 1),
        "avg_cost_usd": round(statistics.mean(r["estimated_cost_usd"] for r in rows), 6),
        "latency_p50_ms": _percentile([r["latency_ms"] for r in rows], 50),
        "latency_p95_ms": _percentile([r["latency_ms"] for r in rows], 95),
    }


def evaluate_director_track(
    *,
    mode: str = "offline",
    cfg_override: Optional[dict[str, Any]] = None,
    limit: Optional[int] = None,
) -> dict[str, Any]:
    scenarios = build_director_scenarios()
    if limit is not None and limit > 0:
        scenarios = scenarios[:limit]

    live_cfg = ai_runtime_mod.resolve_runtime_config(cfg_override)
    offline_cfg = {
        "provider_mode": "api",
        "base_url": "https://api.deepseek.com/v1",
        "api_key": "sk-offline-eval-placeholder",
        "model": "deepseek-chat",
        "vision_enabled": False,
    }
    active_model = str((live_cfg if mode == "live" else offline_cfg).get("model") or "unknown")
    active_provider = ai_runtime_mod.infer_provider_name(
        str((live_cfg if mode == "live" else offline_cfg).get("base_url") or "")
    )

    baseline_rows: list[dict[str, Any]] = []
    hybrid_rows: list[dict[str, Any]] = []
    demo_trace_snapshot: Optional[dict[str, Any]] = None

    for sc in scenarios:
        baseline_rows.append(_run_pure_llm_baseline(sc, mode=mode, cfg=live_cfg))

        http_post = None if mode == "live" else _make_offline_director_mock_post(sc)
        run_cfg = live_cfg if mode == "live" else offline_cfg
        res = director_mod.run_director_plan(
            sc["playlist"],
            instruction=sc["instruction"],
            energy_arc=sc["energy_arc"],
            target_duration_sec=sc["target_duration_sec"],
            use_llm=True,
            beatmaps_by_song_id=sc["beatmaps"],
            lyrics_by_song_id=sc["lyrics"],
            llm_cfg_override=run_cfg,
            http_post=http_post,
            sleep_fn=lambda _s: None,
        )
        qa_rep = res["qa_report"]
        metrics = res["metrics"]
        final_check = qa_mod.verify_playlist_plan(
            res["candidate_playlist"],
            beatmaps_by_song_id=sc["beatmaps"],
            lyrics_by_song_id=sc["lyrics"],
            target_duration_sec=sc["target_duration_sec"],
            require_reason=True,
        )
        beat_fail = any(v["code"] in ("beat_misaligned_out", "beat_misaligned_in") for v in final_check.violations)
        copy_fail = any(v["code"] in ("banned_copy_phrase", "ungrounded_lyric_quote", "empty_reason") for v in final_check.violations)

        hybrid_rows.append({
            "scenario_id": sc["scenario_id"],
            "schema_valid": bool(qa_rep["schema_valid"]),
            "qa_passed": bool(qa_rep["qa_passed"]),
            "beat_aligned": not beat_fail,
            "max_beat_delta_frames": int(qa_rep["max_beat_delta_frames"]),
            "copy_grounded": not copy_fail,
            "camelot_compat_before": float(qa_rep["camelot_compat_before"]),
            "camelot_compat_after": float(qa_rep["camelot_compat_after"]),
            "bpm_jump_median_before": float(qa_rep["bpm_jump_median_before"]),
            "bpm_jump_median_after": float(qa_rep["bpm_jump_median_after"]),
            "prompt_tokens": int(metrics["prompt_tokens"]),
            "completion_tokens": int(metrics["completion_tokens"]),
            "estimated_cost_usd": float(metrics["estimated_cost_usd"]),
            "latency_ms": int(metrics["total_latency_ms"]),
            "llm_calls_used": int(res["llm_calls_used"]),
            "repaired_junctions": int(qa_rep["repaired_junctions"]),
            "llm_repair_used": bool(qa_rep.get("llm_repair_used", False)),
            "fallback_mode": str(metrics.get("fallback_mode") or "none"),
        })
        if sc["scenario_id"] == "s01_demo_mirror_3":
            demo_trace_snapshot = copy.deepcopy(res["trace_snapshot"])
            demo_trace_snapshot["mode"] = "replay"
            # Preserve clean public demo token & project_id for zero-config Pages replay
            demo_trace_snapshot["approval_token"] = "tok_demo_replay_director_01"
            patch = (demo_trace_snapshot.get("artifact") or {}).get("patch_diff")
            if isinstance(patch, dict):
                patch["project_id"] = "demo"
                # Demo playlist.json is already ordered [signal-horizon, amber-transit, midnight-telemetry]
                patch["previous_order"] = list(patch.get("order") or [])

    return {
        "track": "director_agent",
        "mode": mode,
        "provider": active_provider,
        "model": active_model,
        "systems": {
            "pure_llm_baseline": _aggregate_director_rows(baseline_rows),
            "hybrid_mir_qa_agent": _aggregate_director_rows(hybrid_rows),
        },
        "hybrid_diagnostics": {
            "total_llm_calls": sum(r["llm_calls_used"] for r in hybrid_rows),
            "llm_repair_triggered_scenarios": sum(1 for r in hybrid_rows if r["llm_repair_used"]),
            "fallback_scenarios": sum(1 for r in hybrid_rows if r["fallback_mode"] != "none"),
            "total_repaired_junctions": sum(r["repaired_junctions"] for r in hybrid_rows),
            "total_prompt_tokens": sum(r["prompt_tokens"] for r in hybrid_rows),
            "total_completion_tokens": sum(r["completion_tokens"] for r in hybrid_rows),
            "total_cost_usd": round(sum(r["estimated_cost_usd"] for r in hybrid_rows), 6),
        },
        "demo_trace_snapshot": demo_trace_snapshot,
    }
