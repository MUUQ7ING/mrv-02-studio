import copy
import json
import os
import shutil
import struct
import subprocess
from pathlib import Path
from PIL import Image, ImageChops
import pytest

from backend.schema import (
    IntroConfig,
    PlaylistConfig,
    RUNTIME_SONG_FIELDS,
    ResolutionConfig,
    SongItem,
    TransitionConfig,
    save_playlist,
)


BASE_PATH = Path(__file__).resolve().parent.parent
REMOTION_DIR = BASE_PATH / "remotion"
FIXTURE_MEDIA_DIR = Path(__file__).resolve().parent / "fixtures" / "media"


def _node_env():
    env = os.environ.copy()
    extra = ["/opt/homebrew/bin", "/usr/local/bin"]
    cur = env.get("PATH", "")
    cur_parts = [p for p in cur.split(os.pathsep) if p]
    missing = [p for p in extra if p not in cur_parts]
    if missing:
        env["PATH"] = os.pathsep.join(missing + cur_parts)
    return env


def _tsc_command(project_dir: Path, env: dict[str, str]):
    exe = "tsc.cmd" if os.name == "nt" else "tsc"
    for candidate in (
        project_dir / "node_modules" / ".bin" / exe,
        REMOTION_DIR / "node_modules" / ".bin" / exe,
    ):
        if candidate.is_file():
            return [str(candidate), "--noEmit"]
    which_tsc = shutil.which("tsc", path=env["PATH"])
    if which_tsc:
        return [which_tsc, "--noEmit"]
    npx_name = "npx.cmd" if os.name == "nt" else "npx"
    npx = shutil.which(npx_name, path=env["PATH"])
    if npx:
        return [npx, "tsc", "--noEmit"]
    return None


def _snapshot_real_dirs():
    snap = {}
    pl_file = BASE_PATH / "playlist.json"
    if pl_file.exists():
        st = pl_file.stat()
        snap["playlist.json"] = (st.st_mtime_ns, st.st_size)
    else:
        snap["playlist.json"] = None
    for name in ("raw", "processed", "covers"):
        d = BASE_PATH / name
        if d.is_dir():
            snap[name] = sorted(
                (p.name, p.stat().st_mtime_ns, p.stat().st_size)
                for p in d.iterdir()
                if not p.name.startswith(".")
            )
        else:
            snap[name] = None
    return snap


def _prepare_isolated_remotion_workspace(tmp_path: Path):
    public_dir = tmp_path / "public"
    for sub in ("raw", "processed", "covers", "lyrics", "audio"):
        (public_dir / sub).mkdir(parents=True, exist_ok=True)

    shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", public_dir / "raw" / "smoke_fixture.mp4")
    shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", public_dir / "processed" / "smoke_fixture_norm.mp4")
    shutil.copyfile(FIXTURE_MEDIA_DIR / "cover.png", public_dir / "covers" / "smoke_fixture.png")
    shutil.copyfile(FIXTURE_MEDIA_DIR / "sine-audio.mp3", public_dir / "audio" / "smoke_fixture.mp3")
    (public_dir / "lyrics" / "smoke_fixture.json").write_text(
        json.dumps(
            {
                "lines": [
                    {"time": 0.5, "orig": "First line original", "trans": "第一行翻译"},
                    {"time": 1.2, "orig": "Second line original", "trans": "第二行翻译"},
                ],
                "has_translation": True,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    pl = PlaylistConfig(
        output_sequence_name="Isolated Smoke",
        resolution=ResolutionConfig(width=1920, height=1080),
        fps=60,
        intro=IntroConfig(enabled=False, text="", auto_duration=True, duration=8.0, bg_mode="black", bg_image=""),
        transition=TransitionConfig(video_style="cross_dissolve", video_duration=0.6, audio_duration=0.8),
        songs=[
            SongItem(
                title="Isolated Smoke Song",
                artist="Smoke Artist",
                album="Smoke Album",
                media_source="video_url",
                start="0:00",
                end="0:03",
                file_path="raw/smoke_fixture.mp4",
                normalized_path="processed/smoke_fixture_norm.mp4",
                cover_path="covers/smoke_fixture.png",
                audio_path="audio/smoke_fixture.mp3",
                lyrics_path="lyrics/smoke_fixture.json",
                lyrics_enabled=True,
                reason="Line one\n\nLine two",
                reason_mode="auto",
                visual_effect="auto",
                visual_modifiers=["beat_pulse"],
            )
        ],
    )
    saved_playlist_path = save_playlist(pl, tmp_path / "playlist.json")
    saved_payload = json.loads(saved_playlist_path.read_text(encoding="utf-8"))
    props_file = tmp_path / "props.json"
    props_file.write_text(json.dumps({"playlist": saved_payload}, ensure_ascii=False), encoding="utf-8")
    return props_file, public_dir, saved_payload


def test_frontend_app_js_syntax():
    env = _node_env()
    web_dir = BASE_PATH / "web"
    pkg_file = web_dir / "package.json"
    if pkg_file.is_file():
        pkg = json.loads(pkg_file.read_text(encoding="utf-8"))
        scripts = pkg.get("scripts")
        assert isinstance(scripts, dict) and scripts.get("build")
        if (web_dir / "tsconfig.json").is_file():
            if not (web_dir / "node_modules").exists():
                pytest.skip("web/node_modules not installed")
            cmd = _tsc_command(web_dir, env)
            if not cmd:
                pytest.skip("tsc not found")
            res = subprocess.run(cmd, cwd=str(web_dir), capture_output=True, text=True, env=env, timeout=60)
            assert res.returncode == 0, res.stdout + res.stderr
        else:
            assert (web_dir / "index.html").is_file()
        return

    node = shutil.which("node", path=env["PATH"])
    if not node:
        pytest.skip("node not found")
    res = subprocess.run([node, "--check", str(web_dir / "app.js")], capture_output=True, text=True, env=env, timeout=60)
    assert res.returncode == 0, res.stderr


def test_remotion_typescript_typecheck():
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    cmd = _tsc_command(REMOTION_DIR, env)
    if not cmd:
        pytest.skip("tsc not found")
    res = subprocess.run(cmd, cwd=str(REMOTION_DIR), capture_output=True, text=True, env=env, timeout=60)
    assert res.returncode == 0, res.stdout + res.stderr


def test_remotion_isolated_props_match_schema(tmp_path):
    props_file, public_dir, saved_payload = _prepare_isolated_remotion_workspace(tmp_path)
    props = json.loads(props_file.read_text(encoding="utf-8"))
    assert "playlist" in props
    assert props["playlist"] == saved_payload
    song = props["playlist"]["songs"][0]
    for field in RUNTIME_SONG_FIELDS:
        assert field not in song
    for key in ("file_path", "normalized_path", "cover_path", "audio_path", "lyrics_path"):
        assert (public_dir / song[key]).is_file()


@pytest.mark.slow
def test_remotion_export_reuses_bundle_with_fresh_playlist_and_media(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    node = shutil.which("node", path=env["PATH"])
    ffprobe = shutil.which("ffprobe", path=env["PATH"])
    if not node or not ffprobe:
        pytest.skip("node or ffprobe not found")

    props_file, public_dir, playlist = _prepare_isolated_remotion_workspace(tmp_path)
    cache = tmp_path / "bundles"
    playlist["fps"] = 12
    playlist["songs"][0]["end"] = "0:00.5"

    for width, expected_log in ((320, "building bundle"), (480, "reusing cached bundle")):
        if width == 480:
            latest_media = public_dir / "processed" / "latest.mp4"
            shutil.copyfile(public_dir / playlist["songs"][0]["normalized_path"], latest_media)
            playlist["songs"][0]["normalized_path"] = "processed/latest.mp4"
        playlist["resolution"] = {"width": width, "height": 180}
        props_file.write_text(json.dumps({"playlist": playlist}), encoding="utf-8")
        output_file = tmp_path / f"output-{width}.mp4"
        result = subprocess.run(
            [node, "render.mjs", str(output_file), str(props_file), str(public_dir), str(cache)],
            cwd=REMOTION_DIR,
            env=env,
            capture_output=True,
            text=True,
            timeout=120,
        )
        assert result.returncode == 0, result.stdout + result.stderr
        assert f"Remotion: {expected_log}" in result.stdout
        progress = [
            json.loads(line.removeprefix("MRV_PROGRESS "))
            for line in result.stdout.splitlines()
            if line.startswith("MRV_PROGRESS ")
        ]
        assert progress[-1]["renderedFrames"] == progress[-1]["totalFrames"]
        probed_width = subprocess.check_output(
            [ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width",
             "-of", "csv=p=0", str(output_file)],
            env=env,
            text=True,
        )
        assert int(probed_width) == width


@pytest.mark.slow
def test_remotion_still_frame_smoke(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    npx_name = "npx.cmd" if os.name == "nt" else "npx"
    npx = shutil.which(npx_name, path=env["PATH"])
    if not npx:
        pytest.skip("npx not found")

    before_snap = _snapshot_real_dirs()
    props_file, public_dir, _ = _prepare_isolated_remotion_workspace(tmp_path)
    out_png = tmp_path / "still_smoke.png"
    res = subprocess.run(
        [
            npx,
            "remotion",
            "still",
            "src/index.ts",
            "MusicRecVideo",
            str(out_png),
            "--frame=90",
            f"--props={props_file}",
            f"--public-dir={public_dir}",
        ],
        cwd=str(REMOTION_DIR),
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    after_snap = _snapshot_real_dirs()
    assert after_snap == before_snap
    assert res.returncode == 0, res.stdout + res.stderr
    assert out_png.is_file()
    png_bytes = out_png.read_bytes()
    assert png_bytes[:8] == b"\x89PNG\r\n\x1a\n"
    assert len(png_bytes) > 5000
    assert struct.unpack(">II", png_bytes[16:24]) == (1920, 1080)


def _render_remotion_still(
    npx: str,
    env: dict[str, str],
    props_file: Path,
    public_dir: Path,
    out_png: Path,
    frame: int,
):
    res = subprocess.run(
        [
            npx,
            "remotion",
            "still",
            "src/index.ts",
            "MusicRecVideo",
            str(out_png),
            f"--frame={frame}",
            f"--props={props_file}",
            f"--public-dir={public_dir}",
        ],
        cwd=str(REMOTION_DIR),
        capture_output=True,
        text=True,
        env=env,
        timeout=120,
    )
    assert res.returncode == 0, res.stdout + res.stderr
    assert out_png.is_file()
    png_bytes = out_png.read_bytes()
    assert png_bytes[:8] == b"\x89PNG\r\n\x1a\n"
    assert len(png_bytes) > 5000
    assert struct.unpack(">II", png_bytes[16:24]) == (1920, 1080)
    return out_png


def _pixel_diff_ratio(png_a: Path, png_b: Path) -> float:
    with Image.open(png_a).convert("RGB") as img_a, Image.open(png_b).convert("RGB") as img_b:
        assert img_a.size == img_b.size
        gray = ImageChops.difference(img_a, img_b).convert("L")
        changed = sum(1 for v in gray.tobytes() if v > 4)
        return changed / (img_a.size[0] * img_a.size[1])


@pytest.mark.slow
def test_remotion_renders_clip_fx_parameters_from_saved_playlist(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    node = shutil.which("node", path=env["PATH"])
    ffmpeg = shutil.which("ffmpeg", path=env["PATH"])
    if not node or not ffmpeg:
        pytest.skip("node or ffmpeg not found")

    props, public_dir, payload = _prepare_isolated_remotion_workspace(tmp_path)
    cover = public_dir / "covers" / "smoke_fixture.png"
    Image.new("RGB", (128, 128), (248, 35, 72)).save(cover)
    payload["songs"][0].update(
        visual_effect="spectrum_terrain",
        visual_modifiers=[],
        visual_params={"cover_x": 25},
        clips=[{"start": "0:00", "end": "0:01", "visual_params": {
            "cover_x": -25, "cover_y": -10, "cover_scale": 80, "amplitude": 0,
        }}],
    )
    saved = save_playlist(payload, tmp_path / "playlist.json")
    props.write_text(json.dumps({"playlist": json.loads(saved.read_text())}))
    video = tmp_path / "fx-clip.mp4"
    result = subprocess.run(
        [node, "render.mjs", str(video), str(props), str(public_dir), str(tmp_path / "bundles")],
        cwd=REMOTION_DIR, env=env, capture_output=True, text=True, timeout=120,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    still = tmp_path / "fx-clip.png"
    subprocess.run(
        [ffmpeg, "-v", "error", "-ss", "0.5", "-i", str(video), "-frames:v", "1", str(still)],
        env=env, check=True, timeout=30,
    )
    with Image.open(still).convert("RGB") as frame:
        red, green, blue = frame.crop((0, 100, 1920, 850)).split()
        mask = ImageChops.multiply(
            red.point(lambda value: 255 if value > 210 else 0),
            ImageChops.multiply(
                green.point(lambda value: 255 if value < 75 else 0),
                blue.point(lambda value: 255 if value < 100 else 0),
            ),
        )
        bounds = mask.getbbox()
        assert bounds is not None
        left, top, right, bottom = bounds
        assert (left + right) / 2 == pytest.approx(481, abs=3)
        assert 100 + (top + bottom) / 2 == pytest.approx(400, abs=3)
        assert right - left == pytest.approx(484, abs=4)


@pytest.mark.slow
def test_remotion_differential_props_rendering(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    npx_name = "npx.cmd" if os.name == "nt" else "npx"
    npx = shutil.which(npx_name, path=env["PATH"])
    if not npx:
        pytest.skip("npx not found")

    before_snap = _snapshot_real_dirs()
    _, public_dir, base_payload = _prepare_isolated_remotion_workspace(tmp_path)
    Image.new("RGB", (128, 128), (220, 110, 30)).save(public_dir / "covers" / "intro_bg.png")

    def write_props(name: str, payload: dict) -> Path:
        p = tmp_path / f"props_{name}.json"
        p.write_text(json.dumps({"playlist": payload}, ensure_ascii=False), encoding="utf-8")
        return p

    base_png = _render_remotion_still(
        npx, env, write_props("base", base_payload), public_dir, tmp_path / "base.png", 90
    )

    intro_black = copy.deepcopy(base_payload)
    intro_black["intro"] = {
        "enabled": True,
        "text": "Welcome Intro",
        "auto_duration": False,
        "duration": 3.0,
        "bg_mode": "black",
        "bg_image": "",
    }
    intro_blur = copy.deepcopy(intro_black)
    intro_blur["intro"]["bg_mode"] = "blur_first_song"
    intro_image = copy.deepcopy(intro_black)
    intro_image["intro"]["bg_mode"] = "image"
    intro_image["intro"]["bg_image"] = "covers/intro_bg.png"

    intro_black_png = _render_remotion_still(
        npx, env, write_props("intro_black", intro_black), public_dir, tmp_path / "intro_black.png", 60
    )
    intro_blur_png = _render_remotion_still(
        npx, env, write_props("intro_blur", intro_blur), public_dir, tmp_path / "intro_blur.png", 60
    )
    intro_image_png = _render_remotion_still(
        npx, env, write_props("intro_image", intro_image), public_dir, tmp_path / "intro_image.png", 60
    )
    assert _pixel_diff_ratio(intro_black_png, intro_blur_png) > 0.01
    assert _pixel_diff_ratio(intro_black_png, intro_image_png) > 0.01
    assert _pixel_diff_ratio(intro_blur_png, intro_image_png) > 0.01

    vinyl_payload = copy.deepcopy(base_payload)
    vinyl_payload["songs"][0]["visual_effect"] = "vinyl_spin"
    vinyl_png = _render_remotion_still(
        npx, env, write_props("vinyl", vinyl_payload), public_dir, tmp_path / "vinyl.png", 90
    )

    lyric_stage_payload = copy.deepcopy(base_payload)
    lyric_stage_payload["songs"][0]["visual_effect"] = "lyric_stage"
    lyric_stage_png = _render_remotion_still(
        npx, env, write_props("lyric_stage", lyric_stage_payload), public_dir, tmp_path / "lyric_stage.png", 90
    )

    assert _pixel_diff_ratio(base_png, vinyl_png) > 0.05
    assert _pixel_diff_ratio(base_png, lyric_stage_png) > 0.05
    assert _pixel_diff_ratio(vinyl_png, lyric_stage_png) > 0.05

    no_lyrics_payload = copy.deepcopy(base_payload)
    no_lyrics_payload["songs"][0]["lyrics_enabled"] = False
    no_lyrics_png = _render_remotion_still(
        npx, env, write_props("no_lyrics", no_lyrics_payload), public_dir, tmp_path / "no_lyrics.png", 90
    )
    assert _pixel_diff_ratio(base_png, no_lyrics_png) > 0.001

    shadow_strong_payload = copy.deepcopy(base_payload)
    shadow_strong_payload["songs"][0]["shadow_boost"] = "strong"
    shadow_strong_png = _render_remotion_still(
        npx, env, write_props("shadow_strong", shadow_strong_payload), public_dir, tmp_path / "shadow_strong.png", 90
    )
    assert _pixel_diff_ratio(base_png, shadow_strong_png) > 0.005

    meta_payload = copy.deepcopy(base_payload)
    meta_payload["songs"][0]["title"] = "Changed Track Title"
    meta_payload["songs"][0]["artist"] = "Changed Track Artist"
    meta_payload["songs"][0]["reason"] = "Updated Recommendation Copy"
    meta_png = _render_remotion_still(
        npx, env, write_props("meta", meta_payload), public_dir, tmp_path / "meta.png", 90
    )
    assert _pixel_diff_ratio(base_png, meta_png) > 0.002

    multi_a = copy.deepcopy(base_payload)
    multi_a["songs"][0]["clips"] = [
        {"start": "0:00", "end": "0:02", "reason": "First Song Clip", "reason_mode": "auto", "reason_timings": []}
    ]
    song_two = copy.deepcopy(base_payload["songs"][0])
    song_two["title"] = "Second Track"
    song_two["artist"] = "Second Artist"
    song_two["start"] = "0:00"
    song_two["end"] = "0:03"
    song_two["reason"] = "Second Song Reason Alpha"
    song_two["clips"] = []
    multi_a["songs"].append(song_two)

    multi_b = copy.deepcopy(multi_a)
    multi_b["songs"][1]["reason"] = "Second Song Reason Beta"

    multi_c = copy.deepcopy(multi_a)
    multi_c["songs"][0]["clips"][0]["end"] = "0:05"

    multi_a_png = _render_remotion_still(
        npx, env, write_props("multi_a", multi_a), public_dir, tmp_path / "multi_a.png", 180
    )
    multi_b_png = _render_remotion_still(
        npx, env, write_props("multi_b", multi_b), public_dir, tmp_path / "multi_b.png", 180
    )
    multi_c_png = _render_remotion_still(
        npx, env, write_props("multi_c", multi_c), public_dir, tmp_path / "multi_c.png", 180
    )
    assert _pixel_diff_ratio(multi_a_png, multi_b_png) > 0.001
    assert _pixel_diff_ratio(multi_a_png, multi_c_png) > 0.002

    after_snap = _snapshot_real_dirs()
    assert after_snap == before_snap


@pytest.mark.slow
def test_remotion_overlay_export_preserves_duration_and_draws_layers(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    node, ffmpeg, ffprobe = (shutil.which(name, path=env["PATH"]) for name in ("node", "ffmpeg", "ffprobe"))
    if not all((node, ffmpeg, ffprobe)):
        pytest.skip("node, ffmpeg, or ffprobe not found")

    props, public, payload = _prepare_isolated_remotion_workspace(tmp_path)
    assets = public / "overlays"
    assets.mkdir()
    green = Image.new("RGB", (40, 40), (0, 255, 0))
    green.save(assets / ("a" * 64 + ".png"))
    Image.new("RGB", (40, 40), (240, 20, 230)).save(
        assets / ("b" * 64 + ".gif"), save_all=True, append_images=[Image.new("RGB", (40, 40), (210, 10, 230))],
        duration=250, loop=0,
    )
    shutil.copyfile(FIXTURE_MEDIA_DIR / "project-review.mp4", assets / ("c" * 64 + ".mp4"))
    payload.update(fps=12, resolution={"width": 480, "height": 270}, hud_style={
        "show_index": False, "show_reason": False, "show_bottom_bar": False, "show_lyrics": False,
    })
    payload["transition"].update(video_style="cross_dissolve", video_duration=0.5)
    first = payload["songs"][0]
    first.update(end="0:03", visual_effect="mv", visual_modifiers=[], lyrics_enabled=False)
    second = {**first, "title": "Finale", "song_id": None, "end": "0:04",
              "incoming_warning": {"text": "NEXT", "duration": 1, "style": "corner"}}
    payload["songs"].append(second)
    payload["outro"] = {"enabled": True, "text": "THE END", "duration": 1.5, "clear_tail": 1}
    first["clips"] = [{"start": "0:00", "end": "0:03", "overlays": [
        {"kind": "blur", "start": 0, "end": 1.5, "blur": 24},
        {"kind": "video", "start": 0, "end": 1.5, "path": "overlays/" + "c" * 64 + ".mp4",
         "media_duration": 1.5, "x": 85, "y": 25, "width": 15},
        {"kind": "image", "start": 0, "end": 1.5, "path": "overlays/" + "a" * 64 + ".png", "x": 30},
        {"kind": "gif", "start": 0, "end": 1.5, "path": "overlays/" + "b" * 64 + ".gif", "x": 45, "width": 20},
    ]}]
    saved = save_playlist(payload, tmp_path / "playlist.json")
    props.write_text(json.dumps({"playlist": json.loads(saved.read_text())}))
    output = tmp_path / "overlay-export.mp4"
    result = subprocess.run(
        [node, "render.mjs", str(output), str(props), str(public), str(tmp_path / "bundles")],
        cwd=REMOTION_DIR, env=env, capture_output=True, text=True, timeout=120,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    baseline = tmp_path / "baseline.mp4"
    payload.pop("outro")
    first["clips"][0].pop("overlays")
    second.pop("incoming_warning")
    props.write_text(json.dumps({"playlist": payload}))
    result = subprocess.run(
        [node, "render.mjs", str(baseline), str(props), str(public), str(tmp_path / "bundles")],
        cwd=REMOTION_DIR, env=env, capture_output=True, text=True, timeout=120,
    )
    assert result.returncode == 0, result.stdout + result.stderr

    def extracted_audio(video):
        return subprocess.check_output(
            [ffmpeg, "-v", "error", "-i", str(video), "-map", "0:a:0", "-f", "s16le", "-"],
            env=env,
        )

    assert extracted_audio(output) == extracted_audio(baseline)
    metadata = json.loads(subprocess.check_output(
        [ffprobe, "-v", "error", "-show_entries", "stream=codec_type,nb_frames",
         "-of", "json", str(output)], env=env, text=True,
    ))
    video, *audio = metadata["streams"]
    assert int(video["nb_frames"]) == 78
    assert [stream["codec_type"] for stream in audio] == ["audio"]

    def frame(second):
        raw = subprocess.check_output(
            [ffmpeg, "-v", "error", "-ss", str(second), "-i", str(output),
             "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], env=env,
        )
        return Image.frombytes("RGB", (480, 270), raw)

    layered = frame(0.5)
    red, green, blue = layered.getpixel((68, 135))
    assert green > 180 and red < 75 and blue < 75
    red, green, blue = layered.getpixel((216, 135))
    assert red > 140 and green < 80 and blue > 140
    warning = frame(2.0)
    assert any(r > 200 and 130 < g < 220 and b < 150 for r, g, b in list(warning.crop((10, 20, 110, 100)).convert("RGB").getdata()))
    outro = frame(4.75)
    tail = frame(6.0)
    assert ImageChops.difference(outro.crop((100, 70, 380, 195)), tail.crop((100, 70, 380, 195))).getbbox()


@pytest.mark.slow
def test_lyric_glow_starts_black_and_returns_to_mv_at_configured_frame(tmp_path):
    env = _node_env()
    node, ffmpeg = (shutil.which(name, path=env["PATH"]) for name in ("node", "ffmpeg"))
    if not node or not ffmpeg or not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("Remotion or ffmpeg unavailable")

    props, public, payload = _prepare_isolated_remotion_workspace(tmp_path)
    payload.update(fps=12, resolution={"width": 640, "height": 360}, hud_style={
        "show_index": False, "show_reason": False, "show_bottom_bar": False, "show_lyrics": False,
    })
    first = payload["songs"][0]
    first.update(visual_effect="mv", visual_modifiers=[], lyrics_enabled=False)
    second = {**first, "title": "Lyric glow", "transition_style": "lyric_glow",
              "start": "0:00", "end": "0:04", "lyrics_enabled": True}
    payload["songs"].append(second)
    (public / second["lyrics_path"]).write_text(json.dumps({"lines": [
        {"time": 0.2, "end": 3.3, "orig": "可是雪啊 飘进双眼", "words": [
            {"start": 0.2, "end": 0.46, "text": "可是雪啊 "},
            {"start": 0.6, "end": 1.15, "text": "飘进双眼"},
        ]},
    ]}))

    def export(duration):
        second["lyric_glow_return"] = duration
        props.write_text(json.dumps({"playlist": payload}))
        output = tmp_path / f"lyric-glow-{duration}.mp4"
        result = subprocess.run(
            [node, "render.mjs", str(output), str(props), str(public), str(tmp_path / "bundle")],
            cwd=REMOTION_DIR, env=env, capture_output=True, text=True, timeout=120,
        )
        assert result.returncode == 0, result.stdout + result.stderr
        progress = [json.loads(line.removeprefix("MRV_PROGRESS ")) for line in result.stdout.splitlines()
                    if line.startswith("MRV_PROGRESS ")]
        assert progress[-1]["totalFrames"] == 84
        return output

    def frame(video, frame_index):
        data = subprocess.check_output(
            [ffmpeg, "-v", "error", "-i", str(video), "-vf", f"select=eq(n\\,{frame_index})",
             "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], env=env,
        )
        return Image.frombytes("RGB", (640, 360), data)

    short, long = export(1.5), export(2.5)
    black = frame(long, 36)
    assert max(channel_max for _, channel_max in black.getextrema()) <= 4
    restored = frame(short, 54)
    lit = frame(long, 54)
    assert max(ImageChops.difference(restored, frame(long, 66)).crop((50, 35, 200, 105)).getextrema()[0]) < 20
    assert max(lit.crop((100, 125, 540, 225)).convert("L").getextrema()) > 210
    assert max(lit.getpixel((40, 50))) < max(restored.getpixel((40, 50))) * 0.5


def test_motion_and_beat_pulse_math(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    node = shutil.which("node", path=env["PATH"])
    esbuild = REMOTION_DIR / "node_modules" / ".bin" / ("esbuild.cmd" if os.name == "nt" else "esbuild")
    if not node or not esbuild.is_file():
        pytest.skip("node or esbuild not found")

    bundle = tmp_path / "beat_pulse_check.mjs"
    entry = tmp_path / "entry.ts"
    entry.write_text(
        f"""
import {{ spring, springTo, SPRING, snap, glide, whip, inOutSine, stagger, impulse }} from {json.dumps(str(REMOTION_DIR / "src" / "utils" / "motion.ts"))};
import {{ beatEnvelope, computeKickPulse, shake }} from {json.dumps(str(REMOTION_DIR / "src" / "utils" / "beatPulse.ts"))};

const assert = (cond: boolean, msg: string) => {{
  if (!cond) throw new Error(msg);
}};

// Motion library checks
assert(spring(0) === 0, 'spring(0) must be 0');
assert(Math.abs(spring(3, SPRING.base) - 1) < 1e-4, 'spring should settle to 1');
assert(spring(0.15, SPRING.playful) > 0, 'playful spring progresses');
assert(Math.abs(springTo(0, [{{ time: 0, value: 10 }}, {{ time: 1, value: 20 }}]) - 10) < 1e-6, 'springTo initial');
assert(Math.abs(springTo(4, [{{ time: 0, value: 10 }}, {{ time: 1, value: 20 }}]) - 20) < 1e-3, 'springTo settled');
for (const fn of [snap, glide, whip, inOutSine]) {{
  assert(fn(0) === 0 && fn(1) === 1, 'easing endpoints must be 0 and 1');
  assert(fn(0.5) > 0 && fn(0.5) < 1, 'easing midpoint in (0,1)');
}}
assert(stagger(0, 4, 50, 'start') === 0 && Math.abs(stagger(2, 4, 50, 'start') - 0.1) < 1e-9, 'stagger start');
assert(stagger(1, 3, 40, 'center') === 0 && Math.abs(stagger(0, 3, 40, 'center') - 0.04) < 1e-9, 'stagger center');
assert(impulse(-0.01, 0.18) === 0, 'impulse negative t');
assert(Math.abs(impulse(0, 0.18) - 1) < 1e-9, 'impulse peak at t=0');
assert(impulse(0.25, 0.18) < 0.3, 'impulse decays');
assert(impulse(0, 0.18, 1, 60) === 0 && Math.abs(impulse(1 / 60, 0.18, 1, 60) - 1) < 1e-9, 'impulse attackFrames');

// Beat envelope & shake checks
const beatMap = {{
  version: 1,
  source: 'audio/test.mp3',
  source_mtime_ns: 0,
  source_size: 0,
  duration: 4.0,
  bpm: 120,
  bpm_confidence: 0.99,
  beats: [0.5, 1.0, 1.5, 2.0, 2.5, 3.0],
  downbeats: [1.0, 3.0],
  beats_per_bar: 4,
  strength: [0.5, 1.0, 0.5, 0.5, 0.5, 0.9],
  phrases: [1.0],
  bar_energy: [0.8, 0.9],
  drops: [3.0],
  breaks: [],
  highlights: [],
  key: null,
}};

const onDownbeat = beatEnvelope(1.0, beatMap, {{ decayMs: 180, accent: 100, leadMs: 0, fps: 60 }});
const afterQuarterSec = beatEnvelope(1.25, beatMap, {{ decayMs: 180, accent: 100, leadMs: 0, fps: 60 }});
const beforeDownbeat = beatEnvelope(1.0 - 1 / 60, beatMap, {{ decayMs: 180, accent: 100, leadMs: 0, fps: 60 }});
const onDrop = beatEnvelope(3.0, beatMap, {{ decayMs: 180, accent: 100, leadMs: 0, fps: 60 }});

assert(onDownbeat.isDownbeat && !onDownbeat.isDrop, 'downbeat flags');
assert(onDownbeat.pulse > 1.8, `expected strong downbeat pulse, got ${{onDownbeat.pulse}}`);
assert(onDownbeat.pulse > afterQuarterSec.pulse * 3, 'downbeat pulse must greatly exceed +0.25s');
assert(beforeDownbeat.pulse < 0, `expected anticipation dip before downbeat, got ${{beforeDownbeat.pulse}}`);
assert(onDrop.isDrop && onDrop.pulse > onDownbeat.pulse * 1.4, 'drop boost must exceed regular downbeat');

const s1 = shake(3.02, beatMap.drops, {{ amp: 8, tau: 0.22 }});
const s2 = shake(3.02, beatMap.drops, {{ amp: 8, tau: 0.22 }});
const sBefore = shake(2.5, beatMap.drops, {{ amp: 8, tau: 0.22 }});
assert(s1.x === s2.x && s1.y === s2.y, 'shake must be deterministic');
assert(Math.hypot(s1.x, s1.y) > 0.1, 'shake active on drop');
assert(sBefore.x === 0 && sBefore.y === 0, 'shake zero before drop');

const silentMap = {{ ...beatMap, strength: [0, 0, 0, 0, 0, 0] }};
const silentPulse = beatEnvelope(1.0, silentMap, {{ decayMs: 180, accent: 100, leadMs: 0, fps: 60 }});
assert(silentPulse.pulse === 0, `expected zero pulse on silent beats, got ${{silentPulse.pulse}}`);

const springRebound = beatEnvelope(1.19, beatMap, {{ decayMs: 180, accent: 100, leadMs: 0, shape: 'spring', fps: 60 }});
assert(springRebound.pulse < 0, `expected negative rebound in spring mode, got ${{springRebound.pulse}}`);

const steadyBass = computeKickPulse(30, 60, () => 0.35, 150);
assert(steadyBass === 0, `expected steady bass to yield 0 kick flux, got ${{steadyBass}}`);
const kickHit = computeKickPulse(30, 60, (f) => (f === 30 ? 0.65 : 0.1), 150);
const kickDecay = computeKickPulse(33, 60, (f) => (f === 30 ? 0.65 : 0.1), 150);
assert(kickHit > 0.5 && kickDecay > 0 && kickDecay < kickHit, 'kick flux must peak on hit and decay smoothly');
console.log('MOTION_AND_BEAT_PULSE_OK');
""",
        encoding="utf-8",
    )

    build = subprocess.run(
        [str(esbuild), str(entry), "--bundle", "--format=esm", f"--outfile={bundle}"],
        cwd=str(REMOTION_DIR),
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
    )
    assert build.returncode == 0, build.stdout + build.stderr

    run = subprocess.run(
        [node, str(bundle)],
        cwd=str(REMOTION_DIR),
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
    )
    assert run.returncode == 0, run.stdout + run.stderr
    assert "MOTION_AND_BEAT_PULSE_OK" in run.stdout


@pytest.mark.slow
def test_remotion_beat_pulse_still_frame(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    npx_name = "npx.cmd" if os.name == "nt" else "npx"
    npx = shutil.which(npx_name, path=env["PATH"])
    if not npx:
        pytest.skip("npx not found")

    props_file, public_dir, payload = _prepare_isolated_remotion_workspace(tmp_path)
    beats_dir = public_dir / "processed" / "beats"
    beats_dir.mkdir(parents=True, exist_ok=True)
    beat_map = {
        "version": 1,
        "source": "audio/smoke_fixture.mp3",
        "source_mtime_ns": 0,
        "source_size": 0,
        "duration": 3.0,
        "bpm": 120.0,
        "bpm_confidence": 0.99,
        "beats": [0.5, 1.0, 1.5, 2.0, 2.5],
        "downbeats": [1.0],
        "beats_per_bar": 4,
        "strength": [0.4, 1.0, 0.4, 0.4, 0.4],
        "phrases": [1.0],
        "bar_energy": [0.9],
        "drops": [],
        "breaks": [],
        "highlights": [],
        "key": None,
    }
    (beats_dir / "smoke_beat.json").write_text(json.dumps(beat_map), encoding="utf-8")

    # Solid high-contrast cover so we can measure both cover bounding box (scale) and backdrop brightness
    Image.new("RGB", (256, 256), (220, 60, 80)).save(public_dir / "covers" / "smoke_fixture.png")
    payload.update(
        fps=60,
        hud_style={
            "show_index": False,
            "show_reason": False,
            "show_bottom_bar": False,
            "show_lyrics": False,
        },
    )
    payload["songs"][0].update(
        media_source="netease_cover",
        file_path="",
        normalized_path="",
        beat_path="processed/beats/smoke_beat.json",
        lyrics_enabled=False,
        visual_effect="cover",
        visual_modifiers=["beat_pulse"],
        visual_params={
            "bg_source": 1,
            "beat_mode": 1,
            "beat_strength": 150,
            "beat_decay": 140,
            "beat_accent": 100,
            "beat_lead": 0,
        },
    )
    saved = save_playlist(payload, tmp_path / "playlist.json")
    props_file.write_text(json.dumps({"playlist": json.loads(saved.read_text(encoding="utf-8"))}), encoding="utf-8")

    on_beat_png = _render_remotion_still(npx, env, props_file, public_dir, tmp_path / "on_beat.png", 60)
    off_beat_png = _render_remotion_still(npx, env, props_file, public_dir, tmp_path / "off_beat.png", 75)

    def measure_frame(png_path: Path):
        with Image.open(png_path).convert("RGB") as img:
            # Backdrop brightness in top-left corner away from the centered cover
            corner = img.crop((40, 40, 280, 220)).convert("L")
            mean_luma = sum(corner.tobytes()) / (corner.width * corner.height)
            # Cover bounding box via red channel dominance
            red, green, blue = img.split()
            mask = ImageChops.multiply(
                red.point(lambda v: 255 if v > 180 else 0),
                ImageChops.multiply(
                    green.point(lambda v: 255 if v < 110 else 0),
                    blue.point(lambda v: 255 if v < 130 else 0),
                ),
            )
            bbox = mask.getbbox()
            assert bbox is not None
            cover_width = bbox[2] - bbox[0]
            return cover_width, mean_luma

    beat_width, beat_luma = measure_frame(on_beat_png)
    rest_width, rest_luma = measure_frame(off_beat_png)
    assert beat_width > rest_width + 20, f"expected larger cover scale on downbeat: {beat_width} vs {rest_width}"
    assert beat_luma > rest_luma + 3.0, f"expected brighter backdrop on downbeat: {beat_luma:.2f} vs {rest_luma:.2f}"


@pytest.mark.slow
def test_remotion_song_without_mv_renders_fluid_backdrop(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    npx = shutil.which("npx.cmd" if os.name == "nt" else "npx", path=env["PATH"])
    if not npx:
        pytest.skip("npx not found")

    props_file, public_dir, payload = _prepare_isolated_remotion_workspace(tmp_path)
    cover = Image.new("RGB", (256, 256), (230, 40, 60))
    cover.paste((30, 70, 220), (0, 128, 256, 256))
    cover.save(public_dir / "covers" / "smoke_fixture.png")
    payload["hud_style"] = {"show_index": False, "show_reason": False, "show_bottom_bar": False, "show_lyrics": False}
    payload["songs"][0].update(
        media_source="auto", file_path="", normalized_path="", visual_effect="auto", visual_modifiers=[],
    )

    def render(name: str, frame: int, **params) -> Path:
        variant = copy.deepcopy(payload)
        variant["songs"][0]["visual_params"] = params
        props = tmp_path / f"{name}.json"
        props.write_text(json.dumps({"playlist": variant}), encoding="utf-8")
        return _render_remotion_still(npx, env, props, public_dir, tmp_path / f"{name}.png", frame)

    first = render("first", 30)
    again = render("again", 30)
    later = render("later", 150)
    gray = render("gray", 30, fluid_saturation=0)

    assert _pixel_diff_ratio(first, again) == 0, "a frame must not depend on when it is rendered"
    assert _pixel_diff_ratio(first, later) > 0.1, "the fluid must keep moving"

    with Image.open(first).convert("RGB") as image:
        pixels = list(image.resize((48, 27)).getdata())
    assert any(r > b + 25 for r, _, b in pixels) and any(b > r + 25 for r, _, b in pixels), "both cover colors must show"
    assert max(max(p) for p in pixels) < 150, "the backdrop must stay dim enough for white copy"
    with Image.open(gray).convert("RGB") as image:
        assert all(max(p) - min(p) <= 6 for p in image.resize((48, 27)).getdata())


def test_fluid_drift_and_focus_pull_stay_smooth(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    node = shutil.which("node", path=env["PATH"])
    esbuild = REMOTION_DIR / "node_modules" / ".bin" / ("esbuild.cmd" if os.name == "nt" else "esbuild")
    if not node or not esbuild.is_file():
        pytest.skip("node or esbuild not found")

    entry = tmp_path / "entry.ts"
    bundle = tmp_path / "flow_check.mjs"
    entry.write_text(
        f"""
import {{ beatSwell, buildFlowTimeline, flowDistance }} from {json.dumps(str(REMOTION_DIR / "src" / "utils" / "fluidMotion.ts"))};

const assert = (cond: boolean, msg: string) => {{ if (!cond) throw new Error(msg); }};
const beats = Array.from({{ length: 32 }}, (_, i) => i * 0.5);
const map = {{
  beats,
  downbeats: beats.filter((_, i) => i % 4 === 0),
  strength: beats.map(t => (t < 8 ? 0.2 : 1)),
  bar_energy: [0, 0, 0, 0, 1, 1, 1, 1],
}} as never;
const timeline = buildFlowTimeline(map);
const at = (t: number, react = 1) => flowDistance(t, timeline, react);

for (let frame = 2; frame <= 16 * 60; frame++) {{
  const [a, b, c] = [frame - 2, frame - 1, frame].map(f => at(f / 60));
  assert(c > b, `flow rewound at frame ${{frame}}`);
  assert(Math.abs(c - 2 * b + a) < 0.001, `flow changed speed abruptly at frame ${{frame}}`);
  const [x, y, z] = [frame - 2, frame - 1, frame].map(f => beatSwell(f / 60, timeline!));
  assert(z >= 0 && z <= 1, `focus out of range at frame ${{frame}}`);
  assert(Math.abs(z - 2 * y + x) < 0.04, `focus jerked at frame ${{frame}}`);
}}
const focus = (t: number) => beatSwell(t, timeline!);
assert(focus(12.08) > 2 * focus(11.8), 'focus must crest on the beat and melt in between');
assert(focus(11.95) > focus(11.8), 'focus must gather before the beat');
assert(at(15) - at(9) > 1.5 * (at(7) - at(1)), 'loud bars must flow faster than quiet ones');
assert(at(12, 0) === 12 && flowDistance(12, null, 1) === 12, 'without reaction or beats the flow is plain time');
console.log('FLUID_FLOW_OK');
""",
        encoding="utf-8",
    )
    subprocess.run(
        [str(esbuild), str(entry), "--bundle", "--format=esm", f"--outfile={bundle}"],
        cwd=str(REMOTION_DIR), check=True, env=env, capture_output=True, text=True, timeout=30,
    )
    run = subprocess.run([node, str(bundle)], env=env, capture_output=True, text=True, timeout=30)
    assert run.returncode == 0, run.stdout + run.stderr
    assert "FLUID_FLOW_OK" in run.stdout


def test_extract_cover_palette_and_schema(tmp_path):
    from backend.analyze_visuals import analyze_song_visuals
    from backend.preprocess import extract_cover_palette
    from backend.schema import PaletteConfig, load_playlist

    covers_dir = tmp_path / "covers"
    covers_dir.mkdir(parents=True, exist_ok=True)
    cover_path = covers_dir / "palette_test.png"

    # Build a deterministic 3-region cover: dark navy bg, muted slate primary, vivid orange accent
    img = Image.new("RGB", (120, 120), (14, 18, 30))
    for y in range(40, 95):
        for x in range(10, 110):
            img.putpixel((x, y), (72, 92, 120))
    for y in range(95, 120):
        for x in range(20, 100):
            img.putpixel((x, y), (255, 90, 31))
    img.save(cover_path)

    palette = extract_cover_palette(cover_path)
    assert isinstance(palette, PaletteConfig)
    for hex_val in (palette.bg, palette.primary, palette.accent):
        assert len(hex_val) == 7 and hex_val.startswith("#")

    def _luma(hex_color: str) -> float:
        r = int(hex_color[1:3], 16)
        g = int(hex_color[3:5], 16)
        b = int(hex_color[5:7], 16)
        return 0.299 * r + 0.587 * g + 0.114 * b

    # bg must be the darkest swatch and accent must pick up the vivid orange channel dominance
    assert _luma(palette.bg) < 50
    accent_r = int(palette.accent[1:3], 16)
    accent_b = int(palette.accent[5:7], 16)
    assert accent_r > 200 and accent_r > accent_b + 100

    # Backfill via analyze_song_visuals when song.palette is None
    song = SongItem(
        title="Palette Song",
        artist="Artist",
        cover_path="covers/palette_test.png",
    )
    assert song.palette is None
    summary = analyze_song_visuals(song, tmp_path)
    assert song.palette is not None
    assert "palette" in summary

    # Round-trip through save_playlist / load_playlist
    pl = PlaylistConfig(songs=[song])
    pl_path = save_playlist(pl, tmp_path / "playlist.json")
    reloaded = load_playlist(pl_path)
    assert reloaded.songs[0].palette == song.palette


def test_w4_transitions_and_hud_palette(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    node = shutil.which("node", path=env["PATH"])
    esbuild = REMOTION_DIR / "node_modules" / ".bin" / ("esbuild.cmd" if os.name == "nt" else "esbuild")
    if not node or not esbuild.is_file():
        pytest.skip("node or esbuild not found")

    bundle = tmp_path / "w4_check.mjs"
    entry = tmp_path / "entry.ts"
    entry.write_text(
        f"""
import {{ REVEAL, getRevealRatio }} from {json.dumps(str(REMOTION_DIR / "src" / "utils" / "beatAlign.ts"))};
import {{ resolveHudStyle }} from {json.dumps(str(REMOTION_DIR / "src" / "utils" / "hudStyle.ts"))};

const assert = (cond: boolean, msg: string) => {{
  if (!cond) throw new Error(msg);
}};

assert(REVEAL.color_flood === 0.55 && getRevealRatio('color_flood') === 0.55, 'color_flood reveal ratio');
assert(REVEAL.cover_match === 0.6 && getRevealRatio('cover_match') === 0.6, 'cover_match reveal ratio');
assert(REVEAL.title_mask === 0.3 && getRevealRatio('title_mask') === 0.3, 'title_mask reveal ratio');

const paletteHud = resolveHudStyle({{
  detected_bright: {{}},
  shadow_boost: 'auto',
  hud_style: undefined,
  palette: {{ bg: '#101420', primary: '#485c78', accent: '#ff5a1f' }},
}});
assert(paletteHud.accentColor === '#ff5a1f', 'hud accent defaults to palette.accent');
assert(paletteHud.progressFillColor === '#ff5a1f', 'progress fill defaults to palette.accent');
assert(paletteHud.indexColor === '#ff5a1f', 'index color defaults to palette.accent');

const overriddenHud = resolveHudStyle({{
  detected_bright: {{}},
  shadow_boost: 'auto',
  hud_style: {{ index_color: '#00ffaa' }},
  palette: {{ bg: '#101420', primary: '#485c78', accent: '#ff5a1f' }},
}});
assert(overriddenHud.indexColor === '#00ffaa', 'explicit hud_style overrides palette accent');
assert(overriddenHud.accentColor === '#00ffaa', 'explicit hud_style overrides accentColor');

console.log('W4_TRANSITIONS_AND_HUD_OK');
""",
        encoding="utf-8",
    )

    build = subprocess.run(
        [str(esbuild), str(entry), "--bundle", "--format=esm", f"--outfile={bundle}"],
        cwd=str(REMOTION_DIR),
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
    )
    assert build.returncode == 0, build.stdout + build.stderr

    run = subprocess.run(
        [node, str(bundle)],
        cwd=str(REMOTION_DIR),
        capture_output=True,
        text=True,
        env=env,
        timeout=30,
    )
    assert run.returncode == 0, run.stdout + run.stderr
    assert "W4_TRANSITIONS_AND_HUD_OK" in run.stdout


def test_film_grain_post_pass(tmp_path):
    from backend import preprocess as preprocess_mod
    from backend.remotion_runner import apply_film_grain

    if not preprocess_mod.find_ffmpeg():
        pytest.skip("ffmpeg not found")

    target = tmp_path / "grain_sample.mp4"
    shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", target)
    before_bytes = target.read_bytes()

    ok = apply_film_grain(target, strength=6)
    assert ok is True
    assert target.is_file()
    assert not target.with_suffix(".grain.tmp.mp4").exists()
    after_bytes = target.read_bytes()
    assert len(after_bytes) > 1000
    assert after_bytes != before_bytes


@pytest.mark.slow
@pytest.mark.parametrize("style", ["color_flood", "cover_match", "title_mask"])
def test_remotion_new_transitions_still_smoke(tmp_path, style):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    npx_name = "npx.cmd" if os.name == "nt" else "npx"
    npx = shutil.which(npx_name, path=env["PATH"])
    if not npx:
        pytest.skip("npx not found")

    props_file, public_dir, payload = _prepare_isolated_remotion_workspace(tmp_path)
    payload["fps"] = 30
    payload["transition"]["video_style"] = style
    payload["transition"]["video_duration"] = 1.0
    song_one = payload["songs"][0]
    song_one["start"] = "0:00"
    song_one["end"] = "0:02"
    song_one["palette"] = {"bg": "#101420", "primary": "#334155", "accent": "#38bdf8"}

    song_two = copy.deepcopy(song_one)
    song_two["title"] = "Second Track"
    song_two["artist"] = "Second Artist"
    song_two["palette"] = {"bg": "#1a0b0e", "primary": "#7c2d12", "accent": "#ff5a1f"}
    payload["songs"].append(song_two)

    saved = save_playlist(payload, tmp_path / f"playlist_{style}.json")
    props_file.write_text(
        json.dumps({"playlist": json.loads(saved.read_text(encoding="utf-8"))}, ensure_ascii=False),
        encoding="utf-8",
    )
    # Junction is around frame 45 (song1 60f - 30f overlap = 30..60)
    out_png = _render_remotion_still(
        npx, env, props_file, public_dir, tmp_path / f"{style}_mid.png", 45
    )
    assert out_png.is_file()


def test_index_order_resolution_math(tmp_path):
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    node = shutil.which("node", path=env["PATH"])
    esbuild = REMOTION_DIR / "node_modules" / ".bin" / ("esbuild.cmd" if os.name == "nt" else "esbuild")
    if not node or not esbuild.is_file():
        pytest.skip("node or esbuild not found")

    bundle = tmp_path / "index_order_check.mjs"
    entry = tmp_path / "entry.ts"
    entry.write_text(
        f"""
import {{ resolveDisplayIndex, formatTrackIndex }} from {json.dumps(str(REMOTION_DIR / "src" / "utils" / "indexOrder.ts"))};

const assert = (cond: boolean, msg: string) => {{
  if (!cond) throw new Error(msg);
}};

assert(resolveDisplayIndex(0, 5, 'asc', null) === 1, 'asc first');
assert(resolveDisplayIndex(4, 5, 'asc', null) === 5, 'asc last');
assert(resolveDisplayIndex(0, 5, 'desc', null) === 5, 'desc first');
assert(resolveDisplayIndex(4, 5, 'desc', null) === 1, 'desc last');
assert(resolveDisplayIndex(2, 5, 'desc', null) === 3, 'desc middle');
assert(resolveDisplayIndex(0, 5, 'desc', 99) === 99, 'explicit override beats desc');
assert(resolveDisplayIndex(0, 5, 'asc', 42) === 42, 'explicit override beats asc');
assert(formatTrackIndex(1) === '01', 'pad single digit');
assert(formatTrackIndex(12) === '12', 'keep double digit');
console.log('INDEX_ORDER_OK');
""",
        encoding="utf-8",
    )
    subprocess.run(
        [str(esbuild), str(entry), "--bundle", "--format=esm", f"--outfile={bundle}"],
        check=True,
        env=env,
        capture_output=True,
        text=True,
    )
    proc = subprocess.run([node, str(bundle)], check=True, env=env, capture_output=True, text=True)
    assert "INDEX_ORDER_OK" in proc.stdout

