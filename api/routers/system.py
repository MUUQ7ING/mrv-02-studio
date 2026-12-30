from __future__ import annotations

import asyncio
import json
from typing import Any, Optional

from fastapi import APIRouter, Query, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from backend import job_store as job_store_mod
from backend import preprocess as preprocess_mod
from backend import system_fonts as system_fonts_mod
from backend import tasks as tasks_mod
from backend.settings import settings

router = APIRouter()


class HealthResponse(BaseModel):
    status: str
    service: str


class ReadinessChecks(BaseModel):
    sqlite_wal: bool
    ffmpeg: bool
    workspace_writable: bool
    cache_writable: bool


class ReadinessResponse(BaseModel):
    status: str
    checks: ReadinessChecks


class JobMetricsModel(BaseModel):
    total: int
    by_status: dict[str, int]
    by_kind: dict[str, int]
    failure_rate: float
    latency_p50_ms: float
    latency_p95_ms: float


class LlmMetricsModel(BaseModel):
    calls: int
    prompt_tokens: int
    completion_tokens: int
    estimated_cost_usd: float
    latency_p50_ms: float
    latency_p95_ms: float
    schema_valid_rate: float
    total_repair_attempts: int
    fallback_counts: dict[str, int]


class MetricsResponse(BaseModel):
    jobs: JobMetricsModel
    llm: LlmMetricsModel


def _format_sse_event(event: dict[str, Any]) -> str:
    seq = int(event["seq"])
    event_type = str(event["event_type"])
    sse_name = "playlist-changed" if event_type == "playlist_changed" else event_type
    payload = json.dumps(event.get("payload") or {}, ensure_ascii=False, separators=(",", ":"))
    return f"id: {seq}\nevent: {sse_name}\ndata: {payload}\n\n"


def _parse_last_event_id(request: Request, query_last_id: Optional[int]) -> Optional[int]:
    if query_last_id is not None and query_last_id >= 0:
        return int(query_last_id)
    raw = (request.headers.get("last-event-id") or "").strip()
    if raw.isdigit():
        return int(raw)
    return None


@router.get("/healthz", response_model=HealthResponse)
def healthz_api():
    return {"status": "ok", "service": "mrv-02-studio"}


def _dir_writable(path) -> bool:
    try:
        path.mkdir(parents=True, exist_ok=True)
        return path.is_dir() and __import__("os").access(path, __import__("os").W_OK)
    except OSError:
        return False


@router.get("/readyz", response_model=ReadinessResponse)
def readyz_api():
    store = job_store_mod.get_job_store()
    sqlite_ok = store.ping()
    ffmpeg_ok = bool(preprocess_mod.find_ffmpeg())
    ws_ok = _dir_writable(settings.base_dir)
    cache_ok = _dir_writable(settings.cache_dir)
    ready = sqlite_ok and ws_ok and cache_ok
    return {
        "status": "ready" if ready else "degraded",
        "checks": {
            "sqlite_wal": sqlite_ok,
            "ffmpeg": ffmpeg_ok,
            "workspace_writable": ws_ok,
            "cache_writable": cache_ok,
        },
    }


@router.get("/api/metrics", response_model=MetricsResponse)
def metrics_api():
    return job_store_mod.get_job_store().compute_metrics()


@router.get("/api/status")
def get_status_api():
    return tasks_mod.tasks.snapshot()


@router.get("/api/fonts")
def list_fonts_api():
    return {"fonts": system_fonts_mod.list_font_families()}


@router.post("/api/logs/clear")
def clear_logs_api():
    tasks_mod.tasks.clear_logs()
    return {"status": "ok"}


@router.get("/api/events")
def events_api(
    request: Request,
    last_event_id: Optional[int] = Query(None, ge=0),
):
    replay_since = _parse_last_event_id(request, last_event_id)

    async def stream():
        store = job_store_mod.get_job_store()
        task_sub, snapshot = tasks_mod.tasks.subscribe()
        event_sub = store.subscribe_events()
        loop = asyncio.get_running_loop()
        last_sent = loop.time()
        last_emitted_seq = replay_since if replay_since is not None else store.latest_event_seq()

        try:
            # Backward-compatible initial status frame (expected by legacy clients & shutdown test)
            yield f"data: {json.dumps(snapshot, ensure_ascii=False)}\n\n"

            # Durable Last-Event-ID replay from SQLite job_events
            if replay_since is not None:
                for missed in store.list_events_since(replay_since):
                    if missed["seq"] > last_emitted_seq:
                        last_emitted_seq = missed["seq"]
                    last_sent = loop.time()
                    yield _format_sse_event(missed)

            task_waiter = asyncio.create_task(task_sub.get())
            event_waiter = asyncio.create_task(event_sub.get())
            try:
                while not request.app.state.shutting_down:
                    done, _ = await asyncio.wait(
                        {task_waiter, event_waiter},
                        timeout=0.5,
                        return_when=asyncio.FIRST_COMPLETED,
                    )
                    if not done:
                        if loop.time() - last_sent >= 15:
                            last_sent = loop.time()
                            yield ": keepalive\n\n"
                        continue

                    if task_waiter in done:
                        next_snapshot = task_waiter.result()
                        task_waiter = asyncio.create_task(task_sub.get())
                        last_sent = loop.time()
                        yield f"data: {json.dumps(next_snapshot, ensure_ascii=False)}\n\n"

                    if event_waiter in done:
                        evt = event_waiter.result()
                        event_waiter = asyncio.create_task(event_sub.get())
                        if int(evt["seq"]) > last_emitted_seq:
                            last_emitted_seq = int(evt["seq"])
                            last_sent = loop.time()
                            yield _format_sse_event(evt)
            finally:
                for waiter in (task_waiter, event_waiter):
                    if not waiter.done():
                        waiter.cancel()
                        try:
                            await waiter
                        except asyncio.CancelledError:
                            pass
        finally:
            tasks_mod.tasks.unsubscribe(task_sub)
            store.unsubscribe_events(event_sub)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
