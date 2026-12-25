#!/usr/bin/env python3
"""Reproducible backend systems benchmark suite for MRV-02 Studio.

Measures four real backend/full-stack performance & reliability properties in an
isolated temporary workspace (zero mutation of repository data):
1. Concurrent OCC playlist writes (4 threads x 25 patches -> 0 lost updates)
2. SQLite WAL 50-job burst enqueue, crash recovery, and checkpoint resume speedup
3. 48 kHz stereo DSP audio transition cold render vs content-addressed warm cache
4. Durable SQLite EventBus -> 20 concurrent async SSE subscribers fanout latency

Usage:
    .venv/bin/python scripts/bench_pipeline.py --markdown
    .venv/bin/python scripts/bench_pipeline.py --json
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import platform
import statistics
import sys
import tempfile
import threading
import time
import wave
from pathlib import Path
from typing import Any

import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from backend import audio_transitions as at  # noqa: E402
from backend import job_runner as job_runner_mod  # noqa: E402
from backend import job_store as job_store_mod  # noqa: E402
from backend import playlist_service, schema  # noqa: E402
from backend.settings import settings  # noqa: E402


def _pct(values: list[float], p: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round((p / 100.0) * (len(ordered) - 1)))))
    return round(float(ordered[idx]), 3)


def bench_concurrent_occ_writes(work_dir: Path, *, threads: int = 4, ops_per_thread: int = 25) -> dict[str, Any]:
    """Run concurrent OCC patch_song updates with expected_revision retry and assert 0 lost updates."""
    prev_base = settings.base_dir
    prev_pl = settings._playlist_file
    prev_cache = settings._cache_dir
    settings.base_dir = work_dir
    settings._playlist_file = work_dir / "playlist.json"
    settings._cache_dir = work_dir / ".mrv-cache"
    job_store_mod.reset_job_store()

    try:
        songs = [
            schema.SongItem(song_id=f"bench_song_{i}", title=f"Track {i}", artist="Bench", reason="init")
            for i in range(threads)
        ]
        schema.save_playlist(schema.PlaylistConfig(output_sequence_name="Bench OCC", songs=songs), settings.playlist_file)

        latencies_ms: list[float] = []
        retries = 0
        errors: list[str] = []
        stat_lock = threading.Lock()
        barrier = threading.Barrier(threads)

        def worker(tid: int) -> None:
            nonlocal retries
            song_id = f"bench_song_{tid}"
            barrier.wait()
            for step in range(ops_per_thread):
                t0 = time.perf_counter()
                local_retries = 0
                while True:
                    snap = playlist_service.playlist_snapshot()
                    rev = snap["revision"]
                    try:
                        playlist_service.patch_song(
                            song_id,
                            {"reason": f"t{tid}-step-{step}"},
                            expected_revision=rev,
                        )
                        break
                    except playlist_service.PlaylistConflict:
                        local_retries += 1
                        if local_retries > 256:
                            with stat_lock:
                                errors.append(f"t{tid} exceeded max retries at step {step}")
                            return
                        # Tiny deterministic backoff prevents OCC spin-loop thread starvation
                        time.sleep(min(0.004, 0.0002 * ((tid + local_retries) % 7 + 1)))
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                with stat_lock:
                    latencies_ms.append(elapsed_ms)
                    retries += local_retries

        started = time.perf_counter()
        pool = [threading.Thread(target=worker, args=(i,)) for i in range(threads)]
        for t in pool:
            t.start()
        for t in pool:
            t.join()
        total_sec = time.perf_counter() - started

        final = schema.load_playlist(settings.playlist_file)
        lost_updates = sum(
            1 for tid in range(threads)
            if final.songs[tid].reason != f"t{tid}-step-{ops_per_thread - 1}"
        )
        total_ops = threads * ops_per_thread
        return {
            "threads": threads,
            "total_ops": total_ops,
            "conflict_retries": retries,
            "lost_updates": lost_updates,
            "errors": len(errors),
            "throughput_ops_sec": round(total_ops / max(total_sec, 1e-6), 1),
            "p50_ms": _pct(latencies_ms, 50),
            "p95_ms": _pct(latencies_ms, 95),
            "total_sec": round(total_sec, 3),
        }
    finally:
        job_store_mod.reset_job_store()
        settings.base_dir = prev_base
        settings._playlist_file = prev_pl
        settings._cache_dir = prev_cache


def bench_sqlite_wal_jobs_and_recovery(work_dir: Path, *, burst_count: int = 50) -> dict[str, Any]:
    """Measure SQLite WAL 50-job burst enqueue, crash recovery latency, and checkpoint resume."""
    db_path = work_dir / ".bench-jobs.db"
    store = job_store_mod.SQLiteJobStore(db_path, auto_recover=False)
    enqueue_lat_ms: list[float] = []
    job_ids: list[str] = []

    t_burst_start = time.perf_counter()
    for i in range(burst_count):
        t0 = time.perf_counter()
        job, created = store.create_job(
            "bench_task",
            {"index": i},
            idempotency_key=f"bench-key-{i}",
        )
        assert created is True
        enqueue_lat_ms.append((time.perf_counter() - t0) * 1000.0)
        job_ids.append(job["job_id"])
    burst_sec = time.perf_counter() - t_burst_start

    # Idempotency deduplication verification
    dup_job, dup_created = store.create_job("bench_task", {"index": 0}, idempotency_key="bench-key-0")
    assert dup_created is False and dup_job["job_id"] == job_ids[0]

    # Simulate 20 in-flight RUNNING jobs with completed step-1 checkpoints before crash
    in_flight = job_ids[:20]
    for jid in in_flight:
        store.update_job(jid, status="RUNNING", started_at=time.time())
        step = store.record_step_start(jid, "heavy_step_1", 1, "hash-v1")
        store.record_step_finish(step["step_id"], status="SUCCEEDED", output={"ok": True}, duration_ms=12)
    store.close()

    # Re-open store and time crash recovery
    t_rec = time.perf_counter()
    reopened = job_store_mod.SQLiteJobStore(db_path, auto_recover=False)
    recovered = reopened.recover_interrupted_jobs()
    recovery_ms = (time.perf_counter() - t_rec) * 1000.0
    assert len(recovered) == len(in_flight)

    # Time checkpoint resume skipping step-1 via JobRunner
    runner = job_runner_mod.JobRunner(store_getter=lambda: reopened)
    step1_execs = 0
    step2_execs = 0

    def handler(ctx: job_runner_mod.StepContext, _payload: dict[str, Any]) -> dict[str, Any]:
        nonlocal step1_execs, step2_execs

        def run_s1():
            nonlocal step1_execs
            step1_execs += 1
            return {"ok": True}

        def run_s2():
            nonlocal step2_execs
            step2_execs += 1
            return {"done": True}

        ctx.checkpoint("heavy_step_1", "hash-v1", run_s1)
        return ctx.checkpoint("step_2", "hash-v2", run_s2)

    runner.register_handler("bench_task", handler)
    t_resume = time.perf_counter()
    runner.resume(in_flight[0])
    final_job = runner.wait_for_job(in_flight[0], timeout=5.0)
    resume_ms = (time.perf_counter() - t_resume) * 1000.0
    assert final_job is not None and final_job["status"] == "SUCCEEDED"
    assert step1_execs == 0 and step2_execs == 1
    reopened.close()

    return {
        "burst_jobs": burst_count,
        "enqueue_throughput_jobs_sec": round(burst_count / max(burst_sec, 1e-6), 1),
        "enqueue_p50_ms": _pct(enqueue_lat_ms, 50),
        "enqueue_p95_ms": _pct(enqueue_lat_ms, 95),
        "idempotency_dedup_verified": True,
        "recovered_orphan_jobs": len(recovered),
        "crash_recovery_ms": round(recovery_ms, 3),
        "checkpoint_resume_ms": round(resume_ms, 3),
        "checkpoint_step1_skipped": step1_execs == 0,
    }


def _write_test_wav(path: Path, freq_hz: float, duration_sec: float = 5.0) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    sr = at.SAMPLE_RATE
    n = int(round(duration_sec * sr))
    t = np.arange(n, dtype=np.float32) / sr
    tone = (0.45 * np.sin(2.0 * math.pi * freq_hz * t)).astype(np.float32)
    stereo = np.column_stack([tone, tone])
    pcm = np.rint(np.clip(stereo, -1.0, 1.0) * 32767).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(2)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm.tobytes())


def bench_dsp_audio_transitions_cache(work_dir: Path) -> dict[str, Any]:
    """Compare cold 48kHz DSP render (bass_swap + filter_sweep + echo_out) vs warm cache hit."""
    audio_dir = work_dir / "audio"
    _write_test_wav(audio_dir / "t1.wav", 110.0)
    _write_test_wav(audio_dir / "t2.wav", 220.0)
    _write_test_wav(audio_dir / "t3.wav", 330.0)
    _write_test_wav(audio_dir / "t4.wav", 440.0)

    playlist = schema.PlaylistConfig(
        fps=60,
        transition=schema.TransitionConfig(audio_duration=1.0, video_duration=0.6),
        songs=[
            schema.SongItem(song_id="s1", title="S1", artist="A", start="0:00", end="0:04", audio_path="audio/t1.wav", bpm=124.0),
            schema.SongItem(song_id="s2", title="S2", artist="A", start="0:01", end="0:04", audio_path="audio/t2.wav", bpm=124.0, audio_transition="bass_swap"),
            schema.SongItem(song_id="s3", title="S3", artist="A", start="0:01", end="0:04", audio_path="audio/t3.wav", bpm=128.0, audio_transition="filter_sweep"),
            schema.SongItem(song_id="s4", title="S4", artist="A", start="0:01", end="0:04", audio_path="audio/t4.wav", bpm=96.0, audio_transition="echo_out"),
        ],
    )

    t0 = time.perf_counter()
    cold_res = at.render_playlist_audio_transitions(playlist, work_dir, force=True)
    cold_ms = (time.perf_counter() - t0) * 1000.0

    t1 = time.perf_counter()
    warm_res = at.render_playlist_audio_transitions(playlist, work_dir, force=False)
    warm_ms = (time.perf_counter() - t1) * 1000.0

    speedup = round(cold_ms / max(warm_ms, 0.01), 1)
    return {
        "junctions": cold_res["total_assets"],
        "modes": ["bass_swap", "filter_sweep", "echo_out"],
        "cold_render_ms": round(cold_ms, 2),
        "warm_cache_ms": round(warm_ms, 2),
        "cache_speedup_x": speedup,
        "warm_cache_hits": warm_res["cached"],
    }


def bench_sse_event_fanout(work_dir: Path, *, subscribers: int = 20, events: int = 100) -> dict[str, Any]:
    """Measure SQLite EventBus -> 20 concurrent async SSE subscriber fanout latency."""
    store = job_store_mod.SQLiteJobStore(work_dir / ".bench-sse.db", auto_recover=False)

    async def _run() -> dict[str, Any]:
        subs = [store.subscribe_events() for _ in range(subscribers)]
        delivery_latencies_ms: list[float] = []
        received = 0

        async def consume(q: asyncio.Queue) -> None:
            nonlocal received
            for _ in range(events):
                evt = await q.get()
                sent_at = float(evt["payload"]["sent_perf"])
                delivery_latencies_ms.append((time.perf_counter() - sent_at) * 1000.0)
                received += 1

        consumers = [asyncio.create_task(consume(q)) for q in subs]

        def producer() -> None:
            for idx in range(events):
                store.append_event("step_progress", {"idx": idx, "sent_perf": time.perf_counter()})

        t0 = time.perf_counter()
        prod_thread = threading.Thread(target=producer)
        prod_thread.start()
        await asyncio.gather(*consumers)
        prod_thread.join()
        total_sec = time.perf_counter() - t0

        for q in subs:
            store.unsubscribe_events(q)

        expected = subscribers * events
        return {
            "subscribers": subscribers,
            "published_events": events,
            "delivered_messages": received,
            "dropped_messages": expected - received,
            "p50_ms": _pct(delivery_latencies_ms, 50),
            "p95_ms": _pct(delivery_latencies_ms, 95),
            "p99_ms": _pct(delivery_latencies_ms, 99),
            "mean_ms": round(statistics.mean(delivery_latencies_ms), 3) if delivery_latencies_ms else 0.0,
            "total_sec": round(total_sec, 3),
        }

    try:
        return asyncio.run(_run())
    finally:
        store.close()


def run_all_benchmarks() -> dict[str, Any]:
    with tempfile.TemporaryDirectory(prefix="mrv-bench-") as tmp:
        root = Path(tmp)
        occ = bench_concurrent_occ_writes(root / "occ")
        wal = bench_sqlite_wal_jobs_and_recovery(root / "wal")
        dsp = bench_dsp_audio_transitions_cache(root / "dsp")
        sse = bench_sse_event_fanout(root / "sse")
    return {
        "environment": {
            "python": platform.python_version(),
            "platform": f"{platform.system()} {platform.machine()}",
        },
        "occ_writes": occ,
        "sqlite_wal_jobs": wal,
        "dsp_audio_cache": dsp,
        "sse_fanout": sse,
    }


def format_markdown(report: dict[str, Any]) -> str:
    env = report["environment"]
    occ = report["occ_writes"]
    wal = report["sqlite_wal_jobs"]
    dsp = report["dsp_audio_cache"]
    sse = report["sse_fanout"]
    lines = [
        f"### Backend Systems Benchmark (`{env['platform']}`, Python `{env['python']}`)",
        "",
        "| Benchmark | Workload | Key Metric | Latency / Speedup | Integrity |",
        "| --- | --- | --- | --- | --- |",
        (
            f"| **OCC Concurrent PATCH** | {occ['threads']} threads × {occ['total_ops'] // occ['threads']} ops "
            f"| `{occ['throughput_ops_sec']} ops/s` ({occ['conflict_retries']} OCC retries) "
            f"| P50 `{occ['p50_ms']} ms` · P95 `{occ['p95_ms']} ms` "
            f"| **{occ['lost_updates']} lost updates** |"
        ),
        (
            f"| **SQLite WAL JobStore** | {wal['burst_jobs']} burst enqueue + {wal['recovered_orphan_jobs']} crash recovery "
            f"| `{wal['enqueue_throughput_jobs_sec']} jobs/s` · Recovery `{wal['crash_recovery_ms']} ms` "
            f"| Enqueue P50 `{wal['enqueue_p50_ms']} ms` · Resume `{wal['checkpoint_resume_ms']} ms` "
            f"| Dedup ✓ · Checkpoint Skip ✓ |"
        ),
        (
            f"| **48kHz DSP Transitions** | {dsp['junctions']} junctions (`bass_swap`/`filter_sweep`/`echo_out`) "
            f"| Cold `{dsp['cold_render_ms']} ms` → Warm `{dsp['warm_cache_ms']} ms` "
            f"| **`{dsp['cache_speedup_x']}x` speedup** "
            f"| {dsp['warm_cache_hits']}/{dsp['junctions']} cache hits |"
        ),
        (
            f"| **SSE EventBus Fanout** | {sse['subscribers']} subscribers × {sse['published_events']} events ({sse['delivered_messages']} msgs) "
            f"| Mean `{sse['mean_ms']} ms` "
            f"| P50 `{sse['p50_ms']} ms` · P95 `{sse['p95_ms']} ms` · P99 `{sse['p99_ms']} ms` "
            f"| **{sse['dropped_messages']} dropped** |"
        ),
    ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run MRV-02 Studio backend benchmarks.")
    parser.add_argument("--json", action="store_true", help="Output raw JSON metrics")
    parser.add_argument("--markdown", action="store_true", help="Output Markdown summary table")
    parser.add_argument("--out", type=Path, default=None, help="Optional output file path")
    args = parser.parse_args(argv)

    report = run_all_benchmarks()
    if args.json:
        output = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    else:
        output = format_markdown(report) + "\n"

    if args.out is not None:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(output, encoding="utf-8")
    else:
        sys.stdout.write(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
