from __future__ import annotations

import os
from dataclasses import dataclass, field
from ipaddress import IPv4Address
from pathlib import Path
from typing import Optional

PROJECT_ROOT = Path(__file__).resolve().parent.parent


def _env_path(name: str) -> Optional[Path]:
    raw = os.environ.get(name, "").strip()
    return Path(raw).expanduser() if raw else None


@dataclass
class Settings:
    app_dir: Path = field(default_factory=lambda: _env_path("MRV_APP_DIR") or PROJECT_ROOT)
    base_dir: Path = field(default_factory=lambda: _env_path("MRV_DATA_DIR") or PROJECT_ROOT)
    _config_dir: Optional[Path] = field(default_factory=lambda: _env_path("MRV_CONFIG_DIR"), repr=False)
    _cache_dir: Optional[Path] = field(default_factory=lambda: _env_path("MRV_CACHE_DIR"), repr=False)
    _web_dir: Optional[Path] = field(default=None, repr=False)
    _remotion_dir: Optional[Path] = field(default=None, repr=False)
    _covers_dir: Optional[Path] = field(default=None, repr=False)
    _playlist_file: Optional[Path] = field(default=None, repr=False)
    _bili_cookies_file: Optional[Path] = field(default=None, repr=False)
    bundled_renderer_dir: Optional[Path] = field(default_factory=lambda: _env_path("MRV_BUNDLED_RENDERER_DIR"))

    web_port: int = field(default_factory=lambda: int(os.environ.get("MRV_WEB_PORT", "8022")))
    studio_port: int = field(default_factory=lambda: int(os.environ.get("MRV_STUDIO_PORT", "3022")))

    batch_download_workers: int = 3
    batch_media_limit: int = 2

    allowed_origins: tuple[str, ...] = field(default_factory=lambda: tuple(
        value.strip()
        for value in os.environ.get("MRV_ALLOWED_ORIGINS", "").split(",")
        if value.strip() and value.strip() != "*"
    ))

    @property
    def lan_host(self) -> str:
        value = os.environ.get("MRV_LAN_HOST", "").strip()
        if not value:
            return ""
        address = IPv4Address(value)
        if not (address.is_private or address.is_link_local) or address.is_unspecified:
            raise ValueError("MRV_LAN_HOST must be a private IPv4 address")
        return str(address)

    @property
    def config_dir(self) -> Path:
        return self._config_dir if self._config_dir is not None else self.base_dir

    @config_dir.setter
    def config_dir(self, value: Optional[Path]) -> None:
        if value is None or Path(value) == self.base_dir:
            self._config_dir = None
        else:
            self._config_dir = Path(value)

    @property
    def cache_dir(self) -> Path:
        return self._cache_dir if self._cache_dir is not None else (self.base_dir / ".mrv-cache")

    @cache_dir.setter
    def cache_dir(self, value: Optional[Path]) -> None:
        if value is None or Path(value) == (self.base_dir / ".mrv-cache"):
            self._cache_dir = None
        else:
            self._cache_dir = Path(value)

    @property
    def web_dir(self) -> Path:
        return self._web_dir if self._web_dir is not None else (self.app_dir / "web")

    @web_dir.setter
    def web_dir(self, value: Optional[Path]) -> None:
        if value is None or Path(value) == (self.app_dir / "web"):
            self._web_dir = None
        else:
            self._web_dir = Path(value)

    @property
    def remotion_dir(self) -> Path:
        return self._remotion_dir if self._remotion_dir is not None else (self.app_dir / "remotion")

    @remotion_dir.setter
    def remotion_dir(self, value: Optional[Path]) -> None:
        if value is None or Path(value) == (self.app_dir / "remotion"):
            self._remotion_dir = None
        else:
            self._remotion_dir = Path(value)

    @property
    def bundled_sfx_dir(self) -> Path:
        return self.remotion_dir / "public" / "sfx"

    @property
    def prebuilt_remotion_bundle_dir(self) -> Path:
        return self.app_dir / "prebuilt-remotion-bundle"

    @property
    def remotion_renderer_runtime_dir(self) -> Path:
        return self.config_dir / "remotion-renderer"

    @property
    def covers_dir(self) -> Path:
        return self._covers_dir if self._covers_dir is not None else (self.base_dir / "covers")

    @covers_dir.setter
    def covers_dir(self, value: Optional[Path]) -> None:
        if value is None or Path(value) == (self.base_dir / "covers"):
            self._covers_dir = None
        else:
            self._covers_dir = Path(value)

    @property
    def playlist_file(self) -> Path:
        return self._playlist_file if self._playlist_file is not None else (self.base_dir / "playlist.json")

    @playlist_file.setter
    def playlist_file(self, value: Optional[Path]) -> None:
        if value is None or Path(value) == (self.base_dir / "playlist.json"):
            self._playlist_file = None
        else:
            self._playlist_file = Path(value)

    @property
    def bili_cookies_file(self) -> Path:
        return self._bili_cookies_file if self._bili_cookies_file is not None else (self.config_dir / "cookies.txt")

    @bili_cookies_file.setter
    def bili_cookies_file(self, value: Optional[Path]) -> None:
        if value is None or Path(value) == (self.config_dir / "cookies.txt"):
            self._bili_cookies_file = None
        else:
            self._bili_cookies_file = Path(value)

    @property
    def youtube_cookies_file(self) -> Path:
        return self.config_dir / "youtube_cookies.txt"

    @property
    def netease_cookies_file(self) -> Path:
        return self.config_dir / "netease_cookies.json"

    @property
    def music_source_config_file(self) -> Path:
        return self.config_dir / "music_source_config.json"

    @property
    def agent_config_file(self) -> Path:
        return self.config_dir / "agent_config.json"

    @property
    def raw_dir(self) -> Path:
        return self.base_dir / "raw"

    @property
    def processed_dir(self) -> Path:
        return self.base_dir / "processed"

    @property
    def audio_dir(self) -> Path:
        return self.base_dir / "audio"

    @property
    def lyrics_dir(self) -> Path:
        return self.base_dir / "lyrics"

    @property
    def overlays_dir(self) -> Path:
        return self.base_dir / "overlays"

    @property
    def output_dir(self) -> Path:
        return self.base_dir / "output"

    @property
    def remotion_public_dir(self) -> Path:
        return self.cache_dir / "remotion-public"

    @property
    def remotion_bundle_cache_dir(self) -> Path:
        return self.cache_dir / "export-bundles"

    @property
    def remotion_studio_log(self) -> Path:
        return self.cache_dir / "remotion-studio.log"

    @property
    def projects_dir(self) -> Path:
        return Path(self.playlist_file).parent / "playlist_projects"

    def ensure_dirs(self) -> None:
        """Ensure writable workspace/config/cache directories exist (never touches read-only app_dir)."""
        for path in (
            self.base_dir,
            self.config_dir,
            self.cache_dir,
            self.covers_dir,
            self.raw_dir,
            self.processed_dir,
            self.audio_dir,
            self.lyrics_dir,
            self.overlays_dir,
            self.output_dir,
        ):
            Path(path).mkdir(parents=True, exist_ok=True)


settings = Settings()
