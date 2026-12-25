from __future__ import annotations

import json
import os

from fastapi import APIRouter, File, Form, HTTPException, UploadFile

from backend import lyrics as lyrics_mod
from backend import lyrics_sync as lyrics_sync_mod
from backend import playlist_service, schema
from backend.settings import settings
from backend.tasks import tasks

router = APIRouter()


@router.get("/api/lyrics/{index}")
def get_song_lyrics(index: int):
    playlist = schema.load_playlist(settings.playlist_file)
    if index < 0 or index >= len(playlist.songs):
        raise HTTPException(status_code=404, detail="Song index out of range")
    song = playlist.songs[index]
    lyrics_path = playlist_service.resolve_contained_path(song.lyrics_path, ("lyrics",))
    if lyrics_path is not None and lyrics_path.is_file():
        try:
            with open(lyrics_path, "r", encoding="utf-8") as handle:
                return {**json.load(handle), "lyrics_path": song.lyrics_path}
        except Exception:
            pass
    return {"lines": [], "has_translation": False}


@router.post("/api/lyrics/{index}")
def fetch_single_lyrics(index: int):
    playlist = schema.load_playlist(settings.playlist_file)
    if index < 0 or index >= len(playlist.songs):
        raise HTTPException(status_code=404, detail="Song index out of range")
    song = playlist.songs[index]
    song_key = playlist_service.make_song_key(song)
    previous_lyrics = song.lyrics_path
    output = lyrics_mod.fetch_and_save_lyrics(
        song, settings.base_dir, force=True, log=tasks.log
    )
    if output and output.is_file():
        with playlist_service.playlist_lock:
            latest = schema.load_playlist(settings.playlist_file)
            if getattr(latest, "project_id", "default") != getattr(playlist, "project_id", "default"):
                raise HTTPException(status_code=409, detail="当前影片项目已切换")
            save_idx = playlist_service.resolve_song_index(latest.songs, index, song_key)
            if save_idx is None:
                raise HTTPException(status_code=409, detail="曲目已变更")
            latest_song = latest.songs[save_idx]
            if latest_song.lyrics_path != previous_lyrics:
                raise HTTPException(status_code=409, detail="曲目的歌词已更新")
            if song.netease_id and not latest_song.netease_id:
                latest_song.netease_id = song.netease_id
            if song.cover_url and not latest_song.cover_url:
                latest_song.cover_url = song.cover_url
            if song.cover_path and not latest_song.cover_path:
                latest_song.cover_path = song.cover_path
            if song.palette is not None and latest_song.palette is None:
                latest_song.palette = song.palette
            if song.lyrics_path:
                latest_song.lyrics_path = song.lyrics_path
            schema.save_playlist(latest, settings.playlist_file)
        return {**json.loads(output.read_text(encoding="utf-8")), "lyrics_path": song.lyrics_path}
    return {"lines": [], "has_translation": False}


@router.post("/api/lyrics/import/local")
def import_local_lyrics(project_id: str = Form(...), song_id: str = Form(...), file: UploadFile = File(...)):
    content = file.file.read(lyrics_mod.LOCAL_LRC_MAX_BYTES + 1)
    return lyrics_mod.save_local_lrc(project_id, song_id, file.filename or "", content)


@router.post("/api/lyrics/{index}/sync-mv")
def sync_song_lyrics_mv(index: int):
    playlist = schema.load_playlist(settings.playlist_file)
    if index < 0 or index >= len(playlist.songs):
        raise HTTPException(status_code=404, detail="Song index out of range")
    song = playlist.songs[index]
    song_key = playlist_service.make_song_key(song)
    try:
        result = lyrics_sync_mod.sync_song_lyrics_to_mv(
            song,
            settings.base_dir,
            auto_download_audio=True,
            log=tasks.log,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    with playlist_service.playlist_lock:
        latest = schema.load_playlist(settings.playlist_file)
        if getattr(latest, "project_id", "default") != getattr(playlist, "project_id", "default"):
            raise HTTPException(status_code=409, detail="当前影片项目已切换")
        save_idx = playlist_service.resolve_song_index(latest.songs, index, song_key)
        if save_idx is None:
            raise HTTPException(status_code=409, detail="曲目已变更")
        latest_song = latest.songs[save_idx]
        latest_song.lyrics_offset = float(result["lyrics_offset"])
        if result.get("audio_path") and not latest_song.audio_path:
            latest_song.audio_path = str(result["audio_path"])
        schema.save_playlist(latest, settings.playlist_file)

    return result
