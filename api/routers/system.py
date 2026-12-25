from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from backend import playlist_service, tasks as tasks_mod

router = APIRouter()


@router.get("/api/status")
def get_status_api():
    return tasks_mod.tasks.snapshot()


@router.post("/api/logs/clear")
def clear_logs_api():
    tasks_mod.tasks.clear_logs()
    return {"status": "ok"}


@router.get("/api/events")
def events_api(request: Request):
    async def stream():
        subscriber, snapshot = tasks_mod.tasks.subscribe()
        revision = playlist_service.playlist_revision()
        loop = asyncio.get_running_loop()
        last_sent = loop.time()
        try:
            yield f"data: {json.dumps(snapshot, ensure_ascii=False)}\n\n"
            while not request.app.state.shutting_down:
                try:
                    snapshot = await asyncio.wait_for(subscriber.get(), timeout=1)
                except asyncio.TimeoutError:
                    if loop.time() - last_sent >= 15:
                        last_sent = loop.time()
                        yield ": keepalive\n\n"
                else:
                    last_sent = loop.time()
                    yield f"data: {json.dumps(snapshot, ensure_ascii=False)}\n\n"
                current_revision = playlist_service.playlist_revision()
                if current_revision != revision:
                    revision = current_revision
                    last_sent = loop.time()
                    yield "event: playlist-changed\ndata: {}\n\n"
        finally:
            tasks_mod.tasks.unsubscribe(subscriber)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
