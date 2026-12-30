from __future__ import annotations

import json
import os

from fastapi import APIRouter, Body, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, ConfigDict, Field

from backend import beatmap as beatmap_mod
from backend import media_upload, overlay_assets, pipeline, playlist_service, schema
from backend import waveform as waveform_mod
from backend.errors import ApiError, error_response
from backend.settings import settings
from backend.tasks import tasks

router = APIRouter()

COMPOSITION_MEDIA_FOLDERS = {"raw", "processed", "audio", "covers", "lyrics", "overlays"}
AUDIO_MEDIA_TYPES = {
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".flac": "audio/flac",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".aac": "audio/aac",
    ".opus": "audio/opus",
    ".webm": "audio/webm",
}


def preview_media_path(index: int, *, include_audio: bool = False) -> str:
    songs = playlist_service.load_playlist().get("songs", [])
    if index < 0 or index >= len(songs):
        raise HTTPException(status_code=404, detail="Song index out of range")
    song = songs[index]
    keys = (
        ("normalized_path", "file_path", "audio_path")
        if include_audio
        else ("normalized_path", "file_path")
    )
    allowed_dirs = ("processed", "raw", "audio") if include_audio else ("processed", "raw")
    for key in keys:
        candidate = playlist_service.resolve_contained_path(song.get(key, ""), allowed_dirs)
        if candidate is not None and candidate.is_file():
            return str(candidate)
    return ""


@router.get("/api/media/{index}")
def stream_song_media(index: int):
    path = preview_media_path(index)
    if not path:
        raise HTTPException(status_code=404, detail="Local media file not found")
    return FileResponse(path, media_type="video/mp4", headers={"Cache-Control": "no-store"})


@router.get("/api/waveform/{index}")
def song_waveform(index: int):
    try:
        path = preview_media_path(index, include_audio=True)
    except HTTPException:
        path = ""
    duration, bins = waveform_mod.get_waveform(path) if path else (0, ())
    return {"duration": duration, "bin_seconds": waveform_mod.BIN_SECONDS, "bins": bins}


@router.post("/api/upload_media/{index}")
async def upload_local_song_media(index: int, file: UploadFile = File(...)):
    file_path = await media_upload.save_upload(index, file.filename or "video.mp4", file.read)
    return {"status": "ok", "file_path": file_path}


@router.get("/api/audio/{index}")
def download_song_audio_file(index: int, download: bool = False):
    data = playlist_service.load_playlist()
    songs = data.get("songs", [])
    if index < 0 or index >= len(songs):
        raise HTTPException(status_code=404, detail="Song index out of range")
    song = songs[index]
    audio_path = playlist_service.resolve_contained_path(
        song.get("audio_path", ""), ("audio", "raw", "processed")
    )
    if audio_path is not None and audio_path.is_file():
        media_type = AUDIO_MEDIA_TYPES.get(audio_path.suffix.lower())
        headers = {"Cache-Control": "no-store"}
        if download:
            return FileResponse(
                str(audio_path),
                filename=audio_path.name,
                media_type=media_type,
                headers=headers,
            )
        return FileResponse(
            str(audio_path),
            media_type=media_type,
            headers=headers,
        )
    raise HTTPException(status_code=404, detail="Local audio file not found")


@router.post("/api/overlay-assets")
async def upload_overlay_asset(file: UploadFile = File(...)):
    return await overlay_assets.save_upload(file.filename or "", file.read)


@router.get("/api/overlay-assets/{filename}")
def overlay_asset_status(filename: str):
    return {"available": overlay_assets.asset_exists(filename)}


@router.get("/api/composition-media/{folder}/{filename:path}")
def composition_media(folder: str, filename: str):
    if folder == "sfx":
        directory = settings.bundled_sfx_dir.resolve()
    elif folder in COMPOSITION_MEDIA_FOLDERS:
        directory = (settings.base_dir / folder).resolve()
    else:
        raise HTTPException(status_code=404)
    target = (directory / filename).resolve()
    if not target.is_relative_to(directory):
        raise HTTPException(status_code=404)
    if not target.is_file():
        if folder == "processed" and filename == "audio_transitions/manifest.json":
            return None
        raise HTTPException(status_code=404)
    return FileResponse(target)


class BeatAnalyzeRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    bpm: float | None = Field(default=None, ge=40, le=240, allow_inf_nan=False)
    beat_shift: float | None = Field(default=None, ge=-0.5, le=0.5, allow_inf_nan=False)


@router.get("/api/beats/{index}")
def get_song_beats(index: int):
    songs = playlist_service.load_playlist().get("songs", [])
    if index < 0 or index >= len(songs):
        raise ApiError(404, "Song index out of range")
    song = songs[index]
    beat_path = playlist_service.resolve_contained_path(
        song.get("beat_path", ""), ("processed",)
    )
    if beat_path is None or not beat_path.is_file():
        raise ApiError(404, "Beat map not found")
    try:
        return json.loads(beat_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise ApiError(404, f"Beat map unreadable: {exc}") from exc


@router.post("/api/beats/{index}/analyze")
def analyze_song_beats_api(index: int, body: BeatAnalyzeRequest | None = Body(default=None)):
    req = body or BeatAnalyzeRequest()
    playlist = schema.load_playlist(settings.playlist_file)
    if index < 0 or index >= len(playlist.songs):
        raise ApiError(404, "Song index out of range")
    song = playlist.songs[index]
    song_key = playlist_service.make_song_key(song)

    try:
        result = beatmap_mod.analyze_song_beats(
            song,
            settings.base_dir,
            bpm=req.bpm,
            beat_shift=req.beat_shift,
            force=True,
            log_fn=tasks.log,
        )
    except Exception as exc:
        raise ApiError(422, f"节拍分析失败: {exc}") from exc

    if result is None:
        raise ApiError(404, "未找到可用于节拍分析的本地音频或视频素材")

    def apply_beat_result(latest_song: schema.SongItem) -> None:
        latest_song.beat_path = song.beat_path
        latest_song.bpm = result["bpm"]
        if req.beat_shift is not None:
            latest_song.beat_shift = float(req.beat_shift)

    pipeline.update_song_under_lock(index, song_key, apply_beat_result)
    return result


@router.post("/api/analyze_visuals")
def analyze_all_visuals_api():
    if not tasks.start_exclusive(pipeline.worker_analyze_visuals, label="视觉分析 & 双语歌词"):
        return error_response(409, "当前已有后台任务在进行中")
    return {"status": "started"}
