from __future__ import annotations

import os
from pathlib import Path
from typing import Callable, Optional

from fastapi.staticfiles import StaticFiles

from backend.settings import settings


def resolve_web_dir() -> str:
    web_dir = str(settings.web_dir)
    dist_dir = os.path.join(web_dir, "dist")
    if os.path.isfile(os.path.join(dist_dir, "index.html")):
        return dist_dir
    return web_dir


def resolve_covers_dir() -> str:
    return str(settings.covers_dir)


def _safe_lookup(directory: str, path: str, *, follow_symlink: bool) -> tuple[str, Optional[os.stat_result]]:
    if path.startswith(("/", "\\")):
        return "", None
    joined_path = os.path.join(directory, path)
    if follow_symlink:
        full_path = os.path.abspath(joined_path)
        resolved_dir = os.path.abspath(directory)
    else:
        full_path = os.path.realpath(joined_path)
        resolved_dir = os.path.realpath(directory)
    try:
        if os.path.commonpath([full_path, resolved_dir]) != str(resolved_dir):
            return "", None
        return full_path, os.stat(full_path)
    except (FileNotFoundError, NotADirectoryError, ValueError):
        return "", None


class DynamicStaticFiles(StaticFiles):
    """StaticFiles mount whose root directory is resolved dynamically on every lookup."""

    def __init__(self, directory_getter: Callable[[], str | Path], *, check_dir: bool = False) -> None:
        self._directory_getter = directory_getter
        super().__init__(directory=str(directory_getter()), check_dir=check_dir)

    def lookup_path(self, path: str) -> tuple[str, Optional[os.stat_result]]:
        return _safe_lookup(str(self._directory_getter()), path, follow_symlink=self.follow_symlink)


class NoCacheStaticFiles(StaticFiles):
    def __init__(self, directory: str | Path | None = None, *, check_dir: bool = False) -> None:
        super().__init__(directory=str(directory or resolve_web_dir()), check_dir=check_dir)

    def lookup_path(self, path: str) -> tuple[str, Optional[os.stat_result]]:
        return _safe_lookup(resolve_web_dir(), path, follow_symlink=self.follow_symlink)

    async def get_response(self, path: str, scope):
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-store"
        return response
