from __future__ import annotations

import itertools
import json
import time

from backend import ai_runtime as ai_runtime_mod
from backend import director_agent as director_mod
from evals.director.scenarios import _make_synthetic_beatmap, build_director_scenarios
from scripts import run_evals


def test_held_karp_dp_matches_bruteforce_global_optimum():
    """Verify exact Held-Karp DP achieves the mathematically minimum sequence cost vs all N! permutations."""
    specs = [
        ("t0", 128.0, "9B", 0.80),
        ("t1", 120.0, "8B", 0.45),
        ("t2", 132.0, "10B", 0.90),
        ("t3", 124.0, "8B", 0.62),
        ("t4", 116.0, "7B", 0.35),
        ("t5", 126.0, "9B", 0.72),
    ]
    profiles = [
        {
            "song_id": sid,
            "title": sid,
            "artist": "Synth",
            "bpm": bpm,
            "camelot": key,
            "mean_energy": energy,
            "peak_energy": energy,
            "duration": 40.0,
            "has_mv": False,
            "has_lyrics": True,
            "downbeats": [],
            "phrases": [],
            "highlights": [],
        }
        for sid, bpm, key, energy in specs
    ]

    for arc in ("build_up", "chill_wave", "peak_middle"):
        dp_order, dp_cost, solver_name = director_mod.solve_optimal_order(profiles, energy_arc=arc)
        assert solver_name == "held_karp_dp"
        assert sorted(dp_order) == list(range(len(profiles)))

        # Compute exact brute-force minimum across all 6! = 720 permutations
        raw_i = [
            0.65 * float(p["mean_energy"]) + 0.35 * min(1.0, max(0.0, (float(p["bpm"]) - 70.0) / 100.0))
            for p in profiles
        ]
        lo, hi = min(raw_i), max(raw_i)
        norm_i = [(v - lo) / max(hi - lo, 1e-6) for v in raw_i]

        def perm_cost(perm: tuple[int, ...]) -> float:
            total = director_mod._position_arc_cost(profiles[perm[0]], 0, len(profiles), arc, norm_i[perm[0]])
            for pos in range(1, len(perm)):
                total += director_mod._pairwise_transition_cost(profiles[perm[pos - 1]], profiles[perm[pos]], arc)
                total += director_mod._position_arc_cost(profiles[perm[pos]], pos, len(profiles), arc, norm_i[perm[pos]])
            return total

        brute_best = min(perm_cost(p) for p in itertools.permutations(range(len(profiles))))
        assert dp_cost <= brute_best + 1e-5, f"DP cost {dp_cost} exceeded brute-force optimum {brute_best} for {arc}"


def test_director_agent_qa_self_repair_and_hard_2_call_cap():
    """Verify QA detects first-pass LLM flaws, triggers <=1 repair call, and enforces hard 2-call cap."""
    sc = build_director_scenarios()[0]  # 3-track Demo Mirror (8B/8B/9B)
    llm_calls: list[dict] = []

    class FakeResp:
        def __init__(self, status_code: int, payload: dict):
            self.status_code = status_code
            self._payload = payload

        def json(self):
            return self._payload

    def fake_post(_url: str, **kwargs):
        body = kwargs.get("json") or {}
        llm_calls.append(body)
        # Call 1: returns deliberate QA violations (lyric_stage+flow_lyrics conflict + banned phrase)
        if len(llm_calls) == 1:
            bad_plan = {
                "intro_text": "Demo Set",
                "outro_text": "End",
                "global_video_style": "blur_slide",
                "songs": [
                    {
                        "song_id": "demo-signal-horizon",
                        "visual_effect": "lyric_stage",
                        "visual_modifiers": ["flow_lyrics", "beat_pulse"],  # conflict!
                        "transition_style": "blur_slide",
                        "reason": "作为AI，这是一首非常好听的歌。",  # banned phrase!
                    },
                    {
                        "song_id": "demo-amber-transit",
                        "visual_effect": "cover",
                        "visual_modifiers": ["beat_pulse", "waveform_aura"],
                        "transition_style": "light_leak",
                        "reason": "124 BPM 8B 同调承接，节奏自然顺滑。",
                    },
                    {
                        "song_id": "demo-midnight-telemetry",
                        "visual_effect": "cover",
                        "visual_modifiers": ["beat_pulse", "spectrum_terrain"],
                        "transition_style": "zoom_blur",
                        "reason": "128 BPM 9B 顺时针和声收尾，能量推满。",
                    },
                ],
            }
            return FakeResp(
                200,
                {
                    "choices": [{"message": {"content": json.dumps(bad_plan, ensure_ascii=False)}}],
                    "usage": {"prompt_tokens": 900, "completion_tokens": 260},
                },
            )

        # Call 2 (targeted QA repair): fixes both violations cleanly
        fixed_plan = {
            "intro_text": "MRV-02 · 8B→8B→9B",
            "outro_text": "MRV-02 Studio",
            "global_video_style": "blur_slide",
            "songs": [
                {
                    "song_id": "demo-signal-horizon",
                    "visual_effect": "lyric_stage",
                    "visual_modifiers": ["beat_pulse", "background_particles"],
                    "transition_style": "blur_slide",
                    "reason": "120 BPM 8B 合成器琶音开场，稳定建立低频律动。",
                },
                {
                    "song_id": "demo-amber-transit",
                    "visual_effect": "cover",
                    "visual_modifiers": ["beat_pulse", "waveform_aura"],
                    "transition_style": "light_leak",
                    "reason": "124 BPM 8B 同调承接，160Hz 低频互换丝滑过渡。",
                },
                {
                    "song_id": "demo-midnight-telemetry",
                    "visual_effect": "cover",
                    "visual_modifiers": ["beat_pulse", "spectrum_terrain"],
                    "transition_style": "zoom_blur",
                    "reason": "128 BPM 9B 顺时针推进收束全篇，频谱地形放大峰值张力。",
                },
            ],
        }
        return FakeResp(
            200,
            {
                "choices": [{"message": {"content": json.dumps(fixed_plan, ensure_ascii=False)}}],
                "usage": {"prompt_tokens": 1100, "completion_tokens": 280},
            },
        )

    res = director_mod.run_director_plan(
        sc["playlist"],
        instruction="打造 8B->8B->9B 克制电音精选",
        energy_arc="build_up",
        use_llm=True,
        beatmaps_by_song_id=sc["beatmaps"],
        lyrics_by_song_id=sc["lyrics"],
        llm_cfg_override={
            "provider_mode": "api",
            "base_url": "https://api.deepseek.com/v1",
            "api_key": "sk-test-123456",
            "model": "deepseek-chat",
        },
        http_post=fake_post,
        sleep_fn=lambda _s: None,
    )

    assert len(llm_calls) == 2
    assert res["llm_calls_used"] <= director_mod.MAX_LLM_CALLS_PER_RUN
    assert res["after_order"] == [
        "demo-signal-horizon",
        "demo-amber-transit",
        "demo-midnight-telemetry",
    ]
    assert res["qa_report"]["llm_repair_used"] is True
    assert res["qa_report"]["qa_passed"] is True
    assert res["qa_report"]["schema_valid"] is True
    assert res["qa_report"]["max_beat_delta_frames"] <= 3
    assert res["metrics"]["prompt_tokens"] == 2000
    assert res["metrics"]["completion_tokens"] == 540
    assert res["metrics"]["estimated_cost_usd"] > 0


def test_director_agent_graceful_fallback_without_api_key():
    sc = build_director_scenarios()[1]  # 5-track EDM Build-Up with 85s budget
    res = director_mod.run_director_plan(
        sc["playlist"],
        instruction=sc["instruction"],
        energy_arc=sc["energy_arc"],
        target_duration_sec=sc["target_duration_sec"],
        use_llm=True,
        beatmaps_by_song_id=sc["beatmaps"],
        lyrics_by_song_id=sc["lyrics"],
        llm_cfg_override={
            "provider_mode": "api",
            "base_url": "https://api.openai.com/v1",
            "api_key": "",
            "model": "gpt-4o-mini",
        },
    )
    assert res["llm_calls_used"] == 0
    assert res["metrics"]["fallback_mode"] == "deterministic_baseline"
    assert res["qa_report"]["schema_valid"] is True
    assert res["qa_report"]["qa_passed"] is True
    assert res["qa_report"]["max_beat_delta_frames"] <= 3


def test_director_agent_end_to_end_http_hitl_approval_flow(client, seeded_playlist, monkeypatch):
    """End-to-end integration test across POST /api/director/plan -> SQLite JobRunner -> Trace -> HITL Approve."""
    from backend import playlist_service

    # Seed beatmaps for the 2 seeded songs so MIR route + QA verify work deterministically
    pl = playlist_service.load_playlist()
    for idx, song in enumerate(pl["songs"]):
        sid = song["song_id"]
        bm_rel = f"processed/beats/{sid}.json"
        bm_file = seeded_playlist / bm_rel
        bm_file.parent.mkdir(parents=True, exist_ok=True)
        bm = _make_synthetic_beatmap(bpm=120.0 + idx * 4.0, camelot="8B", duration=40.0)
        bm_file.write_text(json.dumps(bm), encoding="utf-8")
        song["beat_path"] = bm_rel
        song["bpm"] = bm["bpm"]
    playlist_service.save_playlist(pl)

    # Submit async Director job using frontend energy_curve alias (no external network)
    r_sub = client.post(
        "/api/director/plan",
        json={
            "instruction": "节奏渐进编排",
            "energy_curve": "build_up",
            "use_llm": False,
        },
    )
    assert r_sub.status_code == 200, r_sub.text
    sub_body = r_sub.json()
    job_id = sub_body["job_id"]
    assert job_id
    assert sub_body["kind"] == "playlist_director"

    # Poll until job pauses at WAITING_APPROVAL
    deadline = time.monotonic() + 5.0
    job_body = None
    while time.monotonic() < deadline:
        r_job = client.get(f"/api/jobs/{job_id}")
        assert r_job.status_code == 200
        job_body = r_job.json()
        if job_body["job"]["status"] in ("WAITING_APPROVAL", "FAILED", "SUCCEEDED"):
            break
        time.sleep(0.05)

    assert job_body is not None
    assert job_body["job"]["status"] == "WAITING_APPROVAL", job_body
    trace = client.get(f"/api/jobs/{job_id}/trace").json()
    assert trace["mode"] == "live"
    assert trace["workflow"] == "playlist_director"
    assert trace["approval_status"] == "waiting_approval"
    assert trace["approval_token"]
    assert trace["metrics"]["schema_valid"] is True
    assert trace["metrics"]["qa_passed"] is True
    assert "patch_diff" in trace["artifact"]
    assert "qa_report" in trace["artifact"]

    # Approve via OCC + one-time token
    rev = client.get("/api/playlist").json()["revision"]
    r_app = client.post(
        f"/api/jobs/{job_id}/approve",
        json={"approval_token": trace["approval_token"], "expected_revision": rev},
    )
    assert r_app.status_code == 200, r_app.text
    app_body = r_app.json()
    assert app_body["approval_status"] == "approved"
    assert app_body["revision"] and app_body["revision"] != rev
    assert len(app_body["applied_song_ids"]) == 2
    final_job = client.get(f"/api/jobs/{job_id}").json()["job"]
    assert final_job["status"] == "SUCCEEDED"


def test_ai_runtime_json_schema_downgrade_and_repair_retry():
    """Verify ai_runtime downgrades json_schema -> json_object on 400 and repairs invalid JSON once."""
    from pydantic import BaseModel

    class _MiniSchema(BaseModel):
        score: int
        label: str

    calls: list[dict] = []

    class FakeResp:
        def __init__(self, status_code: int, payload: dict):
            self.status_code = status_code
            self._payload = payload

        def json(self):
            return self._payload

    def fake_post(_url: str, **kwargs):
        body = kwargs.get("json") or {}
        calls.append(body)
        fmt_type = (body.get("response_format") or {}).get("type")
        if fmt_type == "json_schema":
            return FakeResp(400, {"error": "json_schema unsupported"})
        if len(calls) == 2:
            # First valid HTTP 200 returns wrong field type -> triggers repair retry
            return FakeResp(
                200,
                {
                    "choices": [{"message": {"content": '{"score": "not_an_int", "label": "ok"}'}}],
                    "usage": {"prompt_tokens": 100, "completion_tokens": 20},
                },
            )
        return FakeResp(
            200,
            {
                "choices": [{"message": {"content": '{"score": 92, "label": "fixed"}'}}],
                "usage": {"prompt_tokens": 140, "completion_tokens": 25},
            },
        )

    parsed, trace = ai_runtime_mod.call_structured_json(
        _MiniSchema,
        system_prompt="Return JSON.",
        user_content="Evaluate item.",
        cfg={"base_url": "https://api.openai.com/v1", "api_key": "sk-test", "model": "gpt-4o-mini"},
        call_kind="unit_test",
        http_post=fake_post,
        sleep_fn=lambda _s: None,
    )
    assert parsed is not None
    assert parsed.score == 92 and parsed.label == "fixed"
    assert trace["schema_valid"] is True
    assert trace["repair_attempts"] == 1
    assert trace["prompt_tokens"] == 240
    assert trace["completion_tokens"] == 45
    assert trace["meta"]["response_format_mode"] == "json_object"


def test_run_evals_offline_both_tracks_and_demo_export(tmp_path):
    json_out = tmp_path / "eval.json"
    md_out = tmp_path / "eval.md"
    traces_dir = tmp_path / "traces"

    rc = run_evals.main([
        "--mode", "offline",
        "--track", "all",
        "--json", str(json_out),
        "--markdown", str(md_out),
        "--export-demo-traces",
        "--demo-traces-dir", str(traces_dir),
    ])
    assert rc == 0
    assert json_out.is_file() and md_out.is_file()

    data = json.loads(json_out.read_text(encoding="utf-8"))
    d_base = data["director"]["systems"]["pure_llm_baseline"]
    d_hyb = data["director"]["systems"]["hybrid_mir_qa_agent"]
    assert d_hyb["scenarios"] == 18
    assert d_hyb["schema_pass_rate"] == 1.0
    assert d_hyb["qa_beat_align_pass_rate"] == 1.0
    assert d_hyb["qa_beat_align_pass_rate"] > d_base["qa_beat_align_pass_rate"]
    assert d_hyb["camelot_compat_after"] >= d_hyb["camelot_compat_before"]
    assert d_hyb["bpm_jump_median_after"] <= d_hyb["bpm_jump_median_before"]

    ab = data["mv_scout"]["ablations"]
    assert ab["vlm_contact_sheet"]["cases"] == 30
    assert ab["vlm_contact_sheet"]["precision_at_1"] > ab["heuristic_only"]["precision_at_1"]
    assert ab["heuristic_storyboard_mad"]["static_rejection_recall"] > ab["heuristic_only"]["static_rejection_recall"]
    assert ab["vlm_contact_sheet"]["avg_visual_tokens"] == 85
    assert ab["vlm_contact_sheet"]["visual_token_saving_vs_12_low_pct"] > 90.0

    # Exported demo traces follow locked AiTraceSnapshot contract
    for fname in ("director_replay.json", "scout_replay.json"):
        snap = json.loads((traces_dir / fname).read_text(encoding="utf-8"))
        assert snap["mode"] == "replay"
        for field in ("prompt_tokens", "completion_tokens", "estimated_cost_usd", "repair_attempts", "fallback_mode"):
            assert field in snap["metrics"]


def test_director_agent_supports_fluid_stage_desc_index_order_and_audio_overlap():
    """Verify Director Agent accepts fluid stage, repairs fluid+beat_pulse conflict, and preserves desc index_order & audio_overlap."""
    sc = build_director_scenarios()[0]
    playlist = json.loads(json.dumps(sc["playlist"]))
    playlist["index_order"] = "desc"
    llm_calls: list[dict] = []

    class FakeResp:
        def __init__(self, status_code: int, payload: dict):
            self.status_code = status_code
            self._payload = payload

        def json(self):
            return self._payload

    def fake_post(_url: str, **kwargs):
        body = kwargs.get("json") or {}
        llm_calls.append(body)
        if len(llm_calls) == 1:
            # Deliberately include fluid + beat_pulse conflict on Track 1 to verify QA repair catches it
            bad_plan = {
                "intro_text": "Top 3 Countdown",
                "outro_text": "MRV-02 Studio",
                "global_video_style": "cross_dissolve",
                "songs": [
                    {
                        "song_id": "demo-signal-horizon",
                        "visual_effect": "fluid",
                        "visual_modifiers": ["beat_pulse", "background_particles"],
                        "transition_style": "cross_dissolve",
                        "reason": "120 BPM 8B 倒序榜首氛围铺垫。",
                    },
                    {
                        "song_id": "demo-amber-transit",
                        "visual_effect": "fluid",
                        "visual_modifiers": ["waveform_aura"],
                        "transition_style": "light_leak",
                        "audio_overlap": 3.0,
                        "reason": "124 BPM 8B 流体承接并启用 3 秒叠音过渡。",
                    },
                    {
                        "song_id": "demo-midnight-telemetry",
                        "visual_effect": "cover",
                        "visual_modifiers": ["beat_pulse", "spectrum_terrain"],
                        "transition_style": "zoom_blur",
                        "audio_overlap": 2.5,
                        "reason": "128 BPM 9B 峰值收尾。",
                    },
                ],
            }
            return FakeResp(
                200,
                {
                    "choices": [{"message": {"content": json.dumps(bad_plan, ensure_ascii=False)}}],
                    "usage": {"prompt_tokens": 800, "completion_tokens": 220},
                },
            )

        fixed_plan = {
            "intro_text": "Top 3 Countdown",
            "outro_text": "MRV-02 Studio",
            "global_video_style": "cross_dissolve",
            "songs": [
                {
                    "song_id": "demo-signal-horizon",
                    "visual_effect": "fluid",
                    "visual_modifiers": ["background_particles"],
                    "transition_style": "cross_dissolve",
                    "reason": "120 BPM 8B 倒序榜单流体氛围开场。",
                },
                {
                    "song_id": "demo-amber-transit",
                    "visual_effect": "fluid",
                    "visual_modifiers": ["waveform_aura"],
                    "transition_style": "light_leak",
                    "audio_overlap": 3.0,
                    "reason": "124 BPM 8B 流体承接并启用 3 秒叠音过渡。",
                },
                {
                    "song_id": "demo-midnight-telemetry",
                    "visual_effect": "cover",
                    "visual_modifiers": ["beat_pulse", "spectrum_terrain"],
                    "transition_style": "zoom_blur",
                    "audio_overlap": 2.5,
                    "reason": "128 BPM 9B 峰值收尾。",
                },
            ],
        }
        return FakeResp(
            200,
            {
                "choices": [{"message": {"content": json.dumps(fixed_plan, ensure_ascii=False)}}],
                "usage": {"prompt_tokens": 900, "completion_tokens": 240},
            },
        )

    res = director_mod.run_director_plan(
        playlist,
        instruction="倒序榜单流体背景编排",
        energy_arc="build_up",
        use_llm=True,
        beatmaps_by_song_id=sc["beatmaps"],
        lyrics_by_song_id=sc["lyrics"],
        llm_cfg_override={
            "provider_mode": "api",
            "base_url": "https://api.deepseek.com/v1",
            "api_key": "sk-test-fluid",
            "model": "deepseek-chat",
        },
        http_post=fake_post,
        sleep_fn=lambda _s: None,
    )

    assert len(llm_calls) == 2
    assert "desc" in llm_calls[0]["messages"][1]["content"]
    assert res["qa_report"]["llm_repair_used"] is True
    assert res["qa_report"]["schema_valid"] is True
    assert res["qa_report"]["qa_passed"] is True
    assert res["qa_report"]["max_beat_delta_frames"] <= 3
    cand = res["candidate_playlist"]
    assert cand["index_order"] == "desc"
    assert cand["songs"][0]["visual_effect"] == "fluid"
    assert cand["songs"][1]["visual_effect"] == "fluid"
    assert cand["songs"][1]["audio_overlap"] == 3.0
    assert cand["songs"][2]["audio_overlap"] == 2.5
    assert res["patch_diff"]["songs"]["demo-amber-transit"]["audio_overlap"] == 3.0
