"""Unified playlist schema and load/save helpers for music-rec-video."""

from __future__ import annotations

import json
import math
import os
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, model_validator


DEFAULT_PLAYLIST_PATH = Path(__file__).resolve().parent.parent / "playlist.json"

_PLAYLIST_IO_LOCK = threading.RLock()

# Runtime-only status fields injected by GET /api/playlist; never persist to disk.
RUNTIME_SONG_FIELDS = frozenset({
    "has_file",
    "file_size_mb",
    "has_cover",
    "has_normalized",
    "has_pre_rendered",
    "has_lyrics",
    "has_beat",
    "has_audio",
    "audio_size_mb",
    "detected_bpm",
    "camelot_key",
    "musical_key",
})


class ResolutionConfig(BaseModel):
    """Output sequence resolution."""

    model_config = ConfigDict(extra="allow")

    width: int = 1920
    height: int = 1080


class IntroConfig(BaseModel):
    """Optional opening monologue/intro card before the first song."""

    model_config = ConfigDict(extra="allow")

    enabled: bool = False
    text: str = ""
    auto_duration: bool = True
    duration: float = 8.0
    bg_mode: Literal["black", "blur_first_song", "image"] = "black"
    bg_image: str = ""


class OutroConfig(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    enabled: bool = False
    text: str = ""
    duration: float = Field(default=5, gt=0, allow_inf_nan=False)
    clear_tail: float = Field(default=2, ge=0, allow_inf_nan=False)


class IncomingWarning(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    text: str = Field(default="前方高能", max_length=120)
    duration: float = Field(default=1.5, gt=0, allow_inf_nan=False)
    style: Literal["corner", "center"] = "corner"


class IncomingBlack(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    duration: float = Field(default=2.0, gt=0, le=30, allow_inf_nan=False)
    fade: float = Field(default=0.5, ge=0, le=5, allow_inf_nan=False)
    text: str = Field(default="", max_length=2000)
    wake_style: Literal["none", "eye_open", "flash_wake", "light_rise"] = "none"


class ClipOverlay(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    kind: Literal["blur", "image", "gif", "video"]
    start: float = Field(ge=0, allow_inf_nan=False)
    end: float = Field(gt=0, allow_inf_nan=False)
    path: str | None = Field(default=None, pattern=r"^overlays/[a-f0-9]{64}\.(png|jpg|webp|gif|mp4)$")
    label: str | None = Field(default=None, max_length=255)
    media_duration: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    x: float | None = Field(default=None, ge=0, le=100)
    y: float | None = Field(default=None, ge=0, le=100)
    width: float | None = Field(default=None, gt=0, le=100)
    full: bool | None = None
    blur: float | None = Field(default=None, ge=0, le=64)
    text: str | None = Field(default=None, max_length=2000)
    text_mode: Literal["auto", "manual"] | None = None
    text_timings: list[float] | None = None

    @model_validator(mode="after")
    def validate_overlay(self):
        if self.end <= self.start:
            raise ValueError("Overlay end must be after its start")
        if self.text_timings is not None and any((not math.isfinite(t)) or t < 0 for t in self.text_timings):
            raise ValueError("Overlay text timings must be non-negative finite numbers")
        extensions = {"image": (".png", ".jpg", ".webp"), "gif": (".gif",), "video": (".mp4",)}
        if self.kind != "blur" and (not self.path or not self.path.endswith(extensions[self.kind])):
            raise ValueError("Overlay path must match the media kind")
        if self.kind == "video" and self.media_duration is None:
            raise ValueError("Video overlay requires its media duration")
        return self


class TransitionConfig(BaseModel):
    """Song-to-song transition settings."""

    model_config = ConfigDict(extra="allow", allow_inf_nan=False)

    video_style: str = "cross_dissolve"  # cross_dissolve | light_leak | light_leak_neon | whip_pan | curtain_split | blur_slide | zoom_blur | cross_zoom | color_flood | cover_match | title_mask | lyric_glow | dip_to_black | flash_white | slide | wipe | flip | none
    video_duration: float = 0.6
    audio_duration: float = 0.8
    video_beats: float | None = Field(default=None, ge=0.25, le=8, allow_inf_nan=False)
    audio_beats: float | None = Field(default=None, ge=0.25, le=8, allow_inf_nan=False)
    bass_swap: bool = False
    audio_style: Literal["auto", "equal_power", "echo_out", "filter_sweep", "bass_swap", "beat_cut"] = "equal_power"
    sfx: Literal["none", "whoosh", "riser_impact"] = "none"


class VisualParams(BaseModel):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    cover_x: float | None = Field(default=None, ge=-25, le=25)
    cover_y: float | None = Field(default=None, ge=-25, le=25)
    cover_scale: float | None = Field(default=None, ge=50, le=160)
    bg_blur: float | None = Field(default=None, ge=0, le=200)
    bg_brightness: float | None = Field(default=None, ge=10, le=100)
    bg_source: float | None = Field(default=None, ge=0, le=3)
    fluid_speed: float | None = Field(default=None, ge=0, le=200)
    fluid_react: float | None = Field(default=None, ge=0, le=200)
    fluid_saturation: float | None = Field(default=None, ge=0, le=200)
    fluid_brightness: float | None = Field(default=None, ge=40, le=140)
    lyrics_x: float | None = Field(default=None, ge=-25, le=25)
    lyrics_y: float | None = Field(default=None, ge=-25, le=25)
    lyrics_scale: float | None = Field(default=None, ge=60, le=160)
    stage_cover_tilt: float | None = Field(default=None, ge=0, le=45)
    stage_motion: float | None = Field(default=None, ge=0, le=200)
    stage_bg_brightness: float | None = Field(default=None, ge=0, le=100)
    stage_lyrics_tilt: float | None = Field(default=None, ge=0, le=45)
    stage_row_height: float | None = Field(default=None, ge=100, le=180)
    stage_context_opacity: float | None = Field(default=None, ge=0, le=200)
    stage_scroll_speed: float | None = Field(default=None, ge=25, le=200)
    amplitude: float | None = Field(default=None, ge=0, le=250)
    beat_strength: float | None = Field(default=None, ge=0, le=200)
    beat_mode: float | None = Field(default=None, ge=0, le=3)
    beat_target: float | None = Field(default=None, ge=0, le=2)
    beat_decay: float | None = Field(default=None, ge=80, le=400)
    beat_accent: float | None = Field(default=None, ge=0, le=200)
    beat_lead: float | None = Field(default=None, ge=-50, le=50)
    float_intensity: float | None = Field(default=None, ge=0, le=200)
    glitch_intensity: float | None = Field(default=None, ge=0, le=200)
    glitch_sensitivity: float | None = Field(default=None, ge=25, le=200)
    glitch_style: float | None = Field(default=None, ge=0, le=2)
    glitch_band_y: float | None = Field(default=None, ge=15, le=90)
    crt_intensity: float | None = Field(default=None, ge=0, le=200)
    particle_density: float | None = Field(default=None, ge=25, le=200)
    particle_speed: float | None = Field(default=None, ge=0, le=250)
    grid_size: float | None = Field(default=None, ge=24, le=120)
    grid_opacity: float | None = Field(default=None, ge=5, le=80)
    glow_intensity: float | None = Field(default=None, ge=0, le=200)
    vinyl_speed: float | None = Field(default=None, ge=0, le=250)
    vu_columns: float | None = Field(default=None, ge=12, le=48)
    ribbon_speed: float | None = Field(default=None, ge=0, le=250)
    terrain_speed: float | None = Field(default=None, ge=25, le=200)
    wave_style: float | None = Field(default=None, ge=0, le=2)


class HudStyleParams(BaseModel):
    model_config = ConfigDict(extra="ignore", allow_inf_nan=False)

    layout: Literal["wide_bar", "compact_float", "minimal_center"] | None = None
    card_preset: Literal["glass", "dark_matte", "minimal", "light_frost"] | None = None
    bar_opacity: float | None = Field(default=None, ge=0, le=100)
    bar_blur: float | None = Field(default=None, ge=0, le=60)
    bar_saturate: float | None = Field(default=None, ge=50, le=250)
    bar_radius: float | None = Field(default=None, ge=0, le=40)
    bar_margin_bottom: float | None = Field(default=None, ge=0, le=120)
    bar_border_opacity: float | None = Field(default=None, ge=0, le=100)
    font_preset: Literal["serif", "sans", "mono"] | None = None
    # Installed family used ahead of the preset, which then only fills in missing glyphs; "" = preset alone.
    font_family: str | None = Field(default=None, max_length=120, pattern=r'^[^"\\;{}<>\r\n]*$')
    shadow_style: Literal["soft", "strong", "glow", "outline", "none"] | None = None
    shadow_strength: float | None = Field(default=None, ge=0, le=200)
    text_motion: Literal["slide_up", "fade", "blur_in", "none"] | None = None
    index_size: float | None = Field(default=None, ge=36, le=140)
    index_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    reason_size: float | None = Field(default=None, ge=20, le=80)
    reason_align: Literal["left", "right"] | None = None
    reason_width: float | None = Field(default=None, ge=0, le=95)
    reason_height: float | None = Field(default=None, ge=0, le=95)
    reason_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    title_size: float | None = Field(default=None, ge=24, le=72)
    title_color: str | None = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    lyric_scale: float | None = Field(default=None, ge=60, le=150)
    show_index: bool | None = None
    show_reason: bool | None = None
    show_bottom_bar: bool | None = None
    show_spectrum: bool | None = None
    show_progress_bar: bool | None = None
    show_album: bool | None = None
    show_lyrics: bool | None = None


class SongClip(BaseModel):
    """A sub-segment within a single song (for multi-drop/multi-part showcases)."""

    model_config = ConfigDict(extra="allow", allow_inf_nan=False)

    start: str = "0:00"
    end: str = "0:30"
    reason: str = ""
    reason_mode: Literal["auto", "manual"] = "auto"
    reason_timings: list[float] = Field(default_factory=list)
    visual_effect: str | None = None
    visual_modifiers: list[str] | None = None
    visual_params: VisualParams | None = None
    overlays: list[ClipOverlay] | None = None
    audio_overlap: float | None = Field(default=None, ge=0, le=30, allow_inf_nan=False)
    audio_fade_in: float | None = Field(default=None, ge=0, le=15, allow_inf_nan=False)
    audio_fade_out: float | None = Field(default=None, ge=0, le=15, allow_inf_nan=False)


class PaletteConfig(BaseModel):
    """Cover-extracted color palette (hex strings)."""

    model_config = ConfigDict(allow_inf_nan=False)

    bg: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    primary: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    accent: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")


class SourceMedia(BaseModel):
    file_path: str = ""
    normalized_path: str = ""
    source_url: str | None = None


class SongItem(BaseModel):
    """Single song entry in the playlist."""

    model_config = ConfigDict(extra="allow", allow_inf_nan=False)

    song_id: str | None = None
    title: str
    artist: str
    album: str = ""
    netease_id: str = ""
    qq_music_id: Optional[str] = None
    youtube_url: str = ""
    media_source: Literal["auto", "video_url", "netease_cover", "local"] = "auto"
    start: str = "0:00"
    end: str = "0:30"
    clips: list[SongClip] = Field(default_factory=list)
    file_path: str = ""
    media_by_source: dict[str, SourceMedia] | None = None
    audio_path: str = ""
    normalized_path: str = ""
    cover_url: str = ""
    cover_path: str = ""
    reason: str = ""
    reason_mode: Literal["auto", "manual"] = "auto"
    reason_timings: list[float] = Field(default_factory=list)
    incoming_warning: IncomingWarning | None = None
    transition_style: str = "inherit"
    audio_transition: Literal["inherit", "auto", "equal_power", "echo_out", "filter_sweep", "bass_swap", "beat_cut"] = "inherit"
    lyric_glow_return: float | None = Field(default=None, ge=0.3, le=30, allow_inf_nan=False)
    visual_effect: str = "auto"
    visual_modifiers: list[str] = Field(default_factory=list)
    visual_params: VisualParams | None = None
    hud_style: HudStyleParams | None = None
    incoming_black: IncomingBlack | None = None
    audio_fade_in: float | None = Field(default=None, ge=0, le=15, allow_inf_nan=False)
    audio_fade_out: float | None = Field(default=None, ge=0, le=15, allow_inf_nan=False)
    audio_overlap: float | None = Field(default=None, ge=0, le=30, allow_inf_nan=False)
    display_index: Optional[int] = None
    # Lyrics settings
    lyrics_path: str = ""
    lyrics_offset: float = 0.0
    lyrics_enabled: bool = True
    # Beat map & cover palette
    beat_path: str = ""
    bpm: float | None = Field(default=None, ge=40, le=240, allow_inf_nan=False)
    beat_shift: float = Field(default=0.0, ge=-0.5, le=0.5, allow_inf_nan=False)
    palette: PaletteConfig | None = None
    # Dynamic shadow contrast (always white text + boosted dark shadow on bright backgrounds)
    shadow_boost: Literal["auto", "normal", "strong"] = "auto"
    detected_bright: dict = Field(default_factory=dict)


class PlaylistConfig(BaseModel):
    """Root playlist configuration."""

    model_config = ConfigDict(extra="allow", allow_inf_nan=False)

    output_sequence_name: str = "音乐推荐合辑"
    resolution: ResolutionConfig = Field(default_factory=ResolutionConfig)
    fps: int = 60
    index_order: Literal["asc", "desc"] = "asc"
    intro: IntroConfig = Field(default_factory=IntroConfig)
    outro: OutroConfig | None = None
    transition: TransitionConfig = Field(default_factory=TransitionConfig)
    hud_style: HudStyleParams | None = None
    songs: list[SongItem] = Field(default_factory=list)

    @model_validator(mode="after")
    def assign_song_ids(self):
        reserved = {song.song_id for song in self.songs if song.song_id}
        used = set()
        counts = {}
        for song in self.songs:
            if not song.song_id or song.song_id in used:
                key = (song.netease_id, song.qq_music_id, song.title, song.artist)
                sequence = counts.get(key, 0)
                while True:
                    identity = json.dumps([getattr(self, "project_id", "default"), key, sequence])
                    song_id = uuid.uuid5(uuid.NAMESPACE_URL, identity).hex
                    sequence += 1
                    if song_id not in reserved and song_id not in used:
                        break
                counts[key] = sequence
                song.song_id = song_id
            used.add(song.song_id)
        return self


def _strip_runtime_song_fields(data: dict) -> dict:
    """Return a shallow copy of playlist data with runtime-only song fields removed."""
    songs = data.get("songs")
    if isinstance(songs, list):
        cleaned_songs = []
        for song in songs:
            if isinstance(song, dict):
                cleaned_songs.append(
                    {k: v for k, v in song.items() if k not in RUNTIME_SONG_FIELDS}
                )
            else:
                cleaned_songs.append(song)
        data = {**data, "songs": cleaned_songs}
    return data


def load_playlist(path: Path | str = DEFAULT_PLAYLIST_PATH) -> PlaylistConfig:
    """Load and validate playlist.json, filling defaults for missing fields."""
    target = Path(path)
    with _PLAYLIST_IO_LOCK:
        if not target.exists():
            return PlaylistConfig()
        raw = json.loads(target.read_text(encoding="utf-8"))
        return PlaylistConfig.model_validate(raw)


def save_playlist(
    playlist: PlaylistConfig | dict,
    path: Path | str = DEFAULT_PLAYLIST_PATH,
) -> Path:
    """Persist playlist configuration atomically as formatted UTF-8 JSON."""
    target = Path(path)
    if isinstance(playlist, PlaylistConfig):
        raw_data = playlist.model_dump(exclude_none=True)
    else:
        raw_data = PlaylistConfig.model_validate(playlist).model_dump(exclude_none=True)
    cleaned_data = _strip_runtime_song_fields(raw_data)
    payload = json.dumps(cleaned_data, ensure_ascii=False, indent=2) + "\n"

    with _PLAYLIST_IO_LOCK:
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{target.name}.",
            suffix=".tmp",
            dir=str(target.parent),
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(payload)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp_name, target)
        except Exception:
            try:
                os.unlink(tmp_name)
            except OSError:
                pass
            raise
    return target
