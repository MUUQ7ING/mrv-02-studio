import json
import os
import socket
import threading
import time
from pathlib import Path

import pytest
import uvicorn

import server
from backend import netease as netease_mod
from backend.schema import PlaylistConfig, SongItem, save_playlist
from backend.settings import settings
from backend.tasks import tasks


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _launch_browser(playwright_instance):
    exe = os.environ.get("MRV_CHROME_EXECUTABLE")
    if exe:
        return playwright_instance.chromium.launch(headless=True, executable_path=exe)
    try:
        return playwright_instance.chromium.launch(headless=True, channel="chrome")
    except Exception:
        return playwright_instance.chromium.launch(headless=True)


def _write_beat(base_dir: Path, rel_path: str, bpm: float, tonic: str, mode: str, camelot: str) -> None:
    target = base_dir / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(
        json.dumps(
            {
                "bpm": bpm,
                "beats": [0.5, 1.0, 1.5, 2.0],
                "downbeats": [0.5, 2.5],
                "key": {"tonic": tonic, "mode": mode, "camelot": camelot, "confidence": 0.9},
            }
        ),
        encoding="utf-8",
    )


@pytest.fixture
def harmony_live_server(isolated_env, monkeypatch):
    override_web_dir = os.environ.get("MRV_E2E_WEB_DIR")
    if override_web_dir:
        monkeypatch.setattr(settings, "_web_dir", Path(override_web_dir))
    monkeypatch.setattr(netease_mod, "fetch_song_cover_url", lambda _song_id: None)
    tasks.reset()

    _write_beat(isolated_env, "processed/beats/s0.json", 128.0, "C", "major", "8B")
    _write_beat(isolated_env, "processed/beats/s1.json", 130.0, "A", "minor", "8A")
    _write_beat(isolated_env, "processed/beats/s2.json", 92.0, "G", "major", "9B")
    _write_beat(isolated_env, "processed/beats/s3.json", 100.0, "Eb", "minor", "2A")
    _write_beat(isolated_env, "processed/beats/s4.json", 95.0, "Bb", "minor", "3A")

    pl = PlaylistConfig(
        output_sequence_name="Harmony Test",
        songs=[
            SongItem(title="Anchor Track", artist="DJ Zero", beat_path="processed/beats/s0.json"),
            SongItem(title="Perfect Match", artist="DJ One", beat_path="processed/beats/s1.json"),
            SongItem(title="Key Match Only", artist="DJ Two", beat_path="processed/beats/s2.json"),
            SongItem(
                title="Half Time BPM Match",
                artist="DJ Three",
                bpm=64.0,
                beat_path="processed/beats/s3.json",
            ),
            SongItem(title="No Match Track", artist="DJ Four", beat_path="processed/beats/s4.json"),
        ],
    )
    save_playlist(pl, isolated_env / "playlist.json")

    port = _free_port()
    config = uvicorn.Config(server.app, host="127.0.0.1", port=port, log_level="error")
    srv = uvicorn.Server(config)
    thread = threading.Thread(target=srv.run, daemon=True)
    thread.start()

    deadline = time.time() + 5.0
    ready = False
    while time.time() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                ready = True
                break
        except OSError:
            time.sleep(0.05)
    if not ready:
        raise RuntimeError(f"Live server failed to start on 127.0.0.1:{port}")

    try:
        yield f"http://127.0.0.1:{port}"
    finally:
        srv.should_exit = True
        thread.join(timeout=3.0)
        tasks.reset()


def test_track_rack_displays_bpm_key_and_compat_highlights(harmony_live_server):
    playwright_sync = pytest.importorskip("playwright.sync_api")

    page_errors: list[str] = []
    with playwright_sync.sync_playwright() as p:
        browser = _launch_browser(p)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.on("pageerror", lambda err: page_errors.append(str(err)))
        page.route("https://fonts.googleapis.com/**", lambda route: route.fulfill(status=200, body=""))
        page.route("https://fonts.gstatic.com/**", lambda route: route.fulfill(status=200, body=""))

        try:
            page.goto(harmony_live_server, wait_until="networkidle")
            page.get_by_test_id("rack-song-0").wait_for(state="visible", timeout=5000)

            # 1. BPM · Key telemetry displays effective BPM (manual bpm overrides detected_bpm) + Camelot key
            assert page.get_by_test_id("rack-harmony-0").inner_text().strip() == "128 · 8B"
            assert page.get_by_test_id("rack-harmony-1").inner_text().strip() == "130 · 8A"
            assert page.get_by_test_id("rack-harmony-2").inner_text().strip() == "92 · 9B"
            assert page.get_by_test_id("rack-harmony-3").inner_text().strip() == "64 · 2A"
            assert page.get_by_test_id("rack-harmony-4").inner_text().strip() == "95 · 3A"

            # 2. Song 0 is active: verify compatibility highlights on other tracks
            assert page.get_by_test_id("rack-song-0").get_attribute("data-compat") is None
            assert page.get_by_test_id("rack-song-1").get_attribute("data-compat") == "both"
            assert page.get_by_test_id("rack-song-2").get_attribute("data-compat") == "key"
            assert page.get_by_test_id("rack-song-3").get_attribute("data-compat") == "bpm"
            assert page.get_by_test_id("rack-song-4").get_attribute("data-compat") is None

            # 3. Verify Chinese tooltips explaining why tracks match
            tip1 = page.get_by_test_id("rack-harmony-1").get_attribute("data-control-tooltip") or ""
            assert "调性兼容 (8B ↔ 8A)" in tip1
            assert "BPM 接近 (+2%)" in tip1

            tip2 = page.get_by_test_id("rack-harmony-2").get_attribute("data-control-tooltip") or ""
            assert "调性兼容 (8B ↔ 9B)" in tip2

            tip3 = page.get_by_test_id("rack-harmony-3").get_attribute("data-control-tooltip") or ""
            assert "BPM 倍速接近" in tip3

            # Hovering shows ControlTooltip popover with Chinese text
            page.get_by_test_id("rack-harmony-1").hover()
            tooltip = page.locator(".control-tooltip")
            tooltip.wait_for(state="visible", timeout=3000)
            assert "调性兼容 (8B ↔ 8A)" in tooltip.inner_text()

            # 4. Switching to Intro clears all compatibility highlights
            page.get_by_test_id("rack-intro").click()
            assert page.get_by_test_id("rack-song-1").get_attribute("data-compat") is None
            assert page.get_by_test_id("rack-song-2").get_attribute("data-compat") is None
            assert page.get_by_test_id("rack-song-3").get_attribute("data-compat") is None

            # 5. Selecting Song 1 recomputes highlights relative to Song 1 (130 BPM · 8A)
            page.get_by_test_id("rack-song-1").click()
            assert page.get_by_test_id("rack-song-1").get_attribute("data-compat") is None
            assert page.get_by_test_id("rack-song-0").get_attribute("data-compat") == "both"
            assert page.get_by_test_id("rack-song-2").get_attribute("data-compat") is None
            assert page.get_by_test_id("rack-song-3").get_attribute("data-compat") == "bpm"

            assert page_errors == []
        finally:
            context.close()
            browser.close()
