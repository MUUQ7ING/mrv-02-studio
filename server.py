from __future__ import annotations

import os

import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

from api import access
from api.routers import (
    download,
    lyrics,
    media,
    playlist,
    projects,
    render,
    sources,
    system,
)
from api.static import DynamicStaticFiles, NoCacheStaticFiles, resolve_covers_dir, resolve_web_dir
from backend import remotion_runner
from backend.errors import ApiError, api_error_handler
from backend.settings import settings

ROUTERS = (
    system.router,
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

    application = FastAPI(title="Music Rec Video Remotion Studio")
    application.state.shutting_down = False
    access.configure_access(application)
    application.add_exception_handler(ApiError, api_error_handler)

    for router in ROUTERS:
        application.include_router(router)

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
    print(f"MRV-02 Web Studio: {app.state.lan_url or f'http://{host}:{settings.web_port}'}")
    config = uvicorn.Config(
        app, host=host, port=settings.web_port, log_level="warning",
        access_log=False, timeout_graceful_shutdown=3,
    )
    try:
        StudioServer(config).run()
    except KeyboardInterrupt:
        pass
