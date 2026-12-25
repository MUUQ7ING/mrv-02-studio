from __future__ import annotations

from typing import Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend import download as download_mod
from backend import pipeline, playlist_service, schema
from backend.errors import error_response
from backend.settings import settings
from backend.tasks import tasks

router = APIRouter()


class DownloadSingleRequest(BaseModel):
    index: int
    force: bool = True
    quality: str = "1080"


class DownloadCandidateRequest(DownloadSingleRequest):
    candidate_url: str


@router.post("/api/download_single")
def download_single_api(req: DownloadSingleRequest):
    return _queue_mv_download(req)


@router.post("/api/download_candidate")
def download_candidate_api(req: DownloadCandidateRequest):
    candidate_url = req.candidate_url.strip()
    if not candidate_url:
        raise HTTPException(status_code=400, detail="候选视频链接不能为空")
    return _queue_mv_download(req, candidate_url)


def _queue_mv_download(req: DownloadSingleRequest, candidate_url: str | None = None):
    data = playlist_service.load_playlist()
    songs = data.get("songs", [])
    if not (0 <= req.index < len(songs)):
        raise HTTPException(status_code=400, detail="无效的歌曲序号")
    target_song = songs[req.index]
    title = target_song.get("title", f"#{req.index + 1}")
    if candidate_url:
        try:
            parsed = urlsplit(candidate_url)
            host = parsed.hostname or ""
        except ValueError:
            raise HTTPException(status_code=400, detail="无效的候选视频链接") from None
        if parsed.scheme not in ("http", "https") or not (
            host in ("b23.tv", "youtu.be") or
            any(host == domain or host.endswith(f".{domain}") for domain in ("bilibili.com", "youtube.com"))
        ):
            raise HTTPException(status_code=400, detail="候选视频需要使用 B 站或 YouTube 链接")
    quality = download_mod.normalize_video_quality(req.quality)
    queue_count = tasks.enqueue(
        f"下载 MV - {title}",
        pipeline.worker_download_single,
        req.index,
        req.force,
        quality,
        playlist_service.make_song_key(target_song),
        candidate_url,
        (data.get("project_id"), (target_song.get("youtube_url") or "").strip(), target_song.get("media_source")) if candidate_url else None,
    )
    return {
        "status": "queued",
        "message": f"已加入下载队列: {title}",
        "queue_count": queue_count,
    }


class DownloadAllRequest(BaseModel):
    force: bool = False
    quality: str = "1080"


@router.post("/api/download_all")
def download_all_api(req: DownloadAllRequest):
    quality = download_mod.normalize_video_quality(req.quality)
    if not tasks.start_exclusive(
        pipeline.worker_download_all, args=(req.force, quality), label="全量下载"
    ):
        return error_response(400, "当前已有任务在进行中")
    return {"status": "started", "message": "已在后台启动全量下载"}


class CoverVideoBatchRequest(BaseModel):
    mode: str = "video"
    quality: Optional[str] = None
    force: bool = False
    missing_only: bool = False


@router.post("/api/cover-video/render_all")
def cover_video_render_all_api(req: CoverVideoBatchRequest):
    mode = "audio" if req.mode == "audio" else "video"
    if not tasks.start_exclusive(
        pipeline.worker_cover_video_batch,
        args=(mode, req.quality, req.force, req.missing_only),
        label="封面媒体批量任务",
    ):
        return error_response(400, "当前已有任务在进行中")
    return {"status": "started", "message": "已在后台启动封面媒体批量任务"}


class PreprocessRequest(BaseModel):
    force: bool = False


@router.post("/api/preprocess")
def preprocess_api(req: PreprocessRequest):
    if not tasks.start_exclusive(
        pipeline.worker_preprocess, args=(req.force,), label="素材预处理"
    ):
        return error_response(400, "当前已有任务在进行中")
    return {"status": "started", "message": "已在后台启动预处理"}


class AiPrepareSingleRequest(BaseModel):
    index: int
    quality: str = "1080"
    overwrite_mv: bool = False
    overwrite_clips: bool = False


@router.post("/api/ai_prepare/single")
def ai_prepare_single_api(req: AiPrepareSingleRequest):
    data = playlist_service.load_playlist()
    songs = data.get("songs", [])
    if not (0 <= req.index < len(songs)):
        raise HTTPException(status_code=400, detail="无效的歌曲序号")
    target = songs[req.index]
    title = target.get("title", f"#{req.index + 1}")
    quality = download_mod.normalize_video_quality(req.quality)
    queue_count = tasks.enqueue(
        f"AI 备料 - {title}",
        pipeline.worker_ai_prepare_single,
        req.index,
        quality,
        req.overwrite_mv,
        req.overwrite_clips,
        playlist_service.make_song_key(target),
    )
    return {
        "status": "queued",
        "message": f"已加入 AI 备料队列: {title}",
        "queue_count": queue_count,
    }


class AiPrepareBatchRequest(BaseModel):
    quality: str = "1080"
    overwrite_mv: bool = False
    overwrite_clips: bool = False


@router.post("/api/ai_prepare/all")
def ai_prepare_all_api(req: AiPrepareBatchRequest):
    quality = download_mod.normalize_video_quality(req.quality)
    if not tasks.start_exclusive(
        pipeline.worker_ai_prepare_all,
        args=(quality, req.overwrite_mv, req.overwrite_clips),
        label="AI 一键备料",
    ):
        return error_response(400, "当前已有任务在进行中")
    return {"status": "started", "message": "已在后台启动 AI 一键备料"}
