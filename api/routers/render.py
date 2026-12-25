from __future__ import annotations

from typing import Optional

from fastapi import APIRouter
from pydantic import BaseModel

from backend import audio_transitions, playlist_service, remotion_runner
from backend.errors import error_response
from backend.settings import settings
from backend.tasks import tasks

router = APIRouter()


class AudioTransitionsRenderRequest(BaseModel):
    force: bool = False


@router.post("/api/audio-transitions/render")
def render_audio_transitions_api(req: AudioTransitionsRenderRequest):
    playlist = playlist_service.load_playlist()
    return audio_transitions.render_playlist_audio_transitions(
        playlist,
        settings.base_dir,
        force=req.force,
        log_fn=tasks.log,
    )


@router.post("/api/remotion/studio")
def start_remotion_studio():
    return remotion_runner.start_studio()


@router.post("/api/remotion/cancel")
def cancel_remotion_render():
    return remotion_runner.cancel_render()


class RemotionRenderRequest(BaseModel):
    output_name: Optional[str] = None
    grain: bool = False


@router.post("/api/remotion/render")
def remotion_render_api(req: RemotionRenderRequest):
    if not remotion_runner.start_render(req.output_name, grain=req.grain):
        return error_response(400, "当前已有任务在进行中，请稍候")
    return {"status": "started", "message": "已在后台启动 Remotion 全片渲染"}
