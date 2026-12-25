from __future__ import annotations

import tempfile
import uuid
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend import netease as netease_mod
from backend import playlist_service, schema
from backend.schema import PlaylistConfig

router = APIRouter()


@router.get("/api/projects")
def list_projects():
    with playlist_service.playlist_lock:
        current = playlist_service.load_playlist()
        current_id = current.get("project_id", "default")
        projects = [{"id": current_id, "name": current["output_sequence_name"]}]
        for project_id, path in playlist_service.saved_projects().items():
            if project_id != current_id:
                config = schema.load_playlist(path)
                projects.append({"id": project_id, "name": config.output_sequence_name})
        return {"active": current_id, "projects": projects}


@router.post("/api/projects/{project_id}/activate")
def activate_project(project_id: str):
    with playlist_service.playlist_lock:
        if playlist_service.load_playlist().get("project_id", "default") == project_id:
            return {"status": "ok"}
        path = playlist_service.saved_projects().get(project_id)
        if path is None:
            raise HTTPException(status_code=404, detail="影片项目不存在")
        config = schema.load_playlist(path).model_dump()
        config["project_id"] = project_id
        playlist_service.activate_project(config)
    return {"status": "ok"}


@router.delete("/api/projects/{project_id}")
def delete_project(project_id: str):
    if not playlist_service.PROJECT_ID_PATTERN.fullmatch(project_id):
        raise HTTPException(status_code=404, detail="影片项目不存在")
    with playlist_service.playlist_lock:
        current = playlist_service.load_playlist()
        active_id = current.get("project_id", "default")
        saved = playlist_service.saved_projects()
        if project_id != active_id and project_id not in saved:
            raise HTTPException(status_code=404, detail="影片项目不存在")

        replacement = None
        if project_id == active_id:
            remaining = {key: path for key, path in saved.items() if key != project_id}
            if not remaining:
                raise HTTPException(status_code=409, detail="至少需保留一个影片项目")
            next_id, next_path = next(iter(remaining.items()))
            replacement = schema.load_playlist(next_path).model_dump()
            replacement["project_id"] = next_id

        archive = playlist_service.archived_project_path(project_id)
        config = current if project_id == active_id else schema.load_playlist(saved[project_id])
        schema.save_playlist(config, archive)
        if replacement is not None:
            try:
                playlist_service.activate_project(replacement)
            except Exception:
                archive.unlink(missing_ok=True)
                raise
    return {
        "status": "ok",
        "active": active_id if replacement is None else replacement["project_id"],
    }


class ProjectCreateRequest(BaseModel):
    name: str
    duplicate: bool = False


@router.post("/api/projects")
def create_project(req: ProjectCreateRequest):
    name = req.name.strip()
    if not 1 <= len(name) <= 100:
        raise HTTPException(status_code=422, detail="请输入 1–100 字的影片名称")
    with playlist_service.playlist_lock:
        config = (
            playlist_service.load_playlist()
            if req.duplicate
            else PlaylistConfig().model_dump()
        )
        config["project_id"] = uuid.uuid4().hex
        config["output_sequence_name"] = name
        playlist_service.activate_project(config)
    return {"status": "ok", "id": config["project_id"]}


class ProjectImportRequest(BaseModel):
    urls: list[str]
    limit: int = Field(default=0, ge=0, le=netease_mod.MAX_PLAYLIST_TRACKS)


@router.post("/api/projects/import")
def import_projects(req: ProjectImportRequest):
    urls = list(dict.fromkeys(url.strip() for url in req.urls if url.strip()))
    if not 1 <= len(urls) <= 10:
        raise HTTPException(status_code=422, detail="请输入 1–10 个歌单")
    imported = []
    try:
        with tempfile.TemporaryDirectory() as directory:
            for index, url in enumerate(urls):
                path = Path(directory) / f"{index}.json"
                netease_mod.import_netease_playlist(url, limit=req.limit, output_path=path)
                config = schema.load_playlist(path).model_dump()
                config["project_id"] = uuid.uuid4().hex
                imported.append(config)
    except Exception as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    with playlist_service.playlist_lock:
        staged = []
        try:
            for config in imported[1:]:
                path = playlist_service.project_path(config["project_id"])
                schema.save_playlist(config, path)
                staged.append(path)
            playlist_service.activate_project(imported[0])
        except Exception:
            for path in staged:
                path.unlink(missing_ok=True)
            raise
    return {"status": "ok", "count": len(imported)}
