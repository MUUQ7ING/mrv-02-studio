from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, ValidationError, model_validator

from backend import netease as netease_mod
from backend import pipeline, playlist_service
from backend.errors import error_response
from backend.settings import settings
from backend.tasks import tasks

router = APIRouter()


@router.get("/api/playlist")
def get_playlist_api():
    return playlist_service.playlist_snapshot()


class PlaylistUpdateRequest(BaseModel):
    data: dict | None = None
    changes: playlist_service.PlaylistChanges | None = None
    cleanup_removed: bool = False
    expected_revision: str | None = None

    @model_validator(mode="after")
    def validate_payload(self):
        if (self.data is None) == (self.changes is None):
            raise ValueError("保存时须提供歌单或修改字段")
        return self


@router.post("/api/playlist")
def update_playlist_api(req: PlaylistUpdateRequest):
    deleted_files: list[str] = []
    revision = ""
    try:
        with playlist_service.playlist_lock:
            prev_playlist = playlist_service.load_playlist()
            current_revision = playlist_service.compute_playlist_revision(prev_playlist)
            if req.expected_revision is not None and req.expected_revision != current_revision:
                return error_response(409, "歌单已在其他位置修改，请刷新后重试")
            project_id = req.changes.project_id if req.changes else req.data.get("project_id", "default")
            if project_id != prev_playlist.get("project_id", "default"):
                return error_response(409, "当前影片项目已切换，请刷新")
            data = playlist_service.apply_playlist_changes(prev_playlist, req.changes) if req.changes else req.data
            if data != prev_playlist:
                playlist_service.save_playlist(data)
            if req.cleanup_removed:
                deleted_files = playlist_service.cleanup_unreferenced_song_files(
                    prev_playlist, data
                )
                if deleted_files:
                    tasks.log(
                        f"已清理 {len(deleted_files)} 个本地素材文件: {', '.join(deleted_files)}"
                    )
            revision = playlist_service.compute_playlist_revision(playlist_service.load_playlist())
    except playlist_service.PlaylistConflict as exc:
        return error_response(409, str(exc))
    except ValidationError as exc:
        errors = exc.errors()
        msg = (
            f"歌单数据校验失败: {errors[0].get('msg', str(exc))}"
            if errors
            else f"歌单数据校验失败: {exc}"
        )
        return error_response(422, msg)
    except Exception as exc:
        msg = f"保存歌单失败: {exc}"
        tasks.log(msg)
        return error_response(500, msg)
    return {
        "status": "ok",
        "message": "歌单已保存",
        "deleted_files": deleted_files,
        "revision": revision,
    }


class SongPatchRequest(BaseModel):
    patch: dict = Field(default_factory=dict)
    expected_revision: str | None = None


@router.patch("/api/songs/{song_id}")
def patch_song_api(song_id: str, req: SongPatchRequest):
    try:
        song, revision = playlist_service.patch_song(
            song_id,
            req.patch,
            expected_revision=req.expected_revision,
        )
    except playlist_service.SongNotFound as exc:
        return error_response(404, str(exc))
    except playlist_service.PlaylistConflict as exc:
        return error_response(409, str(exc))
    except ValidationError as exc:
        errors = exc.errors()
        msg = (
            f"曲目数据校验失败: {errors[0].get('msg', str(exc))}"
            if errors
            else f"曲目数据校验失败: {exc}"
        )
        return error_response(422, msg)
    except Exception as exc:
        msg = f"更新曲目失败: {exc}"
        tasks.log(msg)
        return error_response(500, msg)
    return {"status": "ok", "song": song, "revision": revision}


class NeteaseImportRequest(BaseModel):
    url: str
    limit: int = Field(default=0, ge=0, le=netease_mod.MAX_PLAYLIST_TRACKS)
    append: bool = False


@router.post("/api/netease")
def import_netease_api(req: NeteaseImportRequest):
    try:
        with playlist_service.playlist_lock:
            count, name = netease_mod.import_netease_playlist(
                input_str=req.url,
                limit=req.limit,
                append=req.append,
                output_path=str(settings.playlist_file),
            )
        tasks.start_exclusive(
            pipeline.worker_preprocess, args=(False,), label="导入后自动预处理"
        )
        return {"status": "ok", "count": count, "playlist_name": name}
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
