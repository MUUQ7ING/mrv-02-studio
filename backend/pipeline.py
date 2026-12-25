from __future__ import annotations

import os
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Callable, Optional

from backend import analyze_visuals as visuals_mod
from backend import beatmap as beatmap_mod
from backend import cover_video as cover_video_mod
from backend import download as download_mod
from backend import lyrics as lyrics_mod
from backend import lyrics_sync as lyrics_sync_mod
from backend import mv_scout as mv_scout_mod
from backend import playlist_service, schema, source_media
from backend import preprocess as preprocess_mod
from backend import stems as stems_mod
from backend.settings import settings
from backend.tasks import tasks


def _same_media_file(path_a: str, path_b: str) -> bool:
    if path_a == path_b:
        return True
    if not path_a or not path_b:
        return False
    return os.path.normpath(playlist_service.resolve_path(path_a)) == os.path.normpath(
        playlist_service.resolve_path(path_b)
    )


def update_song_under_lock(
    fallback_index: int,
    song_key: Optional[tuple[str, str, str]],
    mutate: Callable[[schema.SongItem], Optional[bool]],
) -> tuple[Optional[int], Optional[schema.SongItem]]:
    with playlist_service.playlist_lock:
        latest = schema.load_playlist(settings.playlist_file)
        save_idx = playlist_service.resolve_song_index(latest.songs, fallback_index, song_key)
        if save_idx is None:
            return None, None
        latest_song = latest.songs[save_idx]
        if mutate(latest_song) is False:
            return None, None
        schema.save_playlist(latest, settings.playlist_file)
        return save_idx, latest_song


def _analyze_song_beats_safe(song: schema.SongItem, *, force: bool = False) -> None:
    try:
        beatmap_mod.analyze_song_beats(song, settings.base_dir, force=force, log_fn=tasks.log)
    except Exception as beat_error:
        tasks.log(f"节拍分析失败 ({song.title}): {beat_error}")


def _ensure_song_stems_safe(
    song: schema.SongItem,
    playlist: schema.PlaylistConfig,
    *,
    force: bool = False,
) -> None:
    if not getattr(playlist.transition, "bass_swap", False):
        return
    try:
        stems_mod.ensure_stems_for_song(song, settings.base_dir, force=force, log_fn=tasks.log)
    except Exception as stem_error:
        tasks.log(f"低频交换分轨失败 ({song.title}): {stem_error}")


def preprocess_after_download(
    index: int,
    refresh_norm: bool = True,
    song_key: Optional[tuple[str, str, str]] = None,
) -> None:
    playlist = schema.load_playlist(settings.playlist_file)
    resolved_idx = playlist_service.resolve_song_index(playlist.songs, index, song_key)
    if resolved_idx is None:
        return
    song = playlist.songs[resolved_idx]
    effective_key = song_key if song_key is not None else playlist_service.make_song_key(song)
    if refresh_norm:
        song.normalized_path = ""
        stale_norm = settings.processed_dir / preprocess_mod.normalized_video_name(song)
        if stale_norm.is_file():
            try:
                stale_norm.unlink()
            except OSError:
                pass
    preprocess_mod.preprocess_song(song, settings.base_dir, force=False, log_fn=tasks.log)

    def apply_preprocess(latest_song: schema.SongItem) -> None:
        if song.cover_url and not latest_song.cover_url:
            latest_song.cover_url = song.cover_url
        if song.cover_path:
            latest_song.cover_path = song.cover_path
        if song.normalized_path and _same_media_file(latest_song.file_path, song.file_path):
            latest_song.normalized_path = song.normalized_path
            source_media.remember_media(latest_song)

    update_song_under_lock(resolved_idx, effective_key, apply_preprocess)

    _analyze_song_beats_safe(song, force=False)
    _ensure_song_stems_safe(song, playlist, force=False)
    if song.beat_path:
        def apply_beats(latest_song: schema.SongItem) -> None:
            latest_song.beat_path = song.beat_path
            if song.bpm is not None and latest_song.bpm is None:
                latest_song.bpm = song.bpm

        update_song_under_lock(resolved_idx, effective_key, apply_beats)


def auto_search_yt_url(title: str, artist: str) -> str:
    query = download_mod.build_mv_search_query(title, artist)
    return download_mod.search_youtube(query) or ""


def _download_video(
    url: str, title: str, artist: str, quality: str, force: bool,
    progress_fn: Callable[[int], None] | None = None,
) -> Path | None:
    raw_dir = settings.raw_dir
    raw_dir.mkdir(parents=True, exist_ok=True)
    stem = download_mod.media_stem(title, artist, download_mod.video_identity(url))
    destination = raw_dir / f"{stem}.mp4"
    if not force and destination.is_file():
        return destination
    with tempfile.TemporaryDirectory(prefix=".download-", dir=raw_dir) as staging:
        output = Path(staging) / destination.name
        opts = {"progress_fn": progress_fn} if progress_fn is not None else {}
        if not download_mod.download_mv(url, str(output), quality=quality, log_fn=tasks.log, **opts):
            return None
        output.replace(destination)
    return destination


def worker_download_single(
    index: int,
    force: bool,
    quality: str,
    song_key: Optional[tuple[str, str, str]] = None,
    candidate_url: str | None = None,
    source_snapshot: tuple[str | None, str, str | None] | None = None,
) -> None:
    try:
        data = playlist_service.load_playlist()
        songs = data.get("songs", [])
        resolved_index = playlist_service.resolve_song_index(songs, index, song_key)
        if resolved_index is None:
            tasks.log("歌曲已移除或序号无效，跳过下载")
            return

        song = songs[resolved_index]
        effective_key = song_key if song_key is not None else playlist_service.make_song_key(song)
        title, artist = song.get("title", ""), song.get("artist", "")
        saved_url = (song.get("youtube_url") or "").strip()
        if source_snapshot and source_snapshot != (data.get("project_id"), saved_url, song.get("media_source")):
            tasks.log("歌曲来源已变化，跳过候选视频下载")
            return
        url = candidate_url or saved_url
        tasks.set_progress(current_song=f"{artist} - {title}", progress_percent=15)

        auto_found_url = False
        if not url:
            tasks.log(f"未指定 URL，自动搜索: {title}")
            url = auto_search_yt_url(title, artist)
            if url:
                auto_found_url = True

        if not url:
            tasks.log(f"未找到可用的下载链接: {title}")
            return

        quality = download_mod.normalize_video_quality(quality)
        quality_label = "最高画质" if quality == "best" else f"{quality}p"
        tasks.log(f"开始下载 {title} ({quality_label})...")
        progress = 15

        def report(percent: int) -> None:
            nonlocal progress
            updated = 15 + percent * 55 // 100
            if updated > progress:
                progress = updated
                tasks.set_progress(progress_percent=progress)

        out_path = _download_video(url, title, artist, quality, force, progress_fn=report)
        if out_path is not None:
            with playlist_service.playlist_lock:
                latest = playlist_service.load_playlist()
                if source_snapshot and latest.get("project_id") != source_snapshot[0]:
                    tasks.log("项目已变化，跳过绑定候选视频")
                    return
                latest_songs = latest.get("songs", [])
                target_idx = playlist_service.resolve_song_index(latest_songs, resolved_index, effective_key)
                if target_idx is None:
                    tasks.log("下载完成但歌曲已从歌单移除，跳过保存")
                    return
                target_song = latest_songs[target_idx]
                if (target_song.get("youtube_url", "").strip() != song.get("youtube_url", "").strip()
                        or target_song.get("media_source") != song.get("media_source")):
                    return
                if candidate_url or (auto_found_url and not target_song.get("youtube_url", "").strip()):
                    target_song["youtube_url"] = url
                target_model = schema.SongItem.model_validate(target_song)
                new_raw = out_path.relative_to(settings.base_dir).as_posix()
                previous_mv = source_media.replace_media(target_model, "video_url", new_raw)
                if candidate_url:
                    target_model.media_source = "video_url"
                    target_model.file_path = new_raw
                target_model.normalized_path = ""
                target_song.update(target_model.model_dump())
                playlist_service.save_playlist(latest)
                for path in playlist_service.cleanup_replaced_mv(previous_mv, new_raw, latest):
                    tasks.log(f"已清理旧 MV 素材: {path}")
            tasks.set_progress(progress_percent=75)
            tasks.log(f"下载成功: {title}")
            preprocess_after_download(target_idx, refresh_norm=True, song_key=playlist_service.make_song_key(target_song))
            tasks.set_progress(progress_percent=100)
        else:
            tasks.log(f"下载失败: {title}")
    except Exception as exc:
        tasks.log(f"下载异常: {exc}")


def worker_download_all(force: bool, quality: str) -> None:
    try:
        initial_data = playlist_service.load_playlist()
        initial_songs = initial_data.get("songs", [])
        song_keys = [(i, playlist_service.make_song_key(song)) for i, song in enumerate(initial_songs)]
        total = max(1, len(song_keys))
        bili_lock = threading.Lock()
        netease_lock = threading.Lock()
        media_slots = threading.BoundedSemaphore(settings.batch_media_limit)
        preprocess_lock = threading.Lock()
        bili_downloads = 0
        netease_downloads = 0

        def preprocess(index: int, refresh_norm: bool, key: tuple[str, str, str]) -> None:
            with preprocess_lock, media_slots:
                preprocess_after_download(index, refresh_norm=refresh_norm, song_key=key)

        raw_dir = settings.raw_dir
        raw_dir.mkdir(parents=True, exist_ok=True)

        def download_one(i: int, song_key: tuple[str, str, str]) -> None:
            nonlocal bili_downloads, netease_downloads
            current = playlist_service.load_playlist()
            current_songs = current.get("songs", [])
            target_idx = playlist_service.resolve_song_index(current_songs, i, song_key)
            if target_idx is None:
                return
            song = current_songs[target_idx]
            title, artist = song.get("title", ""), song.get("artist", "")
            existing_path = download_mod.resolve_file_path(
                song.get("file_path", ""),
                base_dir=str(settings.base_dir),
                raw_dir=str(raw_dir),
            )
            source_mode = song.get("media_source") or "auto"
            if source_mode == "auto":
                if existing_path and "_local." in os.path.basename(existing_path):
                    source_mode = "local"
                elif song.get("youtube_url", "").strip():
                    source_mode = "video_url"

            has_raw = bool(existing_path and os.path.isfile(existing_path))
            is_cover_file = bool(existing_path and Path(existing_path).name.endswith("_cover.mp4"))
            if not force and source_mode == "netease_cover":
                normalized = song.get("normalized_path") or ""
                if (
                    Path(normalized).name.endswith("_cover_norm.mp4")
                    and playlist_service.file_exists(normalized)
                ):
                    tasks.log(f"跳过已完成的封面合成: {title}")
                    return
            if not force and has_raw and (source_mode == "netease_cover") == is_cover_file:
                tasks.log(f"跳过已存在: {title}")
                preprocess(target_idx, False, song_key)
                return

            if source_mode == "local":
                if existing_path and os.path.isfile(existing_path):
                    preprocess(target_idx, False, song_key)
                else:
                    tasks.log(f"[{title}] 设为本地视频但尚未上传文件，跳过")
                return

            if source_mode == "netease_cover":
                with netease_lock:
                    if netease_downloads > 0:
                        time.sleep(1.5)
                    try:
                        playlist_model = schema.load_playlist(settings.playlist_file)
                        ne_idx = playlist_service.resolve_song_index(
                            playlist_model.songs, target_idx, song_key
                        )
                        if ne_idx is None:
                            return
                        source_song = playlist_model.songs[ne_idx]
                        with media_slots:
                            res = cover_video_mod.prepare_cover_media_for_song(
                                song=source_song,
                                base_dir=settings.base_dir,
                                mode="video",
                                quality=None,
                                force=force,
                                width=playlist_model.resolution.width,
                                height=playlist_model.resolution.height,
                                fps=min(playlist_model.fps, 30),
                                log_fn=tasks.log,
                            )
                        netease_downloads += 1
                        with playlist_service.playlist_lock:
                            latest_playlist = schema.load_playlist(settings.playlist_file)
                            save_idx = playlist_service.resolve_song_index(
                                latest_playlist.songs, ne_idx, song_key
                            )
                            if save_idx is not None:
                                latest_song = latest_playlist.songs[save_idx]
                                if latest_song.media_source != song.get("media_source"):
                                    return
                                source_media.replace_media(latest_song, "netease_cover", source_song.file_path)
                                if not latest_song.netease_id:
                                    latest_song.netease_id = source_song.netease_id
                                latest_song.cover_path = source_song.cover_path
                                latest_song.audio_path = source_song.audio_path
                                schema.save_playlist(latest_playlist, settings.playlist_file)

                        if save_idx is not None:
                            preprocess(save_idx, True, playlist_service.make_song_key(latest_song))
                        tasks.log(f"封面合成 MV [{i + 1}/{total}] {title} ({res['quality']})")
                    except Exception as netease_error:
                        netease_downloads += 1
                        tasks.log(f"封面合成 MV失败 ({title}): {netease_error}")
                    return

            auto_found_url = False
            url = song.get("youtube_url", "").strip()
            if not url:
                url = auto_search_yt_url(title, artist)
                if url:
                    auto_found_url = True

            if not url:
                tasks.log(f"未找到链接: {title}，跳过")
                return

            tasks.log(f"下载 [{i + 1}/{total}] {title}...")
            if download_mod.is_bilibili_url(url):
                with bili_lock:
                    if bili_downloads > 0:
                        tasks.log("[B站] 节流等待 2 秒以防风控...")
                        time.sleep(2.0)
                    bili_downloads += 1
                    with media_slots:
                        out_path = _download_video(url, title, artist, quality, force)
            else:
                with media_slots:
                    out_path = _download_video(url, title, artist, quality, force)

            if out_path is None:
                tasks.log(f"下载失败: {title}")
                return
            with playlist_service.playlist_lock:
                latest = playlist_service.load_playlist()
                latest_songs = latest.get("songs", [])
                save_idx = playlist_service.resolve_song_index(latest_songs, target_idx, song_key)
                if save_idx is None:
                    tasks.log(f"下载完成但歌曲已移除: {title}")
                    return
                latest_song = latest_songs[save_idx]
                if (latest_song.get("youtube_url", "").strip() != song.get("youtube_url", "").strip()
                        or latest_song.get("media_source") != song.get("media_source")):
                    return
                if auto_found_url and not latest_song.get("youtube_url", "").strip():
                    latest_song["youtube_url"] = url
                target_model = schema.SongItem.model_validate(latest_song)
                new_raw = out_path.relative_to(settings.base_dir).as_posix()
                previous_mv = source_media.replace_media(target_model, "video_url", new_raw)
                latest_song.update(target_model.model_dump())
                playlist_service.save_playlist(latest)
                for path in playlist_service.cleanup_replaced_mv(previous_mv, new_raw, latest):
                    tasks.log(f"已清理旧 MV 素材: {path}")
            tasks.log(f"下载成功: {title}")
            preprocess(save_idx, True, playlist_service.make_song_key(latest_song))

        with ThreadPoolExecutor(max_workers=settings.batch_download_workers) as executor:
            pending = {executor.submit(download_one, i, key): key for i, key in song_keys}
            for completed, future in enumerate(as_completed(pending), start=1):
                key = pending[future]
                try:
                    future.result()
                except Exception as song_error:
                    tasks.log(f"下载异常 ({key[1]}): {song_error}")
                tasks.set_progress(
                    current_song=f"已处理 {completed}/{total} 首",
                    progress_percent=int(completed * 100 / total),
                )

        tasks.set_progress(progress_percent=100)
        tasks.log("全部下载流程结束")
    except Exception as exc:
        tasks.log(f"批量下载中断: {exc}")


def worker_cover_video_single(
    index: int,
    mode: str,
    quality: Optional[str],
    force: bool,
    song_key: Optional[tuple[str, str, str]] = None,
) -> None:
    try:
        playlist = schema.load_playlist(settings.playlist_file)
        resolved_index = playlist_service.resolve_song_index(playlist.songs, index, song_key)
        if resolved_index is None:
            tasks.log("歌曲已移除或序号无效，跳过处理")
            return
        song = playlist.songs[resolved_index]
        effective_key = song_key if song_key is not None else playlist_service.make_song_key(song)
        mode_label = "封面合成 1080p MP4" if mode == "video" else "音频就绪"
        provider_label = "本地音频"
        tasks.set_progress(
            current_song=f"{provider_label}({mode_label}): {song.artist} - {song.title}",
            progress_percent=15,
        )

        previous_lyrics = song.lyrics_path
        result = None
        if mode == "audio" and not force and not song.qq_music_id and playlist_service.file_exists(song.audio_path):
            tasks.log(f"使用已有音频，检查歌词与封面: {song.title}")
            preprocess_mod.ensure_local_cover(song, settings.base_dir, size=800, force=False, log_fn=tasks.log)
        else:
            tasks.log(f"开始处理封面媒体 ({mode_label}): {song.artist} - {song.title}")
            result = cover_video_mod.prepare_cover_media_for_song(
                song=song,
                base_dir=settings.base_dir,
                mode=mode,
                quality=quality,
                force=force,
                width=playlist.resolution.width,
                height=playlist.resolution.height,
                fps=min(playlist.fps, 30),
                log_fn=tasks.log,
            )

        if mode == "audio":
            try:
                force_lyrics = not Path(previous_lyrics).is_relative_to(lyrics_mod.LOCAL_LYRICS_DIR)
                if lyrics_mod.fetch_and_save_lyrics(song, settings.base_dir, force=force_lyrics, log=tasks.log):
                    tasks.log(f"歌词已就绪: {song.title}")
                else:
                    tasks.log(f"未找到可用歌词: {song.title}")
            except Exception as lyrics_error:
                tasks.log(f"歌词同步失败 ({song.title}): {lyrics_error}")
            _analyze_song_beats_safe(song, force=force)
            _ensure_song_stems_safe(song, playlist, force=force)

        def apply_single_audio(latest_song: schema.SongItem) -> Optional[bool]:
            if song.netease_id and not latest_song.netease_id:
                latest_song.netease_id = song.netease_id
            if latest_song.netease_id and latest_song.netease_id != song.netease_id:
                return False
            if mode == "audio" and song.lyrics_path and latest_song.lyrics_path == previous_lyrics:
                latest_song.lyrics_path = song.lyrics_path
            if song.audio_path:
                latest_song.audio_path = song.audio_path
            if song.beat_path:
                latest_song.beat_path = song.beat_path
            if song.bpm is not None and latest_song.bpm is None:
                latest_song.bpm = song.bpm
            if song.cover_url and not latest_song.cover_url:
                latest_song.cover_url = song.cover_url
            if song.cover_path:
                latest_song.cover_path = song.cover_path
            if song.palette is not None and latest_song.palette is None:
                latest_song.palette = song.palette
            if mode == "video":
                if song.file_path:
                    source_media.replace_media(latest_song, "netease_cover", song.file_path)
            return True

        save_idx, latest_song = update_song_under_lock(
            resolved_index, effective_key, apply_single_audio
        )
        if save_idx is None or latest_song is None:
            tasks.log("下载完成但歌曲已从歌单移除或已变更，跳过保存")
            return
        tasks.set_progress(progress_percent=80)

        if mode == "video" and result is not None:
            if latest_song.file_path == song.file_path:
                preprocess_after_download(save_idx, refresh_norm=True, song_key=effective_key)
            tasks.log(f"{provider_label}音源 + 封面合成完成: {song.title} ({result['quality']})")
        elif result is not None:
            tasks.log(f"{provider_label}纯音频下载完成: {song.title} ({result['quality']})")
        tasks.set_progress(progress_percent=100)
    except Exception as exc:
        tasks.log(f"音源下载失败: {exc}")


def worker_cover_video_batch(
    mode: str, quality: Optional[str], force: bool, missing_only: bool
) -> None:
    try:
        initial_playlist = schema.load_playlist(settings.playlist_file)
        song_keys = [
            (i, playlist_service.make_song_key(song))
            for i, song in enumerate(initial_playlist.songs)
        ]
        total = max(1, len(song_keys))
        processed_requests = 0

        for i, song_key in song_keys:
            current = schema.load_playlist(settings.playlist_file)
            target_idx = playlist_service.resolve_song_index(current.songs, i, song_key)
            if target_idx is None:
                continue
            song = current.songs[target_idx]
            tasks.set_progress(
                current_song=f"封面合成 [{i + 1}/{len(song_keys)}] {song.title}",
                progress_percent=int((i / total) * 100),
            )

            if missing_only:
                if mode == "video" and playlist_service.file_exists(song.file_path):
                    tasks.log(f"[跳过] 已有视频素材: {song.title}")
                    continue
                if mode == "audio" and playlist_service.file_exists(song.audio_path):
                    tasks.log(f"[跳过] 已有纯音频: {song.title}")
                    continue

            if processed_requests > 0 and cover_video_mod.has_external_audio_provider():
                time.sleep(1.5)

            try:
                res = cover_video_mod.prepare_cover_media_for_song(
                    song=song,
                    base_dir=settings.base_dir,
                    mode=mode,
                    quality=quality,
                    force=force,
                    width=current.resolution.width,
                    height=current.resolution.height,
                    fps=min(current.fps, 30),
                    log_fn=tasks.log,
                )
                processed_requests += 1
                if mode == "audio":
                    _analyze_song_beats_safe(song, force=force)
                    _ensure_song_stems_safe(song, current, force=force)

                def apply_batch_audio(latest_song: schema.SongItem) -> None:
                    if song.netease_id and not latest_song.netease_id:
                        latest_song.netease_id = song.netease_id
                    if song.audio_path:
                        latest_song.audio_path = song.audio_path
                    if song.beat_path:
                        latest_song.beat_path = song.beat_path
                    if song.bpm is not None and latest_song.bpm is None:
                        latest_song.bpm = song.bpm
                    if song.cover_url and not latest_song.cover_url:
                        latest_song.cover_url = song.cover_url
                    if song.cover_path:
                        latest_song.cover_path = song.cover_path
                    if song.palette is not None and latest_song.palette is None:
                        latest_song.palette = song.palette
                    if mode == "video":
                        if song.file_path:
                            source_media.replace_media(latest_song, "netease_cover", song.file_path)

                save_idx, latest_song = update_song_under_lock(
                    target_idx, song_key, apply_batch_audio
                )
                if save_idx is None or latest_song is None:
                    tasks.log(f"下载完成但歌曲已移除: {song.title}")
                    continue
                if mode == "video" and latest_song.file_path == song.file_path:
                    preprocess_after_download(save_idx, refresh_norm=True, song_key=song_key)
                tasks.log(f"[{i + 1}/{len(song_keys)}] {song.title} ({res['quality']})")
            except Exception as song_error:
                processed_requests += 1
                tasks.log(f"封面媒体处理异常 ({song.title}): {song_error}")

        tasks.set_progress(progress_percent=100)
        tasks.log("封面媒体批量任务完成")
    except Exception as exc:
        tasks.log(f"封面媒体批量任务中断: {exc}")


def worker_preprocess(force: bool) -> None:
    try:
        initial_playlist = schema.load_playlist(settings.playlist_file)
        song_keys = [
            (i, playlist_service.make_song_key(song))
            for i, song in enumerate(initial_playlist.songs)
        ]
        total = max(1, len(song_keys))
        for i, song_key in song_keys:
            current = schema.load_playlist(settings.playlist_file)
            target_idx = playlist_service.resolve_song_index(current.songs, i, song_key)
            if target_idx is None:
                continue
            song = current.songs[target_idx]
            tasks.set_progress(
                current_song=f"预处理 [{i + 1}/{len(song_keys)}] {song.title}",
                progress_percent=int((i / total) * 100),
            )
            preprocess_mod.preprocess_song(song, settings.base_dir, force=force, log_fn=tasks.log)
            _analyze_song_beats_safe(song, force=force)
            _ensure_song_stems_safe(song, current, force=force)

            def apply_worker_preprocess(latest_song: schema.SongItem) -> None:
                if song.cover_url and not latest_song.cover_url:
                    latest_song.cover_url = song.cover_url
                if song.cover_path:
                    latest_song.cover_path = song.cover_path
                if song.normalized_path and _same_media_file(latest_song.file_path, song.file_path):
                    latest_song.normalized_path = song.normalized_path
                    source_media.remember_media(latest_song)
                if song.beat_path:
                    latest_song.beat_path = song.beat_path
                if song.bpm is not None and latest_song.bpm is None:
                    latest_song.bpm = song.bpm

            update_song_under_lock(target_idx, song_key, apply_worker_preprocess)
        tasks.set_progress(progress_percent=100)
        tasks.log("全部素材预处理 (1:1 封面 + -14 LUFS 响度统一) 完成")
    except Exception as exc:
        tasks.log(f"预处理异常: {exc}")


def worker_analyze_visuals() -> None:
    try:
        initial_playlist = schema.load_playlist(settings.playlist_file)
        song_keys = [
            (i, playlist_service.make_song_key(song))
            for i, song in enumerate(initial_playlist.songs)
        ]
        total = max(1, len(song_keys))
        for i, song_key in song_keys:
            current_playlist = schema.load_playlist(settings.playlist_file)
            target_idx = playlist_service.resolve_song_index(current_playlist.songs, i, song_key)
            if target_idx is None:
                continue
            song = current_playlist.songs[target_idx]
            tasks.set_progress(
                current_song=f"分析 {song.title}", progress_percent=int((i / total) * 100)
            )
            original_bright = dict(song.detected_bright)
            previous_lyrics = song.lyrics_path
            lyrics_mod.fetch_and_save_lyrics(song, settings.base_dir, force=False, log=tasks.log)
            preprocess_mod.ensure_local_cover(song, settings.base_dir, size=800, force=False, log_fn=tasks.log)
            summary = visuals_mod.analyze_song_visuals(song, settings.base_dir, log=tasks.log)
            with playlist_service.playlist_lock:
                latest_playlist = schema.load_playlist(settings.playlist_file)
                if getattr(latest_playlist, "project_id", "default") != getattr(current_playlist, "project_id", "default"):
                    continue
                latest_song = next((row for row in latest_playlist.songs if row.song_id == song.song_id), None)
                if latest_song is None:
                    continue
                if song.netease_id and not latest_song.netease_id:
                    latest_song.netease_id = song.netease_id
                if song.cover_url and not latest_song.cover_url:
                    latest_song.cover_url = song.cover_url
                if song.cover_path and not latest_song.cover_path:
                    latest_song.cover_path = song.cover_path
                if song.lyrics_path and latest_song.lyrics_path == previous_lyrics:
                    latest_song.lyrics_path = song.lyrics_path
                if summary or song.detected_bright != original_bright:
                    latest_song.detected_bright = song.detected_bright
                if song.palette is not None:
                    latest_song.palette = song.palette
                schema.save_playlist(latest_playlist, settings.playlist_file)
        tasks.set_progress(progress_percent=100)
        tasks.log("视觉亮度与双语歌词分析完成")
    except Exception as exc:
        tasks.log(f"视觉分析异常: {exc}")


def _format_clip_time(seconds: float) -> str:
     clamped = max(0.0, round(float(seconds), 1))
     mins = int(clamped // 60)
     rem = round(clamped - mins * 60, 1)
     if rem >= 60.0:
         mins += 1
         rem = 0.0
     if abs(rem - round(rem)) < 1e-6:
         return f"{mins}:{int(round(rem)):02d}"
     return f"{mins}:{rem:04.1f}"


def _is_default_untrimmed(song: schema.SongItem) -> bool:
    if len(song.clips) > 1:
        return False
    raw_start = song.clips[0].start if song.clips else song.start
    raw_end = song.clips[0].end if song.clips else song.end
    s_val = preprocess_mod.parse_time_str(raw_start) if raw_start else 0.0
    e_val = preprocess_mod.parse_time_str(raw_end) if raw_end else 30.0
    if s_val is None or e_val is None:
        return True
    return s_val <= 0.05 and abs(e_val - 30.0) <= 0.2 or (s_val <= 0.05 and abs(e_val - 15.0) <= 0.2)


def _pick_highlight_window(beatmap_data: dict, max_clip_sec: float = 34.0) -> Optional[tuple[str, str]]:
    highlights = beatmap_data.get("highlights") or []
    if not highlights or not isinstance(highlights, list):
        return None
    top = highlights[0]
    if not isinstance(top, dict):
        return None
    try:
        start_t = float(top["start"])
        end_t = float(top["end"])
    except (KeyError, TypeError, ValueError):
        return None
    if end_t - start_t < 6.0:
        return None
    if end_t - start_t > max_clip_sec:
        target_end = start_t + 28.0
        downbeats = [float(d) for d in (beatmap_data.get("downbeats") or []) if float(d) > start_t + 10.0]
        if downbeats:
            snapped = min(downbeats, key=lambda d: abs(d - target_end))
            if start_t + 10.0 <= snapped <= start_t + max_clip_sec + 2.0:
                end_t = snapped
            else:
                end_t = target_end
        else:
            end_t = target_end
    return _format_clip_time(start_t), _format_clip_time(end_t)


def _auto_prepare_one_song(
    index: int,
    song_key: tuple[str, str, str],
    *,
    quality: str = "1080",
    overwrite_mv: bool = False,
    overwrite_clips: bool = False,
    bili_throttle_state: Optional[dict[str, int]] = None,
) -> None:
    current = schema.load_playlist(settings.playlist_file)
    resolved_idx = playlist_service.resolve_song_index(current.songs, index, song_key)
    if resolved_idx is None:
        return
    song = current.songs[resolved_idx]
    title, artist = song.title, song.artist
    source_mode = song.media_source or "auto"
    if source_mode in ("local", "netease_cover"):
        tasks.log(f"[AI 备料] 《{title}》当前来源为 {source_mode}，跳过在线寻片，继续执行分析与对齐")
    else:
        existing_file = download_mod.resolve_file_path(
            song.file_path, base_dir=str(settings.base_dir), raw_dir=str(settings.raw_dir)
        )
        has_local_mv = bool(existing_file and os.path.isfile(existing_file))
        chosen_url = (song.youtube_url or "").strip()

        if overwrite_mv or (not chosen_url and not has_local_mv):
            tasks.log(f"[AI 备料] 正在检索并核验 MV: 《{title}》 - {artist}...")
            scout_res = mv_scout_mod.scout_candidates(
                title=title,
                artist=artist,
                platform="all",
                limit=8,
                log_fn=tasks.log,
            )
            cands = scout_res.get("candidates") or []
            best = cands[0] if cands else None
            if best and int(best.get("scout_score") or 0) >= 38:
                chosen_url = str(best.get("url") or "").strip()
                plat = str(best.get("platform") or "").upper()
                tasks.log(
                    f"[AI 备料] 《{title}》选中 [{plat} · {best.get('scout_score')}分 · {best.get('scout_tag')}] "
                    f"{best.get('title')} — {best.get('scout_reason')}"
                )
            else:
                tasks.log(f"[AI 备料] 《{title}》未找到高置信度 MV 候选，跳过视频下载")

        need_download = bool(chosen_url) and (
            overwrite_mv or not has_local_mv or chosen_url != (song.youtube_url or "").strip()
        )
        if need_download:
            if download_mod.is_bilibili_url(chosen_url) and bili_throttle_state is not None:
                if bili_throttle_state.get("count", 0) > 0:
                    time.sleep(2.0)
                bili_throttle_state["count"] = bili_throttle_state.get("count", 0) + 1
            norm_q = download_mod.normalize_video_quality(quality)
            out_path = _download_video(
                chosen_url, title, artist, norm_q, force=overwrite_mv
            )
            if out_path is not None:
                new_raw = out_path.relative_to(settings.base_dir).as_posix()

                def apply_mv(latest_song: schema.SongItem) -> None:
                    latest_song.youtube_url = chosen_url
                    latest_song.media_source = "video_url"
                    source_media.replace_media(latest_song, "video_url", new_raw)
                    latest_song.file_path = new_raw
                    latest_song.normalized_path = ""

                saved_idx, saved_song = update_song_under_lock(resolved_idx, song_key, apply_mv)
                if saved_idx is not None and saved_song is not None:
                    song_key = playlist_service.make_song_key(saved_song)
                    preprocess_after_download(saved_idx, refresh_norm=True, song_key=song_key)
            else:
                tasks.log(f"[AI 备料] 《{title}》MV 下载失败")
        elif has_local_mv:
            preprocess_after_download(resolved_idx, refresh_norm=False, song_key=song_key)

    # Refresh latest song snapshot for lyrics, visuals, DTW sync, and chorus auto-clip
    refreshed = schema.load_playlist(settings.playlist_file)
    curr_idx = playlist_service.resolve_song_index(refreshed.songs, resolved_idx, song_key)
    if curr_idx is None:
        return
    curr_song = refreshed.songs[curr_idx]
    original_bright = dict(curr_song.detected_bright)

    try:
        lyrics_mod.fetch_and_save_lyrics(curr_song, settings.base_dir, force=False, log=tasks.log)
    except Exception as lrc_err:
        tasks.log(f"[AI 备料] 《{title}》歌词拉取跳过: {lrc_err}")

    try:
        preprocess_mod.ensure_local_cover(curr_song, settings.base_dir, size=800, force=False, log_fn=tasks.log)
        visuals_mod.analyze_song_visuals(curr_song, settings.base_dir, log=tasks.log)
    except Exception as vis_err:
        tasks.log(f"[AI 备料] 《{title}》视觉分析跳过: {vis_err}")

    # Optional MV-to-studio lyrics DTW alignment when .venv-beats is installed
    synced_lyrics_offset: Optional[float] = None
    if (
        curr_song.lyrics_path
        and (curr_song.media_source or "auto") not in ("netease_cover",)
        and beatmap_mod._find_beat_this_python(settings.base_dir) is not None
    ):
        try:
            sync_res = lyrics_sync_mod.sync_song_lyrics_to_mv(
                curr_song, settings.base_dir, auto_download_audio=True, log=tasks.log
            )
            if sync_res.get("audio_path") and not curr_song.audio_path:
                curr_song.audio_path = sync_res["audio_path"]
            if "lyrics_offset" in sync_res and sync_res["lyrics_offset"] is not None:
                synced_lyrics_offset = float(sync_res["lyrics_offset"])
                curr_song.lyrics_offset = synced_lyrics_offset
        except Exception as sync_err:
            tasks.log(f"[AI 备料] 《{title}》歌词 DTW 音轨对齐跳过: {sync_err}")

    # Auto-clip chorus highlight on beat-aligned downbeats
    clip_window: Optional[tuple[str, str]] = None
    if overwrite_clips or _is_default_untrimmed(curr_song):
        beat_data: Optional[dict] = None
        if curr_song.beat_path:
            beat_file = settings.base_dir / curr_song.beat_path
            if beat_file.is_file():
                try:
                    import json as _json

                    beat_data = _json.loads(beat_file.read_text(encoding="utf-8"))
                except Exception:
                    beat_data = None
        if beat_data is None:
            try:
                beat_data = beatmap_mod.analyze_song_beats(
                    curr_song, settings.base_dir, force=False, log_fn=tasks.log
                )
            except Exception:
                beat_data = None
        if beat_data:
            clip_window = _pick_highlight_window(beat_data)

    def apply_enrichment(latest_song: schema.SongItem) -> None:
        if curr_song.netease_id and not latest_song.netease_id:
            latest_song.netease_id = curr_song.netease_id
        if curr_song.cover_url and not latest_song.cover_url:
            latest_song.cover_url = curr_song.cover_url
        if curr_song.cover_path and not latest_song.cover_path:
            latest_song.cover_path = curr_song.cover_path
        if curr_song.audio_path and not latest_song.audio_path:
            latest_song.audio_path = curr_song.audio_path
        if curr_song.lyrics_path and not latest_song.lyrics_path:
            latest_song.lyrics_path = curr_song.lyrics_path
        if synced_lyrics_offset is not None:
            latest_song.lyrics_offset = synced_lyrics_offset
        if curr_song.beat_path and not latest_song.beat_path:
            latest_song.beat_path = curr_song.beat_path
        if curr_song.bpm is not None and latest_song.bpm is None:
            latest_song.bpm = curr_song.bpm
        if curr_song.detected_bright != original_bright:
            latest_song.detected_bright = curr_song.detected_bright
        if curr_song.palette is not None and latest_song.palette is None:
            latest_song.palette = curr_song.palette
        if clip_window is not None and (overwrite_clips or _is_default_untrimmed(latest_song)):
            new_start, new_end = clip_window
            latest_song.start = new_start
            latest_song.end = new_end
            if latest_song.clips:
                latest_song.clips[0].start = new_start
                latest_song.clips[0].end = new_end

    update_song_under_lock(curr_idx, song_key, apply_enrichment)
    if clip_window is not None:
        tasks.log(f"[AI 备料] 《{title}》已自动定位副歌高潮片段: {clip_window[0]} → {clip_window[1]}")


def worker_ai_prepare_single(
    index: int,
    quality: str = "1080",
    overwrite_mv: bool = False,
    overwrite_clips: bool = False,
    song_key: Optional[tuple[str, str, str]] = None,
) -> None:
    try:
        playlist = schema.load_playlist(settings.playlist_file)
        resolved_idx = playlist_service.resolve_song_index(playlist.songs, index, song_key)
        if resolved_idx is None:
            tasks.log("[AI 备料] 歌曲已移除或序号无效")
            return
        song = playlist.songs[resolved_idx]
        eff_key = song_key if song_key is not None else playlist_service.make_song_key(song)
        tasks.set_progress(current_song=f"AI 备料 - {song.title}", progress_percent=10)
        _auto_prepare_one_song(
            resolved_idx,
            eff_key,
            quality=quality,
            overwrite_mv=overwrite_mv,
            overwrite_clips=overwrite_clips,
        )
        tasks.set_progress(progress_percent=100)
        tasks.log(f"[AI 备料] 《{song.title}》单曲备料完成")
    except Exception as exc:
        tasks.log(f"[AI 备料] 单曲备料异常: {exc}")


def worker_ai_prepare_all(
    quality: str = "1080",
    overwrite_mv: bool = False,
    overwrite_clips: bool = False,
) -> None:
    try:
        initial = schema.load_playlist(settings.playlist_file)
        song_keys = [(i, playlist_service.make_song_key(s)) for i, s in enumerate(initial.songs)]
        total = max(1, len(song_keys))
        bili_state = {"count": 0}
        tasks.log(f"[AI 备料] 启动全歌单智能备料（共 {len(song_keys)} 首：寻片 → 下载归一化 → 歌词对齐 → 高潮初剪）")
        for idx, (orig_i, s_key) in enumerate(song_keys):
            current = schema.load_playlist(settings.playlist_file)
            r_idx = playlist_service.resolve_song_index(current.songs, orig_i, s_key)
            label_title = current.songs[r_idx].title if r_idx is not None else f"#{idx + 1}"
            tasks.set_progress(
                current_song=f"AI 备料 [{idx + 1}/{len(song_keys)}] {label_title}",
                progress_percent=int((idx / total) * 100),
            )
            _auto_prepare_one_song(
                orig_i,
                s_key,
                quality=quality,
                overwrite_mv=overwrite_mv,
                overwrite_clips=overwrite_clips,
                bili_throttle_state=bili_state,
            )
        tasks.set_progress(progress_percent=100)
        tasks.log("[AI 备料] 全歌单智能备料已完成，可进入工作台试听微调")
    except Exception as exc:
        tasks.log(f"[AI 备料] 批量备料异常: {exc}")
