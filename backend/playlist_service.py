from __future__ import annotations

import hashlib
import json
import math
import os
import re
import stat
import threading
from pathlib import Path
from typing import Optional

from pydantic import BaseModel, Field

from backend import download as download_mod
from backend import job_store as job_store_mod
from backend import schema, source_media
from backend.errors import ApiError
from backend.schema import PlaylistConfig
from backend.settings import settings
from backend.tasks import tasks

SONG_MEDIA_PATH_FIELDS = ("file_path", "normalized_path", "audio_path", "cover_path", "lyrics_path", "beat_path")
CLEANABLE_MEDIA_DIRS = ("raw", "processed", "audio", "covers", "lyrics")
PROJECT_ID_PATTERN = re.compile(r"default|[a-f0-9]{32}")

playlist_lock = threading.RLock()

_BEAT_SUMMARY_CACHE_LOCK = threading.Lock()
_BEAT_SUMMARY_CACHE: dict[str, tuple[tuple[int, int, int], dict]] = {}
_BEAT_SUMMARY_CACHE_MAX = 2048
_EMPTY_BEAT_SUMMARY = {
    "detected_bpm": None,
    "camelot_key": "",
    "musical_key": "",
}


def _read_beat_summary(rel_or_abs: str) -> dict:
    """Read BPM and musical/Camelot key from a beat map JSON with stat-based caching."""
    if not rel_or_abs:
        return _EMPTY_BEAT_SUMMARY
    path = resolve_path(rel_or_abs)
    if not path:
        return _EMPTY_BEAT_SUMMARY
    try:
        st = os.stat(path)
    except OSError:
        return _EMPTY_BEAT_SUMMARY
    if not stat.S_ISREG(st.st_mode):
        return _EMPTY_BEAT_SUMMARY
    stat_key = (st.st_ino, st.st_mtime_ns, st.st_size)

    with _BEAT_SUMMARY_CACHE_LOCK:
        cached = _BEAT_SUMMARY_CACHE.get(path)
        if cached is not None and cached[0] == stat_key:
            return cached[1]

    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return _EMPTY_BEAT_SUMMARY

    if not isinstance(payload, dict):
        return _EMPTY_BEAT_SUMMARY

    raw_bpm = payload.get("bpm")
    detected_bpm = (
        float(raw_bpm)
        if isinstance(raw_bpm, (int, float))
        and not isinstance(raw_bpm, bool)
        and math.isfinite(raw_bpm)
        and raw_bpm > 0
        else None
    )
    camelot_key = ""
    musical_key = ""
    key_obj = payload.get("key")
    if isinstance(key_obj, dict):
        camelot_key = str(key_obj.get("camelot") or "").strip()
        tonic = str(key_obj.get("tonic") or "").strip()
        mode = str(key_obj.get("mode") or "").strip()
        if tonic and mode:
            musical_key = f"{tonic} {mode}"

    summary = {
        "detected_bpm": detected_bpm,
        "camelot_key": camelot_key,
        "musical_key": musical_key,
    }
    with _BEAT_SUMMARY_CACHE_LOCK:
        if len(_BEAT_SUMMARY_CACHE) >= _BEAT_SUMMARY_CACHE_MAX and path not in _BEAT_SUMMARY_CACHE:
            _BEAT_SUMMARY_CACHE.clear()
        _BEAT_SUMMARY_CACHE[path] = (stat_key, summary)
    return summary


class PlaylistConflict(ValueError):
    pass


class SongNotFound(LookupError):
    pass


class PlaylistChanges(BaseModel):
    project_id: str = "default"
    fields: dict = Field(default_factory=dict)
    songs: dict[str, dict] = Field(default_factory=dict)
    previous_order: list[str] | None = None
    order: list[str] | None = None


def playlist_revision() -> tuple[int, int, int] | None:
    try:
        stat = settings.playlist_file.stat()
    except FileNotFoundError:
        return None
    return stat.st_ino, stat.st_mtime_ns, stat.st_size


def load_playlist() -> dict:
    playlist = schema.load_playlist(settings.playlist_file)
    for song in playlist.songs:
        source_media.recover_media(song)
        if song.media_source != "auto":
            asset = (song.media_by_source or {}).get(song.media_source)
            song.file_path = asset.file_path if asset else ""
            song.normalized_path = asset.normalized_path if asset else ""
    return playlist.model_dump()


def compute_playlist_revision(data: dict) -> str:
    clean = {k: v for k, v in data.items() if k != "revision"}
    songs = clean.get("songs")
    if isinstance(songs, list):
        clean["songs"] = [
            {k: v for k, v in song.items() if k not in schema.RUNTIME_SONG_FIELDS}
            if isinstance(song, dict)
            else song
            for song in songs
        ]
    canonical = json.dumps(clean, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def playlist_snapshot() -> dict:
    data = load_playlist()
    revision = compute_playlist_revision(data)
    for song in data["songs"]:
        for field in ("file", "cover", "normalized", "lyrics", "audio", "beat"):
            song[f"has_{field}"] = file_exists(song[f"{field}_path"])
        for field in ("file", "audio"):
            song[f"{field}_size_mb"] = file_size_mb(song[f"{field}_path"]) if song[f"has_{field}"] else 0
        beat_summary = _read_beat_summary(song["beat_path"]) if song["has_beat"] else _EMPTY_BEAT_SUMMARY
        song["detected_bpm"] = beat_summary["detected_bpm"]
        song["camelot_key"] = beat_summary["camelot_key"]
        song["musical_key"] = beat_summary["musical_key"]
    data["revision"] = revision
    return data


def apply_playlist_changes(current: dict, changes: PlaylistChanges) -> dict:
    songs = {song["song_id"]: song for song in current["songs"]}
    current_order = list(songs)
    order = changes.order if changes.order is not None else current_order
    if current_order != order and current_order != changes.previous_order:
        raise PlaylistConflict("曲目列表已在其他页面修改，请检查最新列表后重试")
    if len(order) != len(set(order)) or set(changes.songs) - set(order):
        raise PlaylistConflict("待保存的曲目已变更，请检查最新列表后重试")
    for song_id in order:
        fields = changes.songs.get(song_id, {})
        previous = songs.get(song_id)
        if previous is None and (changes.order is None or not {"title", "artist"} <= fields.keys()):
            raise PlaylistConflict("待保存的曲目已被移除，请检查最新列表")
        song = {**(previous or {}), **fields, "song_id": song_id}
        if previous and song["youtube_url"] != previous["youtube_url"]:
            assets = song.get("media_by_source") or {}
            video = assets.get("video_url")
            if video and video.get("source_url") is None:
                song["media_by_source"] = {
                    **assets, "video_url": {**video, "source_url": previous["youtube_url"]},
                }
        songs[song_id] = song
    fields = {key: value for key, value in changes.fields.items() if key not in ("project_id", "revision")}
    return {**current, **fields, "songs": [songs[song_id] for song_id in order]}


def patch_song(song_id: str, patch: dict, expected_revision: str | None = None) -> tuple[dict, str]:
    with playlist_lock:
        current = load_playlist()
        current_revision = compute_playlist_revision(current)
        if expected_revision is not None and expected_revision != current_revision:
            raise PlaylistConflict("歌单已在其他位置修改，请刷新后重试")
        songs = current["songs"]
        target_index = next((idx for idx, s in enumerate(songs) if s.get("song_id") == song_id), None)
        if target_index is None:
            raise SongNotFound(f"未找到曲目: {song_id}")
        previous = songs[target_index]
        clean_patch = {
            k: v for k, v in patch.items() if k not in schema.RUNTIME_SONG_FIELDS and k != "song_id"
        }
        merged = {**previous, **clean_patch, "song_id": song_id}
        if merged.get("youtube_url") != previous.get("youtube_url"):
            assets = merged.get("media_by_source") or {}
            video = assets.get("video_url")
            if isinstance(video, dict) and video.get("source_url") is None:
                merged["media_by_source"] = {
                    **assets,
                    "video_url": {**video, "source_url": previous.get("youtube_url", "")},
                }
        validated_song = schema.SongItem.model_validate(merged)
        next_songs = list(songs)
        next_songs[target_index] = validated_song.model_dump()
        updated_playlist = {**current, "songs": next_songs}
        save_playlist(updated_playlist)
        reloaded = load_playlist()
        new_revision = compute_playlist_revision(reloaded)
        updated_song = next(
            (s for s in reloaded["songs"] if s.get("song_id") == song_id),
            validated_song.model_dump(),
        )
        return updated_song, new_revision


def save_playlist(data: dict) -> None:
    clean_data = {k: v for k, v in data.items() if k != "revision"}
    model = PlaylistConfig.model_validate(clean_data)
    for song in model.songs:
        file_path = song.file_path
        if not file_path:
            continue
        resolved = download_mod.resolve_file_path(
            file_path, base_dir=str(settings.base_dir), raw_dir=str(settings.raw_dir)
        )
        if os.path.isabs(resolved) and os.path.isfile(resolved):
            song.file_path = download_mod.to_relative_path(resolved, base_dir=str(settings.base_dir))
        elif os.path.isabs(file_path):
            song.file_path = download_mod.to_relative_path(file_path, base_dir=str(settings.base_dir))
    schema.save_playlist(model, settings.playlist_file)
    try:
        revision = compute_playlist_revision(model.model_dump())
        job_store_mod.get_job_store().append_event(
            "playlist_changed",
            {"project_id": getattr(model, "project_id", "default"), "revision": revision},
        )
    except Exception:
        pass


def resolve_path(rel_or_abs: str) -> str:
    return download_mod.resolve_file_path(
        rel_or_abs, base_dir=str(settings.base_dir), raw_dir=str(settings.raw_dir)
    )


def resolve_contained_path(rel_or_abs: str, allowed_dirs: tuple[str, ...]) -> Optional[Path]:
    raw = (rel_or_abs or "").strip()
    if not raw:
        return None
    resolved = resolve_path(raw)
    if not resolved:
        return None
    candidate = Path(resolved).resolve()
    base_root = settings.base_dir.resolve()
    if not candidate.is_relative_to(base_root):
        raise ApiError(403, "禁止访问工作区目录之外的文件")
    for sub in allowed_dirs:
        allowed_root = (base_root / sub).resolve()
        if candidate.is_relative_to(allowed_root):
            return candidate
    raise ApiError(403, "禁止访问允许目录之外的文件")


def file_exists(rel_or_abs: str) -> bool:
    path = resolve_path(rel_or_abs)
    return bool(path and os.path.isfile(path))


def file_size_mb(rel_or_abs: str) -> float:
    path = resolve_path(rel_or_abs)
    if not path or not os.path.isfile(path):
        return 0.0
    try:
        return round(os.path.getsize(path) / 1024 / 1024, 2)
    except OSError:
        return 0.0


def make_song_key(song) -> tuple[str, str, str]:
    get = song.get if isinstance(song, dict) else lambda key: getattr(song, key, None)
    netease_id = str(get("netease_id") or "").strip()
    url = str(get("youtube_url") or "").strip()
    qq_id = str(get("qq_music_id") or "").strip()
    identity = (f"qq_music:{qq_id}" if qq_id else
                f"netease:{netease_id}" if netease_id else download_mod.video_identity(url))
    return (identity, str(get("title") or "").strip(), str(get("artist") or "").strip())


def resolve_song_index(
    songs: list, fallback_index: int, song_key: Optional[tuple[str, str, str]]
) -> Optional[int]:
    if not songs:
        return None
    if song_key is None:
        return fallback_index if 0 <= fallback_index < len(songs) else None
    identity, title, artist = song_key
    keys = [make_song_key(song) for song in songs]
    if 0 <= fallback_index < len(keys) and keys[fallback_index] == song_key:
        return fallback_index
    if song_key in keys:
        return keys.index(song_key)
    if identity:
        matches = [idx for idx, key in enumerate(keys) if key[0] == identity]
    else:
        matches = [idx for idx, key in enumerate(keys) if key[1:] == (title, artist)]
    return matches[0] if len(matches) == 1 else None


def _resolve_cleanable_media_file(raw_path: str, base_root: Path) -> Optional[Path]:
    rel = (raw_path or "").strip()
    if not rel or rel.startswith(("http://", "https://", "/")):
        return None
    path = (base_root / rel).resolve()
    for sub in CLEANABLE_MEDIA_DIRS:
        allowed_root = (base_root / sub).resolve()
        try:
            path.relative_to(allowed_root)
            return path
        except ValueError:
            continue
    return None


def _collect_song_media_paths(songs: list, base_root: Path, *, include_absolute: bool = False) -> set[Path]:
    paths: set[Path] = set()
    for song in songs:
        if not isinstance(song, dict):
            continue
        media_sources = song.get("media_by_source") or {}
        for assets in (song, *media_sources.values()):
            if not isinstance(assets, dict):
                continue
            for field in SONG_MEDIA_PATH_FIELDS:
                value = str(assets.get(field) or "")
                if include_absolute and os.path.isabs(value):
                    value = download_mod.resolve_file_path(
                        value, base_dir=str(base_root), raw_dir=str(base_root / "raw")
                    )
                    path = Path(value).resolve()
                    value = path.relative_to(base_root).as_posix() if path.is_relative_to(base_root) else ""
                resolved = _resolve_cleanable_media_file(value, base_root)
                if resolved is not None:
                    paths.add(resolved)
    return paths


def cleanup_unreferenced_song_files(prev_playlist: dict, next_playlist: dict) -> list[str]:
    base_root = Path(settings.playlist_file).resolve().parent
    prev_songs = prev_playlist.get("songs") or []
    next_songs = next_playlist.get("songs") or []

    candidates = _collect_song_media_paths(prev_songs, base_root)
    next_keys = {
        (str(song.get("title") or ""), str(song.get("artist") or ""))
        for song in next_songs
        if isinstance(song, dict)
    }
    for song in prev_songs:
        if not isinstance(song, dict):
            continue
        title = str(song.get("title") or "")
        artist = str(song.get("artist") or "")
        if (title, artist) in next_keys or (not title and not artist):
            continue
        song_slug = download_mod.slug(title, artist)
        for extra in (
            f"raw/{song_slug}_cover.mp4",
            f"processed/{song_slug}_norm.mp4",
            f"lyrics/{song_slug}.json",
        ):
            resolved = _resolve_cleanable_media_file(extra, base_root)
            if resolved is not None:
                candidates.add(resolved)

    return _delete_unreferenced_media(candidates, next_playlist, base_root)


def cleanup_replaced_mv(previous: schema.SourceMedia | None, new_raw: str, playlist: dict) -> list[str]:
    if previous is None:
        return []
    base_root = settings.base_dir.resolve()
    previous_raw = _resolve_cleanable_media_file(previous.file_path, base_root)
    if previous_raw is not None and previous_raw == _resolve_cleanable_media_file(new_raw, base_root):
        return []

    candidates = set()
    for value, folder in ((previous.file_path, "raw"), (previous.normalized_path, "processed")):
        path = _resolve_cleanable_media_file(value, base_root)
        if (
            path is not None
            and path.is_relative_to((base_root / folder).resolve())
            and path.suffix.lower() == ".mp4"
            and not re.search(r"_(?:cover|local)(?:_norm)?$", path.stem, re.IGNORECASE)
        ):
            candidates.add(path)
    return _delete_unreferenced_media(candidates, playlist, base_root)


def _delete_unreferenced_media(candidates: set[Path], next_playlist: dict, base_root: Path) -> list[str]:
    if not candidates:
        return []

    referenced = _collect_song_media_paths(next_playlist.get("songs") or [], base_root, include_absolute=True)
    active_id = str(next_playlist.get("project_id") or "default")
    for project_id, project_path in saved_projects().items():
        if project_id == active_id:
            continue
        try:
            project_config = schema.load_playlist(project_path).model_dump()
            referenced |= _collect_song_media_paths(project_config.get("songs") or [], base_root, include_absolute=True)
        except Exception:
            continue

    deleted: list[str] = []
    for candidate in sorted(candidates):
        if candidate in referenced or not candidate.is_file():
            continue
        try:
            candidate.unlink()
            try:
                deleted.append(candidate.relative_to(base_root).as_posix())
            except ValueError:
                deleted.append(candidate.name)
        except OSError:
            continue
    return deleted


def project_directory() -> Path:
    return settings.projects_dir


def project_path(project_id: str) -> Path:
    return project_directory() / project_id / "playlist.json"


def archived_project_path(project_id: str) -> Path:
    return project_directory() / ".trash" / f"{project_id}.json"


def saved_projects() -> dict[str, Path]:
    directory = project_directory()
    if not directory.is_dir():
        return {}
    candidates = {path.stem: path for path in directory.glob("*.json")}
    candidates.update({path.parent.name: path for path in directory.glob("*/playlist.json")})
    return {
        project_id: path
        for project_id, path in sorted(candidates.items())
        if PROJECT_ID_PATTERN.fullmatch(project_id)
        and not archived_project_path(project_id).is_file()
    }


def activate_project(config: dict) -> None:
    if tasks.busy():
        raise ApiError(409, "请等待当前任务结束再切换项目")
    current = load_playlist()
    current_id = current.get("project_id", "default")
    if not PROJECT_ID_PATTERN.fullmatch(str(current_id)):
        raise ApiError(400, "无效的项目 ID")
    schema.save_playlist(current, project_path(current_id))
    schema.save_playlist(config, settings.playlist_file)
