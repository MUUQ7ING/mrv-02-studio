from __future__ import annotations

import importlib
import importlib.util
import os

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

from api import access
from api.routers import (
    download,
    jobs,
    lyrics,
    media,
    playlist,
    projects,
    render,
    sources,
    system,
)
from api.static import DynamicStaticFiles, NoCacheStaticFiles, resolve_covers_dir, resolve_web_dir
from backend import job_runner, job_store, logging_setup, remotion_runner
from backend.errors import ApiError, api_error_handler
from backend.settings import settings

ROUTERS = (
    system.router,
    jobs.router,
    playlist.router,
    projects.router,
    media.router,
    lyrics.router,
    sources.router,
    download.router,
    render.router,
)


def create_app() -> FastAPI:
    settings.ensure_dirs()
    logging_setup.configure_logging()
    job_store.get_job_store()

    application = FastAPI(title="MRV-02 Studio — Audio-Video Orchestration Engine")
    application.state.shutting_down = False
    access.configure_access(application)
    logging_setup.attach_request_id_middleware(application)
    application.add_exception_handler(ApiError, api_error_handler)

    for router in ROUTERS:
        application.include_router(router)

    if importlib.util.find_spec("api.routers.director") is not None:
        director_router_mod = importlib.import_module("api.routers.director")
        application.include_router(director_router_mod.router)
    if importlib.util.find_spec("backend.director_agent") is not None:
        director_mod = importlib.import_module("backend.director_agent")
        if hasattr(director_mod, "register_director_handler"):
            director_mod.register_director_handler(job_runner.get_job_runner())

    @application.get("/")
    def serve_index():
        index_file = os.path.join(resolve_web_dir(), "index.html")
        if not os.path.isfile(index_file):
            raise HTTPException(status_code=404, detail="index.html not found")
        return FileResponse(index_file, headers={"Cache-Control": "no-store"})

    application.mount(
        "/covers", DynamicStaticFiles(resolve_covers_dir), name="covers"
    )
    application.mount(
        "/static", NoCacheStaticFiles(), name="static"
    )
    return application


app = create_app()


class StudioServer(uvicorn.Server):
    async def shutdown(self, sockets=None) -> None:
        self.config.app.state.shutting_down = True
        remotion_runner.shutdown_processes()
        await super().shutdown(sockets)


if __name__ == "__main__":
    host = settings.lan_host or "127.0.0.1"
    url = app.state.lan_url or f"http://{host}:{settings.web_port}"
    logging_setup.get_logger("server").info("MRV-02 Web Studio listening", extra={"url": url})
    config = uvicorn.Config(
        app, host=host, port=settings.web_port, log_level="warning",
        access_log=False, timeout_graceful_shutdown=3,
    )
    try:
        StudioServer(config).run()
    except KeyboardInterrupt:
        pass
