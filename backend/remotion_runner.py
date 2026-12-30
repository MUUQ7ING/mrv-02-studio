from __future__ import annotations

import json
import os
import re
import shutil
import signal
import socket
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Optional

from backend import download as download_mod
from backend import audio_transitions, overlay_assets, playlist_service
from backend import preprocess as preprocess_mod
from backend.errors import ApiError
from backend.settings import settings
from backend.tasks import tasks

DEFAULT_BUNDLE_CACHE_MAX_BYTES = 512 * 1024 * 1024  # 512 MB
DEFAULT_BUNDLE_CACHE_MAX_ENTRIES = 6


def _dir_size_bytes(directory: Path) -> int:
    total = 0
    for root, _dirs, files in os.walk(directory):
        for name in files:
            path = Path(root) / name
            try:
                if not path.is_symlink():
                    total += path.stat().st_size
            except OSError:
                continue
    return total


def _configured_bundle_cache_limits() -> tuple[int, int]:
    max_bytes = DEFAULT_BUNDLE_CACHE_MAX_BYTES
    raw_mb = os.environ.get("MRV_BUNDLE_CACHE_MAX_MB", "").strip()
    if raw_mb:
        try:
            mb = float(raw_mb)
            if mb > 0:
                max_bytes = int(mb * 1024 * 1024)
        except ValueError:
            pass

    max_entries = DEFAULT_BUNDLE_CACHE_MAX_ENTRIES
    raw_entries = os.environ.get("MRV_BUNDLE_CACHE_MAX_ENTRIES", "").strip()
    if raw_entries:
        try:
            cnt = int(raw_entries)
            if cnt > 0:
                max_entries = cnt
        except ValueError:
            pass
    return max_bytes, max_entries


def prune_export_bundle_cache(
    cache_dir: Path | None = None,
    *,
    max_bytes: int | None = None,
    max_entries: int | None = None,
    keep_names: set[str] | None = None,
) -> list[str]:
    """Evict least-recently-used Remotion export bundle caches to bound disk growth."""
    root = Path(cache_dir) if cache_dir is not None else settings.remotion_bundle_cache_dir
    if not root.is_dir():
        return []
    default_bytes, default_entries = _configured_bundle_cache_limits()
    byte_limit = default_bytes if max_bytes is None else max(0, int(max_bytes))
    entry_limit = default_entries if max_entries is None else max(0, int(max_entries))
    protected = set(keep_names or set())

    bundles: list[tuple[int, str, Path, int]] = []
    total_bytes = 0
    for child in root.iterdir():
        if not child.is_dir() or child.name.startswith("bundle-"):
            continue
        try:
            st = child.stat()
            size = _dir_size_bytes(child)
        except OSError:
            continue
        total_bytes += size
        bundles.append((st.st_mtime_ns, child.name, child, size))

    if len(bundles) <= entry_limit and total_bytes <= byte_limit:
        return []

    bundles.sort(key=lambda item: (item[0], item[1]))
    evicted: list[str] = []
    remaining = len(bundles)
    for _mtime, name, path, size in bundles:
        if remaining <= entry_limit and total_bytes <= byte_limit:
            break
        if name in protected:
            continue
        shutil.rmtree(path, ignore_errors=True)
        if not path.exists():
            total_bytes -= size
            remaining -= 1
            evicted.append(name)
    return evicted


def remotion_env() -> dict[str, str]:
    env = os.environ.copy()
    extra_paths = ["/opt/homebrew/bin", "/usr/local/bin"]
    current_path = env.get("PATH", "")
    missing = [path for path in extra_paths if path not in current_path.split(os.pathsep)]
    if missing:
        env["PATH"] = os.pathsep.join(missing + [current_path])
    return env


def npx_cmd() -> str:
    cmd = "npx.cmd" if os.name == "nt" else "npx"
    return shutil.which(cmd, path=remotion_env().get("PATH", "")) or cmd


def npm_cmd() -> str:
    cmd = "npm.cmd" if os.name == "nt" else "npm"
    return shutil.which(cmd, path=remotion_env().get("PATH", "")) or cmd


def ensure_on_demand_renderer(prebuilt_dir: Path, env: dict[str, str]) -> Path:
    """Use the renderer shipped with the app, else install it into writable config_dir (with CN mirror fallback)."""
    package = Path("node_modules", "@remotion", "renderer", "package.json")
    bundled_dir = settings.bundled_renderer_dir
    if bundled_dir is not None and (bundled_dir / package).is_file():
        return bundled_dir

    runtime_dir = settings.remotion_renderer_runtime_dir
    marker = runtime_dir / package
    if marker.is_file():
        return runtime_dir

    version = "4.0.546"
    meta_file = prebuilt_dir / "bundle-meta.json"
    if meta_file.is_file():
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            if isinstance(meta.get("remotionVersion"), str) and meta["remotionVersion"].strip():
                version = meta["remotionVersion"].strip()
        except Exception:
            pass

    runtime_dir.mkdir(parents=True, exist_ok=True)
    pkg_json = runtime_dir / "package.json"
    pkg_json.write_text(
        json.dumps(
            {
                "name": "mrv-on-demand-renderer",
                "private": True,
                "dependencies": {
                    "remotion": version,
                    "@remotion/renderer": version,
                },
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )

    registries = (
        "https://registry.npmmirror.com",
        "https://registry.npmjs.org",
    )
    npm = npm_cmd()
    tasks.log(f"[首次导出初始化] 正在按需下载 Remotion 离线渲染组件 (v{version})，仅首次需要...")
    last_err = ""
    for reg in registries:
        try:
            proc = subprocess.run(
                [npm, "install", "--no-audit", "--no-fund", f"--registry={reg}"],
                cwd=str(runtime_dir),
                env=env,
                capture_output=True,
                text=True,
                timeout=300,
            )
            if proc.returncode == 0 and marker.is_file():
                tasks.log("[首次导出初始化] Remotion 离线渲染组件已就绪 ✓")
                return runtime_dir
            last_err = (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()[-400:]
        except Exception as exc:
            last_err = str(exc)
        tasks.log(f"[首次导出初始化] 镜像 {reg} 拉取未成功，尝试备用源...")

    raise RuntimeError(f"无法按需安装 @remotion/renderer: {last_err}")


def is_port_open(port: int) -> bool:
    for host in ("127.0.0.1", "::1"):
        try:
            with socket.create_connection((host, port), timeout=0.4):
                return True
        except OSError:
            continue
    return False


def _link_directory(link: Path, target: Path) -> None:
    is_junction = getattr(os.path, "isjunction", lambda _path: False)
    if os.path.lexists(link):
        try:
            if link.exists() and link.resolve() == target:
                return
        except OSError:
            pass
        if link.is_symlink():
            link.unlink()
        elif os.name == "nt" and is_junction(link):
            os.rmdir(link)
        else:
            return

    if os.name == "nt":
        subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link), str(target)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    else:
        os.symlink(target, link)


def ensure_public_links() -> Path:
    """Assemble a writable Remotion public directory bridging workspace media and bundled SFX."""
    public_dir = settings.remotion_public_dir
    public_dir.mkdir(parents=True, exist_ok=True)

    for name in ("processed", "covers", "lyrics", "raw", "audio", "overlays"):
        target = (settings.base_dir / name).resolve()
        target.mkdir(parents=True, exist_ok=True)
        _link_directory(public_dir / name, target)

    bundled_sfx = settings.bundled_sfx_dir
    if bundled_sfx.is_dir():
        _link_directory(public_dir / "sfx", bundled_sfx.resolve())

    return public_dir


def start_studio() -> dict:
    remotion_dir = settings.remotion_dir
    if not remotion_dir.exists():
        msg = "remotion/ 目录不存在"
        tasks.log(msg)
        raise ApiError(404, msg)

    studio_url = f"http://127.0.0.1:{settings.studio_port}"
    with tasks.lock:
        public_dir = ensure_public_links()
        if is_port_open(settings.studio_port):
            return {"status": "running", "url": studio_url}

        proc = tasks.studio_proc
        if proc is None or proc.poll() is not None:
            log_file = settings.remotion_studio_log
            log_file.parent.mkdir(parents=True, exist_ok=True)
            try:
                with open(log_file, "w", encoding="utf-8") as handle:
                    proc = subprocess.Popen(
                        [
                            npx_cmd(),
                            "remotion",
                            "studio",
                            "src/index.ts",
                            "--port",
                            str(settings.studio_port),
                            "--public-dir",
                            str(public_dir),
                            "--no-open",
                        ],
                        cwd=str(remotion_dir),
                        env=remotion_env(),
                        stdin=subprocess.DEVNULL,
                        stdout=handle,
                        stderr=subprocess.STDOUT,
                        start_new_session=(os.name != "nt"),
                    )
                    tasks.studio_proc = proc
            except Exception as exc:
                msg = f"Remotion Studio 启动失败: {exc}"
                tasks.log(msg)
                raise ApiError(500, msg) from exc

    for _ in range(30):
        if is_port_open(settings.studio_port):
            tasks.log(f"Remotion Studio 已启动: {studio_url}")
            return {"status": "started", "url": studio_url}
        if proc.poll() is not None:
            msg = f"Remotion Studio 启动失败，请查看 {settings.remotion_studio_log}"
            tasks.log(msg)
            raise ApiError(500, msg)
        time.sleep(0.5)

    msg = f"Remotion Studio 启动超时，请查看 {settings.remotion_studio_log}"
    tasks.log(msg)
    raise ApiError(504, msg)


def apply_film_grain(video_path: Path, strength: int = 6) -> bool:
    """Apply subtle temporal film grain via ffmpeg noise filter and atomically replace video_path."""
    ffmpeg = preprocess_mod.find_ffmpeg()
    if not ffmpeg or not video_path.is_file():
        return False

    tmp_out = video_path.with_suffix(".grain.tmp.mp4")
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(video_path),
        "-vf",
        f"noise=alls={max(1, int(strength))}:allf=t",
        "-c:v",
        "libx264",
        "-crf",
        "18",
        "-preset",
        "fast",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "copy",
        str(tmp_out),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=600)
    except subprocess.TimeoutExpired:
        tmp_out.unlink(missing_ok=True)
        return False
    if proc.returncode != 0 or not tmp_out.is_file():
        tmp_out.unlink(missing_ok=True)
        return False

    os.replace(tmp_out, video_path)
    return True


def worker_render(output_name: Optional[str], grain: bool = False) -> None:
    with tasks.lock:
        tasks.render_cancelled = False
    try:
        public_dir = ensure_public_links()
        playlist = playlist_service.load_playlist()
        overlay_assets.check_assets(playlist)
        remotion_dir = settings.remotion_dir
        out_dir = settings.output_dir
        project_id = str(playlist.get("project_id") or "default")
        if re.fullmatch(r"[a-f0-9]{32}", project_id):
            out_dir = out_dir / project_id
        out_dir.mkdir(parents=True, exist_ok=True)
        sequence_name = str(playlist.get("output_sequence_name") or "music-rec-video")
        safe_name = download_mod.slug(output_name or sequence_name, "")
        out_file = out_dir / f"{safe_name}.mp4"
        try:
            audio_transitions.render_playlist_audio_transitions(
                playlist,
                settings.base_dir,
                log_fn=tasks.log,
            )
        except Exception as exc:
            tasks.log(f"音频过渡预渲染失败（将回退为等响度交叉淡化）: {exc}")

        env = remotion_env()
        prebuilt_dir = settings.prebuilt_remotion_bundle_dir
        has_dev_renderer = (remotion_dir / "node_modules" / "@remotion" / "renderer").is_dir()
        if prebuilt_dir.joinpath("index.html").is_file() and not has_dev_renderer:
            renderer_runtime = ensure_on_demand_renderer(prebuilt_dir, env)
            env["MRV_PREBUILT_BUNDLE_DIR"] = str(prebuilt_dir)
            env["MRV_RENDERER_MODULES_DIR"] = str(renderer_runtime)

        node = shutil.which("node", path=env.get("PATH", "")) or "node"
        with tempfile.TemporaryDirectory() as temp_dir:
            props_file = Path(temp_dir) / "props.json"
            props_file.write_text(json.dumps({"playlist": playlist}, ensure_ascii=False), encoding="utf-8")
            tasks.log(f"启动 Remotion 渲染: {out_file.name}")
            proc = subprocess.Popen(
                [
                    node,
                    "render.mjs",
                    str(out_file),
                    str(props_file),
                    str(public_dir),
                    str(settings.remotion_bundle_cache_dir),
                ],
                cwd=str(remotion_dir),
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                start_new_session=(os.name != "nt"),
            )
            with tasks.lock:
                tasks.render_proc = proc
            assert proc.stdout is not None
            for line in proc.stdout:
                line = line.strip()
                if not line:
                    continue
                if line.startswith("MRV_PROGRESS "):
                    progress = json.loads(line.removeprefix("MRV_PROGRESS "))
                    tasks.set_progress(progress_percent=progress["percent"])
                    tasks.log(f"已渲染 {progress['renderedFrames']}/{progress['totalFrames']} 帧")
                else:
                    tasks.log(line)

            return_code = proc.wait()
        with tasks.lock:
            cancelled = tasks.render_cancelled
        if cancelled:
            tasks.log("Remotion 渲染已手动停止")
        elif return_code == 0 and out_file.exists():
            if grain:
                tasks.log("正在应用胶片颗粒后期处理 (noise=alls=6:allf=t)...")
                if apply_film_grain(out_file):
                    tasks.log("✓ 胶片颗粒后期处理完成")
                else:
                    tasks.log("⚠ 胶片颗粒后期处理失败，保留原始渲染成片")
            tasks.set_progress(progress_percent=100)
            tasks.log(f"Remotion 成片导出成功: {out_file}")
        else:
            tasks.log(f"Remotion 渲染退出码: {return_code}")
    except Exception as exc:
        tasks.log(f"Remotion 渲染异常: {exc}")
    finally:
        with tasks.lock:
            tasks.render_proc = None
        try:
            evicted = prune_export_bundle_cache()
            if evicted:
                tasks.log(f"[导出缓存] LRU 清理 {len(evicted)} 个历史 Remotion bundle")
        except Exception:
            pass


def start_render(output_name: Optional[str], grain: bool = False) -> bool:
    overlay_assets.check_assets(playlist_service.load_playlist())
    return tasks.start_exclusive(
        worker_render,
        args=(output_name, grain),
        label="Remotion 全片渲染中...",
        flag="is_rendering",
    )


def _kill_windows_tree(pid: int) -> None:
    """Windows has no process groups to signal; taskkill also ends the browser and encoder a render started."""
    subprocess.run(
        ["taskkill", "/PID", str(pid), "/T", "/F"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=10,
    )


def _terminate_proc(proc: object, wait_timeout: float = 2.0) -> None:
    if proc is None or proc.poll() is not None:
        return
    try:
        used_killpg = False
        if os.name == "nt":
            _kill_windows_tree(proc.pid)
        else:
            pid = getattr(proc, "pid", None)
            if isinstance(pid, int):
                try:
                    if os.getpgid(pid) == pid and pid != os.getpgrp():
                        os.killpg(pid, signal.SIGTERM)
                        used_killpg = True
                except OSError:
                    pass
        if not used_killpg:
            proc.terminate()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
        return
    try:
        proc.wait(timeout=wait_timeout)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def cancel_render() -> dict:
    with tasks.lock:
        proc = tasks.render_proc
        if proc is None or proc.poll() is not None:
            return {"status": "idle", "message": "当前没有正在运行的 Remotion 渲染任务"}
        tasks.render_cancelled = True
    try:
        if os.name != "nt":
            os.killpg(proc.pid, signal.SIGTERM)
        else:
            _kill_windows_tree(proc.pid)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
    return {"status": "cancelled", "message": "已发送停止渲染信号"}


def shutdown_processes() -> None:
    with tasks.lock:
        studio_proc = tasks.studio_proc
        render_proc = tasks.render_proc
        if render_proc is not None and render_proc.poll() is None:
            tasks.render_cancelled = True
        tasks.studio_proc = None
        tasks.render_proc = None
    _terminate_proc(render_proc)
    _terminate_proc(studio_proc)
