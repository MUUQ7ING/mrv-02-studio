"""Tests for durable SQLite WAL JobStore, JobRunner DAG checkpoints, HITL approval, SSE Last-Event-ID, and metrics."""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path

import pytest

from backend import job_runner as job_runner_mod
from backend import job_store as job_store_mod
from backend import logging_setup, playlist_service, schema


def test_job_idempotency_dedup_and_active_release(isolated_env):
    store = job_store_mod.get_job_store()
    assert store.db_path == (isolated_env / ".mrv-studio.db").resolve()

    first, created1 = store.create_job("demo_job", {"x": 1}, idempotency_key="same-key")
    second, created2 = store.create_job("demo_job", {"x": 2}, idempotency_key="same-key")
    assert created1 is True
    assert created2 is False
    assert second["job_id"] == first["job_id"]

    # Once terminal, the same idempotency_key can be submitted again cleanly
    store.update_job(first["job_id"], status="SUCCEEDED", finished_at=time.time())
    third, created3 = store.create_job("demo_job", {"x": 3}, idempotency_key="same-key")
    assert created3 is True
    assert third["job_id"] != first["job_id"]


def test_checkpoint_skip_on_resume_and_crash_orphan_recovery(isolated_env):
    db_path = isolated_env / ".mrv-studio.db"
    store = job_store_mod.SQLiteJobStore(db_path, auto_recover=False)

    # Simulate an interrupted job that finished step_1 before process crash
    job, _ = store.create_job("resumable_pipeline", {"seed": 7})
    jid = job["job_id"]
    store.update_job(jid, status="RUNNING", started_at=time.time() - 5)
    s1 = store.record_step_start(jid, "step_1", 1, "hash-step-1")
    store.record_step_finish(s1["step_id"], status="SUCCEEDED", output={"value": 42}, summary="cached s1", duration_ms=10)
    store.record_step_start(jid, "step_2", 2, "hash-step-2")  # left RUNNING at crash
    store.close()

    # Re-opening store recovers RUNNING -> INTERRUPTED automatically
    reopened = job_store_mod.SQLiteJobStore(db_path, auto_recover=True)
    recovered_job = reopened.get_job(jid)
    assert recovered_job is not None
    assert recovered_job["status"] == "INTERRUPTED"
    assert recovered_job["error_code"] == "PROCESS_INTERRUPTED"

    runner = job_runner_mod.JobRunner(store_getter=lambda: reopened)
    calls = {"step_1": 0, "step_2": 0}

    def handler(ctx: job_runner_mod.StepContext, _payload: dict):
        def run_1():
            calls["step_1"] += 1
            return {"value": 999}

        def run_2():
            calls["step_2"] += 1
            return {"doubled": r1["value"] * 2}

        r1 = ctx.checkpoint("step_1", "hash-step-1", run_1)
        r2 = ctx.checkpoint("step_2", "hash-step-2", run_2)
        return r2

    runner.register_handler("resumable_pipeline", handler)
    res = runner.resume(jid)
    assert res["job_status"] == "QUEUED"
    done = runner.wait_for_job(jid, timeout=5.0)
    assert done is not None
    assert done["status"] == "SUCCEEDED"
    assert done["result"] == {"doubled": 84}
    assert calls == {"step_1": 0, "step_2": 1}
    reopened.close()


def test_hitl_waiting_approval_token_occ_conflict_and_partial_selection(client, seeded_playlist):
    runner = job_runner_mod.get_job_runner()
    pl_before = client.get("/api/playlist").json()
    song0_id = pl_before["songs"][0]["song_id"]
    song1_id = pl_before["songs"][1]["song_id"]
    rev_before = pl_before["revision"]

    def director_stub(ctx: job_runner_mod.StepContext, _payload: dict):
        ctx.checkpoint("mir_route", "h1", lambda: {"summary": "DP sorted"})
        ctx.record_llm_trace(
            {
                "provider": "openai_compatible",
                "model": "deepseek-chat",
                "call_kind": "director_generate",
                "prompt_tokens": 500,
                "completion_tokens": 200,
                "estimated_cost_usd": 0.0005,
                "latency_ms": 320,
                "schema_valid": True,
                "repair_attempts": 1,
                "fallback_mode": "none",
            }
        )
        patch_diff = {
            "project_id": pl_before.get("project_id", "default"),
            "previous_order": [song0_id, song1_id],
            "order": [song1_id, song0_id],
            "songs": {
                song0_id: {"reason": "AI Director Reason 0"},
                song1_id: {"reason": "AI Director Reason 1"},
            },
        }
        ctx.pause_for_approval(
            patch_diff=patch_diff,
            qa_report={"schema_valid": True, "passed": True, "max_beat_delta_frames": 1},
            summary="等待审阅 2 首曲目修改",
            extra_artifact={"before_order": [song0_id, song1_id], "after_order": [song1_id, song0_id]},
        )

    runner.register_handler("test_director_hitl", director_stub, lock_name="llm_quota")
    job, created = runner.submit("test_director_hitl", {}, project_id=pl_before.get("project_id", "default"))
    assert created is True
    jid = job["job_id"]
    paused = runner.wait_for_job(jid, timeout=5.0)
    assert paused is not None
    assert paused["status"] == "WAITING_APPROVAL"
    assert paused["approval_status"] == "waiting_approval"
    token = paused["approval_token"]
    assert token and token.startswith("tok_")

    # GET /api/jobs/{id}/trace matches locked AiTraceSnapshot fields
    r_trace = client.get(f"/api/jobs/{jid}/trace")
    assert r_trace.status_code == 200
    trace = r_trace.json()
    assert trace["mode"] == "live"
    assert trace["job_id"] == jid
    assert trace["approval_status"] == "waiting_approval"
    assert trace["approval_token"] == token
    assert trace["metrics"]["prompt_tokens"] == 500
    assert trace["metrics"]["completion_tokens"] == 200
    assert trace["metrics"]["estimated_cost_usd"] == pytest.approx(0.0005)
    assert trace["metrics"]["repair_attempts"] == 1
    assert trace["metrics"]["fallback_mode"] == "none"
    assert trace["artifact"]["patch_diff"]["songs"][song0_id]["reason"] == "AI Director Reason 0"

    # 1. Invalid approval token -> 403
    r_bad_tok = client.post(
        f"/api/jobs/{jid}/approve",
        json={"approval_token": "tok_wrong", "expected_revision": rev_before},
    )
    assert r_bad_tok.status_code == 403

    # 2. Stale OCC expected_revision -> 409 (job remains WAITING_APPROVAL)
    r_stale = client.post(
        f"/api/jobs/{jid}/approve",
        json={"approval_token": token, "expected_revision": "0000000000000000"},
    )
    assert r_stale.status_code == 409
    assert client.get(f"/api/jobs/{jid}").json()["job"]["status"] == "WAITING_APPROVAL"

    # 3. Partial approval (only song0_id) -> applies song0, leaves song1 untouched & preserves order
    r_ok = client.post(
        f"/api/jobs/{jid}/approve",
        json={
            "approval_token": token,
            "expected_revision": rev_before,
            "selected_song_ids": [song0_id],
        },
    )
    assert r_ok.status_code == 200, r_ok.text
    body = r_ok.json()
    assert body["approval_status"] == "approved"
    assert body["applied_song_ids"] == [song0_id]
    assert body["revision"] != rev_before

    saved = schema.load_playlist(seeded_playlist / "playlist.json")
    assert [s.song_id for s in saved.songs] == [song0_id, song1_id]
    assert saved.songs[0].reason == "AI Director Reason 0"
    assert saved.songs[1].reason == ""

    # 4. One-time token burned: second approve attempt -> 409 & token cleared in GET
    r_replay = client.post(
        f"/api/jobs/{jid}/approve",
        json={"approval_token": token, "expected_revision": body["revision"]},
    )
    assert r_replay.status_code == 409
    assert client.get(f"/api/jobs/{jid}/trace").json()["approval_token"] is None


def test_hitl_reject_and_cooperative_cancel(client, seeded_playlist):
    runner = job_runner_mod.get_job_runner()

    def pause_handler(ctx: job_runner_mod.StepContext, _payload: dict):
        ctx.pause_for_approval(patch_diff={"songs": {}}, summary="pending")

    runner.register_handler("test_reject", pause_handler)
    j1, _ = runner.submit("test_reject", {})
    paused = runner.wait_for_job(j1["job_id"], timeout=5.0)
    assert paused["status"] == "WAITING_APPROVAL"

    r_rej = client.post(
        f"/api/jobs/{j1['job_id']}/reject",
        json={"approval_token": paused["approval_token"], "reason": "风格不符合预期"},
    )
    assert r_rej.status_code == 200
    assert r_rej.json()["approval_status"] == "rejected"
    assert client.get(f"/api/jobs/{j1['job_id']}").json()["job"]["status"] == "CANCELLED"

    # Cooperative cancellation of a running job
    started_ev = threading.Event()
    gate = threading.Event()

    def slow_handler(ctx: job_runner_mod.StepContext, _payload: dict):
        started_ev.set()
        gate.wait(timeout=3.0)
        ctx.check_cancelled()
        return {"ok": True}

    runner.register_handler("test_cancel", slow_handler)
    j2, _ = runner.submit("test_cancel", {})
    assert started_ev.wait(timeout=3.0)
    r_can = client.post(f"/api/jobs/{j2['job_id']}/cancel")
    assert r_can.status_code == 200
    assert r_can.json()["job_status"] == "CANCELLED"
    gate.set()
    done2 = runner.wait_for_job(j2["job_id"], timeout=3.0)
    assert done2["status"] == "CANCELLED"


def test_sse_last_event_id_replay_and_playlist_changed_event(client, seeded_playlist):
    store = job_store_mod.get_job_store()
    e1 = store.append_event("job_status", {"job_id": "job_replay", "status": "QUEUED"}, job_id="job_replay")
    e2 = store.append_event("step_progress", {"job_id": "job_replay", "step": "mir_route", "status": "succeeded"}, job_id="job_replay")

    # Mutating playlist emits durable playlist_changed event without stat() polling
    pl = client.get("/api/playlist").json()
    pl["output_sequence_name"] = "SSE Triggered"
    r_save = client.post("/api/playlist", json={"data": pl})
    assert r_save.status_code == 200

    # Set shutting_down after replay is queued so stream finishes deterministically
    import server as server_mod
    server_mod.app.state.shutting_down = True
    try:
        with client.stream("GET", "/api/events", headers={"Last-Event-ID": str(e1["seq"])}) as resp:
            assert resp.status_code == 200
            raw = "".join(resp.iter_text())
    finally:
        server_mod.app.state.shutting_down = False

    assert f"id: {e2['seq']}" in raw
    assert "event: step_progress" in raw
    assert "event: playlist-changed" in raw
    assert f"id: {e1['seq']}" not in raw


def test_healthz_readyz_metrics_and_jsonl_logging_in_cache_dir(client, seeded_playlist):
    # Health & readiness probes
    r_h = client.get("/healthz")
    assert r_h.status_code == 200
    assert r_h.json()["status"] == "ok"
    assert r_h.headers.get("x-request-id", "").startswith("req_")

    r_r = client.get("/readyz")
    assert r_r.status_code == 200
    assert r_r.json()["status"] == "ready"
    assert r_r.json()["checks"]["sqlite_wal"] is True

    # Metrics endpoint aggregates jobs and llm_traces
    store = job_store_mod.get_job_store()
    j, _ = store.create_job("playlist_director", {})
    store.update_job(j["job_id"], status="SUCCEEDED", started_at=100.0, finished_at=100.5)
    store.record_llm_trace(
        {
            "job_id": j["job_id"],
            "provider": "openai_compatible",
            "model": "deepseek-chat",
            "call_kind": "director_generate",
            "prompt_tokens": 300,
            "completion_tokens": 120,
            "estimated_cost_usd": 0.0004,
            "latency_ms": 420,
            "schema_valid": True,
            "repair_attempts": 0,
            "fallback_mode": "none",
        }
    )

    r_m = client.get("/api/metrics")
    assert r_m.status_code == 200
    metrics = r_m.json()
    assert metrics["jobs"]["total"] >= 1
    assert metrics["jobs"]["latency_p50_ms"] >= 500.0
    assert metrics["llm"]["calls"] >= 1
    assert metrics["llm"]["prompt_tokens"] >= 300
    assert metrics["llm"]["estimated_cost_usd"] >= 0.0004

    # Structured JSONL logs are written inside cache_dir (never app_dir) with contextvars fields
    with logging_setup.bind_log_context(request_id="req_ctx_1", job_id="job_ctx_1", step_id="step_ctx_1"):
        logging_setup.get_logger("test").info("structured-log-probe")

    log_file = logging_setup.log_file_path()
    assert log_file.is_file()
    assert log_file.resolve().is_relative_to(seeded_playlist.resolve())
    records = [json.loads(line) for line in log_file.read_text(encoding="utf-8").splitlines() if line.strip()]
    matched = [rec for rec in records if rec.get("msg") == "structured-log-probe"]
    assert matched
    assert matched[-1]["request_id"] == "req_ctx_1"
    assert matched[-1]["job_id"] == "job_ctx_1"
    assert matched[-1]["step_id"] == "step_ctx_1"
