import shutil
from math import ceil
import json
import os
import re
import threading
import time
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urlparse

import pytest
from fastapi.testclient import TestClient

import backend.analyze_visuals as visuals_mod
import backend.cover_video as cover_video_mod
import backend.download as download_mod
import backend.lyrics as lyrics_mod
import backend.netease as netease_mod
import backend.pipeline as pipeline
import backend.playlist_service as playlist_service
import backend.preprocess as preprocess_mod
import backend.remotion_runner as remotion_runner
import backend.schema as schema_mod
import server
from backend.settings import settings
from backend.tasks import tasks
from backend.schema import RUNTIME_SONG_FIELDS


FIXTURE_MEDIA_DIR = Path(__file__).resolve().parent / "fixtures" / "media"


class _LocalAssetParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.assets = []

    def handle_starttag(self, tag, attrs):
        attr_map = {k.lower(): v for k, v in attrs if v is not None}
        tag_l = tag.lower()
        if tag_l == "script" and attr_map.get("src"):
            self.assets.append(attr_map["src"])
        elif tag_l == "link":
            rel_tokens = set((attr_map.get("rel") or "").lower().split())
            if "stylesheet" in rel_tokens and attr_map.get("href"):
                self.assets.append(attr_map["href"])


def test_static_assets_and_root_served(client):
    r_root = client.get("/")
    assert r_root.status_code == 200
    assert "MRV-02" in r_root.text
    assert r_root.headers.get("cache-control") == "no-store"

    parser = _LocalAssetParser()
    parser.feed(r_root.text)
    local_assets = []
    for asset_url in parser.assets:
        parsed = urlparse(asset_url)
        if parsed.scheme or parsed.netloc or asset_url.startswith("//"):
            continue
        local_assets.append(asset_url)

    assert len(local_assets) >= 1
    dist_built = Path(settings.web_dir, "dist", "index.html").is_file()
    if dist_built:
        static_assets = [u for u in local_assets if u.startswith("/static/")]
        assert len(static_assets) >= 1
        for asset_url in local_assets:
            r_asset = client.get(asset_url)
            assert r_asset.status_code == 200, asset_url
            assert r_asset.headers.get("cache-control") == "no-store", asset_url
    else:
        for asset_url in local_assets:
            if asset_url.startswith("/static/"):
                r_asset = client.get(asset_url)
                assert r_asset.status_code == 200, asset_url
                assert r_asset.headers.get("cache-control") == "no-store", asset_url
        r_static_index = client.get("/static/index.html")
        assert r_static_index.status_code == 200
        assert r_static_index.headers.get("cache-control") == "no-store"


def test_web_dir_fallback_and_dist_switching(client, tmp_path, monkeypatch):
    web_root = tmp_path / "web_env"
    web_root.mkdir()
    (web_root / "index.html").write_text("<html>legacy-index</html>", encoding="utf-8")
    (web_root / "legacy.js").write_text("console.log('legacy');", encoding="utf-8")
    monkeypatch.setattr(settings, "web_dir", web_root)

    r_root_legacy = client.get("/")
    assert r_root_legacy.status_code == 200
    assert "legacy-index" in r_root_legacy.text
    assert r_root_legacy.headers.get("cache-control") == "no-store"

    r_js_legacy = client.get("/static/legacy.js")
    assert r_js_legacy.status_code == 200
    assert "legacy" in r_js_legacy.text
    assert r_js_legacy.headers.get("cache-control") == "no-store"

    dist_dir = web_root / "dist"
    (dist_dir / "assets").mkdir(parents=True)
    (dist_dir / "index.html").write_text("<html>dist-index</html>", encoding="utf-8")
    (dist_dir / "assets" / "app.js").write_text("console.log('dist');", encoding="utf-8")

    r_root_dist = client.get("/")
    assert r_root_dist.status_code == 200
    assert "dist-index" in r_root_dist.text
    assert r_root_dist.headers.get("cache-control") == "no-store"

    r_js_dist = client.get("/static/assets/app.js")
    assert r_js_dist.status_code == 200
    assert "dist" in r_js_dist.text
    assert r_js_dist.headers.get("cache-control") == "no-store"

    r_traversal = client.get("/static/%2e%2e/legacy.js")
    assert r_traversal.status_code == 404


def test_lan_mode_requires_session_and_restricts_hosts_and_origins(isolated_env, monkeypatch):
    monkeypatch.setenv("MRV_LAN_HOST", "192.168.1.20")
    monkeypatch.setattr(settings, "allowed_origins", ("http://editor.local",))
    app = server.create_app()
    with TestClient(app, base_url="http://192.168.1.20") as lan:
        assert lan.get("/api/playlist").status_code == 401
        assert lan.post("/api/logs/clear").status_code == 401
        assert lan.get("/api/status", headers={"Host": "unknown.local"}).status_code == 400

        bootstrap = lan.get(app.state.lan_url, follow_redirects=False)
        assert bootstrap.status_code == 303
        assert bootstrap.headers["location"] == "/"
        assert "HttpOnly" in bootstrap.headers["set-cookie"]

        assert lan.get("/api/playlist").status_code == 200
        assert lan.post("/api/logs/clear", headers={"Origin": "http://192.168.1.20"}).status_code == 200
        allowed = lan.post("/api/logs/clear", headers={"Origin": "http://editor.local"})
        assert allowed.status_code == 200
        assert allowed.headers["access-control-allow-origin"] == "http://editor.local"
        assert lan.post("/api/logs/clear", headers={"Origin": "https://unknown.local"}).status_code == 403


def test_loopback_rejects_cross_origin_remote_clients_and_untrusted_host(client):
    assert client.post("/api/logs/clear").status_code == 200
    assert client.post("/api/logs/clear", headers={"Origin": "https://unknown.local"}).status_code == 403
    assert client.get("/api/status", headers={"Host": "unknown.local"}).status_code == 400
    with TestClient(server.app, base_url="http://127.0.0.1", client=("192.168.1.21", 50000)) as remote:
        assert remote.get("/api/status").status_code == 403


def test_playlist_runtime_flags_and_roundtrip(client):
    r = client.get("/api/playlist")
    assert r.status_code == 200
    data = r.json()
    assert len(data["songs"]) == 2

    s0, s1 = data["songs"]
    assert s0["has_file"] is True
    assert s0["has_normalized"] is True
    assert s0["has_cover"] is True
    assert s0["has_audio"] is True
    assert s0["has_lyrics"] is True
    assert s0["file_size_mb"] > 0

    assert s1["has_file"] is False
    assert s1["has_normalized"] is False
    assert s1["has_cover"] is False
    assert s1["has_lyrics"] is False

    data["output_sequence_name"] = "Updated Seq"
    data["songs"][1]["reason"] = "Great track"
    r_save = client.post("/api/playlist", json={"data": data})
    assert r_save.status_code == 200

    r2 = client.get("/api/playlist").json()
    assert r2["output_sequence_name"] == "Updated Seq"
    assert r2["songs"][1]["reason"] == "Great track"


def test_youtube_cookie_import_keeps_other_domains_out(client, isolated_env):
    bilibili = isolated_env / "cookies.txt"
    bilibili.write_text("existing Bilibili data")
    fake_cookie = (
        "# Netscape HTTP Cookie File\n"
        "#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tSESSION\tfake-test-value\n"
        ".example.com\tTRUE\t/\tTRUE\t0\tSESSION\tother-value\n"
    )
    endpoint = "/api/youtube/cookies"
    assert client.get(endpoint).json() == {"configured": False}
    upload = {"file": ("cookies.txt", fake_cookie, "text/plain")}
    assert client.post(endpoint, files=upload, headers={"Origin": "https://example.com"}).status_code == 403
    assert client.post(endpoint, files=upload).json() == {"configured": True}
    path = isolated_env / "youtube_cookies.txt"
    saved = path.read_text()
    assert "#HttpOnly_.youtube.com" in saved and "other-value" not in saved
    assert path.stat().st_mode & 0o077 == 0
    assert bilibili.read_text() == "existing Bilibili data"
    assert client.post(endpoint, files={"file": ("cookies.txt", "invalid")}).status_code == 422
    assert path.read_text() == saved


def test_media_and_audio_streaming_states(client):
    assert client.get("/api/media/0").status_code == 200
    assert client.get("/api/media/1").status_code == 404
    assert client.get("/api/media/99").status_code == 404
    assert client.get("/api/media/-1").status_code == 404

    assert client.get("/api/audio/0").status_code == 200
    assert client.get("/api/audio/1").status_code == 404
    assert client.get("/api/audio/99").status_code == 404


def test_music_links_choose_provider_from_url_and_reject_unknown_hosts(client, monkeypatch):
    from backend import qq_music

    calls = []

    def details(provider, song_id):
        calls.append((provider, song_id))
        return {"id": song_id, "title": "Song", "artist": "Artist", "album": "Album"}

    monkeypatch.setattr(netease_mod, "get_song", lambda song_id: details("netease", song_id))
    monkeypatch.setattr(qq_music, "get_song", lambda song_id: details("qq_music", song_id))
    endpoint = "/api/music/resolve"
    assert client.get(endpoint, params={"url": "https://music.163.com/#/song?id=3361165844"}).json()["provider"] == "netease"
    assert client.get(endpoint, params={"url": "https://y.qq.com/n/ryqq/songDetail/QQSong01"}).json()["provider"] == "qq_music"
    assert client.get(endpoint, params={"url": "https://music.163.com.evil.example/song?id=1"}).status_code == 422
    assert client.get(endpoint, params={"url": "https://music.163.com/#/playlist?id=1"}).status_code == 422
    assert calls == [("netease", "3361165844"), ("qq_music", "QQSong01")]


def test_netease_song_search(client, monkeypatch):
    calls = []

    def search_response(url, *, data, headers, timeout):
        calls.append(data)
        response = netease_mod.requests.Response()
        response.status_code = 200
        if data["s"] == "暂不可用":
            payload = {"code": 503}
        elif data["s"] in ("无结果", "wu jie guo"):
            payload = {"code": 200, "result": {}}
        else:
            track = {
                "id": 9007199254740993,
                "name": "曲名",
                "artists": [{"name": "歌手甲"}, {"name": "歌手乙"}],
                "album": {"name": "专辑", "picUrl": "https://p1.music.126.net/cover.jpg"},
            }
            payload = {"code": 200, "result": {"songs": [track, track, {"name": "无 ID"}]}}
            if data["s"] == "曲名 歌手甲":
                payload["result"]["songs"].append({
                    "id": 186016,
                    "name": "曲名 (翻唱版)",
                    "artists": [{"name": "翻唱歌手"}],
                    "originSongSimpleData": {
                        "songId": 10086,
                        "name": "曲名",
                        "artists": [{"name": "歌手甲"}],
                        "albumMeta": {"name": "原版专辑"},
                    },
                })
        response._content = json.dumps(payload).encode()
        return response

    monkeypatch.setattr(netease_mod.requests, "post", search_response)
    endpoint = "/api/netease/search"
    assert client.get(endpoint, params={"query": "   "}).status_code == 422
    assert calls == []
    response = client.get(endpoint, params={"query": " 曲名 歌手甲 "})
    assert response.json() == {"songs": [
        {"id": "10086", "title": "曲名", "artist": "歌手甲", "album": "原版专辑"},
        {"id": "9007199254740993", "title": "曲名", "artist": "歌手甲 / 歌手乙", "album": "专辑",
         "cover_url": "https://p1.music.126.net/cover.jpg"},
        {"id": "186016", "title": "曲名 (翻唱版)", "artist": "翻唱歌手", "album": ""},
    ]}
    assert calls[0]["s"] == "曲名 歌手甲"
    assert calls[0]["limit"] == 30
    assert client.get(endpoint, params={"query": "无结果"}).json() == {"songs": []}
    assert client.get(endpoint, params={"query": "暂不可用"}).status_code == 502


def test_netease_search_ranks_title_and_artist_matches(monkeypatch):
    monkeypatch.setattr(netease_mod, "_search_netease_tracks", lambda query, limit: [
        {"id": 1, "name": "曲名 (Live)", "artists": [{"name": "其他歌手"}]},
        {"id": 2, "name": "曲名", "artists": [{"name": "其他歌手"}]},
        {"id": 3, "name": "曲名", "ar": [{"name": "歌手甲"}], "al": {"name": "匹配专辑"}},
        {"id": 4, "name": "其他歌曲", "artists": [{"name": "歌手甲"}]},
    ])
    assert [song["id"] for song in netease_mod.search_netease_songs("曲名 歌手甲")] == ["3", "2", "4", "1"]


def test_fuzzy_music_search_uses_fallbacks_and_artist_matches():
    from backend import music_search

    tracks = [
        {"id": "wrong", "title": "晴夭", "artist": "蜂溪瑰", "album": ""},
        {"id": "live", "title": "晴天 (Live)", "artist": "周杰伦", "album": ""},
        {"id": "right", "title": "晴天", "artist": "周杰伦", "album": "叶惠美"},
        {"id": "unrelated", "title": "海盗", "artist": "蔡依林 / 周杰伦", "album": ""},
    ]
    calls = []

    def lookup(query, limit):
        calls.append((query, limit))
        return tracks if query == "周杰伦" else [tracks[0]]

    ranked = music_search.search("晴夭 周杰倫", lookup)
    assert ranked[0]["id"] == "right"
    assert calls == [("晴夭 周杰倫", 30), ("晴夭 周杰伦", 30), ("周杰伦", 30)]


@pytest.mark.parametrize(("query", "winner"), [
    ("晴天 周杰倫", "studio"),
    ("qing tian zhou jie lun", "studio"),
    ("周杰伦 晴天 Live", "live"),
    ("周杰伦 晴天 现场", "live"),
])
def test_fuzzy_music_search_handles_script_pinyin_and_explicit_versions(query, winner):
    from backend import music_search

    tracks = [
        {"id": "live", "title": "晴天 (Live)", "artist": "周杰伦", "album": ""},
        {"id": "studio", "title": "晴天", "artist": "周杰伦", "album": "叶惠美"},
        {"id": "cover", "title": "晴天 (翻唱)", "artist": "其他歌手", "album": ""},
    ]
    ranked = music_search.search(query, lambda *_: tracks)
    assert ranked[0]["id"] == winner


def test_preview_waveform_follows_normalized_media_and_handles_missing(client, seeded_playlist):
    shutil.copyfile(FIXTURE_MEDIA_DIR / "project-review.mp4", seeded_playlist / "processed" / "song_a_norm.mp4")

    response = client.get("/api/waveform/0")
    assert response.status_code == 200
    waveform = response.json()
    assert 4 < waveform["duration"] < 5
    assert waveform["bin_seconds"] == 0.02
    assert len(waveform["bins"]) == ceil(waveform["duration"] / waveform["bin_seconds"])
    assert all(-1 <= low <= high <= 1 and 0 <= rms <= max(abs(low), abs(high))
               for low, high, rms in waveform["bins"])
    assert any(rms > 0 for _, _, rms in waveform["bins"])
    assert client.get("/api/waveform/1").json() == {"duration": 0, "bin_seconds": 0.02, "bins": []}

    (seeded_playlist / "processed" / "song_a_norm.mp4").unlink()
    (seeded_playlist / "raw" / "song_a.mp4").unlink()
    assert client.get("/api/waveform/0").json()["bins"]
    assert client.get("/api/media/0").status_code == 404


def test_upload_local_media_binds_and_clears_stale_norm(client, seeded_playlist):
    video_bytes = (FIXTURE_MEDIA_DIR / "color-video.mp4").read_bytes()
    r = client.post(
        "/api/upload_media/0",
        files={"file": ("live_show.mp4", video_bytes, "video/mp4")},
    )
    assert r.status_code == 200
    payload = r.json()
    assert payload["status"] == "ok"
    assert payload["file_path"].startswith("raw/")
    assert "_local.mp4" in payload["file_path"]

    pl = client.get("/api/playlist").json()
    s0 = pl["songs"][0]
    assert s0["media_source"] == "local"
    assert s0["normalized_path"] == ""
    assert s0["has_file"] is True

    r_oob = client.post(
        "/api/upload_media/99",
        files={"file": ("x.mp4", video_bytes, "video/mp4")},
    )
    assert r_oob.status_code == 404


def test_lyrics_read_and_missing_fallback(client):
    r0 = client.get("/api/lyrics/0")
    assert r0.status_code == 200
    assert len(r0.json()["lines"]) == 2
    assert r0.json()["has_translation"] is True

    r1 = client.get("/api/lyrics/1")
    assert r1.status_code == 200
    assert r1.json()["lines"] == []

    assert client.get("/api/lyrics/99").status_code == 404


@pytest.mark.parametrize(("project_id", "content", "status"), [
    ("default", b"untimed lyrics", 400),
    ("default", b"\xffbroken", 400),
    ("default", b"[00:01]<00:01.00>Enhanced", 400),
    ("elsewhere", b"[00:01]Valid line", 409),
])
def test_rejected_local_lrc_keeps_existing_lyrics(client, project_id, content, status):
    before = client.get("/api/lyrics/0").json()
    song_id = client.get("/api/playlist").json()["songs"][0]["song_id"]
    response = client.post(
        "/api/lyrics/import/local",
        data={"project_id": project_id, "song_id": song_id},
        files={"file": ("local.lrc", content)},
    )
    assert response.status_code == status
    assert client.get("/api/lyrics/0").json() == before


@pytest.mark.parametrize("has_word_timing", [True, False])
def test_lyrics_fetch_selects_translation_for_the_available_timing(client, seeded_playlist, monkeypatch, has_word_timing):
    playlist_path = seeded_playlist / "playlist.json"
    playlist = schema_mod.load_playlist(playlist_path)
    playlist.songs[0].netease_id = "12345"
    schema_mod.save_playlist(playlist, playlist_path)

    def mock_lyrics_request(url, *, params, headers, timeout):
        assert url == "https://music.163.com/api/song/lyric"
        assert params == {"id": "12345", "lv": -1, "tv": -1, "yv": -1, "ytv": -1}
        payload = {
            "code": 200,
            "lrc": {"lyric": "[00:01.300] First\n[00:03.900] Second\n[00:06.500] Second"},
            "tlyric": {"lyric": "[00:01.300] 第一行\n[00:03.900] 第二行"},
            "ytlrc": {"lyric": "[00:02.000] 逐字译词"},
        }
        if has_word_timing:
            payload["yrc"] = {"lyric": "[2000,400](2000,400,0)First\n[4600,400](4600,400,0)Second\n[7000,400](7000,400,0)Second"}
        response = netease_mod.requests.Response()
        response.status_code = 200
        response._content = json.dumps(payload).encode("utf-8")
        return response

    monkeypatch.setattr(netease_mod.requests, "get", mock_lyrics_request)
    response = client.post("/api/lyrics/0")
    assert response.status_code == 200
    data = response.json()
    assert data["has_translation"] is True
    assert data["has_word_timing"] is has_word_timing
    expected = "逐字译词" if has_word_timing else "第一行"
    assert [row["trans"] for row in data["lines"]] == [expected, "第二行", "第二行"]
    assert client.get("/api/lyrics/0").json() == data


def test_lyrics_fetch_retries_with_lrc_only_when_combined_response_lacks_timed_lyrics(client, seeded_playlist, monkeypatch):
    playlist_path = seeded_playlist / "playlist.json"
    playlist = schema_mod.load_playlist(playlist_path)
    playlist.songs[0].netease_id = "12345"
    schema_mod.save_playlist(playlist, playlist_path)
    requests = []

    def mock_lyrics_request(url, *, params, headers, timeout):
        requests.append(params)
        lyric = "[00:00.00-1] 作词 : Credits only" if "yv" in params else "\ufeff[0:1:25] Timed line"
        response = netease_mod.requests.Response()
        response.status_code = 200
        response._content = json.dumps({"code": 200, "lrc": {"lyric": lyric}}).encode()
        return response

    monkeypatch.setattr(netease_mod.requests, "get", mock_lyrics_request)
    response = client.post("/api/lyrics/0")
    assert response.status_code == 200
    assert response.json()["has_word_timing"] is False
    assert response.json()["lines"] == [{"time": 1.25, "orig": "Timed line", "trans": ""}]
    assert requests == [
        {"id": "12345", "lv": -1, "tv": -1, "yv": -1, "ytv": -1},
        {"id": "12345", "lv": -1, "tv": -1},
    ]


def test_download_progress_hook_reports_fragments_and_throttles(monkeypatch):
    times = iter((0, 1, 2, 3))
    monkeypatch.setattr(download_mod.time, "monotonic", lambda: next(times))
    logs, percents = [], []
    hook = download_mod.download_progress_hook(logs.append, percents.append)
    for fragment in (1, 2, 4):
        hook({"status": "downloading", "fragment_index": fragment, "fragment_count": 10})
    hook({"status": "finished"})
    assert percents == [10, 40, 100]
    assert all(f"{value}%" in log for value, log in zip(percents, logs))


def test_download_format_selector_and_speed_opts(tmp_path, monkeypatch):
    assert "[height<=2160]" in download_mod.get_format_selector("2160")
    assert "res:2160" in download_mod.get_format_sort("2160")
    assert "[height<=1440]" in download_mod.get_format_selector("1440p")
    assert "res:480" in download_mod.get_format_sort("480")
    assert "[height<=" not in download_mod.get_format_selector("best")
    assert "res" in download_mod.get_format_sort("best")

    captured = {}

    def fake_retry(url, base_opts, max_attempts=2, log_fn=None):
        captured["opts"] = dict(base_opts)
        Path(base_opts["outtmpl"]).write_bytes(b"mp4-bytes")

    monkeypatch.setattr(download_mod, "_run_yt_dlp_with_retry", fake_retry)
    out = tmp_path / "video.mp4"
    ok = download_mod.download_mv("https://youtu.be/AbCdEfGhIjK", str(out), quality="1440")
    assert ok is True
    assert captured["opts"]["concurrent_fragment_downloads"] >= 4
    assert captured["opts"]["http_chunk_size"] >= 1024 * 1024
    assert "[height<=1440]" in captured["opts"]["format"]


def test_redownload_same_url_replaces_raw_and_refreshes_norm(isolated_env, monkeypatch):
    base = isolated_env
    url = "https://youtu.be/SameVideo01"
    stem = download_mod.media_stem("Song A", "Artist A", download_mod.video_identity(url))
    raw_file = base / "raw" / f"{stem}.mp4"
    norm_file = base / "processed" / f"{stem}_norm.mp4"
    raw_file.write_bytes(b"old-720p-video")
    norm_file.write_bytes(b"old-norm-video")

    playlist = {
        "output_sequence_name": "Redownload",
        "songs": [{
            "title": "Song A",
            "artist": "Artist A",
            "youtube_url": url,
            "media_source": "video_url",
            "file_path": f"raw/{stem}.mp4",
            "normalized_path": f"processed/{stem}_norm.mp4",
        }],
    }
    schema_mod.save_playlist(playlist, settings.playlist_file)

    qualities = []

    def fake_download_mv(target_url, out_path, quality="1080", log_fn=None, progress_fn=None):
        qualities.append(quality)
        Path(out_path).write_bytes(b"new-2160p-video")
        return True

    preprocessed = []

    def fake_preprocess_song(song, base_dir, force=False, log_fn=None):
        preprocessed.append((song.file_path, song.normalized_path))
        norm_file.write_bytes(b"new-norm-video")
        song.normalized_path = f"processed/{stem}_norm.mp4"

    monkeypatch.setattr(download_mod, "download_mv", fake_download_mv)
    monkeypatch.setattr(preprocess_mod, "preprocess_song", fake_preprocess_song)

    pipeline.worker_download_single(0, True, "2160")

    assert qualities == ["2160"]
    assert raw_file.read_bytes() == b"new-2160p-video"
    assert preprocessed == [(f"raw/{stem}.mp4", "")]
    assert norm_file.read_bytes() == b"new-norm-video"


def test_resolve_song_index_survives_reorder_and_deletion():
    songs = [
        {"netease_id": "101", "title": "Alpha", "artist": "A"},
        {"netease_id": "202", "title": "Beta", "artist": "B"},
        {"netease_id": "", "title": "Gamma", "artist": "C"},
    ]
    key_beta = playlist_service.make_song_key(songs[1])
    key_gamma = playlist_service.make_song_key(songs[2])

    reordered = [songs[2], songs[0], songs[1]]
    assert playlist_service.resolve_song_index(reordered, 1, key_beta) == 2
    assert playlist_service.resolve_song_index(reordered, 2, key_gamma) == 0

    deleted = [songs[0], songs[2]]
    assert playlist_service.resolve_song_index(deleted, 1, key_beta) is None


def test_single_download_queue_waits_for_exclusive_batch():
    from backend.tasks import TaskManager

    manager = TaskManager()
    release = threading.Event()
    completed = threading.Event()
    assert manager.start_exclusive(release.wait, args=(3,), label="batch")
    try:
        assert manager.enqueue("single", completed.set) == 1
        assert not completed.wait(timeout=0.1)
    finally:
        release.set()
    assert completed.wait(timeout=3)
    manager._queue.join()
    assert not manager.busy()


def test_exclusive_task_mutex_blocks_concurrent_and_recovers_on_error(client):
    gate = threading.Event()

    def failing_worker():
        gate.wait(timeout=2)
        raise RuntimeError("boom")

    started = tasks.start_exclusive(failing_worker, label="test-busy", flag="is_rendering")
    assert started is True

    r_dl = client.post("/api/download_all", json={"force": False})
    r_cv = client.post("/api/cover-video/render_all", json={})
    r_pp = client.post("/api/preprocess", json={"force": False})
    r_av = client.post("/api/analyze_visuals")
    r_rr = client.post("/api/remotion/render", json={})

    for resp, expected_code in (
        (r_dl, 400),
        (r_cv, 400),
        (r_pp, 400),
        (r_av, 409),
        (r_rr, 400),
    ):
        assert resp.status_code == expected_code
        body = resp.json()
        assert isinstance(body.get("detail"), str) and body["detail"]
        assert isinstance(body.get("message"), str) and body["message"]

    gate.set()
    deadline = time.time() + 2.0
    while time.time() < deadline:
        st = client.get("/api/status").json()
        if not st["is_rendering"] and not st["is_downloading"]:
            break
        time.sleep(0.05)

    st = client.get("/api/status").json()
    assert st["is_rendering"] is False
    assert st["is_downloading"] is False


def test_logs_clear_and_status_endpoint(client):
    tasks.log("hello-test-log")
    st = client.get("/api/status").json()
    assert any("hello-test-log" in line for line in st["logs"])

    r = client.post("/api/logs/clear")
    assert r.status_code == 200
    assert client.get("/api/status").json()["logs"] == []


def test_cover_video_status_and_local_provider(client, isolated_env, monkeypatch):
    monkeypatch.delenv(cover_video_mod.EXTERNAL_PROVIDER_ENV, raising=False)
    st = client.get("/api/cover-video/status")
    assert st.status_code == 200
    assert st.json() == {"provider": "local", "external_configured": False}

    # Removed compliance-sensitive endpoints must not be mounted
    assert client.get("/api/netease/auth/status").status_code == 404
    assert client.get("/api/netease_audio/config").status_code == 404

    # LocalAudioProvider resolves local workspace audio and rejects missing files clearly
    audio_file = isolated_env / "audio" / "local_track.mp3"
    shutil.copyfile(FIXTURE_MEDIA_DIR / "sine-audio.mp3", audio_file)
    provider = cover_video_mod.LocalAudioProvider()
    song_ok = schema_mod.SongItem(title="Local", artist="Artist", audio_path="audio/local_track.mp3")
    resolved, quality = provider.resolve_audio(song_ok, isolated_env)
    assert resolved == audio_file.resolve()
    assert quality == "mp3"

    song_missing = schema_mod.SongItem(title="Missing", artist="Artist")
    with pytest.raises(RuntimeError, match="audio_path"):
        provider.resolve_audio(song_missing, isolated_env)


def test_fetch_playlist_hydrates_truncated_tracks_beyond_ten(monkeypatch, tmp_path):
    class _FakeResp:
        def __init__(self, payload):
            self._payload = payload

        def json(self):
            return self._payload

    all_ids = [{"id": 1000 + i} for i in range(65)]
    initial_tracks = [
        {"id": 1000 + i, "name": f"Track {i}", "ar": [{"name": f"Artist {i}"}], "al": {"name": "Alb", "picUrl": ""}, "dt": 180000}
        for i in range(10)
    ]

    def fake_post(url, data=None, **kwargs):
        if "v6/playlist/detail" in url:
            return _FakeResp({"code": 200, "playlist": {"name": "65 Songs", "tracks": initial_tracks, "trackIds": all_ids}})
        if "v3/song/detail" in url:
            req_ids = [item["id"] for item in json.loads(data["c"])]
            return _FakeResp({
                "code": 200,
                "songs": [
                    {"id": tid, "name": f"Track {tid - 1000}", "ar": [{"name": f"Artist {tid - 1000}"}], "al": {"name": "Alb", "picUrl": "https://img/a.jpg"}, "dt": 210000}
                    for tid in req_ids
                ],
            })
        raise AssertionError(f"unexpected url: {url}")

    monkeypatch.setattr(netease_mod.requests, "post", fake_post)

    target = tmp_path / "playlist.json"
    assert netease_mod.import_netease_playlist("999999", output_path=target) == (65, "65 Songs")
    songs = json.loads(target.read_text(encoding="utf-8"))["songs"]
    assert len(songs) == 65
    assert songs[0]["title"] == "Track 0"
    assert songs[64]["title"] == "Track 64"
    assert songs[64]["artist"] == "Artist 64"
    assert songs[64]["album"] == "Alb"

    assert netease_mod.import_netease_playlist("999999", limit=10, output_path=target) == (10, "65 Songs")


def test_bilibili_status_and_logout_and_remotion_cancel_idle(client):
    st = client.get("/api/bilibili/status").json()
    assert st["logged_in"] is False

    assert client.post("/api/bilibili/logout").status_code == 200

    cancel = client.post("/api/remotion/cancel").json()
    assert cancel["status"] == "idle"


def test_remotion_studio_missing_dir_returns_404(client, isolated_env):
    r = client.post("/api/remotion/studio")
    assert r.status_code == 404
    body = r.json()
    assert isinstance(body.get("detail"), str) and body["detail"]
    assert isinstance(body.get("message"), str) and body["message"]


def test_remotion_studio_already_running_returns_200(client, isolated_env, monkeypatch):
    (isolated_env / "remotion").mkdir()
    monkeypatch.setattr(remotion_runner, "is_port_open", lambda port: True)

    r = client.post("/api/remotion/studio")
    assert r.status_code == 200
    assert r.json() == {"status": "running", "url": f"http://127.0.0.1:{settings.studio_port}"}


def test_remotion_studio_start_success_and_closes_log_handle(client, isolated_env, monkeypatch):
    (isolated_env / "remotion").mkdir()
    port_states = iter([False, False, True])
    monkeypatch.setattr(remotion_runner, "is_port_open", lambda port: next(port_states, True))
    monkeypatch.setattr(remotion_runner.time, "sleep", lambda _sec: None)

    captured = {}

    class FakeProc:
        def poll(self):
            return None

    def fake_popen(cmd, **kwargs):
        captured["handle"] = kwargs.get("stdout")
        return FakeProc()

    monkeypatch.setattr(remotion_runner.subprocess, "Popen", fake_popen)

    r = client.post("/api/remotion/studio")
    assert r.status_code == 200
    assert r.json() == {"status": "started", "url": f"http://127.0.0.1:{settings.studio_port}"}
    assert captured["handle"] is not None
    assert captured["handle"].closed is True
    assert settings.remotion_studio_log.is_file()
    assert not (isolated_env / "remotion" / "studio.log").exists()


def test_remotion_studio_popen_error_crash_and_timeout_close_log_handle(client, isolated_env, monkeypatch):
    (isolated_env / "remotion").mkdir()
    monkeypatch.setattr(remotion_runner, "is_port_open", lambda port: False)
    monkeypatch.setattr(remotion_runner.time, "sleep", lambda _sec: None)

    def raise_popen(cmd, **kwargs):
        raise OSError("npx unavailable")

    monkeypatch.setattr(remotion_runner.subprocess, "Popen", raise_popen)
    r_err = client.post("/api/remotion/studio")
    assert r_err.status_code == 500
    err_body = r_err.json()
    assert isinstance(err_body.get("detail"), str) and err_body["detail"]
    assert isinstance(err_body.get("message"), str) and err_body["message"]
    assert any("启动失败" in line for line in client.get("/api/status").json()["logs"])

    captured_crash = {}

    class CrashProc:
        def poll(self):
            return 1

    def crash_popen(cmd, **kwargs):
        captured_crash["handle"] = kwargs.get("stdout")
        return CrashProc()

    monkeypatch.setattr(tasks, "studio_proc", None)
    monkeypatch.setattr(remotion_runner.subprocess, "Popen", crash_popen)
    r_crash = client.post("/api/remotion/studio")
    assert r_crash.status_code == 500
    crash_body = r_crash.json()
    assert isinstance(crash_body.get("detail"), str) and crash_body["detail"]
    assert isinstance(crash_body.get("message"), str) and crash_body["message"]
    assert captured_crash["handle"].closed is True

    captured_timeout = {}

    class SlowProc:
        def poll(self):
            return None

    def timeout_popen(cmd, **kwargs):
        captured_timeout["handle"] = kwargs.get("stdout")
        return SlowProc()

    monkeypatch.setattr(tasks, "studio_proc", None)
    monkeypatch.setattr(remotion_runner.subprocess, "Popen", timeout_popen)
    r_timeout = client.post("/api/remotion/studio")
    assert r_timeout.status_code == 504
    timeout_body = r_timeout.json()
    assert isinstance(timeout_body.get("detail"), str) and timeout_body["detail"]
    assert isinstance(timeout_body.get("message"), str) and timeout_body["message"]
    assert captured_timeout["handle"].closed is True


def test_remotion_render_progress_busy_and_completion(client, seeded_playlist, monkeypatch):
    (seeded_playlist / "remotion").mkdir()
    mid_evt = threading.Event()
    finish_evt = threading.Event()
    captured = {}

    class FakeRenderProc:
        pid = 424242

        def __init__(self, out_path: Path):
            self._out_path = out_path
            self._done = False
            self.stdout = self._iter_lines()

        def _iter_lines(self):
            yield 'MRV_PROGRESS {"percent":50,"renderedFrames":2,"totalFrames":4}\n'
            mid_evt.set()
            finish_evt.wait(timeout=3.0)
            self._out_path.parent.mkdir(parents=True, exist_ok=True)
            self._out_path.write_bytes(b"fake-mp4-content")
            yield 'MRV_PROGRESS {"percent":99,"renderedFrames":4,"totalFrames":4}\n'

        def poll(self):
            return 0 if self._done else None

        def wait(self):
            self._done = True
            return 0

    def fake_popen(cmd, **kwargs):
        out_path = Path(cmd[2])
        captured["props"] = json.loads(Path(cmd[3]).read_text(encoding="utf-8"))
        assert Path(cmd[5]).is_relative_to(seeded_playlist)
        captured["out_path"] = out_path
        return FakeRenderProc(out_path)

    monkeypatch.setattr(remotion_runner.subprocess, "Popen", fake_popen)

    r_start = client.post("/api/remotion/render", json={"output_name": "smoke_out"})
    assert r_start.status_code == 200
    assert r_start.json()["status"] == "started"

    assert mid_evt.wait(timeout=3.0)
    deadline = time.time() + 3.0
    while time.time() < deadline:
        st = client.get("/api/status").json()
        if st["is_rendering"] and st["progress_percent"] == 50:
            break
        time.sleep(0.02)

    st = client.get("/api/status").json()
    assert st["is_rendering"] is True
    assert st["progress_percent"] == 50

    r_busy = client.post("/api/remotion/render", json={})
    assert r_busy.status_code == 400
    busy_body = r_busy.json()
    assert isinstance(busy_body.get("detail"), str) and busy_body["detail"]
    assert isinstance(busy_body.get("message"), str) and busy_body["message"]

    finish_evt.set()
    deadline = time.time() + 3.0
    while time.time() < deadline:
        st = client.get("/api/status").json()
        if not st["is_rendering"]:
            break
        time.sleep(0.02)

    st = client.get("/api/status").json()
    assert st["is_rendering"] is False
    assert st["progress_percent"] == 100
    assert captured["out_path"].is_file()
    assert captured["props"]["playlist"]["songs"][0]["title"] == "Song A"


def test_remotion_render_cancel_active_and_idle(client, seeded_playlist, monkeypatch):
    (seeded_playlist / "remotion").mkdir()
    started_evt = threading.Event()
    stop_evt = threading.Event()

    class CancellableRenderProc:
        pid = 525252

        def __init__(self):
            self.stdout = self._iter_lines()

        def _iter_lines(self):
            yield 'MRV_PROGRESS {"percent":10,"renderedFrames":1,"totalFrames":10}\n'
            started_evt.set()
            stop_evt.wait(timeout=3.0)

        def poll(self):
            return -15 if stop_evt.is_set() else None

        def terminate(self):
            stop_evt.set()

        def kill(self):
            stop_evt.set()

        def wait(self):
            stop_evt.wait(timeout=3.0)
            return -15

    proc_holder = {}

    def fake_popen(cmd, **kwargs):
        proc = CancellableRenderProc()
        proc_holder["proc"] = proc
        return proc

    monkeypatch.setattr(remotion_runner.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(os, "killpg", lambda pid, sig: proc_holder["proc"].terminate())

    r_start = client.post("/api/remotion/render", json={})
    assert r_start.status_code == 200
    assert started_evt.wait(timeout=3.0)

    deadline = time.time() + 3.0
    while time.time() < deadline and tasks.render_proc is None:
        time.sleep(0.02)
    assert tasks.render_proc is not None

    r_cancel = client.post("/api/remotion/cancel")
    assert r_cancel.status_code == 200
    assert r_cancel.json()["status"] == "cancelled"

    deadline = time.time() + 3.0
    while time.time() < deadline:
        st = client.get("/api/status").json()
        if not st["is_rendering"]:
            break
        time.sleep(0.02)

    st = client.get("/api/status").json()
    assert st["is_rendering"] is False
    assert any("Remotion 渲染已手动停止" in line for line in st["logs"])

    r_idle = client.post("/api/remotion/cancel")
    assert r_idle.status_code == 200
    assert r_idle.json()["status"] == "idle"


def test_post_playlist_validation_failure_and_write_error_preserve_disk_file(client, seeded_playlist, monkeypatch):
    pl_path = seeded_playlist / "playlist.json"
    orig_bytes = pl_path.read_bytes()

    invalid_payloads = [
        {"songs": [{"artist": "Only Artist"}]},
        {"fps": "bad", "songs": []},
        {"songs": [{"title": "T", "artist": "A", "media_source": "bogus"}]},
        {"songs": None},
    ]
    for payload in invalid_payloads:
        r = client.post("/api/playlist", json={"data": payload})
        assert r.status_code == 422
        body = r.json()
        assert isinstance(body.get("detail"), str) and body["detail"]
        assert isinstance(body.get("message"), str) and body["message"]
        assert pl_path.read_bytes() == orig_bytes

    def fail_save(_model, _path):
        raise OSError("disk full")

    monkeypatch.setattr(schema_mod, "save_playlist", fail_save)
    valid_payload = json.loads(orig_bytes.decode("utf-8"))
    valid_payload["output_sequence_name"] = "Should Not Persist"
    r_err = client.post("/api/playlist", json={"data": valid_payload})
    assert r_err.status_code == 500
    err_body = r_err.json()
    assert isinstance(err_body.get("detail"), str) and err_body["detail"]
    assert isinstance(err_body.get("message"), str) and err_body["message"]
    assert pl_path.read_bytes() == orig_bytes


@pytest.mark.parametrize("limit", [None, 0, 125])
def test_multiple_imported_playlists_keep_independent_projects(client, seeded_playlist, monkeypatch, limit):
    from backend.schema import save_playlist

    def import_fixture(url, *, limit, output_path):
        assert limit == payload.get("limit", 0)
        save_playlist({"output_sequence_name": url, "songs": [{"title": f"Track {url}", "artist": "Artist"}]}, output_path)
        return 1, url

    monkeypatch.setattr(netease_mod, "import_netease_playlist", import_fixture)
    payload = {"urls": ["101", "102"]}
    if limit is not None:
        payload["limit"] = limit
    result = client.post("/api/projects/import", json=payload)
    assert result.status_code == 200, result.text
    catalog = client.get("/api/projects").json()
    projects = {project["name"]: project["id"] for project in catalog["projects"]}
    assert set(projects) == {"101", "102", "Test Seq"}
    assert catalog["active"] == projects["101"]

    current = client.get("/api/playlist").json()
    current["songs"][0]["reason"] = "First project edit"
    assert client.post("/api/playlist", json={"data": current}).status_code == 200
    assert client.post(f"/api/projects/{projects['102']}/activate").status_code == 200
    assert client.get("/api/playlist").json()["songs"][0]["title"] == "Track 102"
    assert client.post("/api/playlist", json={"data": current}).status_code == 409
    assert client.post(f"/api/projects/{projects['101']}/activate").status_code == 200
    assert client.get("/api/playlist").json()["songs"][0]["reason"] == "First project edit"
    assert client.post(f"/api/projects/{projects['Test Seq']}/activate").status_code == 200
    assert client.get("/api/playlist").json()["songs"][0]["title"] == "Song A"


def test_netease_import_uses_atomic_schema_save_and_strips_runtime_fields(isolated_env, monkeypatch):
    target = isolated_env / "playlist.json"
    seed = {
        "output_sequence_name": "Existing Seq",
        "fps": 30,
        "intro": {"enabled": True, "text": "Keep me"},
        "songs": [
            {
                "title": "Old Song",
                "artist": "Old Artist",
                "has_file": True,
                "file_size_mb": 12.3,
                "has_cover": True,
                "has_audio": True,
                "audio_size_mb": 4.5,
            }
        ],
    }
    target.write_text(json.dumps(seed, ensure_ascii=False, indent=2), encoding="utf-8")

    monkeypatch.setattr(
        netease_mod,
        "fetch_playlist_data",
        lambda _pid, *, limit: {
            "name": "NetEase Imported",
            "description": "",
            "tracks": [
                {
                    "id": 9001,
                    "name": "New Track",
                    "artists": [{"name": "Artist One"}],
                    "album": {"name": None, "picUrl": None},
                    "duration": 180000,
                },
                {
                    "id": 9002,
                    "name": "Old Song",
                    "artists": [{"name": "Old Artist"}],
                    "album": {"name": "Alb", "picUrl": "https://img.test/a.jpg"},
                    "duration": 200000,
                },
            ],
        },
    )

    added, pl_name = netease_mod.import_netease_playlist(
        "3778678",
        limit=5,
        append=True,
        output_path=target,
    )
    assert added == 1
    assert pl_name == "NetEase Imported"

    persisted = json.loads(target.read_text(encoding="utf-8"))
    assert persisted["output_sequence_name"] == "Existing Seq"
    assert persisted["intro"]["enabled"] is True
    assert persisted["intro"]["text"] == "Keep me"
    assert len(persisted["songs"]) == 2
    for song in persisted["songs"]:
        for field in RUNTIME_SONG_FIELDS:
            assert field not in song
    assert list(isolated_env.glob(".*.tmp")) == []

    saved_bytes = target.read_bytes()
    monkeypatch.setattr(os, "replace", lambda _src, _dst: (_ for _ in ()).throw(OSError("replace failed")))
    with pytest.raises(OSError):
        netease_mod.import_netease_playlist(
            "3778678",
            limit=5,
            append=False,
            output_path=target,
        )
    assert target.read_bytes() == saved_bytes
    assert list(isolated_env.glob(".*.tmp")) == []


def test_batch_builds_cover_video_even_when_an_mv_already_exists(seeded_playlist, monkeypatch):
    from backend.download import slug
    from backend.schema import load_playlist, save_playlist

    path = seeded_playlist / "playlist.json"
    playlist = load_playlist(path)
    playlist.songs[0].media_source = "netease_cover"
    playlist.songs[1].media_source = "local"
    save_playlist(playlist, path)
    calls = []

    def synthesize(*, song, base_dir, mode, force, **kwargs):
        calls.append((mode, force))
        song.file_path = f"raw/{slug(song.title, song.artist)}_cover.mp4"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", base_dir / song.file_path)
        return {"quality": "flac"}

    def normalize(song, root, **kwargs):
        name = preprocess_mod.normalized_video_name(song)
        song.normalized_path = f"processed/{name}"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", root / song.normalized_path)
        return False, True

    monkeypatch.setattr(cover_video_mod, "prepare_cover_media_for_song", synthesize)
    monkeypatch.setattr(preprocess_mod, "preprocess_song", normalize)
    pipeline.worker_download_all(force=False, quality="1080")
    saved = load_playlist(path).songs[0]
    assert saved.file_path.endswith("_cover.mp4")
    assert saved.normalized_path.endswith("_cover_norm.mp4")
    assert (seeded_playlist / "raw" / "song_a.mp4").exists()

    (seeded_playlist / saved.file_path).unlink()
    pipeline.worker_download_all(force=False, quality="1080")
    assert calls == [("video", False)]


def test_worker_download_all_preserves_prior_songs_and_uses_server_base_dir(tmp_path, monkeypatch):
    import backend.download as dl_mod
    from backend.schema import PlaylistConfig, SongItem, load_playlist, save_playlist

    for d in ("raw", "processed", "covers", "lyrics", "audio", "output"):
        (tmp_path / d).mkdir(parents=True, exist_ok=True)
    wrong_base = tmp_path / "wrong_base"
    wrong_raw = wrong_base / "raw"
    wrong_raw.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(settings, "base_dir", tmp_path)
    monkeypatch.setattr(settings, "playlist_file", tmp_path / "playlist.json")
    monkeypatch.setattr(dl_mod, "BASE_DIR", str(wrong_base))
    monkeypatch.setattr(dl_mod, "RAW_DIR", str(wrong_raw))

    shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", tmp_path / "raw" / "existing_s0.mp4")
    shutil.copyfile(FIXTURE_MEDIA_DIR / "cover.png", tmp_path / "covers" / "s0.png")
    shutil.copyfile(FIXTURE_MEDIA_DIR / "cover.png", tmp_path / "covers" / "s1.png")

    pl = PlaylistConfig(
        output_sequence_name="Batch Download Isolation",
        songs=[
            SongItem(
                title="Song Zero",
                artist="Artist Zero",
                netease_id="2001",
                youtube_url="https://www.bilibili.com/video/BV1s0",
                file_path="/legacy/abs/existing_s0.mp4",
                cover_path="covers/s0.png",
                normalized_path="",
            ),
            SongItem(
                title="Song One",
                artist="Artist One",
                netease_id="2002",
                youtube_url="https://www.bilibili.com/video/BV1s1",
                file_path="",
                cover_path="covers/s1.png",
                normalized_path="",
            ),
        ],
    )
    save_playlist(pl, tmp_path / "playlist.json")

    downloaded_paths = []

    def fake_download_mv(url, out_path, quality="1080", log_fn=None, progress_fn=None):
        downloaded_paths.append(Path(out_path))
        assert Path(out_path).parent.parent == tmp_path / "raw"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", out_path)
        return True

    def fake_preprocess_song(song, project_root, force=False, log_fn=None):
        norm_name = f"{dl_mod.slug(song.title, song.artist)}_norm.mp4"
        norm_path = project_root / "processed" / norm_name
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", norm_path)
        song.normalized_path = f"processed/{norm_name}"
        return False, True

    monkeypatch.setattr(download_mod, "download_mv", fake_download_mv)
    monkeypatch.setattr(preprocess_mod, "preprocess_song", fake_preprocess_song)

    pipeline.worker_download_all(force=False, quality="1080")

    assert len(downloaded_paths) == 1
    assert re.fullmatch(r"Artist_One_Song_One--[0-9a-f]{12}\.mp4", downloaded_paths[0].name)

    saved = load_playlist(tmp_path / "playlist.json")
    assert saved.songs[0].normalized_path == "processed/Artist_Zero_Song_Zero_norm.mp4"
    assert saved.songs[0].cover_path == "covers/s0.png"
    assert saved.songs[1].file_path == f"raw/{downloaded_paths[0].name}"
    assert saved.songs[1].normalized_path == "processed/Artist_One_Song_One_norm.mp4"
    assert saved.songs[1].cover_path == "covers/s1.png"


def test_batch_download_bounds_media_work_and_keeps_same_name_sources_separate(isolated_env, monkeypatch):
    tracks = [
        schema_mod.SongItem(title="Same title", artist="Same artist", youtube_url=f"https://youtu.be/{idx:011d}")
        for idx in range(10)
    ]
    playlist = schema_mod.PlaylistConfig(songs=tracks)
    schema_mod.save_playlist(playlist, settings.playlist_file)
    guard = threading.Lock()
    active = 0
    peak = 0

    def occupy_media():
        nonlocal active, peak
        with guard:
            active += 1
            peak = max(active, peak)
        time.sleep(0.035)
        with guard:
            active -= 1

    def download(url, out_path, **kwargs):
        occupy_media()
        Path(out_path).write_text(url, encoding="utf-8")
        return True

    def preprocess(song, root, **kwargs):
        occupy_media()
        relative = "processed/" + preprocess_mod.normalized_video_name(song)
        (root / relative).write_bytes((root / song.file_path).read_bytes())
        song.normalized_path = relative
        return False, True

    monkeypatch.setattr(download_mod, "download_mv", download)
    monkeypatch.setattr(preprocess_mod, "preprocess_song", preprocess)

    timings = []
    for workers in (1, 3):
        monkeypatch.setattr(settings, "batch_download_workers", workers)
        peak = 0
        start = time.monotonic()
        pipeline.worker_download_all(force=True, quality="1080")
        timings.append(time.monotonic() - start)
        assert peak == min(workers, settings.batch_media_limit)

    saved = schema_mod.load_playlist(settings.playlist_file)
    assert len({song.file_path for song in saved.songs}) == len(tracks)
    assert len({song.normalized_path for song in saved.songs}) == len(tracks)
    for song in saved.songs:
        assert (isolated_env / song.normalized_path).read_text(encoding="utf-8") == song.youtube_url
    assert timings[1] < timings[0]
    print(f"10-track simulated media workload: {timings[0]:.2f}s serial, {timings[1]:.2f}s parallel")


@pytest.mark.parametrize("succeeds,shared", [(True, False), (False, False), (True, True)])
def test_mv_replacement_cleans_only_unreferenced_previous_mv(client, seeded_playlist, monkeypatch, succeeds, shared):
    playlist = schema_mod.load_playlist(settings.playlist_file)
    song = playlist.songs[0]
    old_raw = seeded_playlist / song.file_path
    old_norm = seeded_playlist / song.normalized_path
    cover_raw = seeded_playlist / "raw" / "song_a_cover.mp4"
    cover_norm = seeded_playlist / "processed" / "song_a_cover_norm.mp4"
    for path in (cover_raw, cover_norm):
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", path)
    if shared:
        project = playlist_service.project_path("a" * 32)
        song.file_path = str(old_raw)
        song.normalized_path = str(old_norm)
        schema_mod.save_playlist(playlist, project)
        song.file_path = old_raw.relative_to(seeded_playlist).as_posix()
        song.normalized_path = old_norm.relative_to(seeded_playlist).as_posix()
    song.media_by_source = {
        "netease_cover": schema_mod.SourceMedia(
            file_path="raw/song_a_cover.mp4", normalized_path="processed/song_a_cover_norm.mp4"
        ),
    }
    old_url = song.youtube_url
    candidate_url = "https://youtu.be/NewVideo001"
    schema_mod.save_playlist(playlist, settings.playlist_file)

    def download(url, path, **_kwargs):
        assert url == candidate_url
        current = schema_mod.load_playlist(settings.playlist_file).songs[0]
        assert current.youtube_url == old_url and (seeded_playlist / current.file_path) == old_raw
        if succeeds:
            shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", path)
        return succeeds

    monkeypatch.setattr(download_mod, "download_mv", download)
    monkeypatch.setattr(preprocess_mod, "preprocess_song", lambda *_args, **_kwargs: (False, False))
    def run_inline(_label, worker, *args):
        worker(*args)
        return 1

    monkeypatch.setattr(tasks, "enqueue", run_inline)
    response = client.post("/api/download_candidate", json={"index": 0, "candidate_url": candidate_url})
    assert response.status_code == 200
    assert response.json()["status"] == "queued"

    assert old_raw.is_file() == (not succeeds or shared)
    assert old_norm.is_file() == (not succeeds or shared)
    assert cover_raw.is_file() and cover_norm.is_file()
    updated = schema_mod.load_playlist(settings.playlist_file).songs[0]
    assert updated.youtube_url == (candidate_url if succeeds else old_url)
    if succeeds:
        assert (seeded_playlist / updated.file_path).is_file()
        assert updated.file_path != old_raw.relative_to(seeded_playlist).as_posix()
        assert updated.media_by_source["video_url"].source_url == candidate_url


def test_worker_download_single_preserves_concurrent_playlist_edits(tmp_path, monkeypatch):
    import backend.download as dl_mod
    from backend.schema import PlaylistConfig, SongItem, load_playlist, save_playlist

    for d in ("raw", "processed", "covers", "lyrics", "audio", "output"):
        (tmp_path / d).mkdir(parents=True, exist_ok=True)
    wrong_base = tmp_path / "wrong_base"
    wrong_raw = wrong_base / "raw"
    wrong_raw.mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(settings, "base_dir", tmp_path)
    monkeypatch.setattr(settings, "playlist_file", tmp_path / "playlist.json")
    monkeypatch.setattr(dl_mod, "BASE_DIR", str(wrong_base))
    monkeypatch.setattr(dl_mod, "RAW_DIR", str(wrong_raw))

    shutil.copyfile(FIXTURE_MEDIA_DIR / "cover.png", tmp_path / "covers" / "c0.png")
    pl = PlaylistConfig(
        output_sequence_name="Initial Seq",
        songs=[
            SongItem(
                title="Title Single",
                artist="Artist Single",
                netease_id="3001",
                youtube_url="https://www.bilibili.com/video/BV1c0",
                cover_path="covers/c0.png",
                reason="Before download",
            )
        ],
    )
    save_playlist(pl, tmp_path / "playlist.json")

    def fake_download_mv(url, out_path, quality="1080", log_fn=None, progress_fn=None):
        assert Path(out_path).parent.parent == tmp_path / "raw"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", out_path)
        concurrent = load_playlist(tmp_path / "playlist.json")
        concurrent.output_sequence_name = "Concurrent Edit"
        concurrent.songs[0].reason = "Edited while downloading"
        save_playlist(concurrent, tmp_path / "playlist.json")
        return True

    def fake_preprocess_song(song, project_root, force=False, log_fn=None):
        norm_name = f"{dl_mod.slug(song.title, song.artist)}_norm.mp4"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", project_root / "processed" / norm_name)
        song.normalized_path = f"processed/{norm_name}"
        return False, True

    monkeypatch.setattr(download_mod, "download_mv", fake_download_mv)
    monkeypatch.setattr(preprocess_mod, "preprocess_song", fake_preprocess_song)

    key = playlist_service.make_song_key(pl.songs[0])
    pipeline.worker_download_single(0, force=True, quality="1080", song_key=key)

    saved = load_playlist(tmp_path / "playlist.json")
    assert saved.output_sequence_name == "Concurrent Edit"
    assert saved.songs[0].reason == "Edited while downloading"
    assert re.fullmatch(r"raw/Artist_Single_Title_Single--[0-9a-f]{12}\.mp4", saved.songs[0].file_path)
    assert saved.songs[0].normalized_path == "processed/Artist_Single_Title_Single_norm.mp4"


def test_upload_media_uses_new_normalized_path_and_preserves_legacy_file(client, isolated_env):
    from backend.download import slug
    from backend.schema import PlaylistConfig, SongItem, save_playlist

    song_slug = slug("Title X", "Artist X")
    stale_norm = isolated_env / "processed" / f"{song_slug}_norm.mp4"
    shutil.copyfile(FIXTURE_MEDIA_DIR / "cover.png", isolated_env / "covers" / "x.png")
    shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", isolated_env / "raw" / "old_mv.mp4")
    stale_norm.write_bytes(b"OLD_STALE_NORM_BYTES")

    pl = PlaylistConfig(
        output_sequence_name="Upload Norm Cleanup",
        songs=[
            SongItem(
                title="Title X",
                artist="Artist X",
                netease_id="4001",
                media_source="video_url",
                file_path="raw/old_mv.mp4",
                normalized_path=f"processed/{song_slug}_norm.mp4",
                cover_path="covers/x.png",
            )
        ],
    )
    save_playlist(pl, isolated_env / "playlist.json")

    new_video_bytes = (FIXTURE_MEDIA_DIR / "project-review.mp4").read_bytes()
    r_up = client.post(
        "/api/upload_media/0",
        files={"file": ("new_local.mp4", new_video_bytes, "video/mp4")},
    )
    assert r_up.status_code == 200
    uploaded = r_up.json()["file_path"]
    assert re.fullmatch(rf"raw/{song_slug}--[0-9a-f]{{12}}_local\.mp4", uploaded)
    assert stale_norm.read_bytes() == b"OLD_STALE_NORM_BYTES"
    fresh_norm = f"processed/{Path(uploaded).stem}_norm.mp4"
    assert not (isolated_env / fresh_norm).exists()
    assert list((isolated_env / "raw").glob(".*.tmp")) == []

    r_media = client.get("/api/media/0")
    assert r_media.status_code == 200
    assert r_media.headers.get("cache-control") == "no-store"

    pipeline.worker_preprocess(force=False)

    norm_bytes = (isolated_env / fresh_norm).read_bytes()
    assert norm_bytes != b"OLD_STALE_NORM_BYTES"
    assert b"ftyp" in norm_bytes[:32]
    s0 = client.get("/api/playlist").json()["songs"][0]
    assert s0["normalized_path"] == fresh_norm
    assert s0["has_normalized"] is True


def test_worker_cover_video_batch_preserves_prior_normalized_path_and_edits(isolated_env, monkeypatch):
    from backend.download import slug
    from backend.schema import PlaylistConfig, SongItem, load_playlist, save_playlist

    pl = PlaylistConfig(
        output_sequence_name="NE Batch Initial",
        songs=[
            SongItem(
                title="Track Zero",
                artist="Art Zero",
                netease_id="5001",
                reason="Original S0 reason",
            ),
            SongItem(
                title="Track One",
                artist="Art One",
                netease_id="5002",
                reason="Original S1 reason",
            ),
        ],
    )
    save_playlist(pl, isolated_env / "playlist.json")

    monkeypatch.setattr(remotion_runner.time, "sleep", lambda _sec: None)

    def fake_download_netease(song, base_dir, mode="video", quality=None, force=True, width=1920, height=1080, fps=30, log_fn=None):
        s_slug = slug(song.title, song.artist)
        shutil.copyfile(FIXTURE_MEDIA_DIR / "sine-audio.mp3", base_dir / "audio" / f"{s_slug}.mp3")
        song.audio_path = f"audio/{s_slug}.mp3"
        if mode == "video":
            shutil.copyfile(FIXTURE_MEDIA_DIR / "cover.png", base_dir / "covers" / f"{s_slug}.png")
            shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", base_dir / "raw" / f"{s_slug}.mp4")
            song.cover_path = f"covers/{s_slug}.png"
            song.file_path = f"raw/{s_slug}.mp4"
        if song.netease_id == "5002":
            concurrent = load_playlist(isolated_env / "playlist.json")
            concurrent.output_sequence_name = "Edited During Batch"
            concurrent.songs[0].reason = "Concurrent S0 reason"
            save_playlist(concurrent, isolated_env / "playlist.json")
        return {"song_id": song.netease_id, "quality": "flac", "audio_path": song.audio_path, "video_path": song.file_path}

    def fake_preprocess_song(song, project_root, force=False, log_fn=None):
        s_slug = slug(song.title, song.artist)
        norm_rel = f"processed/{s_slug}_norm.mp4"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", project_root / norm_rel)
        song.normalized_path = norm_rel
        return False, True

    monkeypatch.setattr(cover_video_mod, "prepare_cover_media_for_song", fake_download_netease)
    monkeypatch.setattr(preprocess_mod, "preprocess_song", fake_preprocess_song)

    pipeline.worker_cover_video_batch(mode="video", quality="flac", force=False, missing_only=False)

    saved = load_playlist(isolated_env / "playlist.json")
    assert saved.output_sequence_name == "Edited During Batch"
    assert saved.songs[0].reason == "Concurrent S0 reason"
    assert saved.songs[0].file_path == f"raw/{slug('Track Zero', 'Art Zero')}.mp4"
    assert saved.songs[0].cover_path == f"covers/{slug('Track Zero', 'Art Zero')}.png"
    assert saved.songs[0].audio_path == f"audio/{slug('Track Zero', 'Art Zero')}.mp3"
    assert saved.songs[0].normalized_path == f"processed/{slug('Track Zero', 'Art Zero')}_norm.mp4"
    assert saved.songs[1].file_path == f"raw/{slug('Track One', 'Art One')}.mp4"
    assert saved.songs[1].normalized_path == f"processed/{slug('Track One', 'Art One')}_norm.mp4"


@pytest.mark.parametrize("recover_existing,lyrics_fail", [(False, False), (True, False), (False, True)])
def test_single_audio_download_syncs_lyrics_independently(seeded_playlist, monkeypatch, recover_existing, lyrics_fail):
    initial = schema_mod.load_playlist(settings.playlist_file)
    song = initial.songs[0]
    song.lyrics_path = ""
    if not recover_existing:
        song.audio_path = ""
    schema_mod.save_playlist(initial, settings.playlist_file)
    downloads = []

    def download(*, song, **_kwargs):
        downloads.append(song.netease_id)
        song.audio_path = "audio/song_a.mp3"
        return {"quality": "flac"}

    def lyrics(song, project_root, *, force, **_kwargs):
        assert song.netease_id == "1001"
        assert force is True
        if lyrics_fail:
            raise RuntimeError("lyrics unavailable")
        song.lyrics_path = "lyrics/song_a.json"
        return project_root / song.lyrics_path

    monkeypatch.setattr(cover_video_mod, "prepare_cover_media_for_song", download)
    monkeypatch.setattr(lyrics_mod, "fetch_and_save_lyrics", lyrics)
    pipeline.worker_cover_video_single(0, mode="audio", quality="flac", force=False)

    saved = schema_mod.load_playlist(settings.playlist_file).songs[0]
    assert downloads == ([] if recover_existing else ["1001"])
    assert saved.audio_path == "audio/song_a.mp3"
    assert saved.lyrics_path == ("" if lyrics_fail else "lyrics/song_a.json")


def test_worker_cover_video_single_preserves_edits_and_reresolves_on_reorder(isolated_env, monkeypatch):
    from backend.download import slug
    from backend.schema import PlaylistConfig, SongItem, load_playlist, save_playlist

    pl = PlaylistConfig(
        output_sequence_name="NE Single Initial",
        songs=[
            SongItem(
                title="Song First",
                artist="Art A",
                netease_id="6001",
                reason="First reason",
            ),
            SongItem(
                title="Song Target",
                artist="Art B",
                netease_id="6002",
                reason="Before NE single",
            ),
        ],
    )
    save_playlist(pl, isolated_env / "playlist.json")

    preprocessed_titles = []

    def fake_download_netease(song, base_dir, mode="video", quality=None, force=True, width=1920, height=1080, fps=30, log_fn=None):
        s_slug = slug(song.title, song.artist)
        shutil.copyfile(FIXTURE_MEDIA_DIR / "sine-audio.mp3", base_dir / "audio" / f"{s_slug}.mp3")
        shutil.copyfile(FIXTURE_MEDIA_DIR / "cover.png", base_dir / "covers" / f"{s_slug}.png")
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", base_dir / "raw" / f"{s_slug}.mp4")
        song.audio_path = f"audio/{s_slug}.mp3"
        song.cover_path = f"covers/{s_slug}.png"
        song.file_path = f"raw/{s_slug}.mp4"

        concurrent = load_playlist(isolated_env / "playlist.json")
        concurrent.output_sequence_name = "Reordered Seq"
        concurrent.songs = [concurrent.songs[1], concurrent.songs[0]]
        concurrent.songs[0].reason = "Edited during NE single"
        save_playlist(concurrent, isolated_env / "playlist.json")
        return {"song_id": song.netease_id, "quality": "flac", "audio_path": song.audio_path, "video_path": song.file_path}

    def fake_preprocess_song(song, project_root, force=False, log_fn=None):
        preprocessed_titles.append(song.title)
        s_slug = slug(song.title, song.artist)
        norm_rel = f"processed/{s_slug}_norm.mp4"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", project_root / norm_rel)
        song.normalized_path = norm_rel

        concurrent = load_playlist(isolated_env / "playlist.json")
        concurrent.songs[1].reason = "Edited during preprocess"
        save_playlist(concurrent, isolated_env / "playlist.json")
        return False, True

    monkeypatch.setattr(cover_video_mod, "prepare_cover_media_for_song", fake_download_netease)
    monkeypatch.setattr(preprocess_mod, "preprocess_song", fake_preprocess_song)

    key = playlist_service.make_song_key(pl.songs[1])
    pipeline.worker_cover_video_single(1, mode="video", quality="flac", force=True, song_key=key)

    assert preprocessed_titles == ["Song Target"]
    saved = load_playlist(isolated_env / "playlist.json")
    assert saved.output_sequence_name == "Reordered Seq"
    assert saved.songs[0].title == "Song Target"
    assert saved.songs[0].reason == "Edited during NE single"
    assert saved.songs[0].file_path == f"raw/{slug('Song Target', 'Art B')}.mp4"
    assert saved.songs[0].normalized_path == f"processed/{slug('Song Target', 'Art B')}_norm.mp4"
    assert saved.songs[1].title == "Song First"
    assert saved.songs[1].reason == "Edited during preprocess"
    assert saved.songs[1].normalized_path == ""


def test_worker_preprocess_preserves_concurrent_playlist_edits(isolated_env, monkeypatch):
    from backend.download import slug
    from backend.schema import PlaylistConfig, SongItem, load_playlist, save_playlist

    pl = PlaylistConfig(
        output_sequence_name="Prep Initial",
        songs=[
            SongItem(title="Prep Zero", artist="Art P0", netease_id="7001", reason="Initial P0"),
            SongItem(title="Prep One", artist="Art P1", netease_id="7002", start="0:00", end="0:10"),
        ],
    )
    save_playlist(pl, isolated_env / "playlist.json")

    def fake_preprocess_song(song, project_root, force=False, log_fn=None):
        s_slug = slug(song.title, song.artist)
        song.cover_path = f"covers/{s_slug}.png"
        song.normalized_path = f"processed/{s_slug}_norm.mp4"
        if song.netease_id == "7001":
            concurrent = load_playlist(isolated_env / "playlist.json")
            concurrent.output_sequence_name = "Concurrent Prep Seq"
            concurrent.songs[0].reason = "Updated during prep"
            concurrent.songs[1].start = "0:03.0"
            save_playlist(concurrent, isolated_env / "playlist.json")
        return True, True

    monkeypatch.setattr(preprocess_mod, "preprocess_song", fake_preprocess_song)

    pipeline.worker_preprocess(force=False)

    saved = load_playlist(isolated_env / "playlist.json")
    assert saved.output_sequence_name == "Concurrent Prep Seq"
    assert saved.songs[0].reason == "Updated during prep"
    assert saved.songs[0].cover_path == f"covers/{slug('Prep Zero', 'Art P0')}.png"
    assert saved.songs[0].normalized_path == f"processed/{slug('Prep Zero', 'Art P0')}_norm.mp4"
    assert saved.songs[1].start == "0:03.0"
    assert saved.songs[1].normalized_path == f"processed/{slug('Prep One', 'Art P1')}_norm.mp4"


def test_worker_analyze_visuals_preserves_concurrent_playlist_edits(isolated_env, monkeypatch):
    from backend.download import slug
    from backend.schema import PlaylistConfig, SongItem, load_playlist, save_playlist

    pl = PlaylistConfig(
        output_sequence_name="Visual Initial",
        songs=[
            SongItem(title="Vis Zero", artist="Art V0", netease_id="8001", reason="Initial V0", start="0:00", end="0:12"),
            SongItem(title="Vis One", artist="Art V1", netease_id="8002", reason="Initial V1"),
        ],
    )
    save_playlist(pl, isolated_env / "playlist.json")

    def fake_fetch_lyrics(song, project_root, force=False, log=None):
        s_slug = slug(song.title, song.artist)
        lyrics_rel = f"lyrics/{s_slug}.json"
        (project_root / lyrics_rel).write_text("{}", encoding="utf-8")
        song.lyrics_path = lyrics_rel
        return project_root / lyrics_rel

    def fake_analyze_visuals(song, project_root, log=None):
        bright = {"index": True, "reason": False, "bottom": True}
        song.detected_bright = bright
        if song.netease_id == "8001":
            concurrent = load_playlist(isolated_env / "playlist.json")
            concurrent.output_sequence_name = "Concurrent Visual Seq"
            concurrent.songs[0].reason = "Updated during visuals"
            concurrent.songs[0].start = "0:04.5"
            save_playlist(concurrent, isolated_env / "playlist.json")
        return {"title": song.title, "bright": bright, "is_static": False, "mad": 5.0}

    monkeypatch.setattr(lyrics_mod, "fetch_and_save_lyrics", fake_fetch_lyrics)
    monkeypatch.setattr(visuals_mod, "analyze_song_visuals", fake_analyze_visuals)

    pipeline.worker_analyze_visuals()

    saved = load_playlist(isolated_env / "playlist.json")
    assert saved.output_sequence_name == "Concurrent Visual Seq"
    assert saved.songs[0].reason == "Updated during visuals"
    assert saved.songs[0].start == "0:04.5"
    assert saved.songs[0].lyrics_path == f"lyrics/{slug('Vis Zero', 'Art V0')}.json"
    assert saved.songs[0].detected_bright == {"index": True, "reason": False, "bottom": True}
    assert saved.songs[1].lyrics_path == f"lyrics/{slug('Vis One', 'Art V1')}.json"
    assert saved.songs[1].detected_bright == {"index": True, "reason": False, "bottom": True}


def test_delete_song_cleans_unreferenced_media_and_keeps_shared_files(client, isolated_env):
    from backend.download import slug
    from backend.schema import PlaylistConfig, SongItem, save_playlist

    s_del_slug = slug("Del Track", "Del Artist")
    raw_mv = isolated_env / "raw" / f"{s_del_slug}.mp4"
    cover_mv = isolated_env / "raw" / f"{s_del_slug}_cover.mp4"
    norm_mv = isolated_env / "processed" / f"{s_del_slug}_norm.mp4"
    audio_f = isolated_env / "audio" / f"{s_del_slug}.m4a"
    lyrics_f = isolated_env / "lyrics" / f"{s_del_slug}.json"
    shared_cover = isolated_env / "covers" / "shared_cover.png"

    for p in (raw_mv, cover_mv, norm_mv, audio_f, lyrics_f, shared_cover):
        p.write_bytes(b"test")

    other_proj_dir = isolated_env / "playlist_projects" / "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
    other_proj_dir.mkdir(parents=True, exist_ok=True)
    save_playlist(
        PlaylistConfig(
            project_id="bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            output_sequence_name="Other Project",
            songs=[
                SongItem(
                    title="Other Song",
                    artist="Other Artist",
                    cover_path="covers/shared_cover.png",
                )
            ],
        ),
        other_proj_dir / "playlist.json",
    )

    pl = PlaylistConfig(
        output_sequence_name="Delete Cleanup Test",
        songs=[
            SongItem(
                title="Del Track",
                artist="Del Artist",
                file_path=f"raw/{s_del_slug}.mp4",
                normalized_path=f"processed/{s_del_slug}_norm.mp4",
                audio_path=f"audio/{s_del_slug}.m4a",
                cover_path="covers/shared_cover.png",
                lyrics_path=f"lyrics/{s_del_slug}.json",
            )
        ],
    )
    save_playlist(pl, isolated_env / "playlist.json")

    updated = pl.model_dump()
    updated["songs"] = []
    res = client.post("/api/playlist", json={"data": updated, "cleanup_removed": True})
    assert res.status_code == 200
    body = res.json()
    deleted = set(body.get("deleted_files") or [])
    assert f"raw/{s_del_slug}.mp4" in deleted
    assert f"raw/{s_del_slug}_cover.mp4" in deleted
    assert f"processed/{s_del_slug}_norm.mp4" in deleted
    assert f"audio/{s_del_slug}.m4a" in deleted
    assert f"lyrics/{s_del_slug}.json" in deleted
    assert not raw_mv.exists()
    assert not cover_mv.exists()
    assert not norm_mv.exists()
    assert not audio_f.exists()
    assert not lyrics_f.exists()
    assert shared_cover.exists()


def test_playlist_changes_merge_stale_trim_after_video_binding(client):
    original = client.get("/api/playlist").json()["songs"][0]
    song_id = original["song_id"]
    new_url = "https://youtu.be/NewVideo001"
    for fields in ({"youtube_url": new_url}, {"start": "0:01.1"}):
        response = client.post("/api/playlist", json={"changes": {"songs": {song_id: fields}}})
        assert response.status_code == 200, response.text
    song = client.get("/api/playlist").json()["songs"][0]
    assert song["start"] == "0:01.1"
    assert song["youtube_url"] == new_url
    assert song["media_by_source"]["video_url"]["source_url"] == original["youtube_url"]


def test_playlist_revision_get_post_and_conflict(client, seeded_playlist):
    snap0 = client.get("/api/playlist").json()
    rev0 = snap0["revision"]
    assert isinstance(rev0, str) and re.fullmatch(r"[0-9a-f]{16}", rev0)

    snap0["output_sequence_name"] = "Revision Seq 1"
    r_save = client.post("/api/playlist", json={"data": snap0, "expected_revision": rev0})
    assert r_save.status_code == 200
    rev1 = r_save.json()["revision"]
    assert isinstance(rev1, str) and re.fullmatch(r"[0-9a-f]{16}", rev1)
    assert rev1 != rev0

    snap1 = client.get("/api/playlist").json()
    assert snap1["revision"] == rev1
    assert snap1["output_sequence_name"] == "Revision Seq 1"
    disk_data = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert "revision" not in disk_data

    r_conflict = client.post(
        "/api/playlist",
        json={"changes": {"fields": {"output_sequence_name": "Stale Write"}}, "expected_revision": rev0},
    )
    assert r_conflict.status_code == 409
    assert client.get("/api/playlist").json()["output_sequence_name"] == "Revision Seq 1"


def test_patch_song_persist_missing_conflict_and_validation(client, seeded_playlist):
    snap0 = client.get("/api/playlist").json()
    rev0 = snap0["revision"]
    song_id = snap0["songs"][0]["song_id"]

    r_ok = client.patch(
        f"/api/songs/{song_id}",
        json={"patch": {"reason": "Patched reason", "audio_fade_in": 1.5}, "expected_revision": rev0},
    )
    assert r_ok.status_code == 200
    body = r_ok.json()
    assert body["status"] == "ok"
    assert body["song"]["song_id"] == song_id
    assert body["song"]["reason"] == "Patched reason"
    assert body["song"]["audio_fade_in"] == 1.5
    rev1 = body["revision"]
    assert isinstance(rev1, str) and re.fullmatch(r"[0-9a-f]{16}", rev1)
    assert rev1 != rev0

    snap1 = client.get("/api/playlist").json()
    assert snap1["revision"] == rev1
    assert snap1["songs"][0]["reason"] == "Patched reason"
    assert snap1["songs"][0]["audio_fade_in"] == 1.5
    disk_data = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert "revision" not in disk_data

    r_conflict = client.patch(
        f"/api/songs/{song_id}",
        json={"patch": {"reason": "Stale patch"}, "expected_revision": rev0},
    )
    assert r_conflict.status_code == 409
    assert client.get("/api/playlist").json()["songs"][0]["reason"] == "Patched reason"

    r_missing = client.patch(
        "/api/songs/nonexistent-song-id",
        json={"patch": {"reason": "Missing"}, "expected_revision": rev1},
    )
    assert r_missing.status_code == 404

    r_invalid = client.patch(
        f"/api/songs/{song_id}",
        json={"patch": {"audio_fade_in": -5, "media_source": "invalid_mode"}, "expected_revision": rev1},
    )
    assert r_invalid.status_code == 422
    assert client.get("/api/playlist").json()["songs"][0]["audio_fade_in"] == 1.5


def test_task_publish_ignores_closed_loop_and_prunes_subscriber():
    import asyncio

    class ClosedLoop:
        def call_soon_threadsafe(self, *_args):
            raise RuntimeError("Event loop is closed")

    q: asyncio.Queue = asyncio.Queue()
    with tasks.lock:
        tasks._subscribers[q] = ClosedLoop()
    tasks.publish()
    with tasks.lock:
        assert q not in tasks._subscribers


def test_remotion_shutdown_processes_and_concurrent_studio_guard(isolated_env, monkeypatch):
    (isolated_env / "remotion").mkdir()
    popen_calls = []

    class FakeProc:
        pid = 999999

        def __init__(self):
            self.terminated = False
            self.killed = False
            self._alive = True

        def poll(self):
            return None if self._alive else 0

        def terminate(self):
            self.terminated = True
            self._alive = False

        def wait(self, timeout=None):
            return 0

        def kill(self):
            self.killed = True
            self._alive = False

    def fake_popen(cmd, **kwargs):
        proc = FakeProc()
        popen_calls.append(proc)
        time.sleep(0.05)
        return proc

    monkeypatch.setattr(remotion_runner.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(remotion_runner.time, "sleep", lambda _s: None)
    monkeypatch.setattr(remotion_runner, "is_port_open", lambda _p: len(popen_calls) > 0)

    from concurrent.futures import ThreadPoolExecutor

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(remotion_runner.start_studio)
        f2 = pool.submit(remotion_runner.start_studio)
        r1, r2 = f1.result(), f2.result()

    assert len(popen_calls) == 1
    assert r1["status"] in ("started", "running")
    assert r2["status"] in ("started", "running")

    render_proc = FakeProc()
    with tasks.lock:
        tasks.render_proc = render_proc
    remotion_runner.shutdown_processes()
    assert popen_calls[0].terminated is True
    assert render_proc.terminated is True
    assert tasks.studio_proc is None
    assert tasks.render_proc is None
    assert tasks.render_cancelled is True


def test_activate_project_busy_returns_api_error_shape(client, seeded_playlist):
    with tasks.lock:
        tasks.state["is_downloading"] = True
    try:
        r = client.post("/api/projects", json={"name": "Blocked Project", "duplicate": False})
        assert r.status_code == 409
        body = r.json()
        assert body["detail"] == body["message"]
        assert "请等待当前任务结束" in body["message"]
    finally:
        tasks.reset()


def test_cors_preflight_allows_patch(isolated_env, monkeypatch):
    monkeypatch.setattr(settings, "allowed_origins", frozenset({"http://localhost:5173"}))
    with TestClient(
        server.create_app(), base_url="http://127.0.0.1", client=("127.0.0.1", 50000)
    ) as cors_client:
        r = cors_client.options(
            "/api/songs/test-id",
            headers={
                "Origin": "http://localhost:5173",
                "Access-Control-Request-Method": "PATCH",
            },
        )
        assert r.status_code == 200
        assert "PATCH" in r.headers.get("access-control-allow-methods", "")


def test_media_audio_lyrics_enforce_base_dir_and_subdir_containment(client, seeded_playlist):
    outside = seeded_playlist.parent / "secret.txt"
    outside.write_text("top-secret", encoding="utf-8")

    pl = schema_mod.load_playlist(seeded_playlist / "playlist.json")
    pl.songs[0].file_path = str(outside)
    pl.songs[0].normalized_path = ""
    pl.songs[0].audio_path = "../../etc/passwd"
    pl.songs[0].lyrics_path = "playlist.json"
    schema_mod.save_playlist(pl, seeded_playlist / "playlist.json")

    assert client.get("/api/media/0").status_code == 403
    assert client.get("/api/audio/0").status_code == 403
    assert client.get("/api/lyrics/0").status_code == 403


def test_netease_shortlink_strict_hostname_and_cover_url_ssrf_guard(tmp_path, monkeypatch):
    from backend import netease as netease_mod

    head_called = []

    def fake_head(url, **kwargs):
        head_called.append(url)
        raise AssertionError("Should not follow non-allowlisted host")

    monkeypatch.setattr(netease_mod.requests, "head", fake_head)
    assert netease_mod.extract_playlist_id("https://evil.com/163cn.tv/playlist?id=999") == "999"
    assert head_called == []

    get_called = []
    monkeypatch.setattr(preprocess_mod.requests, "get", lambda *a, **kw: get_called.append((a, kw)))
    for bad_url in (
        "file:///etc/passwd",
        "http://127.0.0.1/cover.png",
        "http://localhost:8000/cover.png",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/internal.png",
    ):
        song = schema_mod.SongItem(title="T", artist="A", cover_url=bad_url)
        assert preprocess_mod.fetch_netease_cover(song, tmp_path / "cover.png", force=True) is None
    assert get_called == []


def test_bilibili_wbi_cache_qr_cleanup_and_atomic_0600_writes(tmp_path, monkeypatch):
    import requests
    from backend import bilibili as bilibili_mod

    bilibili_mod._invalidate_wbi_cache()
    calls = {"nav": 0, "spi": 0, "search": 0}

    class FakeResp:
        def __init__(self, payload):
            self._payload = payload

        def json(self):
            return self._payload

    class FakeSession:
        def __init__(self):
            self.cookies = requests.cookies.RequestsCookieJar()
            self.closed = False

        def __enter__(self):
            return self

        def __exit__(self, *args):
            self.close()

        def close(self):
            self.closed = True

        def get(self, url, **kwargs):
            if "web-interface/nav" in url:
                calls["nav"] += 1
                return FakeResp({
                    "data": {
                        "wbi_img": {
                            "img_url": "https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png",
                            "sub_url": "https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png",
                        }
                    }
                })
            if "finger/spi" in url:
                calls["spi"] += 1
                self.cookies.set("buvid3", "test-buvid", domain=".bilibili.com")
                return FakeResp({"code": 0})
            if "wbi/search/type" in url:
                calls["search"] += 1
                return FakeResp({"code": 0, "data": {"result": [{"bvid": "BV1xx", "title": "<em>Hit</em>"}]}})
            raise AssertionError(url)

    monkeypatch.setattr(bilibili_mod.requests, "Session", FakeSession)
    first = bilibili_mod.search_bilibili("test", limit=2)
    second = bilibili_mod.search_bilibili("test2", limit=2)
    assert len(first) == 1 and first[0]["title"] == "Hit"
    assert len(second) == 1
    assert calls["nav"] == 1
    assert calls["spi"] == 1
    assert calls["search"] == 2

    stale_session = FakeSession()
    with bilibili_mod._QR_SESSIONS_LOCK:
        bilibili_mod._QR_SESSIONS["expired-key"] = (0.0, stale_session)
    bilibili_mod._cleanup_expired_qr_sessions()
    assert stale_session.closed is True

    jar = requests.cookies.RequestsCookieJar()
    jar.set("SESSDATA", "secret", domain=".bilibili.com")
    cookie_file = tmp_path / "cookies.txt"
    bilibili_mod.save_netscape_cookies(jar, str(cookie_file))
    assert cookie_file.is_file()
    if os.name != "nt":
        assert cookie_file.stat().st_mode & 0o077 == 0


def test_single_pass_sample_clip_frames_and_missing_ffmpeg_flac_guard(tmp_path, monkeypatch):
    from backend import analyze_visuals as visuals_mod

    ffmpeg_path = preprocess_mod.find_ffmpeg()
    if ffmpeg_path:
        real_run = visuals_mod.subprocess.run
        call_count = 0
        seen_timeouts = []

        def counting_run(*args, **kwargs):
            nonlocal call_count
            call_count += 1
            seen_timeouts.append(kwargs.get("timeout"))
            return real_run(*args, **kwargs)

        monkeypatch.setattr(visuals_mod.subprocess, "run", counting_run)
        frames = visuals_mod.sample_clip_frames(
            ffmpeg_path, FIXTURE_MEDIA_DIR / "color-video.mp4", 0.0, 2.0, num_samples=4
        )
        assert call_count == 1
        assert seen_timeouts == [60]
        assert len(frames) >= 1
        assert frames[0].shape == (visuals_mod.AN_H, visuals_mod.AN_W, 3)

    flac_file = tmp_path / "track.flac"
    flac_file.write_bytes(b"fLaC" + b"\x00" * 5000)
    monkeypatch.setattr(cover_video_mod, "find_ffmpeg", lambda: None)
    logs = []
    out = cover_video_mod._ensure_remotion_compatible_audio(flac_file, logs.append)
    assert out == flac_file
    assert any("FFmpeg" in line for line in logs)


def test_candidates_all_parallelizes_bilibili_and_youtube(client, monkeypatch):
    from api.routers import sources as sources_router
    from backend import bilibili as bilibili_mod

    barrier = threading.Barrier(2, timeout=3.0)

    def fake_bili(query, limit=5):
        barrier.wait()
        return [{"id": "BV1", "title": "Bili MV", "uploader": "UP", "duration_str": "3:00", "url": "https://www.bilibili.com/video/BV1", "thumbnail": "", "platform": "bilibili"}]

    class FakeYDL:
        def __init__(self, opts):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def extract_info(self, query, download=False):
            barrier.wait()
            return {"entries": [{"id": "yt1", "title": "YT MV", "uploader": "Ch", "duration": 200}]}

    monkeypatch.setattr(bilibili_mod, "search_bilibili", fake_bili)
    monkeypatch.setattr(sources_router.yt_dlp, "YoutubeDL", FakeYDL)

    r = client.get("/api/candidates", params={"query": "test", "platform": "all", "limit": 8})
    assert r.status_code == 200
    candidates = r.json()["candidates"]
    assert [c["platform"] for c in candidates] == ["bilibili", "youtube"]


def test_beats_api_get_404_200_has_beat_and_analyze(client, isolated_env):
    import wave
    import numpy as np
    from backend import beatmap as beatmap_mod

    # Initially no beat map exists -> 404 with unified error format & has_beat is False
    r_missing = client.get("/api/beats/0")
    assert r_missing.status_code == 404
    body_missing = r_missing.json()
    assert "detail" in body_missing and "message" in body_missing
    assert client.get("/api/beats/99").status_code == 404
    assert client.get("/api/beats/-1").status_code == 404

    pl0 = client.get("/api/playlist").json()
    assert pl0["songs"][0]["has_beat"] is False
    assert pl0["songs"][1]["has_beat"] is False

    # Song 1 has no audio/media -> analyze returns 404
    r_no_audio = client.post("/api/beats/1/analyze", json={})
    assert r_no_audio.status_code == 404

    # Replace song 0's audio/media with a freshly synthesized 120 BPM WAV click track
    sr = beatmap_mod.SAMPLE_RATE
    duration = 8.0
    n_samples = int(duration * sr)
    y = np.zeros(n_samples, dtype=np.float32)
    click_len = int(0.04 * sr)
    t_c = np.arange(click_len, dtype=np.float32) / sr
    kick = (0.9 * np.sin(2 * np.pi * 80 * t_c) * np.exp(-t_c / 0.015)).astype(np.float32)
    hi = (0.5 * np.sin(2 * np.pi * 1000 * t_c) * np.exp(-t_c / 0.006)).astype(np.float32)
    for idx in range(int(duration * 2)):
        s0 = int((0.25 + idx * 0.5) * sr)
        if s0 + click_len < n_samples:
            y[s0 : s0 + click_len] += kick if idx % 4 == 0 else hi

    wav_path = isolated_env / "audio" / "click_api.wav"
    wav_path.parent.mkdir(parents=True, exist_ok=True)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(np.clip(y * 32767, -32768, 32767).astype("<i2").tobytes())

    pl_model = schema_mod.load_playlist(settings.playlist_file)
    pl_model.songs[0].audio_path = "audio/click_api.wav"
    pl_model.songs[0].file_path = ""
    pl_model.songs[0].normalized_path = ""
    schema_mod.save_playlist(pl_model, settings.playlist_file)

    # Analyze auto
    r_analyze = client.post("/api/beats/0/analyze", json={})
    assert r_analyze.status_code == 200
    bm = r_analyze.json()
    assert abs(bm["bpm"] - 120.0) <= 1.0
    assert len(bm["beats"]) >= 10
    assert len(bm["downbeats"]) >= 2

    # GET /api/beats/0 now returns 200 with the same beat map
    r_get = client.get("/api/beats/0")
    assert r_get.status_code == 200
    assert r_get.json() == bm

    # Playlist snapshot now reports has_beat=True and updated bpm
    pl1 = client.get("/api/playlist").json()
    assert pl1["songs"][0]["has_beat"] is True
    assert pl1["songs"][0]["beat_path"].startswith("processed/beats/")
    assert abs(pl1["songs"][0]["bpm"] - 120.0) <= 1.0

    # Analyze with explicit bpm & beat_shift override
    r_override = client.post("/api/beats/0/analyze", json={"bpm": 128.0, "beat_shift": 0.25})
    assert r_override.status_code == 200
    bm2 = r_override.json()
    assert bm2["bpm"] == 128.0
    pl2 = client.get("/api/playlist").json()
    assert pl2["songs"][0]["bpm"] == 128.0
    assert pl2["songs"][0]["beat_shift"] == 0.25


def test_cover_url_ssrf_guard_fails_closed_on_dns_error(monkeypatch):
    def failing_getaddrinfo(_host, _port):
        raise OSError("DNS lookup failed")

    monkeypatch.setattr(preprocess_mod.socket, "getaddrinfo", failing_getaddrinfo)
    assert preprocess_mod._is_safe_cover_url("https://unresolvable.invalid/cover.png") is False


def test_upload_media_and_overlay_enforce_extension_magic_and_size_limits(client, seeded_playlist, monkeypatch):
    from backend import media_upload, overlay_assets

    # 1. Disallowed extension rejected (400)
    r_ext = client.post(
        "/api/upload_media/0",
        files={"file": ("payload.html", b"<html>nope</html>", "text/html")},
    )
    assert r_ext.status_code == 400

    # 2. Spoofed magic header rejected (400)
    r_magic = client.post(
        "/api/upload_media/0",
        files={"file": ("spoof.mp4", b"<html>not-an-mp4</html>", "video/mp4")},
    )
    assert r_magic.status_code == 400

    # 3. Streaming size cap enforced (413) for video, audio, and overlay assets
    monkeypatch.setattr(media_upload, "MAX_VIDEO_UPLOAD_BYTES", 64)
    r_big_video = client.post(
        "/api/upload_media/0",
        files={"file": ("big.mp4", (FIXTURE_MEDIA_DIR / "color-video.mp4").read_bytes(), "video/mp4")},
    )
    assert r_big_video.status_code == 413

    monkeypatch.setattr(media_upload, "MAX_AUDIO_UPLOAD_BYTES", 64)
    r_big_audio = client.post(
        "/api/upload_media/0",
        files={"file": ("big.mp3", (FIXTURE_MEDIA_DIR / "sine-audio.mp3").read_bytes(), "audio/mpeg")},
    )
    assert r_big_audio.status_code == 413

    monkeypatch.setattr(overlay_assets, "MAX_OVERLAY_UPLOAD_BYTES", 32)
    r_big_overlay = client.post(
        "/api/overlay-assets",
        files={"file": ("big.png", (FIXTURE_MEDIA_DIR / "cover.png").read_bytes(), "image/png")},
    )
    assert r_big_overlay.status_code == 413

    # 4. Valid local audio upload binds song.audio_path cleanly
    monkeypatch.setattr(media_upload, "MAX_AUDIO_UPLOAD_BYTES", 100 * 1024 * 1024)
    r_audio = client.post(
        "/api/upload_media/1",
        files={"file": ("ref_track.mp3", (FIXTURE_MEDIA_DIR / "sine-audio.mp3").read_bytes(), "audio/mpeg")},
    )
    assert r_audio.status_code == 200
    audio_rel = r_audio.json()["file_path"]
    assert audio_rel.startswith("audio/") and audio_rel.endswith("_local.mp3")
    saved_s1 = schema_mod.load_playlist(seeded_playlist / "playlist.json").songs[1]
    assert saved_s1.audio_path == audio_rel


def test_ai_prepare_persists_lyrics_offset_from_dtw_sync(seeded_playlist, monkeypatch):
    from backend import beatmap as beatmap_mod
    from backend import lyrics_sync as lyrics_sync_mod

    monkeypatch.setattr(preprocess_mod, "preprocess_song", lambda *_a, **_kw: (False, False))
    monkeypatch.setattr(preprocess_mod, "ensure_local_cover", lambda *_a, **_kw: None)
    monkeypatch.setattr(lyrics_mod, "fetch_and_save_lyrics", lambda *_a, **_kw: None)
    monkeypatch.setattr(visuals_mod, "analyze_song_visuals", lambda *_a, **_kw: {})
    monkeypatch.setattr(beatmap_mod, "_find_beat_this_python", lambda _root: Path("/fake/python"))
    monkeypatch.setattr(beatmap_mod, "analyze_song_beats", lambda *_a, **_kw: None)
    monkeypatch.setattr(
        lyrics_sync_mod,
        "sync_song_lyrics_to_mv",
        lambda *_a, **_kw: {"mode": "offset", "lyrics_offset": 1.75, "audio_path": "audio/song_a.mp3"},
    )

    pl = schema_mod.load_playlist(seeded_playlist / "playlist.json")
    key = playlist_service.make_song_key(pl.songs[0])
    pipeline.worker_ai_prepare_single(0, quality="1080", overwrite_mv=False, overwrite_clips=False, song_key=key)

    updated = schema_mod.load_playlist(seeded_playlist / "playlist.json").songs[0]
    assert updated.lyrics_offset == pytest.approx(1.75)


def test_export_bundle_cache_lru_eviction(tmp_path):
    cache_dir = tmp_path / "export-bundles"
    cache_dir.mkdir()
    dirs = []
    for idx in range(4):
        d = cache_dir / f"hash_{idx}"
        d.mkdir()
        (d / "bundle.js").write_bytes(b"x" * 1000)
        os.utime(d, (1000 + idx * 100, 1000 + idx * 100))
        dirs.append(d)

    evicted = remotion_runner.prune_export_bundle_cache(cache_dir, max_bytes=2500, max_entries=2)
    assert evicted == ["hash_0", "hash_1"]
    assert not dirs[0].exists() and not dirs[1].exists()
    assert dirs[2].is_dir() and dirs[3].is_dir()
