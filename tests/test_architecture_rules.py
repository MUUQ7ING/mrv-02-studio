import ast
import re
from pathlib import Path

BASE_PATH = Path(__file__).resolve().parent.parent
SERVICE_MODULES = frozenset({
    "analyze_visuals",
    "bilibili",
    "cover_video",
    "download",
    "lyrics",
    "lyrics_sync",
    "mv_scout",
    "netease",
    "overlay_assets",
    "pipeline",
    "playlist_service",
    "preprocess",
    "qq_music",
    "remotion_runner",
    "schema",
    "system_fonts",
})
PATCH_SEAM_FILES = [
    *sorted((BASE_PATH / "api").rglob("*.py")),
    BASE_PATH / "backend" / "pipeline.py",
    BASE_PATH / "backend" / "playlist_service.py",
    BASE_PATH / "backend" / "remotion_runner.py",
]


def _python_app_files() -> list[Path]:
    return [
        BASE_PATH / "server.py",
        *sorted((BASE_PATH / "api").rglob("*.py")),
        *sorted((BASE_PATH / "backend").rglob("*.py")),
    ]


def test_no_hardcoded_absolute_paths_in_app_code():
    pattern = re.compile(r"(^/Users/|^/home/|^[A-Za-z]:\\)")
    violations = []
    for path in _python_app_files():
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Constant) and isinstance(node.value, str) and pattern.search(node.value):
                violations.append(f"{path.relative_to(BASE_PATH)}:{node.lineno}: {node.value!r}")
    assert not violations, f"Hardcoded absolute paths found (use backend.settings.settings): {violations}"


def test_patch_seams_import_backend_modules_not_functions():
    violations = []
    for path in PATCH_SEAM_FILES:
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module and node.module.startswith("backend."):
                sub = node.module.split(".")[1]
                if sub in SERVICE_MODULES:
                    bad = [alias.name for alias in node.names if not alias.name[0].isupper()]
                    if bad:
                        violations.append(f"{path.relative_to(BASE_PATH)}:{node.lineno}: from {node.module} import {', '.join(bad)}")
    assert not violations, (
        "Import backend service modules as module objects (e.g. 'from backend import download as download_mod') "
        f"so test monkeypatches work: {violations}"
    )


def test_server_py_only_assembles_app():
    server_path = BASE_PATH / "server.py"
    source = server_path.read_text(encoding="utf-8")
    tree = ast.parse(source)
    top_funcs = [node.name for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))]
    assert top_funcs == ["create_app"], f"server.py should only define create_app, found: {top_funcs}"
    assert len(source.splitlines()) <= 120, "server.py must stay thin (app assembly only)"
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names = {alias.name for alias in node.names}
            assert not (names & {"subprocess", "shutil", "tempfile"}), f"server.py should not import {names}"


def test_routers_stay_thin():
    violations = []
    forbidden = {"subprocess", "shutil"}
    for path in sorted((BASE_PATH / "api" / "routers").glob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    if alias.name in forbidden:
                        violations.append(f"{path.relative_to(BASE_PATH)}:{node.lineno}: import {alias.name}")
            elif isinstance(node, ast.ImportFrom) and node.module in forbidden:
                violations.append(f"{path.relative_to(BASE_PATH)}:{node.lineno}: from {node.module} import ...")
    assert not violations, f"Routers must delegate process/media work to backend/ services: {violations}"


def test_schema_uses_atomic_replace_and_strips_runtime_fields():
    from backend import schema as schema_mod

    source = (BASE_PATH / "backend" / "schema.py").read_text(encoding="utf-8")
    assert "os.replace(" in source, "backend/schema.py must persist playlist.json atomically via os.replace"
    assert "RUNTIME_SONG_FIELDS" in source
    assert len(schema_mod.RUNTIME_SONG_FIELDS) >= 5


def test_tests_are_isolated_from_real_workspace(isolated_env):
    from backend.settings import settings

    assert settings.base_dir.resolve() == isolated_env.resolve()
    assert settings.base_dir.resolve() != BASE_PATH.resolve(), (
        "Tests must never run against real playlist.json/raw/processed/covers"
    )


def test_schema_models_forbid_inf_nan():
    import inspect
    from pydantic import BaseModel
    from backend import schema as schema_mod

    exempt = {"ResolutionConfig", "IntroConfig", "SourceMedia"}
    violations = []
    for name, cls in inspect.getmembers(schema_mod, inspect.isclass):
        if issubclass(cls, BaseModel) and cls.__module__ == schema_mod.__name__ and name not in exempt:
            if cls.model_config.get("allow_inf_nan") is not False:
                violations.append(name)
    assert not violations, f"Schema models must set model_config allow_inf_nan=False: {violations}"


def test_web_ui_tooltips_are_chinese_and_segmented_labels_stay_iconic_or_english():
    """Enforce MRV-02 UI conventions so new buttons/tabs never regress into English tooltips or Chinese tabs."""
    web_src = BASE_PATH / "web" / "src"
    if not web_src.is_dir():
        return

    zh_re = re.compile(r"[\u4e00-\u9fff]")
    en_word_re = re.compile(r"[A-Za-z]{2,}")
    tooltip_re = re.compile(
        r"(?:(?:title|data-control-tooltip)\s*=|\btooltip\s*:)\s*(?:\{([^\n\}]+)\}|\"([^\"]+)\"|'([^']+)')"
    )
    iconkey_label_re = re.compile(
        r"<IconKey\b[^>]*\blabel=(?:\{([^\n\}]+)\}|\"([^\"]+)\"|'([^']+)')"
    )
    segmented_re = re.compile(r"<Segmented\b[^>]*>.*?/>", re.S)
    seg_label_re = re.compile(r"\blabel:\s*(?:'([^']*)'|\"([^\"]*)\"|`([^`]*)`)")

    tooltip_violations: list[str] = []
    segmented_violations: list[str] = []

    for path in sorted(web_src.rglob("*.tsx")):
        if "modals" in path.parts:
            continue
        rel = path.relative_to(BASE_PATH).as_posix()
        text = path.read_text(encoding="utf-8")

        lines = text.splitlines()
        for lineno, line in enumerate(lines, 1):
            prev_line = lines[lineno - 2] if lineno >= 2 else ""
            if any(skip in line or skip in prev_line for skip in ("<Bay", "<iframe", "PanelLegend", "PresetEncoder")):
                continue
            for m in tooltip_re.finditer(line):
                expr = m.group(1)
                raw = m.group(2) or m.group(3) or ""
                if expr is not None and "`" in expr and zh_re.search(line):
                    continue
                lits = re.findall(r"['\"`]([^'\"`]+)['\"`]", expr) if expr is not None else [raw]
                joined = " ".join(lits)
                if en_word_re.search(joined) and not zh_re.search(joined):
                    tooltip_violations.append(f"{rel}:{lineno}: {m.group(0).strip()}")

        for m in iconkey_label_re.finditer(text):
            expr = m.group(1)
            raw = m.group(2) or m.group(3) or ""
            lits = re.findall(r"['\"`]([^'\"`]+)['\"`]", expr) if expr is not None else [raw]
            joined = " ".join(lits)
            if en_word_re.search(joined) and not zh_re.search(joined):
                lineno = text[: m.start()].count("\n") + 1
                tooltip_violations.append(f"{rel}:{lineno}: IconKey label={joined!r}")

        for seg in segmented_re.finditer(text):
            block = seg.group(0)
            base_line = text[: seg.start()].count("\n") + 1
            for lm in seg_label_re.finditer(block):
                val = lm.group(1) or lm.group(2) or lm.group(3) or ""
                if zh_re.search(val):
                    segmented_violations.append(f"{rel}:{base_line}: Segmented label={val!r}")

    assert not tooltip_violations, (
        "All workstation button/control tooltips must be in Chinese:\n" + "\n".join(tooltip_violations)
    )
    assert not segmented_violations, (
        "Main workstation Segmented controls must use icons or concise English labels (with Chinese tooltips):\n"
        + "\n".join(segmented_violations)
    )


def test_readonly_app_dir_is_decoupled_from_data_config_and_cache(tmp_path, monkeypatch):
    """Desktop packaging guard: read-only app_dir must never be written to when data/config/cache dirs are external."""
    import os
    from fastapi.testclient import TestClient
    import server
    from backend import remotion_runner
    from backend.settings import settings
    from backend.tasks import tasks

    app_dir = tmp_path / "readonly_app"
    data_dir = tmp_path / "user_workspace"
    config_dir = tmp_path / "user_config"
    cache_dir = tmp_path / "user_cache"

    (app_dir / "web" / "dist").mkdir(parents=True)
    (app_dir / "web" / "dist" / "index.html").write_text("<!doctype html><title>MRV</title>", encoding="utf-8")
    (app_dir / "remotion" / "public" / "sfx").mkdir(parents=True)
    (app_dir / "remotion" / "public" / "sfx" / "whoosh.m4a").write_bytes(b"fake-sfx")

    readonly_dirs = [
        app_dir / "remotion" / "public" / "sfx",
        app_dir / "remotion" / "public",
        app_dir / "remotion",
        app_dir / "web" / "dist",
        app_dir / "web",
        app_dir,
    ]
    for d in readonly_dirs:
        os.chmod(d, 0o555)

    try:
        monkeypatch.setattr(settings, "app_dir", app_dir)
        monkeypatch.setattr(settings, "base_dir", data_dir)
        monkeypatch.setattr(settings, "_config_dir", config_dir)
        monkeypatch.setattr(settings, "_cache_dir", cache_dir)
        monkeypatch.setattr(settings, "_web_dir", None)
        monkeypatch.setattr(settings, "_remotion_dir", None)
        monkeypatch.setattr(settings, "_covers_dir", None)
        monkeypatch.setattr(settings, "_playlist_file", None)
        monkeypatch.setattr(settings, "_bili_cookies_file", None)
        tasks.reset()

        settings.ensure_dirs()
        assert data_dir.is_dir()
        assert config_dir.is_dir()
        assert cache_dir.is_dir()

        public_dir = remotion_runner.ensure_public_links()
        assert public_dir == cache_dir / "remotion-public"
        assert (public_dir / "raw").resolve() == (data_dir / "raw").resolve()
        assert (public_dir / "sfx").resolve() == (app_dir / "remotion" / "public" / "sfx").resolve()
        assert not (app_dir / "remotion" / "public" / "raw").exists()

        with TestClient(server.app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
            assert client.get("/").status_code == 200

            r_sfx = client.get("/api/composition-media/sfx/whoosh.m4a")
            assert r_sfx.status_code == 200
            assert r_sfx.content == b"fake-sfx"

            r_cfg = client.post(
                "/api/agent/config",
                json={
                    "base_url": "https://api.example.test/v1",
                    "api_key": "sk-readonly-test-1234",
                    "model": "gpt-4o-mini",
                },
            )
            assert r_cfg.status_code == 200
            assert (config_dir / "agent_config.json").is_file()
            assert not (data_dir / "agent_config.json").exists()

            cookie_txt = "# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t2147483647\tSID\tabc\n"
            r_yt = client.post(
                "/api/youtube/cookies",
                files={"file": ("cookies.txt", cookie_txt.encode("utf-8"), "text/plain")},
            )
            assert r_yt.status_code == 200
            assert (config_dir / "youtube_cookies.txt").is_file()
            assert client.get("/api/youtube/cookies").json()["configured"] is True

            (data_dir / "covers" / "c1.png").write_bytes(b"png-bytes")
            r_cov = client.get("/covers/c1.png")
            assert r_cov.status_code == 200
            assert r_cov.content == b"png-bytes"
    finally:
        for d in reversed(readonly_dirs):
            if d.exists():
                os.chmod(d, 0o755)


def test_remotion_src_is_deterministic_no_random_or_date_now():
    """Enforce deterministic Remotion rendering across all remotion/src TS/TSX modules."""
    remotion_src = BASE_PATH / "remotion" / "src"
    assert remotion_src.is_dir()
    block_comment_re = re.compile(r"/\*[\s\S]*?\*/")
    line_comment_re = re.compile(r"//[^\n]*")
    forbidden_re = re.compile(r"\b(?:Math\.random|Date\.now)\b")

    violations: list[str] = []
    for path in sorted(remotion_src.rglob("*")):
        if path.suffix not in {".ts", ".tsx"} or not path.is_file():
            continue
        raw = path.read_text(encoding="utf-8")
        stripped = line_comment_re.sub("", block_comment_re.sub("", raw))
        for match in forbidden_re.finditer(stripped):
            lineno = stripped[: match.start()].count("\n") + 1
            violations.append(f"{path.relative_to(BASE_PATH)}:{lineno}: {match.group(0)}")
    assert not violations, f"Non-deterministic API found in remotion/src: {violations}"


def test_no_gray_market_or_reverse_crypto_symbols_in_public_repo():
    """Compliance guard: ensure removed reverse-engineered / gray-market audio sources never return."""
    forbidden_tokens = (
        "IKUN_API_URL",
        "IKUN_API_KEY",
        "lx-music-request",
        "WEAPI_MODULUS",
        "WEAPI_PRESET_KEY",
        "EAPI_KEY",
        "/api/netease_audio",
        "/api/netease/auth",
        "worker_netease_audio",
    )
    violations: list[str] = []
    for path in _python_app_files():
        text = path.read_text(encoding="utf-8")
        for token in forbidden_tokens:
            if token in text:
                violations.append(f"{path.relative_to(BASE_PATH)}: {token}")
    assert not violations, f"Disallowed compliance-sensitive symbols found: {violations}"


def test_web_html_declares_css_layer_order_before_stylesheets():
    """Guard against Vite CSS chunk splitting reversing @layer precedence when LightningCSS strips layers.css's statement."""
    layer_decl = re.compile(r"@layer\s+base\s*,\s*layout\s*,\s*components\s*,\s*theme\s*;")
    for rel in ("web/index.html", "web/dist/index.html"):
        html_path = BASE_PATH / rel
        if not html_path.is_file():
            continue
        html = html_path.read_text(encoding="utf-8")
        m_layer = layer_decl.search(html)
        assert m_layer is not None, f"{rel} must declare '@layer base, layout, components, theme;' in <head>"
        m_css = re.search(r'<link\b[^>]*rel=["\']stylesheet["\']', html)
        if m_css is not None:
            assert m_layer.start() < m_css.start(), (
                f"{rel} must declare '@layer base, layout, components, theme;' before any stylesheet <link>"
            )
