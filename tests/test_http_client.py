import ast
import threading
from pathlib import Path

from requests.adapters import HTTPAdapter

from backend import download as download_mod
from backend import http_client
from backend import netease as netease_mod
from backend import pipeline as pipeline_mod
from backend import preprocess as preprocess_mod


def test_http_client_session_pooling_retry_and_thread_isolation():
    s1 = http_client.get_session()
    s2 = http_client.get_session()
    assert s1 is s2

    adapter = s1.get_adapter("https://music.163.com/")
    assert isinstance(adapter, HTTPAdapter)
    assert set(adapter.max_retries.status_forcelist) >= {502, 503, 504}
    assert "User-Agent" in s1.headers

    other_sessions = []

    def worker():
        other_sessions.append(http_client.get_session())

    t = threading.Thread(target=worker)
    t.start()
    t.join()
    assert len(other_sessions) == 1
    assert other_sessions[0] is not s1


def test_parse_time_str_is_deduplicated():
    assert preprocess_mod.parse_time_str is netease_mod.parse_time_str
    assert netease_mod.parse_time_str("1:30") == 90.0
    assert netease_mod.parse_time_str("1:02:03.5") == 3723.5
    assert netease_mod.parse_time_str("invalid") == 0.0


def test_search_youtube_helpers_are_unified(monkeypatch):
    captured = []

    class FakeYDL:
        def __init__(self, opts):
            captured.append(opts)

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def extract_info(self, query, download=False):
            return {
                "entries": [
                    {
                        "id": "abc123",
                        "title": "Demo MV",
                        "uploader": "Channel",
                        "duration": 185,
                    }
                ]
            }

    monkeypatch.setattr(download_mod.yt_dlp, "YoutubeDL", FakeYDL)
    candidates = download_mod.search_youtube_candidates("demo", limit=3)
    assert len(candidates) == 1
    assert candidates[0]["url"] == "https://www.youtube.com/watch?v=abc123"
    assert candidates[0]["duration_str"] == "3:05"

    monkeypatch.setattr(download_mod, "search_youtube", lambda q: f"https://youtu.be/mock?q={q}")
    assert pipeline_mod.auto_search_yt_url("Song (Live)", "Artist").endswith("Song Artist official MV")


def test_download_module_has_no_import_time_makedirs():
    download_path = Path(__file__).resolve().parent.parent / "backend" / "download.py"
    tree = ast.parse(download_path.read_text(encoding="utf-8"))
    top_calls = [
        node for node in tree.body
        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
    ]
    assert not top_calls, "backend/download.py must not execute side-effecting top-level calls at import time"
