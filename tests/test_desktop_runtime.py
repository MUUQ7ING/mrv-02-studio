from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from backend import remotion_runner
from backend.settings import settings

BASE_PATH = Path(__file__).resolve().parent.parent
DESKTOP_DIR = BASE_PATH / "desktop"


def _node_bin() -> str | None:
    extra = ["/opt/homebrew/bin", "/usr/local/bin"]
    cur = os.environ.get("PATH", "")
    search_path = os.pathsep.join([*extra, cur])
    return shutil.which("node", path=search_path)


def test_export_uses_the_renderer_shipped_with_the_app(isolated_env, monkeypatch):
    bundled = isolated_env / "bundled-renderer"
    package = bundled / "node_modules" / "@remotion" / "renderer" / "package.json"
    package.parent.mkdir(parents=True)
    package.write_text("{}", encoding="utf-8")
    monkeypatch.setattr(settings, "bundled_renderer_dir", bundled)
    monkeypatch.setattr(
        remotion_runner.subprocess, "run", lambda *_a, **_k: pytest.fail("must not download a renderer")
    )

    assert remotion_runner.ensure_on_demand_renderer(isolated_env, {}) == bundled


def test_lean_electron_config_and_privacy_staging():
    node = _node_bin()
    if not node:
        pytest.skip("node not found")

    pkg_path = DESKTOP_DIR / "package.json"
    assert pkg_path.is_file()
    pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
    extra_resources = pkg.get("build", {}).get("extraResources", [])
    assert extra_resources == [
        {"from": "staged-backend", "to": "app-backend", "filter": ["**/*"]},
        {
            "from": "runtime",
            "to": "runtime",
            "filter": ["**/*", "!**/__pycache__/**", "!**/*.pyc", "!**/*.pyo"],
        },
    ], "electron-builder must ONLY bundle the clean whitelisted staged-backend and standalone runtime"

    for script in (
        DESKTOP_DIR / "src" / "runtime.cjs",
        DESKTOP_DIR / "src" / "preload.cjs",
        DESKTOP_DIR / "src" / "main.cjs",
        DESKTOP_DIR / "scripts" / "prepare-bundle.mjs",
        DESKTOP_DIR / "scripts" / "prepare-runtime.mjs",
        DESKTOP_DIR / "scripts" / "build-win-portable.mjs",
        DESKTOP_DIR / "scripts" / "fix-electron-mac.mjs",
        BASE_PATH / "remotion" / "prebundle.mjs",
        BASE_PATH / "remotion" / "render.mjs",
    ):
        assert script.is_file(), f"Missing desktop file: {script}"
        chk = subprocess.run([node, "--check", str(script)], capture_output=True, text=True, timeout=15)
        assert chk.returncode == 0, f"Syntax error in {script}:\n{chk.stderr}"

    res = subprocess.run(
        [node, str(DESKTOP_DIR / "scripts" / "prepare-bundle.mjs"), "--skip-prebundle"],
        capture_output=True,
        text=True,
        timeout=60,
    )
    assert res.returncode == 0, f"prepare-bundle.mjs failed:\n{res.stdout}\n{res.stderr}"

    staged = DESKTOP_DIR / "staged-backend"
    assert (staged / "server.py").is_file()
    assert (staged / "web" / "dist" / "index.html").is_file()
    assert (staged / "remotion" / "render.mjs").is_file()

    forbidden = (
        "playlist.json",
        "cookies.txt",
        "youtube_cookies.txt",
        "netease_cookies.json",
        "music_source_config.json",
        "agent_config.json",
        ".venv",
        ".venv-beats",
        "raw",
        "processed",
        "output",
    )
    for name in forbidden:
        assert not (staged / name).exists(), f"Private or heavy path leaked into staged-backend: {name}"
    assert not (staged / "remotion" / "node_modules").exists(), "265MB remotion/node_modules must not be staged"


def test_desktop_backend_daemon_boot_workspace_switch_and_clean_shutdown(tmp_path):
    node = _node_bin()
    if not node:
        pytest.skip("node not found")

    resources_dir = tmp_path / "Resources"
    app_backend = resources_dir / "app-backend"
    app_backend.mkdir(parents=True)
    for item in ("server.py", "requirements.txt", "api", "backend", "web"):
        os.symlink(BASE_PATH / item, app_backend / item)

    user_data = tmp_path / "ApplicationSupport_MRV02"
    ws_one = tmp_path / "WorkspaceOne"
    ws_two = tmp_path / "WorkspaceTwo"

    driver_js = """
const assert = require('node:assert');
const http = require('node:http');
const { BackendDaemon, resolveDesktopPaths, checkBackendHealth } = require(process.env.RUNTIME_CJS);

function getJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(body) }));
    }).on('error', reject);
  });
}

(async () => {
  const daemon = new BackendDaemon();
  try {
    const paths1 = resolveDesktopPaths({
      isPackaged: true,
      appRoot: process.env.REPO_ROOT,
      resourcesPath: process.env.RESOURCES_DIR,
      userDataDir: process.env.USER_DATA_DIR,
      workspaceDir: process.env.WS_ONE,
    });
    const boot1 = await daemon.start({ paths: paths1, preferredPort: 0 });
    assert.ok(boot1.port > 0);

    const st1 = await getJson(`${boot1.url}/api/status`);
    assert.strictEqual(st1.status, 200);
    const ag1 = await getJson(`${boot1.url}/api/agent/config`);
    assert.strictEqual(ag1.status, 200);

    const paths2 = resolveDesktopPaths({
      isPackaged: true,
      appRoot: process.env.REPO_ROOT,
      resourcesPath: process.env.RESOURCES_DIR,
      userDataDir: process.env.USER_DATA_DIR,
      workspaceDir: process.env.WS_TWO,
    });
    const boot2 = await daemon.start({ paths: paths2, preferredPort: 0 });
    assert.ok(boot2.port > 0);
    const pl2 = await getJson(`${boot2.url}/api/playlist`);
    assert.strictEqual(pl2.status, 200);

    const finalPort = boot2.port;
    await daemon.stop();
    const aliveAfterStop = await checkBackendHealth(finalPort, 400);
    assert.strictEqual(aliveAfterStop, false, 'Backend daemon should be terminated after stop()');
    console.log('DESKTOP_DAEMON_OK');
  } finally {
    await daemon.stop();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
"""
    env = os.environ.copy()
    env.update(
        {
            "RUNTIME_CJS": str(DESKTOP_DIR / "src" / "runtime.cjs"),
            "REPO_ROOT": str(BASE_PATH),
            "RESOURCES_DIR": str(resources_dir),
            "USER_DATA_DIR": str(user_data),
            "WS_ONE": str(ws_one),
            "WS_TWO": str(ws_two),
            "MRV_PYTHON": str(BASE_PATH / ".venv" / "bin" / "python"),
        }
    )
    proc = subprocess.run([node, "-e", driver_js], env=env, capture_output=True, text=True, timeout=30)
    assert proc.returncode == 0, f"Desktop daemon test failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    assert "DESKTOP_DAEMON_OK" in proc.stdout
