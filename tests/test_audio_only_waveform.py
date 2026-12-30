from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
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

REPO_ROOT = Path(__file__).resolve().parent.parent
FIXTURE_MEDIA_DIR = Path(__file__).resolve().parent / "fixtures" / "media"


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


def _needs_web_rebuild() -> bool:
    dist_index = REPO_ROOT / "web" / "dist" / "index.html"
    if not dist_index.is_file():
        return True
    dist_mtime = dist_index.stat().st_mtime
    web_src = REPO_ROOT / "web" / "src"
    for p in web_src.rglob("*"):
        if p.is_file() and p.stat().st_mtime > dist_mtime:
            return True
    return False


@pytest.fixture(scope="session")
def built_web_dir(tmp_path_factory):
    """Build web frontend to a temp dir when web/src is newer than web/dist."""
    if not _needs_web_rebuild():
        return None
    out_root = tmp_path_factory.mktemp("audio_waveform_web")
    out_dist = out_root / "dist"
    env = os.environ.copy()
    env["PATH"] = f"/opt/homebrew/bin:/usr/local/bin:{env.get('PATH', '')}"
    subprocess.run(
        ["npx", "vite", "build", "--outDir", str(out_dist), "--emptyOutDir"],
        cwd=str(REPO_ROOT / "web"),
        env=env,
        check=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    return out_root


@pytest.fixture
def audio_only_env(isolated_env, monkeypatch):
    video_src = FIXTURE_MEDIA_DIR / "color-video.mp4"
    cover_src = FIXTURE_MEDIA_DIR / "cover.png"
    audio_src = FIXTURE_MEDIA_DIR / "sine-audio.mp3"

    shutil.copyfile(audio_src, isolated_env / "audio" / "song_audio_only.mp3")
    shutil.copyfile(audio_src, isolated_env / "audio" / "song_m4a.m4a")
    shutil.copyfile(video_src, isolated_env / "raw" / "song_video.mp4")
    shutil.copyfile(video_src, isolated_env / "processed" / "song_video_norm.mp4")
    shutil.copyfile(audio_src, isolated_env / "audio" / "song_video.mp3")
    shutil.copyfile(cover_src, isolated_env / "covers" / "song_audio_only.png")
    shutil.copyfile(cover_src, isolated_env / "covers" / "song_video.png")

    (isolated_env / "lyrics" / "song_audio_only.json").write_text(
        json.dumps(
            {
                "lines": [
                    {"time": 0.2, "orig": "Audio line one", "trans": "纯音频第一行"},
                    {"time": 0.5, "orig": "Audio line two", "trans": "纯音频第二行"},
                ],
                "has_translation": True,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    pl = PlaylistConfig(
        output_sequence_name="Audio Only Test",
        songs=[
            SongItem(
                title="NetEase Audio Track",
                artist="Audio Artist",
                album="Audio Album",
                netease_id="2001",
                start="0:00.1",
                end="0:01.0",
                file_path="",
                normalized_path="",
                audio_path="audio/song_audio_only.mp3",
                cover_path="covers/song_audio_only.png",
                lyrics_path="lyrics/song_audio_only.json",
            ),
            SongItem(
                title="Video Track",
                artist="Video Artist",
                netease_id="2002",
                start="0:01.0",
                end="0:04.0",
                file_path="raw/song_video.mp4",
                normalized_path="processed/song_video_norm.mp4",
                audio_path="audio/song_video.mp3",
                cover_path="covers/song_video.png",
            ),
            SongItem(
                title="Empty Track",
                artist="Empty Artist",
                netease_id="2003",
                start="0:00",
                end="0:10",
            ),
            SongItem(
                title="M4A Audio Track",
                artist="M4A Artist",
                netease_id="2004",
                start="0:00",
                end="0:04",
                audio_path="audio/song_m4a.m4a",
            ),
        ],
    )
    save_playlist(pl, isolated_env / "playlist.json")
    monkeypatch.setattr(netease_mod, "fetch_song_cover_url", lambda _song_id: None)
    return isolated_env


def test_audio_streaming_endpoint_inline_range_and_waveform(audio_only_env):
    from fastapi.testclient import TestClient

    client = TestClient(server.app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000))

    # Inline streaming for <audio> playback (no attachment disposition, no-store cache)
    resp = client.get("/api/audio/0")
    assert resp.status_code == 200
    assert resp.headers.get("cache-control") == "no-store"
    assert "attachment" not in resp.headers.get("content-disposition", "").lower()
    assert resp.headers.get("content-type", "").startswith("audio/mpeg")
    assert resp.headers.get("accept-ranges") == "bytes"

    # Range request support for scrubbing
    r_range = client.get("/api/audio/0", headers={"Range": "bytes=0-1023"})
    assert r_range.status_code == 206
    assert r_range.headers.get("content-range", "").startswith("bytes 0-1023/")
    assert len(r_range.content) == 1024

    # Explicit download flag preserves attachment header
    r_dl = client.get("/api/audio/0?download=true")
    assert r_dl.status_code == 200
    assert "attachment" in r_dl.headers.get("content-disposition", "").lower()

    # M4A serves audio/mp4 media type
    r_m4a = client.get("/api/audio/3")
    assert r_m4a.status_code == 200
    assert r_m4a.headers.get("content-type", "").startswith("audio/mp4")

    # Video media endpoint still returns 404 for audio-only track
    assert client.get("/api/media/0").status_code == 404

    # Waveform endpoint decodes audio_path cleanly
    r_wave = client.get("/api/waveform/0")
    assert r_wave.status_code == 200
    payload = r_wave.json()
    assert payload["duration"] > 0
    assert len(payload["bins"]) > 0


def test_audio_only_waveform_playback_and_trim_e2e(audio_only_env, built_web_dir, monkeypatch):
    playwright_sync = pytest.importorskip("playwright.sync_api")

    if built_web_dir is not None:
        monkeypatch.setattr(settings, "_web_dir", built_web_dir)

    port = _free_port()
    config = uvicorn.Config(server.app, host="127.0.0.1", port=port, log_level="error")
    srv = uvicorn.Server(config)
    thread = threading.Thread(target=srv.run, daemon=True)
    thread.start()

    deadline = time.time() + 5.0
    while time.time() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.2):
                break
        except OSError:
            time.sleep(0.05)

    console_errors: list[str] = []
    page_errors: list[str] = []
    http_errors: list[str] = []

    try:
        with playwright_sync.sync_playwright() as p:
            browser = _launch_browser(p)
            context = browser.new_context(viewport={"width": 1440, "height": 900})
            page = context.new_page()
            page.on(
                "console",
                lambda msg: console_errors.append(msg.text) if msg.type == "error" else None,
            )
            page.on("pageerror", lambda err: page_errors.append(str(err)))
            page.on(
                "response",
                lambda res: http_errors.append(f"{res.status} {res.url}")
                if res.status >= 400 and "/api/beats/" not in res.url
                else None,
            )

            page.goto(f"http://127.0.0.1:{port}/", wait_until="domcontentloaded")
            page.wait_for_selector('[data-testid="tape-waveform"]', timeout=15000)

            # 1. Track 1 (audio-only): waveform renders and reaches ready state
            waveform = page.locator('[data-testid="tape-waveform"]')
            waveform.wait_for(state="visible", timeout=10000)
            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"tape-waveform\"]')?.getAttribute('data-state') === 'ready'",
                timeout=10000,
            )
            peaks_d = page.locator('[data-testid="tape-waveform"] path.tape-waveform-peaks').get_attribute("d")
            assert peaks_d and len(peaks_d) > 20

            # 2. Monitor shows audio-only stage with <audio> (not <video>) and real duration > 0
            assert page.locator('[data-testid="monitor-audio-stage"]').is_visible()
            assert page.locator('[data-testid="monitor-video"]').count() == 0
            audio_el = page.locator('[data-testid="monitor-audio"]')
            assert audio_el.count() == 1
            page.wait_for_function(
                "() => { const a = document.querySelector('[data-testid=\"monitor-audio\"]'); return a && Number.isFinite(a.duration) && a.duration > 0; }",
                timeout=10000,
            )
            audio_duration = page.evaluate(
                "() => document.querySelector('[data-testid=\"monitor-audio\"]').duration"
            )
            assert audio_duration > 1.0

            telemetry_text = page.locator('[data-testid="monitor-media-telemetry"]').inner_text()
            assert "AUDIO" in telemetry_text
            assert "NO MEDIA" not in telemetry_text

            screen_bar_text = page.locator(".screen-bar").inner_text()
            assert "—" not in screen_bar_text

            # 3. Play / Pause controls drive the <audio> element
            play_btn = page.locator('[data-testid="transport-play"]')
            play_btn.click()
            page.wait_for_function(
                "() => { const a = document.querySelector('[data-testid=\"monitor-audio\"]'); return a && !a.paused; }",
                timeout=5000,
            )
            play_btn.click()
            page.wait_for_function(
                "() => { const a = document.querySelector('[data-testid=\"monitor-audio\"]'); return a && a.paused; }",
                timeout=5000,
            )

            # 4. Seeking via lyrics line updates <audio>.currentTime, and I/O trim keys update IN/OUT
            page.get_by_text("Audio line two").click()
            page.wait_for_function(
                "() => { const a = document.querySelector('[data-testid=\"monitor-audio\"]'); return a && Math.abs(a.currentTime - 0.5) < 0.15; }",
                timeout=5000,
            )

            page.locator("#trim-set-in-key").click()
            in_readout = page.locator('[data-testid="transport-jump-in"]').inner_text()
            assert in_readout == "0:00.5", f"Expected IN 0:00.5, got {in_readout}"

            # Seek later via scrubber click (0.75 ≈ 0.90s on 1.2s clip, staying clear of the OUT handle at 1.0s) and set OUT
            scrubber_box = page.locator(".scrubber-track").bounding_box()
            assert scrubber_box is not None
            page.mouse.click(
                scrubber_box["x"] + scrubber_box["width"] * 0.75,
                scrubber_box["y"] + scrubber_box["height"] * 0.5,
            )
            page.wait_for_function(
                "() => { const a = document.querySelector('[data-testid=\"monitor-audio\"]'); return a && a.currentTime > 0.8; }",
                timeout=5000,
            )
            page.locator("#trim-set-out-key").click()
            out_readout = page.locator('[data-testid="transport-jump-out"]').inner_text()
            assert float(out_readout.split(":")[1]) >= 0.8, f"Expected OUT >= 0.8s, got {out_readout}"

            # 5. Switching to Track 2 (video) preserves <video> playback and waveform
            page.locator('[data-testid="rack-song-1"]').click()
            page.wait_for_selector('[data-testid="monitor-video"]', timeout=10000)
            assert page.locator('[data-testid="monitor-audio"]').count() == 0
            page.wait_for_function(
                "() => document.querySelector('[data-testid=\"tape-waveform\"]')?.getAttribute('data-state') === 'ready'",
                timeout=10000,
            )

            # 6. Switching to Track 3 (no media, no audio) shows NO VIDEO SIGNAL and empty waveform
            page.locator('[data-testid="rack-song-2"]').click()
            page.wait_for_function(
                "() => document.querySelector('.monitor-picture')?.textContent?.includes('NO VIDEO SIGNAL FOR TRACK 3')",
                timeout=10000,
            )
            assert page.locator('[data-testid="tape-waveform"]').get_attribute("data-state") == "empty"

            assert console_errors == [], f"Console errors: {console_errors}"
            assert page_errors == [], f"Page errors: {page_errors}"
            assert http_errors == [], f"HTTP errors: {http_errors}"

            context.close()
            browser.close()
    finally:
        srv.should_exit = True
        thread.join(timeout=3.0)
        tasks.reset()
