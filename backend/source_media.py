from pathlib import Path

from backend import download, schema
from backend.settings import settings


def current_media_source(song: schema.SongItem) -> str:
    raw = Path(song.file_path).stem
    normalized = Path(song.normalized_path).stem
    if raw.endswith("_cover") or (not raw and normalized.endswith("_cover_norm")):
        return "netease_cover"
    if raw.endswith("_local") or (not raw and normalized.endswith("_local_norm")):
        return "local"
    if song.media_source == "local":
        return "local"
    return "video_url"


def remember_media(song: schema.SongItem, source: str | None = None) -> None:
    if not (song.file_path or song.normalized_path):
        return
    assets = song.media_by_source or {}
    mode = source or current_media_source(song)
    previous = assets.get(mode)
    song.media_by_source = {
        **assets,
        mode: schema.SourceMedia(
            file_path=song.file_path,
            normalized_path=song.normalized_path,
            source_url=previous.source_url if previous and previous.file_path == song.file_path else None,
        ),
    }


def replace_media(song: schema.SongItem, source: str, path: str) -> schema.SourceMedia | None:
    remember_media(song)
    previous = (song.media_by_source or {}).get(source)
    asset = schema.SourceMedia(file_path=path, source_url=song.youtube_url if source == "video_url" else None)
    song.media_by_source = {**(song.media_by_source or {}), source: asset}
    if song.media_source in ("auto", source):
        song.file_path = path
        song.normalized_path = ""
    return previous


def _existing_path(path: str) -> bool:
    return bool(path and Path(download.resolve_file_path(
        path, base_dir=str(settings.base_dir), raw_dir=str(settings.raw_dir)
    )).is_file())


def recover_media(song: schema.SongItem) -> None:
    remember_media(song)
    assets = song.media_by_source or {}
    legacy = download.slug(song.title, song.artist)
    mv = download.media_stem(song.title, song.artist, download.video_identity(song.youtube_url))
    cover = download.song_media_stem(song)
    filenames = {
        "video_url": (mv, legacy) if song.youtube_url else (legacy,),
        "netease_cover": (f"{cover}_cover", f"{legacy}_cover"),
    }
    for source, stems in filenames.items():
        asset = assets.get(source)
        if asset and (_existing_path(asset.file_path) or _existing_path(asset.normalized_path)):
            continue
        for stem in stems:
            raw = f"raw/{stem}.mp4"
            normalized = f"processed/{stem}_norm.mp4"
            has_raw, has_norm = _existing_path(raw), _existing_path(normalized)
            if has_raw or has_norm:
                assets[source] = schema.SourceMedia(
                    file_path=raw if has_raw else "", normalized_path=normalized if has_norm else "",
                )
                break
    song.media_by_source = {
        source: schema.SourceMedia(
            file_path=asset.file_path if _existing_path(asset.file_path) else "",
            normalized_path=asset.normalized_path if _existing_path(asset.normalized_path) else "",
            source_url=asset.source_url,
        )
        for source, asset in assets.items()
    } or None
