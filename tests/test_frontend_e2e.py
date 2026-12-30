import contextlib
import json
import os
import re
import shutil
import socket
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from urllib import request as urllib_request

import pytest
import uvicorn

import server
from backend import bilibili as bilibili_mod
from backend import cover_video as cover_video_mod
from backend import lyrics as lyrics_mod
from backend import netease as netease_mod
from backend import playlist_service
from backend.schema import PlaylistConfig, save_playlist
from backend.tasks import tasks


FIXTURE_MEDIA_DIR = Path(__file__).resolve().parent / "fixtures" / "media"
VIEWPORTS = ((1440, 900), (1280, 800), (1024, 768), (900, 700))
ALL_VISUAL_EFFECTS = ("mv", "fluid", "cover", "lyric_stage")
ALL_VISUAL_MODIFIERS = ("beat_pulse", "float_3d", "glitch", "retro_crt")


@dataclass
class RuntimeMonitor:
    console_errors: list = field(default_factory=list)
    page_errors: list = field(default_factory=list)
    request_failures: list = field(default_factory=list)
    http_errors: list = field(default_factory=list)
    allowed_http_rules: list = field(default_factory=list)
    allowed_failure_rules: list = field(default_factory=list)

    @contextlib.contextmanager
    def allow_http_error(self, url_substr: str, status: int | None = None):
        rule = (url_substr, status)
        self.allowed_http_rules.append(rule)
        try:
            yield
        finally:
            if rule in self.allowed_http_rules:
                self.allowed_http_rules.remove(rule)

    @contextlib.contextmanager
    def allow_request_failure(self, url_substr: str):
        self.allowed_failure_rules.append(url_substr)
        try:
            yield
        finally:
            if url_substr in self.allowed_failure_rules:
                self.allowed_failure_rules.remove(url_substr)

    def is_http_allowed(self, url: str, status: int) -> bool:
        for substr, allowed_status in self.allowed_http_rules:
            if substr in url and (allowed_status is None or allowed_status == status):
                return True
        return False

    def is_failure_allowed(self, url: str) -> bool:
        return any(substr in url for substr in self.allowed_failure_rules)

    def assert_clean(self):
        assert self.console_errors == [], self.console_errors
        assert self.page_errors == [], self.page_errors
        assert self.request_failures == [], self.request_failures
        assert self.http_errors == [], self.http_errors


def _launch_browser(playwright_instance, *, webgl=False):
    args = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] if webgl else []
    exe = os.environ.get("MRV_CHROME_EXECUTABLE")
    if exe:
        return playwright_instance.chromium.launch(headless=True, executable_path=exe, args=args)
    try:
        return playwright_instance.chromium.launch(headless=True, channel="chrome", args=args)
    except Exception:
        return playwright_instance.chromium.launch(headless=True, args=args)


def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


@pytest.fixture(autouse=True)
def _isolate_extra_server_state(seeded_playlist, monkeypatch):
    monkeypatch.setattr(netease_mod, "fetch_song_cover_url", lambda _song_id: None)
    monkeypatch.delenv(cover_video_mod.EXTERNAL_PROVIDER_ENV, raising=False)
    tasks.studio_proc = None
    tasks.render_proc = None
    tasks.render_cancelled = False
    yield
    tasks.studio_proc = None
    tasks.render_proc = None
    tasks.render_cancelled = False
    tasks.reset()


@pytest.fixture
def live_server_url(seeded_playlist):
    from fastapi.staticfiles import StaticFiles

    saved_cover_apps = [
        (r, r.app)
        for r in server.app.router.routes
        if getattr(r, "name", "") == "covers"
    ]
    srv = None
    t = None
    try:
        for r, _ in saved_cover_apps:
            r.app = StaticFiles(directory=str(seeded_playlist / "covers"))

        port = _free_port()
        config = uvicorn.Config(server.app, host="127.0.0.1", port=port, log_level="error")
        srv = uvicorn.Server(config)
        t = threading.Thread(target=srv.run, daemon=True)
        t.start()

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
        yield f"http://127.0.0.1:{port}"
    finally:
        if srv is not None:
            srv.should_exit = True
        if t is not None:
            t.join(timeout=3.0)
        for r, orig_app in saved_cover_apps:
            r.app = orig_app


@pytest.fixture
def browser_page(live_server_url, request):
    playwright_sync = pytest.importorskip("playwright.sync_api")
    runtime = RuntimeMonitor()

    with playwright_sync.sync_playwright() as p:
        browser = _launch_browser(p, webgl=getattr(request, "param", False))
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.route(
            "https://fonts.googleapis.com/**",
            lambda route: route.fulfill(status=200, content_type="text/css", body=""),
        )
        page.route(
            "https://fonts.gstatic.com/**",
            lambda route: route.fulfill(status=200, body=""),
        )

        def _on_console(msg):
            if msg.type != "error":
                return
            text = msg.text
            if text.startswith("Failed to load resource: "):
                loc_url = (msg.location or {}).get("url", "")
                if "the server responded with a status of " in text:
                    m = re.search(r"the server responded with a status of (\d+)", text)
                    if m and runtime.is_http_allowed(loc_url, int(m.group(1))):
                        return
                elif "net::ERR_" in text:
                    if runtime.is_failure_allowed(loc_url):
                        return
            runtime.console_errors.append(text)

        page.on("console", _on_console)
        page.on("pageerror", lambda err: runtime.page_errors.append(str(err)))

        def _on_request_failed(req):
            if req.failure == "net::ERR_ABORTED" and (
                (req.resource_type == "media" and "/api/media/" in req.url)
                or (req.resource_type in ("media", "fetch") and "/api/composition-media/" in req.url)
                or (req.resource_type == "fetch" and "/api/waveform/" in req.url)
                or (req.resource_type == "fetch" and "/api/netease/cover/" in req.url)
                or (req.resource_type == "eventsource" and req.url == f"{live_server_url}/api/events")
            ):
                return
            if not runtime.is_failure_allowed(req.url):
                runtime.request_failures.append(
                    {"url": req.url, "method": req.method, "failure": req.failure}
                )

        def _on_response(resp):
            if resp.status >= 400 and not runtime.is_http_allowed(resp.url, resp.status):
                runtime.http_errors.append(
                    {
                        "status": resp.status,
                        "url": resp.url,
                        "type": resp.request.resource_type,
                    }
                )

        page.on("requestfailed", _on_request_failed)
        page.on("response", _on_response)
        try:
            yield page, live_server_url, runtime
        finally:
            context.close()
            browser.close()


def _assert_no_layout_overflow(
    page,
    required_testids=(),
    allow_vertical_scroll_testids=(),
):
    metrics = page.evaluate(
        """({ requiredTestids, allowScrollTestids }) => {
          const allowSet = new Set(allowScrollTestids);
          const brand = document.querySelector('[data-testid="brand-plate"]');
          const topbar = (brand && brand.closest('header, .topbar')) || document.querySelector('header, .topbar');
          const tbRect = topbar ? topbar.getBoundingClientRect() : { height: 0, left: 0 };

          const visibleImgs = Array.from(document.querySelectorAll('img')).filter(img => {
            if (!img.getAttribute('src')) return false;
            if (typeof img.checkVisibility === 'function' && !img.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
              return false;
            }
            let cur = img;
            while (cur && cur.nodeType === 1) {
              const st = window.getComputedStyle(cur);
              if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) {
                return false;
              }
              cur = cur.parentElement;
            }
            if (!img.complete || img.naturalWidth === 0) {
              return true;
            }
            const r = img.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
          const brokenImgs = visibleImgs.filter(img => !img.complete || img.naturalWidth === 0).map(i => i.src);

          const controlFailures = [];
          for (const tid of requiredTestids) {
            const el = document.querySelector(`[data-testid="${tid}"]`);
            if (!el) {
              controlFailures.push({ tid, reason: 'missing' });
              continue;
            }
            const st = window.getComputedStyle(el);
            if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity || '1') === 0) {
              controlFailures.push({ tid, reason: 'hidden' });
              continue;
            }
            if (allowSet.has(tid)) {
              el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
            const r = el.getBoundingClientRect();
            if (r.width < 8 || r.height < 8) {
              controlFailures.push({ tid, reason: 'too_small', width: r.width, height: r.height });
              continue;
            }
            if (r.left < -1 || r.right > window.innerWidth + 1) {
              controlFailures.push({ tid, reason: 'horizontal_oob', left: r.left, right: r.right, innerWidth: window.innerWidth });
              continue;
            }
            if (!allowSet.has(tid) && (r.top < -1 || r.bottom > window.innerHeight + 1)) {
              controlFailures.push({ tid, reason: 'vertical_oob', top: r.top, bottom: r.bottom, innerHeight: window.innerHeight });
              continue;
            }
            const cx = Math.max(0, Math.min(window.innerWidth - 1, r.left + r.width / 2));
            const cy = Math.max(0, Math.min(window.innerHeight - 1, r.top + r.height / 2));
            const hit = document.elementFromPoint(cx, cy);
            if (!hit || !(el === hit || el.contains(hit) || hit.contains(el))) {
              controlFailures.push({
                tid,
                reason: 'obstructed',
                hitTag: hit ? hit.tagName : null,
                hitTestId: hit ? hit.getAttribute('data-testid') : null,
              });
            }
          }

          return {
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            topbarHeight: tbRect.height,
            topbarLeft: tbRect.left,
            brokenImgs,
            controlFailures,
          };
        }""",
        {
            "requiredTestids": list(required_testids),
            "allowScrollTestids": list(allow_vertical_scroll_testids),
        },
    )
    assert metrics["scrollWidth"] <= metrics["innerWidth"] + 1, metrics
    assert metrics["topbarHeight"] <= 64, metrics
    assert metrics["topbarLeft"] >= -1, metrics
    assert metrics["brokenImgs"] == [], metrics
    assert metrics["controlFailures"] == [], metrics


def _assert_modal_unobstructed(page, modal_testid, control_testids=()):
    modal = page.get_by_test_id(modal_testid)
    modal.wait_for(state="visible", timeout=5000)
    box = modal.bounding_box()
    vp = page.viewport_size
    assert box is not None and vp is not None
    assert box["x"] >= -1 and box["y"] >= -1, box
    assert box["x"] + box["width"] <= vp["width"] + 1, (box, vp)
    assert box["y"] + box["height"] <= vp["height"] + 1, (box, vp)
    _assert_no_layout_overflow(page, required_testids=control_testids)


def _maybe_shot(page, name):
    out_dir = os.environ.get("MRV_SCREENSHOT_DIR")
    if out_dir:
        page.evaluate("() => document.fonts ? document.fonts.ready : Promise.resolve()")
        page.wait_for_timeout(150)
        Path(out_dir).mkdir(parents=True, exist_ok=True)
        page.screenshot(path=str(Path(out_dir) / f"{name}.png"), full_page=False)


def _goto_studio(page, url):
    page.goto(url, wait_until="domcontentloaded")
    page.get_by_test_id("brand-plate").wait_for(state="visible", timeout=8000)
    page.wait_for_function(
        """() => Boolean(
          document.querySelector('[data-testid="deck-title"]') ||
          document.querySelector('[data-testid="empty-state"]')
        )""",
        timeout=8000,
    )


def _open_project_name_editor(page):
    page.get_by_test_id("project-key").click()
    page.get_by_role("button", name="重命名当前项目").click()
    return page.get_by_test_id("seq-name-input")


def _reload_and_hydrate(page, has_songs=True):
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "GET" and r.status == 200
    ):
        page.reload(wait_until="domcontentloaded")
    page.get_by_test_id("brand-plate").wait_for(state="visible", timeout=8000)
    target_tid = "deck-title" if has_songs else "empty-state"
    page.get_by_test_id(target_tid).wait_for(state="visible", timeout=8000)


def _expect_contains(locator, text, timeout=5000):
    from playwright.sync_api import expect

    expect(locator).to_contain_text(text, timeout=timeout)


def _expect_exact(locator, text, timeout=5000):
    from playwright.sync_api import expect

    expect(locator).to_have_text(text, timeout=timeout)


def _select_fx_preset(page, test_id, value, *, confirm=True):
    knob = page.get_by_test_id(test_id)
    readout = page.get_by_test_id(f"{test_id}-readout")
    if readout.get_attribute("data-value") != value:
        knob.press("Home")
        for _ in range(int(knob.get_attribute("aria-valuemax"))):
            if readout.get_attribute("data-value") == value:
                break
            knob.press("ArrowRight")
    assert readout.get_attribute("data-value") == value
    if confirm:
        knob.press("Enter")
        assert readout.get_attribute("data-pending") == "false"



def _fx_modifier(page, name):
    return page.get_by_test_id(f"fx-mod-{name}")


def _seed_sync_lyrics_media(seeded_playlist):
    video_src = FIXTURE_MEDIA_DIR / "project-review.mp4"
    shutil.copyfile(video_src, seeded_playlist / "raw" / "song_a.mp4")
    shutil.copyfile(video_src, seeded_playlist / "processed" / "song_a_norm.mp4")
    (seeded_playlist / "lyrics" / "song_a.json").write_text(
        json.dumps(
            {
                "lines": [
                    {"time": 0.5, "orig": "First line original", "trans": "第一行翻译"},
                    {"time": 2.2, "orig": "Second line original", "trans": "第二行翻译"},
                ],
                "has_translation": True,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    pl_path = seeded_playlist / "playlist.json"
    pl = json.loads(pl_path.read_text(encoding="utf-8"))
    pl["songs"][0]["end"] = "0:04.5"
    save_playlist(pl, pl_path)


def test_batch_imports_youtube_cookie_file(browser_page):
    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("batch-menu-btn").click()
    with page.expect_file_chooser() as chooser:
        page.get_by_role("button", name="YouTube Cookies").click()
    chooser.value.set_files({
        "name": "cookies.txt",
        "mimeType": "text/plain",
        "buffer": b"# Netscape HTTP Cookie File\n.youtube.com\tTRUE\t/\tTRUE\t0\tSESSION\tfake-test-value\n",
    })
    _expect_contains(page.get_by_test_id("batch-menu-panel").get_by_role("status"), "YouTube Cookies 已导入")
    runtime.assert_clean()


def test_empty_playlist_and_add_track(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    save_playlist(
        PlaylistConfig(output_sequence_name="Empty", songs=[]),
        seeded_playlist / "playlist.json",
    )

    _goto_studio(page, url)
    page.get_by_test_id("empty-state").wait_for(state="visible", timeout=5000)
    _assert_no_layout_overflow(
        page,
        required_testids=("brand-plate", "rack-intro", "empty-state", "empty-import-btn", "empty-add-btn"),
    )

    page.get_by_test_id("empty-add-btn").click()
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)
    _expect_contains(page.get_by_test_id("deck-title"), "未命名曲目")
    monitor = page.get_by_test_id("monitor-screen")
    _expect_contains(monitor, "NO VIDEO SIGNAL FOR TRACK 1")
    assert monitor.get_by_role("button", name="前往 02 SOURCE MATRIX").count() == 0
    assert monitor.get_by_role("button", name="队列下载 MV").count() == 0
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )
    _assert_no_layout_overflow(page, required_testids=("rack-song-0", "deck-title"))

    _reload_and_hydrate(page, has_songs=True)
    page.get_by_test_id("rack-song-0").wait_for(state="visible", timeout=5000)
    runtime.assert_clean()


def test_source_search_binds_netease_id_without_auto_searching_empty_track(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    video_queries = []

    def video_search(route):
        video_queries.append(route.request.url)
        route.fulfill(json={"candidates": []})

    page.route("**/api/candidates?*", video_search)
    first_cover = "https://p1.music.126.net/first.png"
    next_cover = "https://p1.music.126.net/next.png"
    for cover in (first_cover, next_cover):
        page.route(cover, lambda route: route.fulfill(path=str(FIXTURE_MEDIA_DIR / "cover.png"), content_type="image/png"))
    page.route("**/api/netease/cover/12345", lambda route: route.fulfill(json={"cover_url": first_cover}))
    page.route("**/api/netease/search?*", lambda route: route.fulfill(json={"songs": [
        {"id": "98765", "title": "搜索结果", "artist": "其他歌手", "album": "翻唱", "cover_url": next_cover},
        {"id": "12345", "title": "搜索结果", "artist": "正确歌手", "album": "正式专辑"},
    ]}))
    page.route("**/api/netease/cover/1002", lambda route: route.fulfill(json={"cover_url": first_cover}))
    _goto_studio(page, url)
    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("tab-source").click()
    assert page.get_by_test_id("source-track-panel").get_by_role("button", name="删除此曲").is_visible()
    legacy_cover = page.get_by_test_id("source-track-details").get_by_role("img", name="Song B 封面")
    expect(legacy_cover).to_have_attribute("src", first_cover)
    page.wait_for_function("() => document.querySelector('img[alt=\"Song B 封面\"]')?.naturalWidth > 0")
    video_queries.clear()
    page.get_by_test_id("add-track-btn").click()
    expect(page.get_by_test_id("track-netease-status")).to_have_count(0)
    page.get_by_test_id("tab-source").click()
    assert page.get_by_test_id("source-track-panel").evaluate("(panel) => panel === panel.parentElement.firstElementChild")
    assert page.get_by_test_id("source-routing").evaluate("""panel => {
      const fromSearch = panel.previousElementSibling.querySelector('.panel-legend').getBoundingClientRect();
      const routing = panel.querySelector('.panel-legend').getBoundingClientRect();
      return Math.abs(routing.left - fromSearch.left) < 1 &&
        getComputedStyle(panel).borderTopWidth === '1px' &&
        getComputedStyle(panel.nextElementSibling).borderTopWidth === '1px';
    }""")
    video_query = page.get_by_test_id("cand-search-input")
    expect(video_query).to_have_value("")
    expect(page.get_by_test_id("cand-search-btn")).to_be_disabled()
    expect(page.get_by_test_id("cand-bay")).to_contain_text("输入关键词检索视频")

    search = page.get_by_role("searchbox", name="音乐搜索关键词")
    expect(search).to_have_value("")
    search.fill("搜索结果 正确歌手")
    search.press("Enter")
    music_results = page.get_by_role("list", name="音乐搜索结果")
    expect(music_results).to_contain_text("搜索结果")
    music_results.get_by_role("button", name="搜索结果 正确歌手").click()
    expect(page.get_by_test_id("music-candidate-detail")).to_contain_text("正式专辑")
    page.get_by_role("button", name="绑定 搜索结果").click()
    expect(page.get_by_test_id("music-search")).to_have_count(0)
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "saved")
    details = page.get_by_test_id("source-track-details")
    expect(details.get_by_test_id("meta-title-input")).to_have_value("搜索结果")
    expect(details.get_by_test_id("meta-artist-input")).to_have_value("正确歌手")
    expect(details.get_by_test_id("meta-album-input")).to_have_value("正式专辑")
    expect(details.get_by_role("img", name="搜索结果 封面")).to_have_attribute("src", first_cover)
    assert video_queries == []

    page.get_by_test_id("tab-stage").click()
    expect(page.get_by_test_id("track-netease-status")).to_have_count(0)
    saved = json.loads((seeded_playlist / "playlist.json").read_text())
    assert [song["netease_id"] for song in saved["songs"]] == ["1001", "1002", "12345"]
    assert saved["songs"][-1]["cover_url"] == first_cover

    page.get_by_test_id("tab-source").click()
    video_query.fill("手动视频查询")
    with page.expect_response(lambda response: "/api/candidates?" in response.url):
        page.get_by_test_id("cand-search-btn").click()
    assert len(video_queries) == 1

    page.route("**/api/music/resolve?*", lambda route: route.fulfill(json={
        "provider": "qq_music",
        "song": {"id": "QqSong01", "title": "QQ 曲目", "artist": "其他歌手", "album": "翻唱", "cover_url": next_cover},
    }))
    page.get_by_test_id("add-track-btn").click()
    page.get_by_test_id("tab-source").click()
    search.fill("https://y.qq.com/n/ryqq/songDetail/QqSong01")
    assert page.get_by_role("button", name="解析音乐链接").is_visible()
    search.press("Enter")
    page.get_by_role("button", name="绑定 QQ 曲目").click()
    expect(page.get_by_test_id("music-search")).to_have_count(0)
    expect(details.get_by_role("img", name="QQ 曲目 封面")).to_have_attribute("src", next_cover)
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "saved")
    saved = json.loads((seeded_playlist / "playlist.json").read_text())
    assert saved["songs"][-1]["qq_music_id"] == "QqSong01"
    assert saved["songs"][-1]["netease_id"] == ""

    _reload_and_hydrate(page)
    page.get_by_test_id("rack-song-3").click()
    page.get_by_test_id("tab-source").click()
    expect(page.get_by_test_id("meta-artist-input")).to_have_value("其他歌手")
    expect(page.get_by_test_id("meta-album-input")).to_have_value("翻唱")
    expect(page.get_by_role("img", name="QQ 曲目 封面")).to_have_attribute("src", next_cover)
    panel = page.get_by_test_id("source-track-panel")
    panel.get_by_test_id("track-rebind-music").click()
    expect(search).to_be_focused()
    expect(page.get_by_role("tab", name="QQ", exact=True)).to_have_attribute("aria-selected", "true")
    panel.get_by_role("button", name="取消重新搜歌").click()
    expect(details.get_by_role("img", name="QQ 曲目 封面")).to_have_attribute("src", next_cover)
    panel.get_by_test_id("track-rebind-music").click()
    page.get_by_role("tab", name="NETEASE", exact=True).click()
    search.fill("搜索结果 正确歌手")
    search.press("Enter")
    page.get_by_role("list", name="音乐搜索结果").get_by_role("button", name="搜索结果 正确歌手").click()
    page.get_by_role("button", name="绑定 搜索结果").click()
    expect(details.get_by_role("img", name="搜索结果 封面")).to_have_attribute("src", first_cover)
    saved = json.loads((seeded_playlist / "playlist.json").read_text())
    assert saved["songs"][-1]["netease_id"] == "12345"
    assert not saved["songs"][-1].get("qq_music_id")
    runtime.assert_clean()


def test_create_duplicate_and_switch_video_projects(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    project_key = page.get_by_role("button", name="切换与管理项目", exact=True)
    dialog = page.get_by_role("dialog", name="PROJECTS", exact=True)
    theme = page.get_by_test_id("theme-toggle")
    for panel_color in ("rgb(235, 233, 225)", "rgb(20, 22, 26)"):
        project_key.click()
        expect(dialog).to_have_css("background-color", panel_color)
        expect(dialog.get_by_role("button", name="关闭", exact=True)).to_be_visible()
        page.keyboard.press("Escape")
        expect(project_key).to_be_focused()
        theme.click()

    project_key.click()
    page.get_by_role("button", name="新建项目", exact=True).click()
    page.get_by_label("新项目名称", exact=True).fill("Second edit")
    page.get_by_role("checkbox", name="复制当前歌单与剪辑参数").check()
    page.get_by_role("button", name="创建项目", exact=True).click()
    expect(page.get_by_test_id("project-display")).to_have_text("Second edit")
    assert page.get_by_test_id("rack-song-0").is_visible()
    active_id = json.loads((seeded_playlist / "playlist.json").read_text())["project_id"]
    assert (seeded_playlist / "playlist_projects" / "default" / "playlist.json").is_file()

    page.get_by_role("button", name="切换与管理项目", exact=True).click()
    page.get_by_role("button", name="新建项目", exact=True).click()
    page.get_by_label("新项目名称", exact=True).fill("Blank edit")
    page.get_by_role("button", name="创建项目", exact=True).click()
    expect(page.get_by_test_id("project-display")).to_have_text("Blank edit")
    assert page.get_by_test_id("empty-state").is_visible()
    assert (seeded_playlist / "playlist_projects" / active_id / "playlist.json").is_file()
    page.get_by_role("button", name="切换与管理项目", exact=True).click()
    page.get_by_role("listitem").filter(has_text="Second edit").get_by_role("button", name="切换").click()
    expect(page.get_by_test_id("project-display")).to_have_text("Second edit")
    assert page.get_by_test_id("rack-song-0").is_visible()
    page.get_by_role("button", name="切换与管理项目", exact=True).click()
    page.get_by_role("button", name="删除项目 Blank edit", exact=True).click()
    page.get_by_role("button", name="确认移入回收站", exact=True).click()
    expect(page.get_by_text("Blank edit", exact=True)).to_have_count(0)
    page.get_by_role("button", name="删除项目 Second edit", exact=True).click()
    page.get_by_role("button", name="确认移入回收站", exact=True).click()
    expect(page.get_by_test_id("project-display")).not_to_have_text("Second edit")
    archived = seeded_playlist / "playlist_projects" / ".trash" / f"{active_id}.json"
    assert json.loads(archived.read_text())["output_sequence_name"] == "Second edit"
    page.get_by_role("button", name="切换与管理项目", exact=True).click()
    expect(page.get_by_role("button", name="删除项目", exact=False)).to_be_disabled()
    runtime.assert_clean()


def test_missing_filter_excludes_track_with_only_processed_video(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    (seeded_playlist / "raw" / "song_a.mp4").unlink()
    _goto_studio(page, url)
    _expect_contains(page.get_by_test_id("filter-miss"), "(1)")
    page.get_by_test_id("filter-miss").click()
    assert page.get_by_test_id("rack-song-0").count() == 0
    assert page.get_by_test_id("rack-song-1").is_visible()
    runtime.assert_clean()


def test_workstation_shortcuts_seek_across_tabs_and_restore_defaults(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)
    _goto_studio(page, url)
    video = page.get_by_test_id("monitor-video")
    page.wait_for_function("() => document.querySelector('[data-testid=monitor-video]')?.readyState >= 1")
    video.evaluate("video => { video.currentTime = 1; }")

    page.get_by_test_id("tab-stage").click()
    page.keyboard.press("ArrowRight")
    assert video.evaluate("video => video.currentTime") == pytest.approx(1.5, abs=0.05)
    page.keyboard.press("Shift+ArrowRight")
    assert video.evaluate("video => video.currentTime") == pytest.approx(3.5, abs=0.05)
    page.get_by_test_id("tab-source").click()
    page.get_by_test_id("meta-title-input").focus()
    page.keyboard.press("ArrowLeft")
    assert video.evaluate("video => video.currentTime") == pytest.approx(3.5, abs=0.05)
    page.get_by_test_id("tab-trim").click()
    page.keyboard.press("Equal")
    _expect_contains(page.get_by_test_id("lyrics-offset-readout"), "+0.2")
    page.get_by_test_id("monitor-stage").focus()
    page.keyboard.press("X")
    expect(page.get_by_role("button", name="切回原素材预览")).to_be_visible()
    page.locator(".song-effect-preview video").first.wait_for()
    page.keyboard.press("ArrowLeft")
    _expect_contains(page.locator(".monitor-playhead"), "0:03.0")
    page.keyboard.press("ArrowRight")
    _expect_contains(page.locator(".monitor-playhead"), "0:03.5")
    page.keyboard.press("X")
    expect(page.get_by_role("button", name="切换到 FX 特效预览")).to_be_visible()


    page.get_by_role("button", name="快捷键设置", exact=True).click()
    settings = page.get_by_role("dialog", name="SHORTCUTS")
    change = settings.get_by_role("button", name="修改快捷键：前进 0.5 秒", exact=True)
    change.click()
    page.keyboard.press("Space")
    expect(settings.get_by_role("alert")).to_contain_text("播放 / 暂停")
    page.keyboard.press("G")
    expect(change).to_have_text("G")
    change_save = settings.get_by_role("button", name="修改快捷键：保存", exact=True)
    change_save.click()
    page.keyboard.press("S")
    expect(change_save).to_have_text("S")
    settings.get_by_role("button", name="关闭快捷键设置").click()
    expect(settings).to_be_hidden()
    page.get_by_test_id("tab-trim").click()
    page.keyboard.press("ArrowRight")
    assert video.evaluate("video => video.currentTime") == pytest.approx(3.5, abs=0.05)
    page.keyboard.press("G")
    assert video.evaluate("video => video.currentTime") == pytest.approx(4.0, abs=0.05)

    page.get_by_test_id("tab-trim").click()
    editor = page.get_by_test_id("reason-textarea")
    editor.fill("copy")
    editor.press("End")
    page.keyboard.press("s")
    expect(editor).to_have_value("copys")
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "dirty")

    _reload_and_hydrate(page)
    page.get_by_role("button", name="快捷键设置", exact=True).click()
    expect(change).to_have_text("G")
    settings.get_by_role("button", name="恢复默认", exact=True).click()
    expect(change).to_have_text("→")
    settings.get_by_role("button", name="关闭快捷键设置").click()

    page.get_by_role("tab", name="Sequence Edit").click()
    stage = page.get_by_test_id("monitor-stage")
    stage.focus()
    playhead = page.get_by_role("slider", name="Sequence playhead")
    before = int(playhead.input_value())
    page.keyboard.press("ArrowRight")
    assert int(playhead.input_value()) == before + 30
    page.keyboard.press("Period")
    assert int(playhead.input_value()) == before + 31
    page.keyboard.press("Z")
    expect(page.get_by_test_id("sequence-tape-zoom-reset")).to_be_visible()
    page.keyboard.press("Space")
    expect(page.get_by_test_id("transport-play")).to_have_accessible_name("暂停序列播放")
    page.keyboard.press("Space")
    expect(page.get_by_test_id("transport-play")).to_have_accessible_name("播放完整序列")
    runtime.assert_clean()


def test_track_transport_shortcuts_after_pointer_effect_edits(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    _seed_sync_lyrics_media(seeded_playlist)
    page, url, runtime = browser_page
    _goto_studio(page, url)
    stage = page.get_by_test_id("monitor-stage")
    page.get_by_role("button", name="切换到 FX 特效预览", exact=True).click()
    expect(stage).to_be_focused()
    page.get_by_test_id("tab-stage").click()
    _select_fx_preset(page, "fx-visual-select", "cover", confirm=False)
    knob = page.get_by_test_id("fx-visual-select")
    readout = page.get_by_test_id("fx-visual-select-readout")
    knob.click()
    expect(readout).to_have_attribute("data-pending", "false")
    expect(stage).to_be_focused()
    page.keyboard.press("Shift+ArrowLeft")
    _expect_contains(page.locator(".monitor-playhead"), "0:01.0")
    page.keyboard.press("ArrowRight")
    _expect_contains(page.locator(".monitor-playhead"), "0:01.5")
    play = page.get_by_test_id("transport-play")
    page.keyboard.press("Space")
    expect(play).to_have_accessible_name("暂停播放")
    page.keyboard.press("Space")
    expect(play).to_have_accessible_name("播放试听")

    glitch = page.get_by_test_id("fx-mod-glitch")
    glitch.click()
    expect(stage).to_be_focused()
    page.keyboard.press("Enter")
    expect(play).to_have_accessible_name("暂停播放")
    expect(glitch).to_have_attribute("aria-pressed", "true")
    page.keyboard.press("Space")
    expect(play).to_have_accessible_name("播放试听")
    glitch.focus()
    page.keyboard.press("Space")
    expect(glitch).to_have_attribute("aria-pressed", "false")
    expect(glitch).to_be_focused()
    expect(play).to_have_accessible_name("播放试听")

    theme = page.get_by_test_id("theme-toggle")
    theme.click()
    theme_after = page.locator("html").get_attribute("data-theme")
    expect(theme).to_be_focused()
    page.keyboard.press("Space")
    expect(play).to_have_accessible_name("暂停播放")
    assert page.locator("html").get_attribute("data-theme") == theme_after
    page.keyboard.press("Space")
    expect(play).to_have_accessible_name("播放试听")
    assert page.locator("html").get_attribute("data-theme") == theme_after
    runtime.assert_clean()


def test_monitor_fullscreen_toggle_matches_transport_key_size(browser_page):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)
    assert page.locator(".topbar").get_by_test_id("fullscreen-btn").count() == 0
    button = page.get_by_test_id("fullscreen-btn")
    play_box = page.get_by_test_id("transport-play").bounding_box()
    button_box = button.bounding_box()
    assert button_box["width"] == play_box["width"]
    assert button_box["height"] == play_box["height"]

    stage = page.get_by_test_id("monitor-stage")
    assert stage.evaluate("stage => getComputedStyle(stage).backgroundImage.startsWith('radial-gradient(')")
    button.click()
    expect(stage).to_be_focused()
    assert stage.evaluate("""stage => document.fullscreenElement === stage &&
        getComputedStyle(stage).backgroundImage === "none" &&
        stage.clientWidth === innerWidth && stage.clientHeight === innerHeight &&
        !stage.querySelector('.screen-bar, .meter-strip, .scrubber-box')""")
    video = stage.get_by_test_id("monitor-video")
    expect(video).to_be_visible()
    stage.press("Space")
    page.wait_for_function("() => !document.querySelector('[data-testid=monitor-video]').paused")
    stage.press("Space")
    page.wait_for_function("() => document.querySelector('[data-testid=monitor-video]').paused")
    stage.get_by_test_id("exit-fullscreen-btn").click()
    page.wait_for_function("() => !document.fullscreenElement", timeout=3000)
    expect(page.get_by_role("button", name="全屏预览画面")).to_be_visible()
    runtime.assert_clean()


def test_sequence_fullscreen_toggle_matches_transport_key_size(browser_page):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1470, "height": 923})
    page.goto(url)
    page.get_by_role("tab", name="Sequence Edit").click()
    page.locator(".sequence-monitor").wait_for(state="visible", timeout=5000)
    button = page.get_by_test_id("fullscreen-btn")
    play_box = page.get_by_test_id("transport-play").bounding_box()
    button_box = button.bounding_box()
    assert button_box["width"] == play_box["width"]
    assert button_box["height"] == play_box["height"]

    stage = page.get_by_test_id("monitor-stage")
    assert stage.evaluate("stage => getComputedStyle(stage).backgroundImage.startsWith('radial-gradient(')")
    button.click()
    expect(stage).to_be_focused()
    assert stage.evaluate("""stage => document.fullscreenElement === stage &&
        getComputedStyle(stage).backgroundImage === "none" &&
        stage.clientWidth === innerWidth && stage.clientHeight === innerHeight &&
        !stage.querySelector('.screen-bar, .meter-strip, .scrubber-box')""")
    picture = stage.locator(":scope > div").first.bounding_box()
    bounds = stage.bounding_box()
    assert picture["width"] / picture["height"] == pytest.approx(16 / 9, abs=0.01)
    assert picture["x"] + picture["width"] / 2 == pytest.approx(bounds["width"] / 2, abs=1)
    assert picture["y"] + picture["height"] / 2 == pytest.approx(bounds["height"] / 2, abs=1)
    stage.get_by_test_id("exit-fullscreen-btn").click()
    page.wait_for_function("() => !document.fullscreenElement", timeout=3000)
    expect(page.get_by_role("button", name="全屏预览画面")).to_be_visible()
    runtime.assert_clean()


@pytest.mark.parametrize("play_key", ["Enter", "Space"])
def test_track_play_shortcut_uses_new_song_after_rack_navigation(browser_page, seeded_playlist, play_key):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)
    shutil.copyfile(FIXTURE_MEDIA_DIR / "project-review.mp4", seeded_playlist / "raw" / "song_b.mp4")
    pl_path = seeded_playlist / "playlist.json"
    playlist = json.loads(pl_path.read_text(encoding="utf-8"))
    playlist["songs"][1].update(start="0:01.5", end="0:04.5", file_path="raw/song_b.mp4")
    save_playlist(playlist, pl_path)
    _goto_studio(page, url)
    page.get_by_test_id("rack-song-0").click()
    page.keyboard.press("ArrowDown")
    expect(page.get_by_test_id("deck-title")).to_have_text("Song B")
    expect(page.get_by_test_id("rack-song-1")).to_be_focused()
    page.keyboard.press(play_key)
    expect(page.get_by_test_id("deck-title")).to_have_text("Song B")
    page.wait_for_function("""() => {
      const video = document.querySelector('[data-testid=monitor-video]');
      return video?.currentSrc.includes('/api/media/1?') && !video.paused && video.currentTime >= 1.5;
    }""", timeout=5000)
    page.keyboard.press(play_key)
    assert page.get_by_test_id("monitor-video").evaluate("video => video.paused")

    page.keyboard.press("M")
    expect(page.get_by_role("tab", name="Sequence Edit")).to_have_attribute("aria-selected", "true")
    page.keyboard.press("M")
    expect(page.get_by_role("tab", name="Track Edit")).to_have_attribute("aria-selected", "true")
    runtime.assert_clean()


def test_control_tooltips_clear_clipping_and_skip_text_labels(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)
    _goto_studio(page, url)
    tooltip = page.get_by_role("tooltip")

    track_tab = page.get_by_role("tab", name="Track Edit")
    track_tab.hover()
    expect(tooltip).to_have_text("单曲剪辑模式 · M")
    expect(tooltip).to_be_visible()
    rail = track_tab.locator("..").bounding_box()
    assert tooltip.bounding_box()["y"] >= rail["y"] + rail["height"] - 4
    assert tooltip.evaluate("element => element.matches(':popover-open')")
    page.keyboard.press("Escape")
    expect(tooltip).to_be_hidden()

    page.get_by_test_id("tab-trim").click()
    align = page.get_by_test_id("lyrics-align-btn")
    align.locator("..").locator(".lyric-seek").focus()
    page.keyboard.press("Tab")
    expect(align).to_be_focused()
    expect(tooltip).to_have_text("将高亮歌词对齐到当前播放位置")
    assert align.evaluate("""button =>
      button.matches(':focus-visible') &&
      getComputedStyle(button, '::after').content === 'none'
    """)
    align.hover()
    expect(tooltip).to_have_css("background-color", re.compile(r"^rgb\("))
    light_background = tooltip.evaluate("element => getComputedStyle(element).backgroundColor")
    _maybe_shot(page, "tooltip_lyric_light")

    theme_toggle = page.get_by_test_id("theme-toggle")
    theme_toggle.click()
    align.hover()
    expect(tooltip).to_have_text("将高亮歌词对齐到当前播放位置")
    expect(tooltip).to_have_css("background-color", re.compile(r"^rgb\("))
    assert tooltip.evaluate("element => getComputedStyle(element).backgroundColor") != light_background
    _maybe_shot(page, "tooltip_lyric_dark")
    theme_toggle.click()

    add_clip = page.get_by_test_id("add-clip-btn")
    add_clip.hover()
    expect(tooltip).to_have_text("新增截取片段")
    bubble = tooltip.bounding_box()
    trigger = add_clip.bounding_box()
    assert 0 <= bubble["y"] < bubble["y"] + bubble["height"] <= page.viewport_size["height"]
    if tooltip.get_attribute("data-side") == "above":
        assert bubble["y"] + bubble["height"] <= trigger["y"]
    else:
        assert bubble["y"] >= trigger["y"] + trigger["height"]
    assert tooltip.evaluate("element => element.matches(':popover-open') && getComputedStyle(element, '::after').width === '10px'")
    fullscreen = page.get_by_test_id("fullscreen-btn")
    fullscreen.click()
    page.wait_for_function("() => document.fullscreenElement")
    page.mouse.move(0, 0)
    exit_button = page.get_by_test_id("exit-fullscreen-btn")
    exit_button.hover()
    expect(tooltip).to_have_text("退出全屏预览")
    expect(tooltip).to_be_visible()
    assert tooltip.evaluate("element => element.matches(':popover-open')")
    exit_button.click()
    expect(tooltip).to_be_hidden()
    runtime.assert_clean()


def test_tactile_buttons_recess_when_pressed(browser_page):
    page, url, runtime = browser_page
    _goto_studio(page, url)
    key = page.get_by_test_id("batch-menu-btn")
    track_tab = page.get_by_role("tab", name="Track Edit")
    sequence_tab = page.get_by_role("tab", name="Sequence Edit")
    page.add_style_tag(content=".shell * { transition: none !important; }")

    def is_recessed(locator):
        return locator.evaluate("""element => {
            const shadow = getComputedStyle(element).boxShadow;
            return shadow.includes('inset') &&
                shadow.split(/,(?![^()]*\\))/).every(layer => layer.includes('inset'));
        }""")

    for theme in ("light", "dark"):
        if theme == "dark":
            page.get_by_test_id("theme-toggle").click()
            studio = page.get_by_test_id("studio-btn")
            assert studio.evaluate("element => getComputedStyle(element).boxShadow") == "none"
        assert not is_recessed(key)
        key.hover()
        raised_y = key.bounding_box()["y"]
        page.mouse.down()
        if theme == "light":
            assert is_recessed(key)
        else:
            assert key.evaluate("element => getComputedStyle(element).boxShadow") == "none"
            assert key.evaluate("element => getComputedStyle(element).borderTopColor") == "rgb(119, 119, 119)"
        assert key.bounding_box()["y"] > raised_y
        page.mouse.move(0, 0)
        page.mouse.up()
        assert not is_recessed(key)

        sequence_tab.click()
        assert sequence_tab.get_attribute("aria-selected") == "true"
        assert not is_recessed(sequence_tab)
        assert sequence_tab.evaluate("""(tab, theme) => {
            const light = getComputedStyle(tab.lastElementChild);
            const style = getComputedStyle(tab);
            const palette = document.createElement('span');
            palette.style.color = 'var(--ink)';
            palette.style.backgroundColor = 'var(--selection-signal)';
            tab.append(palette);
            const expected = getComputedStyle(palette);
            const color = theme === 'light' ? 'rgb(26, 26, 26)' : expected.color;
            const matches = style.backgroundColor === color &&
                light.backgroundColor === expected.backgroundColor;
            palette.remove();
            return matches && light.position === 'absolute' && light.top === '3px' && light.right === '3px';
        }""", theme)
        track_tab.click()

    runtime.assert_clean()


def test_theme_persistence_and_shell_navigation(browser_page):
    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)

    assert page.evaluate("document.documentElement.getAttribute('data-theme')") == "light"
    assert "MRV–02" in page.get_by_test_id("brand-plate").inner_text()
    assert page.locator(".topbar").get_by_test_id("spec-pill").count() == 0
    grip = page.get_by_role("button", name="调整工作台尺寸")
    assert grip.evaluate("element => getComputedStyle(element).backgroundImage") == "none"
    grip_box = grip.bounding_box()
    x, y = grip_box["x"] + grip_box["width"] / 2, grip_box["y"] + grip_box["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x - 190, y, steps=5)
    page.mouse.up()
    assert page.locator(".shell").bounding_box()["width"] == pytest.approx(1100, abs=1)
    rack = page.get_by_test_id("track-rack")
    expand = page.get_by_role("button", name="展开曲目列表")
    expand.wait_for()
    assert rack.bounding_box()["width"] == pytest.approx(84, abs=1)
    expand.click()
    assert rack.bounding_box()["width"] >= 200
    page.reload(wait_until="domcontentloaded")
    page.get_by_role("button", name="收起曲目列表").wait_for()
    assert rack.bounding_box()["width"] >= 200
    page.get_by_role("button", name="收起曲目列表").click()
    assert rack.bounding_box()["width"] == pytest.approx(84, abs=1)
    page.reload(wait_until="domcontentloaded")
    expand.wait_for()
    assert rack.bounding_box()["width"] == pytest.approx(84, abs=1)
    assert page.evaluate("""() => {
      const chrome = document.querySelector('.workbench-top-controls');
      const display = chrome.querySelector('.project-display').getBoundingClientRect();
      const key = chrome.querySelector('[data-testid="project-key"]').getBoundingClientRect();
      const tasks = chrome.querySelector('[aria-label="Tasks"]').getBoundingClientRect();
      return !chrome.closest('.shell') && display.width > 50 && display.right <= key.left && key.right <= tasks.left;
    }""")
    grip.dblclick()
    assert rack.bounding_box()["width"] == pytest.approx(84, abs=1)
    expand.click()

    assert page.get_by_test_id("print-save").get_attribute("data-save-state") == "saved"
    name = _open_project_name_editor(page)
    name.fill("Daily Showcase Seq")
    name.press("Enter")
    page.wait_for_function(
        """() => document.querySelector('[data-testid="project-display"]').textContent === 'Daily Showcase Seq'
          && document.querySelector('[data-testid="print-save"]').dataset.saveState === 'saved'""",
        timeout=5000,
    )
    _assert_no_layout_overflow(
        page,
        required_testids=(
            "brand-plate",
            "project-display",
            "print-save",
            "theme-toggle",
            "batch-menu-btn",
            "studio-btn",
            "export-btn",
            "track-rack",
            "filter-all",
            "filter-miss",
            "rack-intro",
            "rack-song-0",
            "rack-song-1",
            "add-track-btn",
            "tab-trim",
            "tab-source",
            "tab-stage",
        ),
    )
    _maybe_shot(page, "day_trim")

    page.get_by_test_id("theme-toggle").click()
    assert page.evaluate("document.documentElement.getAttribute('data-theme')") == "dark"
    _assert_no_layout_overflow(page, required_testids=("brand-plate", "theme-toggle", "deck-title"))
    page.evaluate("() => document.fonts.ready")
    _maybe_shot(page, "night_trim")

    _reload_and_hydrate(page, has_songs=True)
    assert page.evaluate("document.documentElement.getAttribute('data-theme')") == "dark"
    assert page.get_by_test_id("project-display").inner_text() == "Daily Showcase Seq"

    page.get_by_test_id("theme-toggle").click()
    assert page.evaluate("document.documentElement.getAttribute('data-theme')") == "light"
    _reload_and_hydrate(page, has_songs=True)
    assert page.evaluate("document.documentElement.getAttribute('data-theme')") == "light"

    with runtime.allow_http_error("/api/media/1", 404):
        page.get_by_test_id("rack-song-1").click()
        _expect_contains(page.get_by_test_id("deck-title"), "Song B")
        page.keyboard.press("ArrowDown")
        _expect_contains(page.get_by_test_id("deck-title"), "Song B")

        page.get_by_test_id("rack-song-0").click()
        _expect_contains(page.get_by_test_id("deck-title"), "Song A")
        page.keyboard.press("ArrowUp")
        _expect_contains(page.get_by_test_id("deck-title"), "Song A")

        page.keyboard.press("ArrowDown")
        _expect_contains(page.get_by_test_id("deck-title"), "Song B")
        page.keyboard.press("ArrowUp")
        _expect_contains(page.get_by_test_id("deck-title"), "Song A")

        _open_project_name_editor(page).click()
        page.keyboard.press("ArrowDown")
        page.keyboard.press("2")
        _expect_contains(page.get_by_test_id("deck-title"), "Song A")
        assert page.get_by_test_id("lyrics-panel").is_visible()
        page.keyboard.press("Escape")
        page.get_by_test_id("brand-plate").click()

        page.get_by_test_id("filter-miss").click()
        assert page.locator('[data-testid^="rack-song-"]').count() == 1
        page.get_by_test_id("filter-all").click()
        assert page.locator('[data-testid^="rack-song-"]').count() == 2

    page.get_by_test_id("add-track-btn").click()
    assert page.locator('[data-testid^="rack-song-"]').count() == 3
    _expect_contains(page.get_by_test_id("deck-title"), "未命名曲目")
    runtime.assert_clean()


def test_workstation_moves_without_a_toggle(browser_page):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    shell = page.locator(".shell")
    handle = page.get_by_test_id("brand-plate")
    handle.wait_for()
    original = shell.bounding_box()

    def drag_workstation(dx, dy):
        bounds = handle.bounding_box()
        x = bounds["x"] + bounds["width"] / 2
        y = bounds["y"] + bounds["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + dx, y + dy, steps=5)
        page.mouse.up()

    expect(page.get_by_role("button", name="Move workstation")).to_have_count(0)
    drag_workstation(40, 30)
    moved = shell.bounding_box()
    assert moved["x"] == pytest.approx(original["x"] + 40, abs=1)
    assert moved["y"] == pytest.approx(original["y"] + 30, abs=1)
    assert moved["width"] == original["width"] and moved["height"] == original["height"]

    handle.press("ArrowLeft")
    assert shell.bounding_box()["x"] == pytest.approx(moved["x"] - 16, abs=1)
    handle.dblclick()
    assert shell.bounding_box() == original

    drag_workstation(400, 400)
    at_edge = shell.bounding_box()
    assert at_edge["x"] + at_edge["width"] <= 1440
    assert at_edge["y"] + at_edge["height"] <= 900
    page.set_viewport_size({"width": 900, "height": 700})
    page.wait_for_function("""() => {
      const shell = document.querySelector('.shell').getBoundingClientRect();
      return shell.left >= 0 && shell.top >= 0 && shell.right <= innerWidth && shell.bottom <= innerHeight;
    }""")
    handle.press("Home")
    centered = shell.bounding_box()
    assert centered["x"] == pytest.approx(12, abs=1)
    assert centered["y"] == pytest.approx(34, abs=1)
    runtime.assert_clean()


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_workbench_backdrop_tracks_chassis_position(browser_page, theme):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1600, "height": 1000})
    _goto_studio(page, url)
    if theme == "dark":
        page.get_by_test_id("theme-toggle").click()
    shell = page.locator(".shell")
    marks = page.locator(".workbench-marks")
    surface = page.locator(".workbench-surface")
    coordinates = marks.locator(".workbench-coordinates")

    def check_position():
        page.wait_for_function("""() => {
          const shell = document.querySelector('.shell').getBoundingClientRect();
          const surface = document.querySelector('.workbench-surface');
          const digits = [...document.querySelectorAll('.workbench-digits')].map(el => Number(el.textContent));
          return digits[0] === Math.round(shell.left) && digits[1] === Math.round(shell.top)
            && parseFloat(surface.style.getPropertyValue('--workbench-center-x')) === shell.x + shell.width / 2
            && parseFloat(surface.style.getPropertyValue('--workbench-center-y')) === shell.y + shell.height / 2;
        }""", timeout=3000)

    expect(marks).to_have_css("pointer-events", "none")
    expect(surface).to_have_css("pointer-events", "none")
    if theme == "dark":
        expect(surface).to_have_css("background-color", "rgb(24, 26, 30)")
        expect(surface).to_have_css("background-image", re.compile(r"radial-gradient"))
        expect(shell).to_have_css("background-color", "rgb(11, 11, 11)")
        expect(shell).to_have_css("background-image", "none")
        expect(shell).not_to_have_css("box-shadow", "none")
        expect(shell).to_have_css("outline-width", "1px")
        expect(page.get_by_test_id("export-btn")).to_have_css("background-color", "rgb(255, 255, 255)")
        expect(page.locator(".edit-mode-keys [role='tablist']")).to_have_css("background-color", "rgb(26, 26, 26)")
        expect(page.locator(".monitor-time")).to_have_css("font-family", re.compile("Space Mono"))
        expect(page.locator(".monitor-playhead")).to_have_css("font-family", re.compile("Doto Variable"))
        expect(page.locator(".monitor-playhead")).to_have_css("font-size", "46px")
        expect(page.locator(".rack-item.active")).to_have_css("border-left-width", "2px")
        expect(page.locator(".screen-bezel")).to_have_css("background-image", "none")
        assert page.evaluate("""async () => (await Promise.all([
          document.fonts.load('700 46px "Doto Variable"', '012'),
          document.fonts.load('400 13px "Space Grotesk Variable"', 'Studio'),
          document.fonts.load('400 11px "Space Mono"', '012')
        ])).every(faces => faces.length > 0)""")
        page.get_by_test_id("brand-plate").focus()
        page.keyboard.press("Tab")
        expect(page.locator(".shell :focus-visible")).to_have_css("outline-color", "rgb(232, 232, 232)")
    else:
        expect(shell).to_have_css("background-color", "rgb(238, 238, 236)")
        expect(page.locator(".project-selector.workbench-island")).to_have_css("background-color", "rgb(235, 233, 225)")
        page.get_by_test_id("tab-trim").click()
        copy_panel = page.get_by_test_id("reason-panel")
        copy_color = copy_panel.evaluate("el => getComputedStyle(el).backgroundColor")
        expect(page.get_by_test_id("reason-textarea")).to_have_css("background-color", copy_color)
        assert page.evaluate("""() => {
          const surfaces = ['.rack', '.monitor-col', '.reason-col'];
          const textured = ['.reason-textarea', '.rack-item.active',
            '[data-testid="topbar-save-btn"]', '[data-testid="transport-play"]',
            '.reason-col [role="tablist"]', '.reason-col [aria-selected="true"]'];
          const flat = ['.screen-stage', '.scrubber-track', '.meter-strip', '.rack-thumb'];
          return surfaces.every(selector => {
            const panel = document.querySelector(selector);
            const style = getComputedStyle(panel);
            return style.backgroundImage.includes('data:image/png;base64,') && style.backgroundSize === '200px 200px';
          }) && textured.every(selector => {
            const el = document.querySelector(selector);
            return el && getComputedStyle(el).backgroundImage.includes('data:image/png;base64,');
          }) && flat.every(selector => {
            const el = document.querySelector(selector);
            return el && !getComputedStyle(el).backgroundImage.includes('data:image/png;base64,');
          });
        }""")
        assert page.evaluate("""() => {
          const panelGrain = getComputedStyle(document.querySelector('.rack')).backgroundImage;
          return ['[data-testid="transport-play"]', '.reason-col [aria-selected="true"]']
            .every(selector => {
              const style = getComputedStyle(document.querySelector(selector));
              return !style.backgroundImage.includes(panelGrain) && style.backgroundSize.includes('64px 64px');
            });
        }""")
        assert shell.evaluate("el => getComputedStyle(el).backgroundImage.includes('data:image/png;base64,')")
        expect(surface).to_have_css("background-color", "rgb(209, 210, 212)")
        assert surface.evaluate("""el => {
          const shell = document.querySelector('.shell');
          return getComputedStyle(el).backgroundImage.includes('radial-gradient') &&
            getComputedStyle(shell).boxShadow.includes('10px 14px 22px -6px') &&
            getComputedStyle(el, '::after').content === 'none';
        }""")
        for section in [".rack-header", ".rack-list", ".rack-footer"]:
            expect(page.locator(section)).to_have_css("box-shadow", "none")
        set_in = page.get_by_role("button", name="设为当前入点")
        set_out = page.get_by_role("button", name="设为当前出点")
        assert set_out.evaluate("el => getComputedStyle(el).boxShadow") == set_in.evaluate(
            "el => getComputedStyle(el).boxShadow"
        )
        page.get_by_test_id("tab-trim").click()
        expect(page.get_by_test_id("lyrics-panel")).to_have_css("background-size", "200px 200px")
        for control in [page.get_by_test_id("transport-play"), set_in, page.locator(".knob-grip").first]:
            control.wait_for()
            assert control.evaluate(r"""el => {
              const shadow = getComputedStyle(el).boxShadow;
              return shadow !== 'none' && shadow.split(/,(?![^()]*\))/).some(layer => !layer.includes('inset'));
            }""")
    check_position()
    _maybe_shot(page, f"workbench-{theme}-center")
    if theme == "light" and os.environ.get("MRV_SCREENSHOT_DIR"):
        import base64

        bounds = shell.bounding_box()
        session = page.context.new_cdp_session(page)
        shot = session.send("Page.captureScreenshot", {"clip": {
            "x": bounds["x"] - 12, "y": bounds["y"] + bounds["height"] - 246,
            "width": 690, "height": 274, "scale": 2,
        }})
        (Path(os.environ["MRV_SCREENSHOT_DIR"]) / "matte-shell-lower-left.png").write_bytes(base64.b64decode(shot["data"]))
        corner = session.send("Page.captureScreenshot", {"clip": {
            "x": bounds["x"] + bounds["width"] - 100, "y": bounds["y"] - 12,
            "width": 142, "height": 164, "scale": 3,
        }})
        (Path(os.environ["MRV_SCREENSHOT_DIR"]) / "lighting-upper-right.png").write_bytes(base64.b64decode(corner["data"]))
        controls = session.send("Page.captureScreenshot", {"clip": {
            "x": bounds["x"] + 285, "y": bounds["y"] + bounds["height"] - 273,
            "width": 940, "height": 253, "scale": 1.5,
        }})
        (Path(os.environ["MRV_SCREENSHOT_DIR"]) / "lighting-controls-detail.png").write_bytes(base64.b64decode(controls["data"]))
        detail = session.send("Page.captureScreenshot", {"clip": {
            "x": bounds["x"] - 10, "y": bounds["y"] + 164,
            "width": 166, "height": 110, "scale": 3,
        }})
        (Path(os.environ["MRV_SCREENSHOT_DIR"]) / "matte-grain-300.png").write_bytes(base64.b64decode(detail["data"]))
        metrics = {"width": 1600, "height": 1000, "mobile": False, "deviceScaleFactor": 2}
        session.send("Emulation.setDeviceMetricsOverride", metrics)
        page.wait_for_function("() => devicePixelRatio === 2")
        hidpi = base64.b64decode(session.send("Page.captureScreenshot", {"captureBeyondViewport": False})["data"])
        assert int.from_bytes(hidpi[16:20], "big") == 3200
        (Path(os.environ["MRV_SCREENSHOT_DIR"]) / "matte-grain-light-2x.png").write_bytes(hidpi)
        session.send("Emulation.setDeviceMetricsOverride", {**metrics, "deviceScaleFactor": 1})
        session.detach()
    if theme == "light":
        play = page.get_by_test_id("transport-play")
        editor = page.get_by_test_id("reason-textarea")
        html = page.locator("html")
        dial = page.locator(".knob-grip").first
        lamp = dial.evaluate("el => getComputedStyle(el).backgroundImage")
        assert "30% 30%" in lamp
        surface_image = shell.evaluate("el => getComputedStyle(el).backgroundImage")
        page.get_by_test_id("tab-trim").click()
        expect(play).to_have_css("box-shadow", re.compile(r" 3px 5px 6px"))
        expect(editor).to_have_css("box-shadow", re.compile(r" 2px 2px 3px .*inset"))
        html.evaluate("el => el.style.setProperty('--lx', '-1')")
        expect(play).to_have_css("box-shadow", re.compile(r" -3px 5px 6px"))
        expect(editor).to_have_css("box-shadow", re.compile(r" -2px 2px 3px .*inset"))
        assert shell.evaluate("el => getComputedStyle(el).boxShadow.includes('-10px 14px 22px')")
        page.get_by_test_id("tab-trim").click()
        assert "70% 30%" in dial.evaluate("el => getComputedStyle(el).backgroundImage")
        assert shell.evaluate("el => getComputedStyle(el).backgroundImage") != surface_image
        _maybe_shot(page, "lighting-mirrored")
        html.evaluate("el => el.style.removeProperty('--lx')")

        play.hover()
        page.mouse.down()
        expect(play).to_have_css("transform", "matrix(1, 0, 0, 1, 1, 1)")
        assert play.evaluate("el => getComputedStyle(el).boxShadow.includes('1px 1px 2px') ")
        if os.environ.get("MRV_SCREENSHOT_DIR"):
            key = play.bounding_box()
            page.screenshot(
                path=str(Path(os.environ["MRV_SCREENSHOT_DIR"]) / "lighting-pressed.png"),
                clip={"x": key["x"] - 10, "y": key["y"] - 30, "width": 204, "height": 80},
            )
        page.mouse.move(30, 50)
        page.mouse.up()
    handle = page.get_by_test_id("brand-plate").bounding_box()
    x, y = handle["x"] + handle["width"] / 2, handle["y"] + handle["height"] / 2
    initial = coordinates.inner_text()
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 79, y + 96, steps=6)
    check_position()
    assert coordinates.inner_text() != initial
    during_drag = coordinates.inner_text()
    page.mouse.up()
    expect(coordinates).to_have_text(during_drag)
    page.mouse.move(34, 56)
    _maybe_shot(page, f"workbench-{theme}-moved")

    for tab, container, minimum in [("source", ".source-panels", 3), ("stage", ".stage-layout", 1), ("cue", ".cue-view", 1), ("overlays", ".song-inspector", 1)]:
        page.get_by_test_id(f"tab-{tab}").click()
        panels = page.locator(f"{container} .panel-box")
        assert panels.count() >= minimum
        assert panels.evaluate_all("""(panels, light) => panels.every(panel => {
          const { backgroundColor, backgroundImage } = getComputedStyle(panel);
          return light ? backgroundColor === 'rgb(230, 230, 228)' &&
            backgroundImage.includes('data:image/png;base64,') :
            !backgroundImage.includes('data:image/png;base64,');
        })""", theme == "light")
        fields = page.locator(f"{container} :is(.te-input, .te-select, .te-textarea)")
        if tab == "source":
            assert fields.count() > 0
        assert fields.evaluate_all("""(fields, light) => fields.every(field => {
          const style = getComputedStyle(field);
          const textured = style.backgroundImage.includes('data:image/png;base64,');
          return light ? textured && style.backgroundColor === 'rgb(239, 239, 237)' &&
            style.boxShadow.includes('2px 2px 3px') : !textured;
        })""", theme == "light")
        _maybe_shot(page, f"workbench-{theme}-{tab}")

    if theme == "dark":
        page.get_by_test_id("mode-sequence").click()
        expect(page.locator(".sequence-monitor .monitor-playhead")).to_have_css("font-family", re.compile("Doto Variable"))
        page.mouse.move(34, 56)
        _maybe_shot(page, "workbench-dark-sequence")

    page.set_viewport_size({"width": 900, "height": 700})
    check_position()
    for mark, position in zip(marks.locator(".workbench-crosshair").all(), [(12, 12), (876, 12), (12, 676), (876, 676)], strict=True):
        assert mark.bounding_box() == dict(x=position[0], y=position[1], width=12, height=12)
    runtime.assert_clean()


def test_workstation_print_tracks_the_project(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1600, "height": 1000})
    _goto_studio(page, url)
    strip = page.get_by_test_id("workstation-print-strip")
    expect(strip).to_be_visible()
    expect(page.locator(".brand-print-jp")).to_be_visible()
    expect(page.locator(".brand-letters")).to_have_css("color", "rgb(173, 53, 18)")
    expect(page.locator(".brand-caption")).to_have_css("font-stretch", "125%")
    expect(strip).to_have_css("pointer-events", "none")
    assert strip.bounding_box()["x"] + strip.bounding_box()["width"] <= page.locator(".workstation-resize").bounding_box()["x"]
    for key, value in [("save", "false"), ("media", "true"), ("norm", "false"), ("export", "false")]:
        expect(page.get_by_test_id(f"print-{key}")).to_have_attribute("data-active", value)

    page.get_by_test_id("reason-textarea").fill("Printed workstation")
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-active", "true")
    page.get_by_test_id("print-save").click()
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-active", "false")
    (seeded_playlist / "processed" / "song_a_norm.mp4").unlink()
    _reload_and_hydrate(page, has_songs=True)
    expect(page.get_by_test_id("print-norm")).to_have_attribute("data-active", "true")

    _maybe_shot(page, "workstation-print-overview")
    if os.environ.get("MRV_SCREENSHOT_DIR"):
        import base64

        session = page.context.new_cdp_session(page)
        for locator, filename in [(page.get_by_test_id("brand-plate"), "print-wordmark"), (strip, "print-label-strip")]:
            bounds = locator.bounding_box()
            if filename == "print-wordmark":
                bounds["y"] -= 8
                bounds["height"] += 22
            image = session.send("Page.captureScreenshot", {"clip": {**bounds, "scale": 2}})
            (Path(os.environ["MRV_SCREENSHOT_DIR"]) / f"{filename}.png").write_bytes(base64.b64decode(image["data"]))
        session.detach()

    page.set_viewport_size({"width": 470, "height": 850})
    expect(strip).to_be_visible()
    expect(page.locator(".print-dot-grille")).to_be_hidden()
    page.set_viewport_size({"width": 390, "height": 850})
    expect(strip).to_be_visible()
    expect(page.locator(".print-hatch").first).to_be_hidden()
    page.set_viewport_size({"width": 1600, "height": 1000})
    workspace = page.locator(".workspace")
    height = workspace.bounding_box()["height"]
    page.get_by_test_id("theme-toggle").click()
    expect(strip).to_be_visible()
    expect(page.locator(".brand-print-jp")).to_be_hidden()
    expect(page.locator(".brand-name")).to_have_css("color", "rgb(232, 232, 232)")
    expect(page.locator(".brand-letters")).to_have_css("color", "rgb(232, 232, 232)")
    assert workspace.bounding_box()["height"] == pytest.approx(height, abs=1)
    assert page.get_by_test_id("print-norm").evaluate(
        "el => getComputedStyle(el, '::before').backgroundColor"
    ) == "rgb(244, 199, 68)"
    page.set_viewport_size({"width": 390, "height": 850})
    expect(strip).to_be_visible()
    expect(page.locator(".print-dot-grille")).to_be_hidden()
    expect(page.locator(".print-hatch").first).to_be_hidden()
    assert page.get_by_test_id("print-export").evaluate(
        "el => el.getBoundingClientRect().right <= el.closest('.workstation-print-strip').getBoundingClientRect().right"
    )
    assert page.evaluate("""() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      return (box('.topbar-left').bottom <= box('.topbar-right').top
          || box('.topbar-left').right <= box('.topbar-right').left)
        && box('[data-testid="export-btn"]').right <= box('.topbar').right
        && box('.monitor-col .screen-stage').height >= 55
        && box('.deck-id').bottom <= box('.track-panel-tabs').top
        && box('.track-panel-tabs').right <= box('.deck').right;
    }""")
    _maybe_shot(page, "workstation-print-dark-narrow")
    page.set_viewport_size({"width": 375, "height": 850})
    expect(page.get_by_test_id("print-save")).to_be_visible()
    expect(page.get_by_test_id("print-export")).to_be_hidden()
    runtime.assert_clean()


@pytest.mark.parametrize("browser_page", [True], indirect=True)
def test_3d_workstation_disables_sequence_preview_backdrop_blur(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text(encoding="utf-8"))
    playlist["intro"].update(enabled=True, text="Opening text", bg_mode="blur_first_song")
    save_playlist(playlist, path)
    _goto_studio(page, url)
    page.get_by_role("tab", name="Sequence Edit").click()
    page.get_by_test_id("rack-intro").click()
    intro_blur = page.locator('.sequence-monitor .screen-stage [style*="backdrop-filter: blur(32px)"]')
    expect(intro_blur).to_have_css("backdrop-filter", "blur(32px)")

    mode = page.get_by_test_id("workstation-view-switch")
    companion = page.get_by_test_id("fx-companion")
    expect(companion).to_be_visible()
    mode.click()
    expect(page.locator(".shell")).to_have_attribute("data-workstation3d", "", timeout=15000)
    expect(companion).to_be_hidden()
    expect(intro_blur).to_have_css("backdrop-filter", "none")
    mode.click()
    expect(companion).to_be_visible()
    expect(intro_blur).to_have_css("backdrop-filter", "blur(32px)")
    runtime.assert_clean()


@pytest.mark.parametrize("browser_page", [True], indirect=True)
@pytest.mark.parametrize("theme", ["light", "dark"])
def test_3d_workstation_orbits_and_edits_the_existing_project(browser_page, seeded_playlist, theme):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)
    page.set_viewport_size({"width": 1600, "height": 1000})
    _goto_studio(page, url)
    shell = page.locator(".shell")
    mode = page.get_by_test_id("workstation-view-switch")
    video = page.get_by_test_id("monitor-video")
    video.evaluate("el => { window.projectedVideo = el; }")
    page.wait_for_function("() => window.projectedVideo.readyState >= 1")
    before_width = shell.evaluate("el => el.offsetWidth")
    mode.click()
    expect(shell).to_have_attribute("data-workstation3d", "", timeout=10000)
    expect(shell).to_have_css("clip-path", "inset(0px round 18px)")
    assert video.evaluate("el => el === window.projectedVideo")
    assert shell.evaluate("el => el.offsetWidth") == before_width
    expect(page.get_by_test_id("transport-play")).to_have_attribute("data-3d-keycap", "")

    def point(locator, fx=0.5, fy=0.5):
        return locator.evaluate("""(el, [fx, fy]) => {
          const shell = el.closest('.shell');
          const transformed = new DOMMatrix(getComputedStyle(shell).transform);
          let x = el.offsetWidth * fx;
          let y = el.offsetHeight * fy;
          for (let node = el; node && node !== shell; node = node.offsetParent) {
            x += node.offsetLeft;
            y += node.offsetTop;
            if (node.offsetParent !== shell) {
              x += node.offsetParent?.clientLeft ?? 0;
              y += node.offsetParent?.clientTop ?? 0;
            }
          }
          for (let node = el.parentElement; node && node !== shell; node = node.parentElement) {
            x -= node.scrollLeft;
            y -= node.scrollTop;
          }
          const p = transformed.transformPoint(new DOMPoint(x, y));
          return [p.x / p.w + shell.offsetLeft, p.y / p.w + shell.offsetTop];
        }""", [fx, fy])

    def shot(view):
        suffix = "-dark" if theme == "dark" else ""
        _maybe_shot(page, f"workstation-3d-{view}{suffix}")

    if theme == "dark":
        page.get_by_test_id("theme-toggle").click()
        expect(page.locator("html")).to_have_attribute("data-theme", "dark")
        expect(shell).to_have_attribute("data-workstation3d", "")
        expect(page.get_by_test_id("export-btn")).to_have_css("background-color", "rgb(255, 255, 255)")
        expect(shell).to_have_css("background-color", "rgb(11, 11, 11)")
        assert video.evaluate("el => el === window.projectedVideo")
        page.mouse.move(20, 40)
    shot("angle")

    tape = page.locator(".monitor-col .scrubber-track")
    angle = shell.evaluate("el => getComputedStyle(el).transform")
    page.mouse.move(*point(tape, 0.25))
    page.mouse.down()
    page.mouse.move(*point(tape, 0.73), steps=4)
    page.mouse.up()
    assert video.evaluate("el => el.currentTime / el.duration") == pytest.approx(0.73, abs=0.04)
    assert shell.evaluate("el => getComputedStyle(el).transform") == angle

    page.mouse.click(*point(page.get_by_test_id("tab-trim")))
    reason = page.get_by_test_id("reason-textarea")
    page.mouse.click(*point(reason))
    page.keyboard.press("ControlOrMeta+a")
    page.keyboard.insert_text("Edited while tilted")
    expect(reason).to_have_value("Edited while tilted")
    play = page.get_by_test_id("transport-play")
    page.mouse.click(*point(play))
    page.wait_for_function("() => !window.projectedVideo.paused")
    page.mouse.click(*point(play))
    page.wait_for_function("() => window.projectedVideo.paused")

    orbit = page.get_by_test_id("workstation-orbit")
    page.mouse.move(60, 100)
    page.mouse.down()
    page.mouse.move(285, 154, steps=10)
    page.mouse.up()
    page.wait_for_function("previous => getComputedStyle(document.querySelector('.shell')).transform !== previous", arg=angle)
    shot("opposite")
    page.get_by_test_id("workstation-front").click()
    expect(orbit).to_be_visible()
    shot("front")

    canvas = page.get_by_test_id("workstation-model")
    canvas_width = canvas.evaluate("element => element.width")
    for direction in (1, -1):
        page.wait_for_function("""() => {
            const matrix = new DOMMatrix(getComputedStyle(document.querySelector('.shell')).transform);
            return matrix.m14 === 0 && matrix.m24 === 0;
        }""")
        start_x = 800
        page.mouse.move(start_x, 30)
        page.mouse.down()
        expect(shell).to_have_css("clip-path", "inset(-40px)")
        page.mouse.move(start_x + direction * 440, 30, steps=4)
        page.wait_for_function("""() => {
            const shell = document.querySelector('.shell');
            return shell.getBoundingClientRect().width < 50;
        }""")
        expect(shell).to_be_visible()
        assert canvas.evaluate("element => element.width") == canvas_width
        if direction == 1:
            shot("side-front")
        elif theme == "dark":
            shot("side-ports")
        page.mouse.move(start_x + direction * 460, 30)
        expect(shell).to_have_attribute("data-workstation-backside", "")
        if direction == 1:
            shot("side-back")
        page.mouse.move(start_x + direction * 440, 30)
        expect(shell).to_be_visible()
        page.mouse.up()
        page.get_by_test_id("workstation-front").click()

    if theme == "dark" and os.environ.get("MRV_SCREENSHOT_DIR"):
        page.mouse.move(80, 30)
        page.mouse.down()
        page.mouse.move(940, 30, steps=8)
        page.mouse.up()
        expect(shell).to_have_attribute("data-workstation-backside", "")
        shot("rear")
        page.get_by_test_id("workstation-front").click()
        expect(shell).not_to_have_attribute("data-workstation-backside", "")

    page.mouse.move(62, 95)
    page.mouse.down()
    page.mouse.move(177, 175, steps=6)
    page.mouse.up()

    rack = page.get_by_test_id("track-rack")
    divider = page.get_by_role("separator", name="调整曲目栏宽度")
    rack_width = rack.evaluate("el => el.offsetWidth")
    dx, dy = point(divider)
    page.mouse.move(dx, dy)
    page.mouse.down()
    page.mouse.move(dx + 38, dy, steps=5)
    page.mouse.up()
    assert rack.evaluate("el => el.offsetWidth") > rack_width + 20

    page.mouse.click(*point(page.get_by_test_id("tab-source")))
    source = page.get_by_test_id("cand-search-input")
    source.fill("Search from the 3D panel")
    expect(source).to_have_value("Search from the 3D panel")
    page.mouse.click(*point(page.get_by_test_id("tab-cue")))
    dial = page.get_by_test_id("fx-transition-select")
    expect(dial).to_have_attribute("data-3d-keycap", "")
    initial_value = dial.get_attribute("aria-valuenow")
    dx, dy = point(dial)
    page.mouse.move(dx, dy)
    page.mouse.down()
    page.mouse.move(dx, dy - 55, steps=5)
    page.mouse.up()
    expect(dial).not_to_have_attribute("aria-valuenow", initial_value)
    transition = page.get_by_test_id("fx-transition-select-readout")
    expect(transition).to_have_attribute("data-3d-display", "")
    expect(transition).not_to_have_attribute("data-3d-keycap", "")

    page.mouse.click(*point(page.get_by_test_id("tab-stage")))
    visual = page.get_by_test_id("fx-visual-select-readout")
    expect(visual).to_have_attribute("data-3d-display", "")
    expect(visual).not_to_have_attribute("data-3d-keycap", "")
    page.mouse.click(*point(visual))
    menu = page.get_by_role("menu", name="VISUAL STAGE")
    expect(menu).to_be_visible()
    for option in menu.get_by_role("menuitemradio").all():
        expect(option).not_to_have_attribute("data-3d-keycap", "")
    page.keyboard.press("Escape")
    expect(menu).to_be_hidden()

    beat = page.get_by_test_id("fx-mod-beat_pulse")
    page.mouse.click(*point(beat))
    expect(beat).to_have_attribute("aria-pressed", "true")
    page.mouse.click(*point(beat))
    expect(beat).to_have_attribute("aria-pressed", "false")
    expect(page.get_by_test_id("fx-modifiers-matrix")).to_be_visible()
    shot("stage")

    console_toggle = page.get_by_test_id("console-toggle-btn")
    console_toggle.click()
    console = page.get_by_role("region", name="Task logs")
    expect(console).to_be_visible()
    expect(canvas).to_have_css("clip-path", re.compile(r"^polygon\(evenodd,"))
    close_logs = console.get_by_role("button", name="关闭日志抽屉")
    expect(close_logs).not_to_have_attribute("data-3d-keycap", "")
    shot("logs")
    page.mouse.click(*point(close_logs))
    expect(console).to_be_hidden()
    expect(canvas).to_have_css("clip-path", "none")

    page.mouse.click(*point(page.get_by_test_id("tab-trim")))

    paused_at = video.evaluate("el => el.currentTime")
    mode.click()
    expect(shell).not_to_have_attribute("data-workstation3d", "")
    assert video.evaluate("el => el === window.projectedVideo")
    assert video.evaluate("el => el.currentTime") == pytest.approx(paused_at)
    expect(reason).to_have_value("Edited while tilted")

    page.get_by_role("tab", name="Sequence Edit").click()
    mode.click()
    expect(shell).to_have_attribute("data-workstation3d", "")
    playhead = page.get_by_role("slider", name="Sequence playhead")
    playhead.wait_for()
    maximum = int(playhead.get_attribute("max"))
    sequence_tape = page.locator(".sequence-tape-track")
    page.mouse.move(*point(sequence_tape, 0.25))
    page.mouse.down()
    page.mouse.move(*point(sequence_tape, 0.66), steps=5)
    page.mouse.up()
    actual = int(playhead.input_value())
    assert actual == pytest.approx(maximum * 0.66, abs=2)
    mode.click()
    expect(shell).not_to_have_attribute("data-workstation3d", "")
    expect(playhead).to_have_value(str(actual))
    page.get_by_role("tab", name="Track Edit").click()
    page.get_by_test_id("rack-song-0").click()
    expect(reason).to_have_value("Edited while tilted")

    mode.click()
    expect(shell).to_have_attribute("data-workstation3d", "")
    page.get_by_test_id("batch-menu-btn").click()
    menu = page.get_by_test_id("batch-menu-panel")
    menu.get_by_role("button", name=re.compile(r"网易云歌单|NetEase Playlist", re.I)).click()
    modal = page.get_by_test_id("modal-netease-import")
    expect(modal).to_be_visible()
    assert modal.locator("..").evaluate("el => el.classList.contains('workstation-modal-host')")
    modal.locator("input").first.fill("456")
    expect(modal.locator("input").first).to_have_value("456")
    page.keyboard.press("Escape")
    expect(modal).to_be_hidden()

    page.mouse.click(*point(page.get_by_test_id("fullscreen-btn")))
    page.wait_for_function("() => document.fullscreenElement?.matches('.screen-stage')")
    expect(shell).not_to_have_attribute("data-workstation3d", "")
    page.evaluate("() => document.exitFullscreen()")
    page.wait_for_function("() => !document.fullscreenElement")

    mode.click()
    expect(shell).to_have_attribute("data-workstation3d", "")
    page.get_by_test_id("workstation-model").dispatch_event("webglcontextlost")
    expect(shell).not_to_have_attribute("data-workstation3d", "")
    expect(page.locator("html")).to_have_attribute("data-theme", theme)
    expect(page.get_by_text("3D 暂不可用，已返回二维。")).to_be_visible()
    expect(reason).to_have_value("Edited while tilted")
    mode.click()
    expect(shell).to_have_attribute("data-workstation3d", "")
    page.mouse.click(*point(page.get_by_test_id("rack-song-1")))
    page.mouse.click(*point(page.get_by_test_id("tab-source")))
    page.mouse.click(*point(page.get_by_test_id("source-mode-local")))
    import base64

    data_transfer = page.evaluate_handle("""payload => {
      const bytes = Uint8Array.from(atob(payload), char => char.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'tilted-drop.mp4', {type: 'video/mp4'}));
      return transfer;
    }""", base64.b64encode((FIXTURE_MEDIA_DIR / "color-video.mp4").read_bytes()).decode())
    drop_area = page.locator(".stage-drop-hero")
    drop_area.dispatch_event("dragover", {"dataTransfer": data_transfer})
    with page.expect_response(lambda response: "/api/upload_media/1" in response.url) as uploaded:
        drop_area.dispatch_event("drop", {"dataTransfer": data_transfer})
    assert uploaded.value.ok
    data_transfer.dispose()
    expect(page.locator(".stage-video-wrap video")).to_be_visible(timeout=5000)
    page.get_by_test_id("rack-song-1").drag_to(page.get_by_test_id("rack-song-0"))
    expect(page.get_by_test_id("rack-song-0")).to_contain_text("Song B")
    page.set_viewport_size({"width": 900, "height": 700})
    expect(mode).to_have_count(0)
    runtime.assert_clean()


def test_video_transition_only_offers_core_effects_and_keeps_existing_choices(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["transition"]["video_style"] = "whip_pan"
    playlist["songs"][1]["transition_style"] = "light_leak_neon"
    save_playlist(playlist, path)

    page, url, _ = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("rack-intro").click()
    page.get_by_test_id("intro-subtab-transition").click()
    global_transition = page.get_by_test_id("global-transition-select")
    primary = ["cross_dissolve", "none", "blur_slide", "light_leak", "dip_to_black", "lyric_glow"]
    values = lambda: global_transition.locator("option").evaluate_all("options => options.map(o => o.value)")
    expect(global_transition).to_have_value("whip_pan")
    assert values() == primary + ["whip_pan"]
    global_transition.select_option("cross_dissolve")
    assert values() == primary
    _maybe_shot(page, "video-transition-global")

    with page.expect_response(lambda r: r.url.endswith("/api/playlist") and r.request.method == "POST" and r.ok):
        page.get_by_test_id("topbar-save-btn").click()
    assert json.loads(path.read_text())["songs"][1]["transition_style"] == "light_leak_neon"

    page.get_by_test_id("rack-song-1").click()
    page.get_by_role("tab", name="Entry & Cue").click()
    track_transition = page.get_by_test_id("fx-transition-select-readout")
    expect(track_transition).to_have_attribute("data-value", "light_leak_neon")
    track_transition.click()
    menu = page.get_by_role("menu", name="TRANSITION", exact=True)
    options = menu.get_by_role("menuitemradio")
    expect(options).to_have_count(len(primary) + 2)
    expect(menu.get_by_role("menuitemradio", name=re.compile("霓虹漏光.*旧设置"))).to_have_attribute("aria-checked", "true")
    menu.get_by_role("menuitemradio", name=re.compile("模糊滑入")).click()
    expect(track_transition).to_have_attribute("data-value", "blur_slide")
    track_transition.click()
    expect(options).to_have_count(len(primary) + 1)
    _maybe_shot(page, "video-transition-track")


def test_audio_mix_only_offers_core_modes_and_keeps_existing_choices(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["transition"].update(audio_style="filter_sweep", bass_swap=True)
    playlist["songs"][1]["audio_transition"] = "echo_out"
    save_playlist(playlist, path)

    page, url, _ = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("rack-intro").click()
    page.get_by_test_id("intro-subtab-transition").click()
    global_mix = page.get_by_test_id("transition-audio-style-select")
    primary = ["equal_power", "beat_cut", "bass_swap"]
    values = lambda control: control.locator("option").evaluate_all("options => options.map(o => o.value)")
    expect(global_mix).to_have_value("filter_sweep")
    assert values(global_mix) == primary + ["filter_sweep"]

    legacy_bass = page.get_by_test_id("transition-bass-swap-switch")
    expect(legacy_bass).to_be_visible()
    legacy_bass.click()
    expect(legacy_bass).to_have_count(0)
    global_mix.select_option("equal_power")
    assert values(global_mix) == primary
    _maybe_shot(page, "audio-mix-global")

    with page.expect_response(lambda r: r.url.endswith("/api/playlist") and r.request.method == "POST" and r.ok):
        page.get_by_test_id("topbar-save-btn").click()
    assert json.loads(path.read_text())["songs"][1]["audio_transition"] == "echo_out"

    page.get_by_test_id("rack-song-1").click()
    page.get_by_role("tab", name="Entry & Cue").click()
    knob = page.get_by_test_id("cue-audio-transition-select")
    track_mix = page.get_by_test_id("cue-audio-transition-select-readout")
    render = page.get_by_test_id("cue-render-audio-tx-btn")
    expect(track_mix).to_have_attribute("data-value", "echo_out")
    knob.press("ArrowLeft")
    expect(track_mix).to_have_attribute("data-value", "bass_swap")
    expect(track_mix).to_have_attribute("data-pending", "true")
    expect(render).to_be_disabled()
    knob.press("Escape")
    expect(track_mix).to_have_attribute("data-value", "echo_out")
    expect(render).to_be_enabled()

    track_mix.click()
    menu = page.get_by_role("menu", name="AUDIO MIX", exact=True)
    options = menu.get_by_role("menuitemradio")
    expect(options).to_have_count(5)
    expect(menu.get_by_role("menuitemradio", name=re.compile("回声拖尾.*旧设置"))).to_have_attribute("aria-checked", "true")
    menu.get_by_role("menuitemradio", name=re.compile("强拍硬切")).click()
    expect(track_mix).to_have_attribute("data-value", "beat_cut")
    track_mix.click()
    expect(options).to_have_count(4)
    page.keyboard.press("Escape")
    with page.expect_response(lambda r: r.url.endswith("/api/audio-transitions/render") and r.request.method == "POST" and r.ok):
        render.click()
    assert json.loads(path.read_text())["songs"][1]["audio_transition"] == "beat_cut"
    _maybe_shot(page, "audio-mix-track")


def test_intro_auto_duration_and_global_transition(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    _goto_studio(page, url)

    page.get_by_test_id("rack-intro").click()
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)
    deck_title = page.get_by_test_id("deck-title").inner_text()
    assert "INTRO & GLOBAL" in deck_title.upper()

    page.get_by_test_id("intro-enabled-switch").click()
    intro_text = page.get_by_test_id("intro-text-input")
    intro_text.fill("第一段开场白文字内容\n\n第二段开场白文字内容\n---\n第三段开场白文字内容")
    intro_text.dispatch_event("change")
    assert "3" in page.get_by_test_id("intro-page-badge").inner_text()

    intro_text.fill("第一段开场白文字内容\n\n第二段开场白文字内容")
    intro_text.dispatch_event("change")
    assert "2 PAGE" in page.get_by_test_id("intro-page-badge").inner_text().upper()

    page.get_by_test_id("intro-auto-dur-switch").click()
    dur_input = page.locator("main input[type='number']").first
    dur_input.wait_for(state="visible", timeout=3000)
    assert dur_input.is_enabled()
    page.get_by_test_id("intro-auto-dur-switch").click()
    assert not dur_input.is_enabled()

    intro_main = page.locator("main")
    image_mode = intro_main.get_by_role("tab", name="IMAGE")
    assert image_mode.locator("svg").count() == 1
    image_mode.click()
    bg_img_input = intro_main.get_by_placeholder("covers/intro_bg.jpg")
    bg_img_input.wait_for(state="visible", timeout=3000)
    bg_img_input.fill("covers/song_a.png")
    intro_main.get_by_role("tab", name="BLACK").click()
    intro_main.get_by_role("tab", name="BLUR TRK 01").click()
    assert intro_main.get_by_role("tab", name="BLUR TRK 01").get_attribute("aria-selected") == "true"

    _assert_no_layout_overflow(
        page,
        required_testids=(
            "intro-enabled-switch",
            "intro-auto-dur-switch",
            "intro-text-input",
            "intro-page-badge",
            "topbar-save-btn",
        ),
    )
    page.get_by_test_id("intro-subtab-transition").click()
    page.get_by_test_id("global-transition-select").select_option("light_leak")
    page.get_by_role("slider", name="Video duration").press("ArrowRight")
    assert page.get_by_role("spinbutton", name="Video duration exact value").input_value() == "0.7"
    audio_fade = page.get_by_role("spinbutton", name="Audio crossfade exact value")
    audio_fade.fill("4.2")
    audio_fade.press("Enter")
    page.get_by_test_id("audio-transition-unit-beat").click()
    assert page.get_by_role("slider", name="Audio beats").is_visible()
    assert page.get_by_role("slider", name="Video duration").is_visible()
    page.get_by_test_id("audio-transition-unit-sec").click()
    page.get_by_test_id("transition-unit-beat").click()
    assert page.get_by_role("slider", name="Video beats").is_visible()
    assert page.get_by_role("spinbutton", name="Audio crossfade exact value").input_value() == "4.2"
    page.get_by_test_id("transition-unit-sec").click()
    _assert_no_layout_overflow(
        page,
        required_testids=(
            "global-transition-select",
            "topbar-save-btn",
        ),
        allow_vertical_scroll_testids=("global-transition-select",),
    )
    _maybe_shot(page, "day_intro")

    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )

    _reload_and_hydrate(page, has_songs=True)
    page.get_by_test_id("rack-intro").click()
    assert "第二段开场白" in page.get_by_test_id("intro-text-input").input_value()
    assert page.locator("main").get_by_role("tab", name="BLUR TRK 01").get_attribute("aria-selected") == "true"
    page.get_by_test_id("intro-subtab-transition").click()
    page.get_by_test_id("global-transition-select").wait_for(state="visible", timeout=5000)
    assert page.get_by_test_id("global-transition-select").input_value() == "light_leak"
    persisted_intro = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert persisted_intro["intro"]["bg_mode"] == "blur_first_song"
    assert persisted_intro["transition"]["video_duration"] == 0.7
    assert persisted_intro["transition"]["audio_duration"] == 4.2
    runtime.assert_clean()


def test_multiclip_fx_overrides_stay_independent(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    _seed_sync_lyrics_media(seeded_playlist)
    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("add-clip-btn").click()
    page.wait_for_function("() => document.querySelector('[data-testid=monitor-video]')?.readyState >= 1")
    page.evaluate(
        """() => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = 2.2;
          v.dispatchEvent(new Event('timeupdate'));
        }"""
    )
    page.get_by_role("button", name="设为当前入点").click()
    page.evaluate(
        """() => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = 3.3;
          v.dispatchEvent(new Event('timeupdate'));
        }"""
    )
    page.get_by_role("button", name="设为当前出点").click()
    page.get_by_role("button", name="跳到入点").click()
    in_readout = page.get_by_test_id("io-in-box").locator(".io-readout")
    out_readout = page.get_by_test_id("io-out-box").locator(".io-readout")
    expect(in_readout).to_have_text("0:02.2")
    expect(out_readout).to_have_text("0:03.3")
    page.get_by_test_id("tab-stage").click()
    page.get_by_test_id("fx-scope-clip").click()
    effect = page.get_by_test_id("fx-visual-select-readout")
    _select_fx_preset(page, "fx-visual-select", "lyric_stage", confirm=False)
    assert effect.get_attribute("data-pending") == "true"
    page.get_by_test_id("fx-visual-select").press("Escape")
    assert effect.get_attribute("data-value") == "inherit"
    _select_fx_preset(page, "fx-visual-select", "cover", confirm=False)
    terrain = page.get_by_test_id("spectrum-terrain").first
    page.get_by_test_id("fx-visual-select").click()
    assert effect.get_attribute("data-pending") == "false"
    expected = effect.get_attribute("data-value")
    assert expected == "cover"
    modifier = page.get_by_test_id("fx-mod-beat_pulse")
    sample_key = page.get_by_test_id("transport-play")
    background = "element => getComputedStyle(element).backgroundColor"
    raised_color = sample_key.evaluate(background)
    assert modifier.evaluate(background) == raised_color
    assert modifier.evaluate("element => getComputedStyle(element).boxShadow") == sample_key.evaluate(
        "element => getComputedStyle(element).boxShadow"
    )
    modifier.click()
    page.mouse.move(0, 0)
    assert modifier.evaluate(background) == raised_color
    assert modifier.evaluate("element => getComputedStyle(element).boxShadow") != sample_key.evaluate(
        "element => getComputedStyle(element).boxShadow"
    )
    page.get_by_test_id("fx-mod-float_3d").click()
    _fx_modifier(page, "spectrum_terrain").click()
    cover = page.get_by_test_id("audio-stage-cover").first
    assert cover.evaluate("""element => {
        const terrain = element.parentElement.querySelector('[data-testid="spectrum-terrain"]');
        return Boolean(terrain?.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING);
    }""")
    expect(cover).to_have_attribute("style", re.compile(r"perspective\(1200px\).*scale\(1\.0(?!000\))"))
    page.get_by_test_id("clip-pill-0").click()
    expect(in_readout).to_have_text("0:01.0")
    expect(out_readout).to_have_text("0:04.5")
    page.get_by_test_id("fx-scope-clip").click()
    assert effect.get_attribute("data-value") == "inherit"
    terrain.wait_for(state="detached")
    assert page.get_by_test_id("fx-mod-beat_pulse").get_attribute("aria-pressed") == "false"
    page.get_by_test_id("clip-pill-1").click()
    expect(in_readout).to_have_text("0:02.2")
    expect(out_readout).to_have_text("0:03.3")
    assert effect.get_attribute("data-value") == expected
    terrain.wait_for(state="visible")
    crest = terrain.locator("path").last
    page.wait_for_function(
        """() => {
            const path = document.querySelector('[data-testid="spectrum-terrain"] path:last-child');
            const heights = path?.getAttribute('d').split(/[ML]/).slice(1).map(point => point.split(',')[1]);
            return new Set(heights).size > 1;
        }""",
        timeout=5000,
    )
    page.get_by_test_id("monitor-stage").focus()
    page.keyboard.press("Shift+ArrowLeft")
    _expect_contains(page.locator(".monitor-playhead"), "0:02.2")
    initial_crest = crest.get_attribute("d")
    page.keyboard.press("ArrowRight")
    _expect_contains(page.locator(".monitor-playhead"), "0:02.7")
    expect(crest).not_to_have_attribute("d", initial_crest)
    page.keyboard.press("ArrowLeft")
    expect(crest).to_have_attribute("d", initial_crest)
    assert page.get_by_test_id("fx-mod-beat_pulse").get_attribute("aria-pressed") == "true"
    page.get_by_test_id("topbar-save-btn").click()
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "saved")
    saved = json.loads((seeded_playlist / "playlist.json").read_text())
    first, second = saved["songs"][0]["clips"]
    assert (first["start"], first["end"]) == ("0:01.0", "0:04.5")
    assert (second["start"], second["end"]) == ("0:02.2", "0:03.3")
    assert not first.get("visual_effect")
    assert second["visual_effect"] == expected
    assert second["visual_modifiers"] == ["beat_pulse", "float_3d", "spectrum_terrain"]
    runtime.assert_clean()


def test_stage_fx_readouts_select_presets_and_modifier_rail_scrolls(browser_page):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("tab-cue").click()
    transition = page.get_by_test_id("fx-transition-select-readout")
    transition.click()
    choices = page.get_by_role("menu", name="TRANSITION")
    expect(choices).to_be_visible()
    assert choices.evaluate("menu => !menu.closest('.fx-encoder-readout')")
    expect(choices).to_have_css("position", "absolute")
    selected = choices.get_by_role("menuitemradio", checked=True)
    expect(selected).to_be_focused()
    selected.press("ArrowDown")
    page.keyboard.press("Enter")
    expect(choices).to_be_hidden()
    expect(transition).to_have_attribute("data-value", "cross_dissolve")
    expect(transition).to_have_attribute("data-pending", "false")

    page.get_by_test_id("tab-stage").click()
    visual = page.get_by_test_id("fx-visual-select-readout")
    visual.click()
    choices = page.get_by_role("menu", name="VISUAL STAGE")
    expect(choices.get_by_role("menuitemradio")).to_have_count(4)
    choices.get_by_role("menuitemradio", name="封面", exact=True).click()
    expect(choices).to_be_hidden()
    expect(visual).to_have_attribute("data-value", "cover")
    visual.click()
    page.keyboard.press("Escape")
    expect(choices).to_be_hidden()

    matrix = page.get_by_test_id("fx-modifiers-matrix")
    expect(matrix).to_be_visible()
    expect(matrix.locator("button[data-mod-id]")).to_have_count(14)
    for group_id in ("texture", "audio_viz", "atmosphere"):
        expect(page.get_by_test_id(f"fx-group-{group_id}")).to_be_visible()

    grid = page.get_by_test_id("fx-mod-grid_background")
    grid.click()
    expect(grid).to_have_attribute("aria-pressed", "true")
    grid.click()
    expect(grid).to_have_attribute("aria-pressed", "false")

    beat = page.get_by_test_id("fx-mod-beat_pulse")
    beat.focus()
    page.keyboard.press("End")
    expect(page.get_by_test_id("fx-mod-flow_lyrics")).to_be_focused()
    page.keyboard.press("Home")
    expect(beat).to_be_focused()

    terrain = page.get_by_test_id("fx-mod-spectrum_terrain")
    expect(terrain).to_be_visible()
    terrain.click()
    expect(terrain).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_test_id("spectrum-terrain")).to_be_visible()
    for modifier, layer in (
        ("background_particles", "background-particles"),
        ("waveform_aura", "aura-waveform"),
        ("cyber_hud", "hud-spectrum"),
        ("grid_background", "grid-background"),
        ("flow_lyrics", "flow-lyrics-layer"),
        ("radial_spectrum", "radial-spectrum"),
        ("led_vu_matrix", "led-vu-matrix"),
        ("neon_ribbons", "neon-ribbons"),
    ):
        _fx_modifier(page, modifier).click()
        expect(page.get_by_test_id(layer)).to_be_visible()
    expect(page.get_by_test_id("spectrum-terrain")).to_be_visible()
    expect(page.get_by_test_id("audio-stage-cover")).to_be_visible()
    expect(page.get_by_test_id("audio-stage-cover")).to_have_attribute("data-vinyl", "true")
    runtime.assert_clean()


def test_stage_fx_status_tags_use_the_current_theme_material(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"][0].update(visual_effect="cover", visual_modifiers=["float_3d"])
    save_playlist(playlist, path)
    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("tab-stage").click()
    tags = [page.get_by_text(label, exact=True) for label in ("CUSTOM", "1 ACTIVE")]
    for tag in tags:
        expect(tag).to_have_css("background-color", "rgb(241, 223, 211)")
        expect(tag).to_have_css("background-image", re.compile(r"^url\("))
    page.get_by_test_id("theme-toggle").click()
    for tag in tags:
        expect(tag).to_have_css("background-color", "rgb(37, 37, 37)")
        expect(tag).to_have_css("background-image", "none")
    runtime.assert_clean()


def test_fx_companion_keeps_live_drafts_and_applies_presets(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    _seed_sync_lyrics_media(seeded_playlist)
    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"][0].update(
        visual_effect="spectrum_terrain",
        visual_modifiers=["beat_pulse", "float_3d"],
        visual_params={"cover_x": -5},
        clips=[{"start": "0:01.0", "end": "0:03.0"}, {"start": "0:02.5", "end": "0:04.5"}],
    )
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1700, "height": 1000})
    _goto_studio(page, url)
    lab = page.get_by_test_id("fx-companion")
    shell = page.locator(".shell")
    assert lab.bounding_box()["x"] >= shell.bounding_box()["x"] + shell.bounding_box()["width"]
    resizer = lab.get_by_test_id("fx-companion-resizer")
    width_before = lab.bounding_box()["width"]
    rbox = resizer.bounding_box()
    page.mouse.move(rbox["x"] + rbox["width"] / 2, rbox["y"] + rbox["height"] / 2)
    page.mouse.down()
    page.mouse.move(rbox["x"] + rbox["width"] / 2 + 64, rbox["y"] + rbox["height"] / 2 + 40, steps=4)
    page.mouse.up()
    assert lab.bounding_box()["width"] > width_before + 40
    resizer.dblclick()
    assert lab.bounding_box()["width"] == pytest.approx(width_before, abs=4)
    toggle = page.get_by_test_id("fx-companion-toggle")
    toggle.click()
    expect(lab).to_be_hidden()
    page.wait_for_function("""() => {
      const shell = document.querySelector('.shell').getBoundingClientRect();
      const surface = document.querySelector('.workbench-surface');
      return Math.abs(parseFloat(surface.style.getPropertyValue('--workbench-case-left')) - shell.left) < 1
        && Math.abs(parseFloat(surface.style.getPropertyValue('--workbench-case-width')) - shell.width) < 1;
    }""", timeout=3000)
    toggle.click()
    expect(lab).to_be_visible()
    drag_handle = lab.get_by_test_id("fx-companion-drag-handle")
    before_pos = lab.bounding_box()
    hbox = drag_handle.bounding_box()
    page.mouse.move(hbox["x"] + hbox["width"] / 2, hbox["y"] + hbox["height"] / 2)
    page.mouse.down()
    page.mouse.move(hbox["x"] + hbox["width"] / 2 - 48, hbox["y"] + hbox["height"] / 2 + 28, steps=4)
    page.mouse.up()
    moved_pos = lab.bounding_box()
    assert moved_pos["x"] < before_pos["x"] - 30
    assert moved_pos["y"] > before_pos["y"] + 15
    drag_handle.dblclick()
    reset_pos = lab.bounding_box()
    assert reset_pos["x"] == pytest.approx(before_pos["x"], abs=4)
    assert reset_pos["y"] == pytest.approx(before_pos["y"], abs=4)
    page.set_viewport_size({"width": 1024, "height": 800})
    assert lab.bounding_box()["y"] >= shell.bounding_box()["y"] + shell.bounding_box()["height"]
    assert page.locator(".fx-workbench").evaluate("el => el.scrollWidth === el.clientWidth")
    page.set_viewport_size({"width": 1700, "height": 1000})
    cover_x = lab.get_by_test_id("fx-param-cover_x")
    cover = page.get_by_test_id("audio-stage-cover")
    play = page.get_by_test_id("transport-play")
    page.wait_for_function("() => document.querySelector('[data-testid=monitor-video]')?.readyState > 1")
    expect(cover_x).to_have_attribute("aria-valuenow", "-5")
    play.click()
    expect(play).to_have_accessible_name("暂停播放")
    lab.get_by_test_id("fx-companion-scope-clip").click()
    dial = cover_x.bounding_box()
    x, y = dial["x"] + dial["width"] / 2, dial["y"] + dial["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x, y - 110, steps=5)
    page.mouse.up()
    expect(cover).to_have_css("left", "1440px")
    expect(cover).to_have_attribute("style", re.compile(r"perspective\("))
    expect(play).to_have_accessible_name("暂停播放")
    play.click()
    expect(play).to_have_accessible_name("播放试听")
    _maybe_shot(page, "fx-companion-live")
    assert json.loads(path.read_text())["songs"][0]["visual_params"] == {"cover_x": -5.0}

    page.get_by_test_id("clip-pill-1").click()
    lab.get_by_test_id("fx-companion-scope-clip").click()
    expect(cover_x).to_have_attribute("aria-valuenow", "-5")
    cover_x.press("Home")
    expect(cover).to_have_css("left", "480px")
    page.get_by_test_id("clip-pill-0").click()
    lab.get_by_test_id("fx-companion-scope-clip").click()
    expect(cover_x).to_have_attribute("aria-valuenow", "25")
    lab.get_by_role("button", name="取消未保存的 FX 预览").click()
    expect(cover_x).to_have_attribute("aria-valuenow", "-5")
    page.get_by_test_id("clip-pill-1").click()
    lab.get_by_test_id("fx-companion-scope-clip").click()
    expect(cover_x).to_have_attribute("aria-valuenow", "-25")

    def fail_save(route):
        if route.request.method == "POST":
            route.fulfill(status=500, json={"detail": "Test save failure"})
        else:
            route.continue_()

    page.route("**/api/playlist", fail_save)
    with runtime.allow_http_error("/api/playlist", 500):
        lab.get_by_test_id("fx-apply-clip").click()
        expect(lab.get_by_role("status")).to_have_text("保存失败，可以重试")
    page.unroute("**/api/playlist", fail_save)
    expect(cover_x).to_have_attribute("aria-valuenow", "-25")
    assert "visual_params" not in json.loads(path.read_text())["songs"][0]["clips"][1]
    lab.get_by_test_id("fx-apply-clip").click()
    expect(lab.get_by_role("status")).to_have_text("已应用到片段")
    assert json.loads(path.read_text())["songs"][0]["clips"][1]["visual_params"]["cover_x"] == -25

    cover_x.press("End")
    expect(cover_x).to_have_attribute("aria-valuenow", "25")
    with page.expect_response(lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200):
        page.keyboard.press("ControlOrMeta+s")
    page.wait_for_function("() => !document.querySelector('.fx-companion-draft')", timeout=5000)
    assert json.loads(path.read_text())["songs"][0]["clips"][1]["visual_params"]["cover_x"] == 25
    cover_x.press("Home")
    lab.get_by_test_id("fx-apply-clip").click()
    expect(lab.get_by_role("status")).to_have_text("已应用到片段")

    with page.expect_download() as saved_preset:
        lab.get_by_role("button", name="导出 FX 预设 JSON").click()
    exported = Path(saved_preset.value.path()).read_bytes()
    lab.get_by_role("button", name="清除片段独立设置并跟随曲目", exact=True).click()
    expect(cover_x).to_have_attribute("aria-valuenow", "-5")
    assert "visual_params" not in json.loads(path.read_text())["songs"][0]["clips"][1]
    lab.get_by_test_id("fx-preset-file").set_input_files({
        "name": "preset.json", "mimeType": "application/json", "buffer": exported,
    })
    expect(cover_x).to_have_attribute("aria-valuenow", "-25")
    lab.get_by_test_id("fx-preset-file").set_input_files({
        "name": "invalid.json", "mimeType": "application/json", "buffer": b'{"version":2}',
    })
    expect(lab.get_by_role("status")).to_have_text("仅支持版本 1 的 FX 预设")
    expect(cover_x).to_have_attribute("aria-valuenow", "-25")
    lab.get_by_test_id("fx-apply-song").click()
    expect(lab.get_by_role("status")).to_have_text("已应用到曲目")
    saved = json.loads(path.read_text())["songs"][0]
    assert saved["visual_params"]["cover_x"] == -25
    assert all("visual_params" not in clip for clip in saved["clips"])
    lab.get_by_test_id("fx-preset-file").set_input_files({
        "name": "lyrics.json",
        "mimeType": "application/json",
        "buffer": json.dumps({
            "version": 1,
            "visual_effect": "flow_lyrics",
            "visual_modifiers": [],
            "visual_params": {"lyrics_x": 10, "lyrics_y": -10, "lyrics_scale": 150},
        }).encode(),
    })
    expect(page.get_by_test_id("flow-lyrics-layer")).to_have_attribute(
        "style", re.compile(r"translate\(192px, -108px\) scale\(1\.5\)")
    )
    lab.get_by_role("button", name="频谱地形", exact=True).click()
    amplitude = lab.get_by_test_id("fx-param-amplitude")
    amplitude.press("Home")
    crest = page.get_by_test_id("spectrum-terrain").locator("path").last
    flat_path = crest.get_attribute("d")
    amplitude.press("End")
    expect(crest).not_to_have_attribute("d", flat_path)
    page.get_by_test_id("rack-song-1").click()
    lab.get_by_test_id("fx-companion-effect").press("Home")
    lab.get_by_test_id("fx-companion-effect").press("ArrowRight")
    expect(lab.get_by_role("button", name="频谱地形（需要音频）", exact=True)).to_be_disabled()
    expect(lab.get_by_text("此曲目缺少封面")).to_be_visible()
    runtime.assert_clean()


def test_fx_companion_adjusts_and_saves_standing_lyrics_stage(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    _seed_sync_lyrics_media(seeded_playlist)
    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"][0]["visual_effect"] = "lyric_stage"
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1700, "height": 1000})
    _goto_studio(page, url)
    lab = page.get_by_test_id("fx-companion")
    page.get_by_role("button", name="切换到 FX 特效预览", exact=True).click()
    cover_stage = page.get_by_test_id("lyric-stage-cover")
    lyrics_stage = page.get_by_test_id("lyric-stage-lyrics")
    expect(cover_stage).to_have_attribute("style", re.compile(r"rotateY\(16deg\)"))
    expect(lyrics_stage.get_by_text("第二行翻译")).to_be_attached()
    row = lyrics_stage.get_by_text("第二行翻译").locator("..")
    expect(lyrics_stage).to_have_css("mask-image", "none")
    expect(row).to_have_css("filter", "none")
    expect(row).to_have_css("transform", "none")
    expect(row.locator("..")).to_have_css("transform", "none")
    lab.get_by_test_id("fx-param-stage_motion").press("Home")
    lab.get_by_test_id("fx-param-stage_cover_tilt").press("End")
    expect(cover_stage).to_have_attribute("style", re.compile(r"rotateY\(45deg\)"))
    lab.get_by_test_id("fx-param-stage_lyrics_tilt").press("Home")
    expect(lyrics_stage).to_have_css("transform", "none")
    lab.get_by_test_id("fx-param-stage_row_height").press("End")
    lab.get_by_test_id("fx-param-stage_context_opacity").press("Home")
    lab.get_by_test_id("fx-param-stage_scroll_speed").press("End")
    expect(row).to_have_css("height", "180px")
    expect(row).to_have_css("opacity", "0")
    lab.get_by_test_id("fx-param-bg_blur").press("Home")
    lab.get_by_test_id("fx-param-stage_bg_brightness").press("End")
    background = page.get_by_test_id("lyric-stage-background")
    expect(background).to_have_css("filter", "blur(0px) brightness(1) saturate(1.4)")
    lyrics_transform = lyrics_stage.evaluate("el => getComputedStyle(el).transform")
    lab.get_by_role("button", name="3D 悬浮", exact=True).click()
    expect(cover_stage).to_have_attribute("style", re.compile(r"rotateX\(8deg\)"))
    lab.get_by_role("button", name="鼓点脉冲", exact=True).click()
    pulse = page.get_by_test_id("lyric-stage-cover-pulse")
    expect(pulse.get_by_test_id("lyric-stage-cover")).to_have_count(1)
    expect(pulse.get_by_test_id("lyric-stage-lyrics")).to_have_count(0)
    expect(pulse.get_by_test_id("lyric-stage-background")).to_have_count(0)
    expect(lyrics_stage).to_have_css("transform", lyrics_transform)
    assert "visual_params" not in json.loads(path.read_text())["songs"][0]

    lab.get_by_test_id("fx-apply-song").click()
    expect(lab.get_by_role("status")).to_have_text("已应用到曲目")
    saved = json.loads(path.read_text())["songs"][0]["visual_params"]
    assert saved["stage_cover_tilt"] == 45
    assert saved["stage_context_opacity"] == 0
    assert saved["stage_scroll_speed"] == 200
    assert saved["stage_bg_brightness"] == 100
    _reload_and_hydrate(page)
    expect(lab.get_by_test_id("fx-param-stage_cover_tilt")).to_have_value("45")
    expect(lab.get_by_test_id("fx-param-stage_context_opacity")).to_have_value("0")
    runtime.assert_clean()


def test_fx_preview_aura_has_visible_amplitude(browser_page, seeded_playlist):
    _seed_sync_lyrics_media(seeded_playlist)
    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("tab-stage").click()
    _fx_modifier(page, "waveform_aura").click()
    page.wait_for_function(
        """() => document.querySelector('[data-testid="aura-waveform"] path:last-child')?.getBBox().height > 45""",
        timeout=5000,
    )
    runtime.assert_clean()


def test_fx_preview_cyber_spectrum_responds_to_different_frequency_bands(browser_page, seeded_playlist):
    import math
    import struct
    import wave

    from playwright.sync_api import expect

    sample_rate = 16000
    samples = bytearray()
    for index in range(sample_rate * 3):
        time_sec = index / sample_rate
        frequency = 110 if time_sec < 1.25 else 1800
        sample = round(12000 * math.sin(math.tau * frequency * time_sec))
        samples.extend(struct.pack("<h", sample))
    with wave.open(str(seeded_playlist / "audio" / "bands.wav"), "wb") as audio:
        audio.setparams((1, 2, sample_rate, 0, "NONE", "not compressed"))
        audio.writeframes(samples)

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"][0].update(
        file_path="", normalized_path="", audio_path="audio/bands.wav", media_source="local", end="0:02.8"
    )
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("tab-stage").click()
    _fx_modifier(page, "cyber_hud").click()
    expect(page.get_by_test_id("fluid-backdrop")).to_be_visible()
    page.get_by_test_id("monitor-stage").focus()
    page.keyboard.press("Shift+ArrowLeft")
    _expect_contains(page.locator(".monitor-playhead"), "0:01.0")
    peak_in_band = """high => {
        const path = document.querySelector('[data-testid="hud-spectrum"] path:nth-last-child(2)');
        const tips = Array.from((path?.getAttribute('d') ?? '').matchAll(/V([0-9.]+)/g), match => Number(match[1]));
        const peak = Math.min(...tips);
        return peak < 64 && Math.max(...tips) - peak > 40 && (tips.indexOf(peak) >= 23) === high;
    }"""
    page.wait_for_function(peak_in_band, arg=False, timeout=5000)
    page.keyboard.press("ArrowRight")
    _expect_contains(page.locator(".monitor-playhead"), "0:01.5")
    page.wait_for_function(peak_in_band, arg=True, timeout=5000)
    runtime.assert_clean()


def test_fx_preview_glitch_triggers_without_scaling(browser_page, seeded_playlist):
    import math
    import struct
    import wave

    from playwright.sync_api import expect

    sample_rate = 16000
    samples = bytearray()
    for index in range(sample_rate * 3):
        time_sec = index / sample_rate
        level = 0.85 if 1.493 <= time_sec < 1.55 else float(2.45 <= time_sec < 2.55)
        sample = round(30000 * level * math.sin(math.tau * 95 * (time_sec - 1.493)))
        samples.extend(struct.pack("<h", sample))
    with wave.open(str(seeded_playlist / "audio" / "glitch.wav"), "wb") as audio:
        audio.setparams((1, 2, sample_rate, 0, "NONE", "not compressed"))
        audio.writeframes(samples)

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"][0].update(
        file_path="", normalized_path="", audio_path="audio/glitch.wav", media_source="local",
        end="0:02.8", visual_effect="cover", visual_modifiers=["glitch"],
    )
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_role("button", name="切换到 FX 特效预览", exact=True).click()
    glitch = page.get_by_test_id("glitch-content")
    expect(glitch).to_have_css("transform", "none")
    page.get_by_test_id("monitor-stage").focus()
    page.keyboard.press("ArrowRight")
    _expect_contains(page.locator(".monitor-playhead"), "0:01.5")
    expect(glitch).to_have_attribute("style", re.compile(r"transform: translate.*skewX"))
    assert "scale(" not in glitch.get_attribute("style")
    page.keyboard.press("ArrowRight")
    _expect_contains(page.locator(".monitor-playhead"), "0:02.0")
    expect(glitch).to_have_css("transform", "none")

    page.get_by_test_id("tab-stage").click()
    page.get_by_test_id("fx-mod-beat_pulse").click()
    expect(glitch).to_have_css("transform", "none")
    page.get_by_test_id("monitor-stage").focus()
    page.keyboard.press("ArrowLeft")
    expect(glitch).to_have_attribute("style", re.compile(r"transform: translate.*skewX"))
    assert "scale(" not in glitch.get_attribute("style")
    expect(page.get_by_test_id("audio-stage-cover")).to_have_attribute("style", re.compile(r"scale\(1\.0(?!000\))"))
    runtime.assert_clean()


def test_installed_font_applies_to_hud_and_lyrics(browser_page, seeded_playlist, monkeypatch):
    from backend import system_fonts
    from playwright.sync_api import expect

    fonts = [
        {"family": "Demo Serif SC", "label": "示例宋体", "chinese": True},
        {"family": "Demo Round SC", "label": "示例圆体", "chinese": True},
        {"family": "Demo Sans", "label": "Demo Sans", "chinese": False},
    ]
    monkeypatch.setattr(system_fonts, "list_font_families", lambda: fonts)
    _seed_sync_lyrics_media(seeded_playlist)
    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"][0].update(visual_effect="lyric_stage", visual_modifiers=[])
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1860, "height": 1000})
    _goto_studio(page, url)
    page.get_by_role("button", name="切换到 FX 特效预览").click()
    page.get_by_test_id("hud-edge-dock-edge-tab").click()
    hud = page.get_by_test_id("hud-companion")
    trigger = hud.get_by_test_id("hud-font-picker-trigger")
    expect(trigger).to_have_text("更多字体")
    trigger.click()
    search = hud.get_by_test_id("hud-font-search")
    expect(search).to_be_focused()
    options = hud.get_by_role("option")
    expect(options).to_have_count(3)
    search.fill("圆体")
    expect(options).to_have_count(1)
    search.press("Enter")

    expect(trigger).to_have_text("示例圆体")
    expect(hud.get_by_test_id("hud-font-serif")).not_to_have_class(re.compile("is-pressed"))
    chosen = re.compile(r'^"?Demo Round SC"?, .*serif$')
    expect(page.locator('[data-hud-part="index"]')).to_have_css("font-family", chosen)
    expect(page.get_by_test_id("lyric-stage-lyrics")).to_have_css("font-family", chosen)

    search.fill("nothing like this")
    expect(hud.get_by_text("没有找到这款字体")).to_be_visible()
    search.press("Escape")
    expect(search).to_have_count(0)
    expect(trigger).to_be_focused()

    page.keyboard.press("ControlOrMeta+s")
    page.wait_for_function(
        """async () => (await (await fetch('/api/playlist')).json()).hud_style?.font_family === 'Demo Round SC'""",
        timeout=5000,
    )
    hud.get_by_test_id("hud-font-sans").click()
    expect(trigger).to_have_text("更多字体")
    expect(page.get_by_test_id("lyric-stage-lyrics")).to_have_css("font-family", re.compile("sans-serif$"))
    runtime.assert_clean()


def test_song_without_mv_plays_on_the_fluid_backdrop(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    shutil.copyfile(FIXTURE_MEDIA_DIR / "sine-audio.mp3", seeded_playlist / "audio" / "song_a.mp3")
    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"][0].update(
        file_path="", normalized_path="", audio_path="audio/song_a.mp3", media_source="local",
        start="0:00", end="0:02.8", visual_effect="auto", visual_modifiers=[], clips=[],
    )
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1700, "height": 1000})
    _goto_studio(page, url)
    page.get_by_test_id("tab-stage").click()

    readout = page.get_by_test_id("fx-visual-select-readout")
    expect(readout).to_have_attribute("data-value", "fluid")
    readout.click()
    menu = page.get_by_role("menu", name="VISUAL STAGE")
    expect(menu.get_by_role("menuitemradio")).to_have_count(3)
    expect(menu.get_by_role("menuitemradio", name="MV", exact=True)).to_have_count(0)
    page.keyboard.press("Escape")
    expect(_fx_modifier(page, "float_3d")).to_be_disabled()
    expect(_fx_modifier(page, "beat_pulse")).to_be_disabled()

    lab = page.get_by_test_id("fx-companion")
    expect(lab.get_by_test_id("fx-card-fluid")).to_be_visible()
    expect(lab.get_by_test_id("fx-card-cover")).to_have_count(0)
    lab.get_by_test_id("fx-param-fluid_saturation").press("Home")
    expect(page.get_by_test_id("fluid-backdrop")).to_be_visible()
    expect(page.get_by_test_id("audio-stage-cover")).to_have_count(0)

    lab.get_by_test_id("fx-companion-effect-readout").click()
    lab.get_by_role("menuitemradio", name="封面", exact=True).click()
    expect(page.get_by_test_id("fluid-backdrop")).to_be_visible()
    expect(page.get_by_test_id("audio-stage-cover")).to_be_visible()
    expect(lab.get_by_test_id("fx-param-bg_blur")).to_have_count(0)
    lab.get_by_test_id("fx-bg-source-1").click()
    expect(page.get_by_test_id("audio-stage-cover-backdrop")).to_be_visible()
    expect(page.get_by_test_id("fluid-backdrop")).to_have_count(0)
    expect(lab.get_by_test_id("fx-param-bg_blur")).to_be_visible()
    runtime.assert_clean()


def test_fx_preview_syncs_lyrics_to_selected_clip(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)
    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"][0]["clips"] = [{"start": "0:01.0", "end": "0:04.0"}, {"start": "0:02.5", "end": "0:04.0"}]
    save_playlist(playlist, path)
    _goto_studio(page, url)

    first = page.get_by_test_id("lyric-row-0")
    second = page.get_by_test_id("lyric-row-1")
    from playwright.sync_api import expect
    fullscreen_box = page.get_by_test_id("fullscreen-btn").bounding_box()
    preview = page.get_by_role("button", name="切换到 FX 特效预览", exact=True)
    for dimension in ("width", "height"):
        assert preview.bounding_box()[dimension] == pytest.approx(fullscreen_box[dimension], abs=0.5)
    assert page.get_by_test_id("clip-pill-0").evaluate("""clip => {
      const list = clip.closest('.clip-list');
      return list.getBoundingClientRect().top + list.clientHeight - clip.getBoundingClientRect().bottom;
    }""") >= 4
    preview.click()
    source_preview = page.get_by_role("button", name="切回原素材预览", exact=True)
    for dimension in ("width", "height"):
        assert source_preview.bounding_box()[dimension] == pytest.approx(fullscreen_box[dimension], abs=0.5)
    page.locator(".song-effect-preview video").first.wait_for()
    expect(first).to_have_attribute("data-active", "true")
    page.get_by_test_id("transport-play").click()
    expect(second).to_have_attribute("data-active", "true", timeout=5000)
    page.get_by_test_id("transport-play").click()
    first.click()
    expect(first).to_have_attribute("data-active", "true")
    page.get_by_test_id("clip-pill-1").click()
    expect(second).to_have_attribute("data-active", "true")
    runtime.assert_clean()


def test_import_local_lrc_on_selected_track(browser_page):
    page, url, runtime = browser_page
    page.route("**/api/candidates?*", lambda route: route.fulfill(json={"status": "ok", "candidates": []}))
    _goto_studio(page, url)
    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("tab-trim").click()
    _expect_contains(page.get_by_test_id("deck-title"), "Song B")
    lyrics_source = page.get_by_test_id("lyrics-source-actions")

    with page.expect_file_chooser() as chooser:
        lyrics_source.get_by_test_id("lyrics-import-btn").click()
    chooser.value.set_files({
        "name": "local.LRC",
        "mimeType": "text/plain",
        "buffer": "\ufeff[ti:Local lyrics]\n[00:01.25]From disk\n[00:04.50]下句\n".encode(),
    })
    _expect_contains(page.get_by_test_id("lyric-row-0"), "From disk")
    _expect_contains(page.get_by_test_id("lyric-row-1"), "下句")

    playlist = page.request.get(f"{url}/api/playlist").json()
    assert playlist["songs"][0]["lyrics_path"] == "lyrics/song_a.json"
    path = playlist["songs"][1]["lyrics_path"]
    assert path.startswith("lyrics/local/")
    data = page.request.get(f"{url}/api/composition-media/{path}").json()
    assert [line["time"] for line in data["lines"]] == [1.25, 4.5]

    _goto_studio(page, url)
    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("tab-trim").click()
    _expect_contains(page.get_by_test_id("lyric-row-0"), "From disk")
    runtime.assert_clean()


def test_monitor_multiclip_lyrics_sync_and_manual_copy(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)

    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)

    video = page.get_by_test_id("monitor-video")
    assert video.get_attribute("controls") is None
    assert page.get_by_test_id("meter-strip").is_visible()
    page.wait_for_function(
        """() => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          return v && v.readyState >= 1 && v.duration >= 3.0;
        }""",
        timeout=6000,
    )

    page.wait_for_function(
        """() => {
          const waveform = document.querySelector('[data-testid="tape-waveform"]');
          return waveform?.dataset.state === 'ready' && waveform.querySelector('path')?.getAttribute('d')?.length > 100;
        }""",
        timeout=6000,
    )
    assert page.get_by_test_id("transport-seek-keycap").count() == 0
    _maybe_shot(page, "day_tape_waveform")

    row0 = page.get_by_test_id("lyric-row-0")
    row1 = page.get_by_test_id("lyric-row-1")
    assert "First line original" in row0.inner_text()
    assert "第一行翻译" in row0.inner_text()
    assert "Second line original" in row1.inner_text()
    assert "第二行翻译" in row1.inner_text()

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        0.1,
    )
    page.wait_for_timeout(80)
    assert row0.get_attribute("data-active") == "false"
    assert row1.get_attribute("data-active") == "false"

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        0.8,
    )
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"lyric-row-0\"]')?.getAttribute('data-active') === 'true'",
        timeout=3000,
    )
    assert row1.get_attribute("data-active") == "false"

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        2.6,
    )
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"lyric-row-1\"]')?.getAttribute('data-active') === 'true'",
        timeout=3000,
    )
    assert row0.get_attribute("data-active") == "false"

    row0.click()
    page.wait_for_timeout(120)
    seeked_t = page.evaluate("() => document.querySelector('[data-testid=\"monitor-video\"]').currentTime")
    assert abs(seeked_t - 0.5) < 0.45

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        1.7,
    )
    page.wait_for_timeout(60)
    row0.get_by_test_id("lyrics-align-btn").click()
    _expect_contains(page.get_by_test_id("lyrics-offset-readout"), "+1.2")

    page.get_by_test_id("lyrics-offset-minus").click()
    _expect_contains(page.get_by_test_id("lyrics-offset-readout"), "+1.0")
    page.get_by_test_id("lyrics-offset-reset").click()
    _expect_contains(page.get_by_test_id("lyrics-offset-readout"), "0")
    offset_control = page.get_by_role("slider", name="Lyrics offset")
    offset_control.press("ArrowRight")
    _expect_contains(page.get_by_test_id("lyrics-offset-readout"), "+0.1")
    offset_control.dblclick()
    page.get_by_test_id("lyrics-offset-plus").click()
    _expect_contains(page.get_by_test_id("lyrics-offset-readout"), "+0.2")

    page.route(
        "**/api/lyrics/0",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps(
                {
                    "lines": [
                        {"time": 0.5, "orig": "Fetched Line 1", "trans": "拉取译文1"},
                        {"time": 2.2, "orig": "Second line original", "trans": "第二行翻译"},
                    ],
                    "has_translation": True,
                }
            ),
        )
        if route.request.method == "POST"
        else route.continue_(),
    )
    page.get_by_test_id("lyrics-fetch-btn").click()
    page.wait_for_function(
        "() => (document.querySelector('[data-testid=\"lyric-row-0\"]')?.innerText || '').includes('Fetched Line 1')",
        timeout=3000,
    )
    page.unroute("**/api/lyrics/0")

    lyrics = page.get_by_test_id("lyrics-panel")
    reason = page.get_by_test_id("reason-panel")
    splitter = page.get_by_test_id("side-splitter")
    assert lyrics.is_visible() and reason.is_visible()
    assert lyrics.bounding_box()["y"] < splitter.bounding_box()["y"] < reason.bounding_box()["y"]
    initial_height = lyrics.bounding_box()["height"]
    splitter.press("ArrowDown")
    assert lyrics.bounding_box()["height"] > initial_height
    splitter.press("Home")
    assert lyrics.bounding_box()["height"] == pytest.approx(initial_height, abs=1)

    del_btn = page.get_by_test_id("del-clip-btn")
    if del_btn.count():
        del_btn.click()
        assert page.get_by_test_id("clip-pill-0").is_visible()
    assert del_btn.count() == 0

    page.get_by_test_id("add-clip-btn").click()
    page.get_by_test_id("clip-pill-1").wait_for(state="visible", timeout=3000)
    page.get_by_test_id("clip-pill-0").click()
    page.wait_for_function("""() => {
      return ['ink-grain', 'control-grain'].every((name, index) => {
        const style = getComputedStyle(document.querySelector(`[data-testid=clip-pill-${index}]`));
        const grain = style.getPropertyValue(`--${name}`).split('base64,')[1].split(/[")]/)[0];
        return style.backgroundImage.includes(grain) && style.backgroundSize.startsWith('64px 64px');
      });
    }""")
    assert page.get_by_test_id("print-save").get_attribute("data-save-state") == "dirty"

    in_handle = page.get_by_test_id("scrubber-handle-in").bounding_box()
    assert in_handle is not None
    page.mouse.move(in_handle["x"] + in_handle["width"] / 2, in_handle["y"] + in_handle["height"] / 2)
    page.mouse.down()
    page.mouse.move(in_handle["x"] - 18, in_handle["y"] + in_handle["height"] / 2)
    page.mouse.up()

    io_in = page.get_by_test_id("io-in-box")
    io_out = page.get_by_test_id("io-out-box")

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        0.0,
    )
    page.wait_for_timeout(60)
    io_in.get_by_role("button", name="设为当前入点", exact=True).click()
    _expect_exact(io_in.locator(".io-readout"), "0:00.0")
    io_out.get_by_role("button", name="设为当前出点", exact=True).click()
    _expect_exact(io_out.locator(".io-readout"), "0:00.5")

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        1.2,
    )
    page.wait_for_timeout(60)
    io_in.get_by_role("button", name="设为当前入点", exact=True).click()
    _expect_exact(io_in.locator(".io-readout"), "0:01.2")

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        3.8,
    )
    page.wait_for_timeout(60)
    io_out.get_by_role("button", name="设为当前出点", exact=True).click()
    _expect_exact(io_out.locator(".io-readout"), "0:03.8")

    io_in.locator(".io-readout").press("ArrowRight")
    _expect_exact(io_in.locator(".io-readout"), "0:01.3")
    io_in.locator(".io-readout").press("Shift+ArrowRight")
    _expect_exact(io_in.locator(".io-readout"), "0:02.3")
    io_in.locator(".io-readout").press("Shift+ArrowLeft")
    _expect_exact(io_in.locator(".io-readout"), "0:01.3")
    io_out.locator(".io-readout").press("ArrowLeft")
    _expect_exact(io_out.locator(".io-readout"), "0:03.7")
    page.get_by_test_id("transport-loop").click()
    page.get_by_test_id("transport-jump-in").click()
    page.get_by_test_id("transport-jump-out").click()
    page.get_by_test_id("transport-play").click()
    page.get_by_test_id("transport-play").click()

    auto_timing = page.get_by_role("tab", name="AUTO")
    manual_timing = page.get_by_role("tab", name="MANUAL")
    auto_timing.click()
    assert auto_timing.get_attribute("aria-selected") == "true"
    manual_timing.click()
    assert manual_timing.get_attribute("aria-selected") == "true"
    reason_box = page.get_by_test_id("reason-textarea")
    reason_box.fill("First point\n\nSecond point\n\nThird point")
    reason_box.dispatch_event("change")
    page.get_by_test_id("timing-row-2").wait_for(state="visible", timeout=3000)

    reason_box.fill("First point\n\nSecond point")
    reason_box.dispatch_event("change")
    assert page.get_by_test_id("timing-row-2").count() == 0

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        1.8,
    )
    page.wait_for_timeout(80)
    page.get_by_test_id("timing-row-1").get_by_role("button", name="打点到当前播放位置").click()
    stamped_val = page.get_by_test_id("timing-row-1").locator("input").input_value()

    page.get_by_test_id("reason-mode-auto").click()
    assert page.get_by_test_id("timing-row-0").count() == 0
    assert page.get_by_test_id("timing-row-1").count() == 0
    page.get_by_test_id("reason-mode-manual").click()
    page.get_by_test_id("timing-row-1").wait_for(state="visible", timeout=3000)
    assert page.get_by_test_id("timing-row-1").locator("input").input_value() == stamped_val

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        0.1,
    )
    page.wait_for_timeout(60)
    page.get_by_test_id("timing-row-1").get_by_role("button", name="打点到当前播放位置").click()
    assert float(page.get_by_test_id("timing-row-1").locator("input").input_value()) == 0.0

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        1.8,
    )
    page.wait_for_timeout(60)
    page.get_by_test_id("timing-row-1").get_by_role("button", name="打点到当前播放位置").click()

    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )

    _reload_and_hydrate(page, has_songs=True)
    page.get_by_test_id("clip-pill-1").wait_for(state="visible", timeout=3000)
    page.get_by_test_id("tab-trim").click()
    _expect_contains(page.get_by_test_id("lyrics-offset-readout"), "+0.2")
    page.get_by_test_id("tab-trim").click()
    assert page.get_by_test_id("reason-textarea").input_value() == "First point\n\nSecond point"

    persisted = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert len(persisted["songs"][0]["clips"]) == 2
    clip0 = persisted["songs"][0]["clips"][0]
    m, s = clip0["start"].split(":")
    clip_start = int(m) * 60 + float(s)
    assert abs(clip0["reason_timings"][1] - max(0.0, 1.8 - clip_start)) < 0.3

    before_in = page.get_by_test_id("io-in-box").locator(".io-readout").inner_text()
    before_out = page.get_by_test_id("io-out-box").locator(".io-readout").inner_text()
    page.get_by_test_id("reason-textarea").click()
    page.keyboard.press("i")
    page.keyboard.press("o")
    page.keyboard.press("2")
    assert page.get_by_test_id("reason-textarea").is_visible()
    assert page.get_by_test_id("io-in-box").locator(".io-readout").inner_text() == before_in
    assert page.get_by_test_id("io-out-box").locator(".io-readout").inner_text() == before_out
    page.get_by_test_id("reason-textarea").blur()

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        1.5,
    )
    page.wait_for_timeout(60)
    page.keyboard.press("ArrowRight")
    page.wait_for_timeout(60)
    t_right = page.evaluate("() => document.querySelector('[data-testid=\"monitor-video\"]').currentTime")
    assert abs(t_right - 2.0) < 0.3
    page.keyboard.press("ArrowLeft")
    page.wait_for_timeout(60)
    t_left = page.evaluate("() => document.querySelector('[data-testid=\"monitor-video\"]').currentTime")
    assert abs(t_left - 1.5) < 0.3
    page.keyboard.press("i")
    _expect_contains(page.get_by_test_id("io-in-box").locator(".io-readout"), "0:01.")

    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        3.6,
    )
    page.wait_for_timeout(60)
    page.keyboard.press("o")
    _expect_contains(page.get_by_test_id("io-out-box").locator(".io-readout"), "0:03.6")

    page.get_by_test_id("del-clip-btn").click()
    assert page.get_by_test_id("clip-pill-1").count() == 0
    assert del_btn.count() == 0
    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )
    collapsed = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert collapsed["songs"][0]["clips"] == []

    dur_before = page.locator(".screen-bar").inner_text()
    assert "0:04.5" in dur_before
    page.get_by_test_id("rack-song-0").click()
    page.wait_for_timeout(80)
    assert "0:04.5" in page.locator(".screen-bar").inner_text()
    page.get_by_test_id("rack-song-0").focus()
    page.keyboard.press("Space")
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && !v.paused; }",
        timeout=3000,
    )
    assert "0:04.5" in page.locator(".screen-bar").inner_text()
    page.keyboard.press("Space")
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.paused; }",
        timeout=3000,
    )
    runtime.assert_clean()


def test_source_track_details_downloads_audio_and_lyrics(browser_page, seeded_playlist, monkeypatch):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    playlist_path = seeded_playlist / "playlist.json"
    playlist = json.loads(playlist_path.read_text(encoding="utf-8"))
    playlist["songs"][0]["lyrics_path"] = ""
    playlist_path.write_text(json.dumps(playlist), encoding="utf-8")

    def sync_lyrics(song, base_dir, **_kwargs):
        song.lyrics_path = "lyrics/song_a.json"
        return base_dir / song.lyrics_path

    monkeypatch.setattr(lyrics_mod, "fetch_and_save_lyrics", sync_lyrics)
    _goto_studio(page, url)
    page.get_by_test_id("tab-source").click()
    media = page.get_by_test_id("source-media-status")
    expect(media.get_by_text("NOT DOWNLOADED")).to_have_count(1)
    assert media.get_by_role("button", name="同步歌词", exact=True).count() == 0
    track_panel = page.get_by_test_id("source-track-panel")
    action = track_panel.get_by_role("button", name="下载音乐和歌词", exact=True)
    assert media.get_by_role("button", name="下载音频和歌词").count() == 0
    with page.expect_response(lambda response: "/api/cover-video/render" in response.url and response.ok):
        action.click()
    expect(action).to_be_visible()
    expect(media.get_by_text("READY", exact=True)).to_have_count(1)
    runtime.assert_clean()


@pytest.mark.parametrize("has_word_timing", [True, False])
def test_source_track_right_click_downloads_only_lyrics(browser_page, seeded_playlist, monkeypatch, has_word_timing):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    playlist_path = seeded_playlist / "playlist.json"
    playlist = json.loads(playlist_path.read_text(encoding="utf-8"))
    song = playlist["songs"][0]
    song.update(netease_id="12345", qq_music_id=None, lyrics_path="", audio_path="")
    save_playlist(playlist, playlist_path)
    monkeypatch.setattr(
        netease_mod,
        "fetch_netease_lyric_tracks",
        lambda _song_id: netease_mod.NeteaseLyricTracks(
            original="[00:01.00]Line lyric",
            word_timing="[1000,500](1000,250,0)Word (1250,250,0)lyric" if has_word_timing else "",
        ),
    )
    audio_requests = []
    page.on("request", lambda request: audio_requests.append(request.url) if "/api/cover-video/render" in request.url else None)

    _goto_studio(page, url)
    page.get_by_test_id("tab-source").click()
    action = page.get_by_test_id("track-download-music")
    with page.expect_response(lambda response: "/api/lyrics/0" in response.url and response.request.method == "POST") as result:
        action.click(button="right")
    response = result.value
    assert response.ok
    payload = response.json()
    assert payload["has_word_timing"] is has_word_timing
    if has_word_timing:
        assert [word["text"] for word in payload["lines"][0]["words"]] == ["Word ", "lyric"]
    else:
        assert "words" not in payload["lines"][0]
    expect(page.get_by_role("menuitem", name="仅下载歌词")).to_have_count(0)
    lyric_format = "逐词歌词" if has_word_timing else "普通 LRC 歌词"
    expect(page.get_by_text(f"已下载 1 句{lyric_format}")).to_be_visible()

    page.get_by_test_id("tab-trim").click()
    expect(page.get_by_test_id("lyrics-panel")).to_contain_text("Word lyric" if has_word_timing else "Line lyric")
    page.get_by_test_id("lyrics-offset-plus").click()
    page.get_by_test_id("tab-trim").click()
    with page.expect_response(lambda response: "/api/playlist" in response.url and response.request.method == "POST" and response.ok):
        page.get_by_test_id("topbar-save-btn").click()
    saved_song = json.loads(playlist_path.read_text(encoding="utf-8"))["songs"][0]
    assert saved_song["lyrics_path"] == payload["lyrics_path"]
    assert saved_song["audio_path"] == ""
    assert audio_requests == []
    runtime.assert_clean()


def test_source_can_synthesize_cover_video_without_a_preview(browser_page, seeded_playlist, monkeypatch):
    from playwright.sync_api import expect
    from backend import preprocess

    page, url, runtime = browser_page
    synthesized = "raw/song_a_cover.mp4"

    def synthesize(*, song, base_dir, mode, **_kwargs):
        assert mode == "video"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", base_dir / synthesized)
        song.file_path = synthesized
        return {"quality": "flac"}

    monkeypatch.setattr(cover_video_mod, "prepare_cover_media_for_song", synthesize)
    monkeypatch.setattr(preprocess, "preprocess_song", lambda *_args, **_kwargs: (False, False))
    _goto_studio(page, url)
    page.get_by_test_id("tab-source").click()
    page.get_by_test_id("source-mode-netease_cover").click()
    expect(page.get_by_test_id("cand-bay")).to_have_count(0)
    action = page.get_by_role("button", name="1080P COVER", exact=True)
    expect(action).to_have_count(1)
    with page.expect_response(lambda r: "/api/cover-video/render" in r.url and r.ok):
        action.click()
    expect(page.get_by_test_id("source-media-status")).to_contain_text(synthesized)
    expect(page.get_by_text("Source Actions", exact=True)).to_have_count(0)
    expect(page.get_by_test_id("cand-bay")).to_have_count(0)
    assert (seeded_playlist / synthesized).is_file()
    page.get_by_test_id("source-mode-video_url").click()
    expect(page.get_by_test_id("source-media-status")).to_contain_text("raw/song_a.mp4")
    expect(page.get_by_test_id("cand-bay").locator("video")).to_be_visible()
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "saved")

    page.get_by_test_id("source-mode-local").click()
    page.get_by_test_id("local-upload-input").set_input_files(str(FIXTURE_MEDIA_DIR / "color-video.mp4"))
    expect(page.get_by_test_id("source-media-status")).to_contain_text("_local.mp4")
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "saved")

    page.get_by_test_id("source-mode-netease_cover").click()
    expect(page.get_by_test_id("source-media-status")).to_contain_text(synthesized)
    expect(action).to_have_count(0)
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "saved")
    page.get_by_test_id("tab-trim").click()
    expect(page.get_by_test_id("monitor-screen").locator("video")).to_have_attribute(
        "src", re.compile(r"/api/media/0\?")
    )
    runtime.assert_clean()


def test_source_can_download_a_direct_url_from_candidate_panel(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    queued = []
    page.route(
        "**/api/download_single",
        lambda route: (queued.append(route.request.post_data_json), route.fulfill(json={"status": "queued"})),
    )
    _goto_studio(page, url)
    page.get_by_test_id("tab-source").click()
    candidates = page.get_by_test_id("cand-bay")
    assert page.get_by_text("Source Actions", exact=True).count() == 0
    direct_url = candidates.get_by_role("textbox", name="视频检索关键词或链接")
    submit = candidates.get_by_test_id("cand-search-btn")
    expect(submit).to_have_accessible_name("检索")
    expect(submit).to_have_text("")
    expect(submit.locator("svg")).to_have_count(1)
    search_size = submit.bounding_box()
    quality_select = candidates.get_by_test_id("mv-quality-select")
    assert quality_select.bounding_box()["width"] == pytest.approx(82)
    quality_select.select_option("2160")
    new_url = "https://youtu.be/NewVideo001"
    direct_url.fill(new_url)
    expect(submit).to_have_accessible_name("下载链接视频")
    expect(submit).to_have_text("")
    expect(submit.locator("svg")).to_have_count(1)
    download_size = submit.bounding_box()
    assert download_size["width"] == pytest.approx(search_size["width"])
    assert download_size["height"] == pytest.approx(search_size["height"])
    assert download_size["height"] == pytest.approx(candidates.get_by_test_id("cand-switch-btn").bounding_box()["height"])
    save_link = candidates.get_by_test_id("cand-save-btn")
    expect(save_link).to_have_accessible_name("仅保存链接")
    expect(save_link).to_have_text("")
    expect(save_link.locator("svg")).to_have_count(1)
    assert save_link.bounding_box()["width"] == pytest.approx(search_size["width"])
    assert save_link.bounding_box()["height"] == pytest.approx(search_size["height"])
    with page.expect_response(lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.ok):
        save_link.click()
    saved = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert saved["songs"][0]["youtube_url"] == new_url
    assert queued == []
    with page.expect_response(lambda response: "/api/download_single" in response.url and response.ok):
        direct_url.press("Enter")
    assert queued[0]["index"] == 0
    assert queued[0]["quality"] == "2160"
    playlist = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert playlist["songs"][0]["youtube_url"] == new_url
    quality_select.select_option("720")
    redownload = candidates.get_by_test_id("cand-redownload-btn")
    expect(redownload).to_be_enabled()
    with page.expect_response(lambda response: "/api/download_single" in response.url and response.ok):
        redownload.click()
    assert queued[1]["quality"] == "720"
    assert queued[1]["force"] is True
    runtime.assert_clean()


def test_video_binding_syncs_while_another_tab_edits_trim(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    editor, url, runtime = browser_page
    binder = editor.context.new_page()
    _goto_studio(editor, url)
    _goto_studio(binder, url)
    editor.get_by_test_id("tab-trim").click()
    trim_in = editor.get_by_test_id("io-in-box")
    trim_in.locator(".io-readout").press("ArrowRight")
    expect(trim_in.locator(".io-readout")).to_have_text("0:01.1")

    binder.get_by_test_id("tab-source").click()
    new_url = "https://youtu.be/NewVideo001"
    binder.get_by_test_id("cand-search-input").fill(new_url)
    with binder.expect_response(lambda r: r.url.endswith("/api/playlist") and r.request.method == "POST" and r.ok):
        binder.get_by_test_id("cand-save-btn").click()

    editor.get_by_test_id("tab-source").click()
    expect(editor.get_by_test_id("source-routing").get_by_text("已绑定 · 待下载", exact=True).first).to_be_visible()
    editor.get_by_test_id("tab-trim").click()
    expect(trim_in.locator(".io-readout")).to_have_text("0:01.1")
    editor.get_by_test_id("tab-trim").click()
    with editor.expect_response(lambda r: r.url.endswith("/api/playlist") and r.request.method == "POST" and r.ok) as saved:
        editor.get_by_test_id("topbar-save-btn").click()
    changes = saved.value.request.post_data_json["changes"]
    assert all("youtube_url" not in fields for fields in changes["songs"].values())
    song = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))["songs"][0]
    assert song["youtube_url"] == new_url
    assert song["start"] == "0:01.1"
    runtime.assert_clean()


def test_source_matrix_stage_fx_modals_and_escape(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    candidates_payload = {
        "status": "ok",
        "candidates": [
            {
                "id": "BV1abc",
                "title": "Official Live MV",
                "uploader": "Channel X",
                "duration_str": "3:45",
                "url": "https://www.bilibili.com/video/BV1abc",
                "thumbnail": "",
                "platform": "bilibili",
            },
            {
                "id": "BV1def",
                "title": "Alternate video",
                "url": "https://www.bilibili.com/video/BV1def",
                "duration_str": "2:20",
                "uploader": "Channel Y",
                "thumbnail": "",
                "platform": "bilibili",
            },
        ],
    }
    page.route(
        "**/api/candidates*",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps(candidates_payload),
        ),
    )
    page.route(
        "**/api/bilibili/qr/generate",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"qrcode_key": "qr_key_1", "url": "https://example.invalid/qr"}),
        ),
    )
    page.route(
        "**/api/bilibili/qr/poll*",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"status": "waiting", "message": "waiting"}),
        ),
    )

    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)

    page.get_by_test_id("tab-source").click()
    page.get_by_test_id("cand-bay").wait_for(state="visible", timeout=5000)
    page.get_by_test_id("source-bay").wait_for(state="visible", timeout=5000)
    assert page.get_by_text("Source Actions", exact=True).count() == 0
    media_status = page.get_by_test_id("source-media-status")
    for item in ("AUDIO", "LYRICS", "RAW MV", "NORM"):
        assert media_status.get_by_text(item, exact=True).is_visible()
    assert page.get_by_text("LOCAL STATUS", exact=True).count() == 0
    assert page.get_by_role("button", name="音源配置", exact=True).count() == 0
    cand_box = page.get_by_test_id("cand-bay").bounding_box()
    src_box = page.get_by_test_id("source-bay").bounding_box()
    assert cand_box is not None and src_box is not None and src_box["y"] > cand_box["y"]

    if page.get_by_test_id("cand-switch-btn").is_visible():
        page.get_by_test_id("cand-switch-btn").click()
    page.get_by_test_id("cand-search-input").fill("Song A live")
    page.get_by_test_id("cand-search-btn").click()
    page.get_by_test_id("cand-card-0").wait_for(state="visible", timeout=5000)
    old_url = json.loads((seeded_playlist / "playlist.json").read_text())["songs"][0]["youtube_url"]
    page.get_by_test_id("cand-card-0").click()
    detail = page.get_by_test_id("video-candidate-detail")
    _expect_contains(detail, "Channel X")
    external = detail.get_by_role("link", name="原站查看")
    assert external.get_attribute("href") == "https://www.bilibili.com/video/BV1abc"
    assert external.inner_text() == ""
    assert external.locator("svg").count() == 1
    external.scroll_into_view_if_needed()
    page.wait_for_timeout(100)
    external.hover()
    _expect_contains(page.get_by_role("tooltip"), "原站查看")
    assert json.loads((seeded_playlist / "playlist.json").read_text())["songs"][0]["youtube_url"] == old_url
    page.route("**/api/download_candidate", lambda route: route.fulfill(json={"status": "queued"}))
    replace = detail.get_by_role("button", name="下载并替换")
    assert replace.inner_text() == ""
    assert replace.locator("svg").count() == 1
    with page.expect_request("**/api/download_candidate") as queued:
        replace.click()
    assert queued.value.post_data_json["candidate_url"] == "https://www.bilibili.com/video/BV1abc"
    assert json.loads((seeded_playlist / "playlist.json").read_text())["songs"][0]["youtube_url"] == old_url
    locked_stage = page.get_by_test_id("locked-source-stage")
    locked_stage.wait_for(state="visible", timeout=5000)
    assert locked_stage.locator(".stage-focus-foot").count() == 0
    toolbar = page.get_by_test_id("candidate-toolbar-actions")
    original = toolbar.get_by_role("link", name="打开原视频")
    assert original.get_attribute("href") == old_url
    assert toolbar.inner_text() == ""
    play = toolbar.get_by_role("button", name="播放预览")
    assert play.locator("svg").count() == 1
    search_size = toolbar.get_by_test_id("cand-search-btn").bounding_box()
    for key in (original, play, toolbar.get_by_test_id("cand-switch-btn")):
        bounds = key.bounding_box()
        assert bounds["width"] == pytest.approx(search_size["width"])
        assert bounds["height"] == pytest.approx(search_size["height"])
    page.get_by_test_id("source-mode-video_url").scroll_into_view_if_needed()
    _assert_no_layout_overflow(
        page,
        required_testids=("source-mode-video_url", "source-mode-local", "cand-switch-btn"),
    )
    _maybe_shot(page, "day_source_focus")
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    original.click(button="right")
    assert page.evaluate("navigator.clipboard.readText()") == old_url

    page.get_by_test_id("cand-switch-btn").click()
    page.get_by_test_id("cand-card-1").click()
    _expect_contains(page.get_by_test_id("video-candidate-detail"), "Alternate video")
    save_link = toolbar.get_by_role("button", name="保存链接")
    assert save_link.evaluate("""button => button.previousElementSibling.dataset.testid === 'cand-search-btn' &&
        button.nextElementSibling.dataset.testid === 'cand-switch-btn'""")
    assert page.get_by_test_id("video-candidate-detail").get_by_role("button", name="保存链接").count() == 0

    with page.expect_response(lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.ok):
        save_link.click()
    saved = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert saved["songs"][0]["youtube_url"] == "https://www.bilibili.com/video/BV1def"
    locked_stage.wait_for(state="visible", timeout=5000)

    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        page.get_by_test_id("source-mode-local").click()
    assert page.get_by_text("Source Actions", exact=True).count() == 0
    assert page.get_by_test_id("music-search").count() == 0
    assert page.get_by_test_id("local-upload-input").count() == 1
    with page.expect_response(
        lambda r: "/api/upload_media/0" in r.url and r.status == 200
    ):
        page.get_by_test_id("local-upload-input").set_input_files(
            str(FIXTURE_MEDIA_DIR / "color-video.mp4")
        )
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )
    uploaded = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert uploaded["songs"][0]["media_source"] == "local"
    assert "_local.mp4" in uploaded["songs"][0]["file_path"]
    with page.expect_file_chooser():
        page.get_by_role("button", name="REPLACE").click()

    page.get_by_test_id("meta-title-input").wait_for(state="visible", timeout=5000)
    assert page.get_by_test_id("meta-start-input").count() == 0
    assert page.get_by_test_id("meta-end-input").count() == 0

    assert page.get_by_test_id("source-media-status").get_by_text("RAW MV", exact=True).is_visible()

    page.get_by_test_id("meta-title-input").fill("Song A Remastered")
    page.get_by_test_id("meta-artist-input").fill("Artist A Prime")
    page.get_by_test_id("meta-album-input").fill("Album Gold")

    page.get_by_test_id("tab-cue").click()
    _select_fx_preset(page, "fx-transition-select", "blur_slide")
    _assert_no_layout_overflow(
        page,
        required_testids=("fx-transition-select", "topbar-save-btn"),
        allow_vertical_scroll_testids=("fx-transition-select",),
    )

    page.get_by_test_id("tab-stage").click()
    for fx in ALL_VISUAL_EFFECTS:
        _select_fx_preset(page, "fx-visual-select", fx)
    _select_fx_preset(page, "fx-visual-select", "cover")

    for mod in ALL_VISUAL_MODIFIERS:
        page.get_by_test_id(f"fx-mod-{mod}").click()
    _assert_no_layout_overflow(
        page,
        required_testids=(
            "fx-visual-select",
            "fx-mod-beat_pulse",
            "topbar-save-btn",
        ),
        allow_vertical_scroll_testids=("fx-visual-select", "fx-mod-beat_pulse"),
    )
    _expect_contains(page.get_by_test_id("monitor-screen"), "FX · Clip")
    page.locator(".song-effect-preview video").first.wait_for(state="visible")
    page.get_by_test_id("transport-play").click()
    page.get_by_role("button", name="暂停播放", exact=True).wait_for()
    page.get_by_test_id("transport-play").click()
    page.get_by_role("button", name="播放试听", exact=True).wait_for()
    page.get_by_role("button", name="切回原素材预览", exact=True).click()
    _maybe_shot(page, "day_stage")

    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )

    _reload_and_hydrate(page, has_songs=True)
    page.get_by_test_id("tab-source").click()
    assert page.get_by_test_id("meta-title-input").input_value() == "Song A Remastered"
    page.get_by_test_id("tab-cue").click()
    assert page.get_by_test_id("fx-transition-select-readout").get_attribute("data-value") == "blur_slide"
    page.get_by_test_id("tab-stage").click()
    assert page.get_by_test_id("fx-visual-select-readout").get_attribute("data-value") == "cover"
    persisted = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    s0 = persisted["songs"][0]
    assert set(s0["visual_modifiers"]) == set(ALL_VISUAL_MODIFIERS)
    assert s0["lyrics_enabled"] is True

    page.get_by_test_id("tab-trim").click()
    assert page.get_by_test_id("meta-start-input").count() == 0
    page.get_by_test_id("tab-stage").click()
    _select_fx_preset(page, "fx-visual-select", "cover")
    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )

    page.get_by_test_id("batch-menu-btn").click()
    menu = page.get_by_test_id("batch-menu-panel")
    menu.wait_for(state="visible", timeout=3000)
    menu.get_by_role("button", name=re.compile(r"导入网易云|网易云歌单")).click()
    _assert_modal_unobstructed(page, "modal-netease-import", ("modal-close-btn",))
    import_dialog = page.get_by_test_id("modal-netease-import")
    assert import_dialog.get_by_role("spinbutton", name=re.compile(r"TRACK LIMIT")).input_value() == "0"
    for field in import_dialog.locator(".te-input").all():
        assert field.evaluate("""el => {
          const style = getComputedStyle(el);
          return style.backgroundImage.includes('data:image/png;base64,') &&
            style.backgroundColor === 'rgb(239, 239, 237)' &&
            style.boxShadow.includes('2px 2px 3px');
        }""")
    for name in ("每个歌单建成独立项目", "追加到现有列表"):
        switch = import_dialog.get_by_role("switch", name=name)
        switch.hover()
        assert switch.get_attribute("title") is None
        assert import_dialog.evaluate("(dialog) => dialog.scrollWidth <= dialog.clientWidth")
    page.emulate_media(reduced_motion="reduce")
    append_switch = import_dialog.get_by_role("switch", name="追加到现有列表")
    thumb = append_switch.locator(".switch-thumb")
    bounds = append_switch.bounding_box()
    assert bounds["width"] > bounds["height"]
    was_checked = append_switch.get_attribute("aria-checked") == "true"
    before = thumb.bounding_box()
    append_switch.press("Space")
    assert append_switch.get_attribute("aria-checked") == str(not was_checked).lower()
    after = thumb.bounding_box()
    assert after["y"] == pytest.approx(before["y"], abs=0.5)
    assert (after["x"] < before["x"]) == was_checked
    page.emulate_media(reduced_motion="no-preference")
    modal_input = page.get_by_test_id("modal-netease-import").locator("input").first
    modal_input.wait_for(state="visible", timeout=3000)
    modal_input.click()
    page.keyboard.press("1")
    page.keyboard.press("2")
    assert modal_input.input_value() == "12"
    assert page.get_by_test_id("modal-netease-import").is_visible()
    assert page.get_by_test_id("fx-visual-select").is_visible()
    page.keyboard.press("Escape")
    page.get_by_test_id("modal-netease-import").wait_for(state="hidden", timeout=3000)

    page.get_by_test_id("batch-menu-btn").click()
    menu.get_by_role("button", name=re.compile(r"B站|Bilibili")).click()
    _assert_modal_unobstructed(page, "modal-bili-auth", ("modal-close-btn",))
    page.get_by_test_id("modal-close-btn").click()
    page.get_by_test_id("modal-bili-auth").wait_for(state="hidden", timeout=3000)

    page.get_by_test_id("batch-menu-btn").click()
    menu.get_by_role("button", name=re.compile(r"网易云音源|音源设置")).click()
    _assert_modal_unobstructed(page, "modal-netease-audio", ("modal-close-btn",))
    _maybe_shot(page, "day_batch_modal")
    page.keyboard.press("Escape")
    page.get_by_test_id("modal-netease-audio").wait_for(state="hidden", timeout=3000)

    page.get_by_test_id("batch-menu-btn").click()
    menu.wait_for(state="visible", timeout=3000)
    page.keyboard.press("Escape")
    menu.wait_for(state="hidden", timeout=3000)

    tasks.log("E2E console test log")
    page.get_by_test_id("workbench-top-controls").get_by_test_id("console-toggle-btn").click()
    page.get_by_test_id("console-drawer").wait_for(state="visible", timeout=3000)
    page.wait_for_function(
        "() => (document.querySelector('[data-testid=\"console-drawer\"]')?.innerText || '').includes('E2E console test log')",
        timeout=6000,
    )
    _assert_no_layout_overflow(page, required_testids=("console-drawer", "console-clear-btn"))
    _maybe_shot(page, "day_console_drawer")
    with page.expect_response(
        lambda r: "/api/logs/clear" in r.url and r.request.method == "POST" and r.status == 200
    ):
        page.get_by_test_id("console-clear-btn").click()
    page.wait_for_function(
        "() => (document.querySelector('[data-testid=\"console-drawer\"]')?.innerText || '').includes('NO LOGS YET')",
        timeout=3000,
    )
    assert page.get_by_test_id("console-clear-btn").count() == 0
    assert tasks.snapshot()["logs"] == []
    page.keyboard.press("Escape")
    page.get_by_test_id("console-drawer").wait_for(state="hidden")

    page.get_by_test_id("add-track-btn").click()
    assert page.locator('[data-testid^="rack-song-"]').count() == 3
    page.get_by_test_id("tab-source").click()
    page.once("dialog", lambda d: d.accept())
    page.get_by_test_id("meta-delete-btn").click()
    page.wait_for_function(
        "() => document.querySelectorAll('[data-testid^=\"rack-song-\"]').length === 2",
        timeout=5000,
    )
    runtime.assert_clean()


def test_save_failure_preservation_and_retry_flows(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)

    def _fail_playlist(route):
        if route.request.method == "POST":
            route.fulfill(
                status=500,
                content_type="application/json",
                body=json.dumps({"detail": "disk full"}),
            )
        else:
            route.continue_()

    page.route("**/api/playlist", _fail_playlist)
    with runtime.allow_http_error("/api/playlist", 500):
        page.get_by_test_id("tab-trim").click()
        page.get_by_test_id("reason-textarea").fill("Unsaved Pending Copy")
        page.get_by_test_id("reason-textarea").dispatch_event("change")
        page.get_by_test_id("io-in-box").locator(".io-readout").press("ArrowRight")
        _expect_exact(page.get_by_test_id("io-in-box").locator(".io-readout"), "0:01.1")
        page.get_by_test_id("tab-stage").click()
        _select_fx_preset(page, "fx-visual-select", "cover")
        page.get_by_test_id("tab-trim").click()
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("topbar-save-btn").click()
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        name = _open_project_name_editor(page)
        name.fill("Resilient Seq")
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            name.press("Enter")
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        assert page.get_by_test_id("print-save").get_attribute("data-save-state") == "error"
        assert page.get_by_test_id("save-retry-btn").is_visible()
        assert page.get_by_test_id("toast-notice").is_visible()
        assert page.get_by_test_id("reason-textarea").input_value() == "Unsaved Pending Copy"
        assert page.get_by_test_id("project-display").inner_text() == "Resilient Seq"
        _expect_exact(page.get_by_test_id("io-in-box").locator(".io-readout"), "0:01.1")
        page.unroute("**/api/playlist")
    page.get_by_test_id("save-retry-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )

    _reload_and_hydrate(page, has_songs=True)
    assert page.get_by_test_id("project-display").inner_text() == "Resilient Seq"
    assert page.get_by_test_id("reason-textarea").input_value() == "Unsaved Pending Copy"
    _expect_exact(page.get_by_test_id("io-in-box").locator(".io-readout"), "0:01.1")
    page.get_by_test_id("tab-stage").click()
    assert page.get_by_test_id("fx-visual-select-readout").get_attribute("data-value") == "cover"
    page.get_by_test_id("tab-trim").click()

    studio_calls = 0

    def _spy_studio(route):
        nonlocal studio_calls
        studio_calls += 1
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"status": "started", "url": "http://127.0.0.1:3022"}),
        )

    page.route("**/api/remotion/studio", _spy_studio)
    page.route("**/api/playlist", _fail_playlist)
    page.get_by_test_id("reason-textarea").fill("Pending Studio Gate Copy")
    page.get_by_test_id("reason-textarea").dispatch_event("change")
    with runtime.allow_http_error("/api/playlist", 500):
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("studio-btn").click()
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        page.unroute("**/api/playlist")
    assert studio_calls == 0
    assert page.get_by_test_id("reason-textarea").input_value() == "Pending Studio Gate Copy"
    _expect_exact(page.get_by_test_id("io-in-box").locator(".io-readout"), "0:01.1")
    page.unroute("**/api/remotion/studio")

    page.get_by_test_id("save-retry-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )

    render_calls = 0

    def _spy_render(route):
        nonlocal render_calls
        render_calls += 1
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"status": "started", "message": "started"}),
        )

    page.route("**/api/remotion/render", _spy_render)
    page.route("**/api/playlist", _fail_playlist)
    page.get_by_test_id("reason-textarea").fill("Pending Export Gate Copy")
    page.get_by_test_id("reason-textarea").dispatch_event("change")
    page.get_by_test_id("io-out-box").locator(".io-readout").press("ArrowLeft")
    _expect_exact(page.get_by_test_id("io-out-box").locator(".io-readout"), "0:04.9")
    with runtime.allow_http_error("/api/playlist", 500):
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("export-btn").click()
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        page.unroute("**/api/playlist")
    assert render_calls == 0
    assert page.get_by_test_id("reason-textarea").input_value() == "Pending Export Gate Copy"
    _expect_exact(page.get_by_test_id("io-out-box").locator(".io-readout"), "0:04.9")

    _push_task_status(is_downloading=True, current_song="Song A", progress_percent=50)
    tasks.log("background step")
    _push_task_status(is_downloading=False, current_song="", progress_percent=100)
    page.wait_for_timeout(200)
    assert page.get_by_test_id("reason-textarea").input_value() == "Pending Export Gate Copy"
    _expect_exact(page.get_by_test_id("io-out-box").locator(".io-readout"), "0:04.9")
    page.unroute("**/api/remotion/render")

    page.route(
        "**/api/playlist",
        lambda route: route.abort() if route.request.method == "POST" else route.continue_(),
    )
    with runtime.allow_request_failure("/api/playlist"):
        with page.expect_event(
            "requestfailed",
            lambda req: "/api/playlist" in req.url and req.method == "POST",
        ):
            page.get_by_test_id("save-retry-btn").click()
        page.wait_for_function(
            "() => { const el = document.querySelector('[data-testid=\"print-save\"]'); return el?.getAttribute('data-save-state') === 'error' && el.getAttribute('aria-busy') === 'false'; }",
            timeout=5000,
        )
        page.unroute("**/api/playlist")
    assert page.get_by_test_id("reason-textarea").input_value() == "Pending Export Gate Copy"
    _expect_exact(page.get_by_test_id("io-out-box").locator(".io-readout"), "0:04.9")

    page.get_by_test_id("save-retry-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )

    page.route(
        "**/api/playlist",
        lambda route: route.fulfill(
            status=500,
            content_type="application/json",
            body=json.dumps({"detail": "disk full: " + ("X" * 3000)}),
        )
        if route.request.method == "POST"
        else route.continue_(),
    )
    with runtime.allow_http_error("/api/playlist", 500):
        workspace = page.locator(".workspace")
        workspace_before = workspace.bounding_box()
        page.get_by_test_id("reason-textarea").fill("Multi KB Toast Check")
        page.get_by_test_id("reason-textarea").dispatch_event("change")
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("topbar-save-btn").click()
        page.get_by_test_id("toast-notice").wait_for(state="visible", timeout=5000)
        assert workspace.bounding_box() == workspace_before
        toast_box_1440 = page.get_by_test_id("toast-notice").bounding_box()
        assert toast_box_1440 is not None and toast_box_1440["height"] <= 76, toast_box_1440
        _assert_no_layout_overflow(page, required_testids=("toast-notice", "save-retry-btn", "topbar-save-btn"))

        page.set_viewport_size({"width": 900, "height": 700})
        page.wait_for_timeout(120)
        toast_box_900 = page.get_by_test_id("toast-notice").bounding_box()
        assert toast_box_900 is not None and toast_box_900["height"] <= 64, toast_box_900
        _assert_no_layout_overflow(page, required_testids=("toast-notice", "save-retry-btn"))
        page.unroute("**/api/playlist")
    page.get_by_test_id("save-retry-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )
    page.set_viewport_size({"width": 1440, "height": 900})
    page.wait_for_timeout(100)

    _reload_and_hydrate(page, has_songs=True)
    assert page.get_by_test_id("reason-textarea").input_value() == "Multi KB Toast Check"
    _expect_exact(page.get_by_test_id("io-in-box").locator(".io-readout"), "0:01.1")
    _expect_exact(page.get_by_test_id("io-out-box").locator(".io-readout"), "0:04.9")
    persisted = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert persisted["songs"][0]["start"] == "0:01.1"
    assert persisted["songs"][0]["end"] == "0:04.9"
    runtime.assert_clean()


def _push_task_status(**state):
    with tasks.lock:
        tasks.state.update(state)
        tasks.publish()


def test_status_stream_delivers_updates_and_refreshes_snapshot_on_reconnect(live_server_url):
    def read_status(lines):
        for line in lines:
            if line.startswith(b"data: "):
                return json.loads(line.removeprefix(b"data: "))
        pytest.fail("Status stream ended before sending a snapshot")

    with urllib_request.urlopen(f"{live_server_url}/api/events", timeout=2) as response:
        assert response.headers["Content-Type"].startswith("text/event-stream")
        lines = response
        assert not read_status(lines)["is_downloading"]
        _push_task_status(is_downloading=True, queue_count=1)
        assert read_status(lines)["queue_count"] == 1
        tasks.log("stream update")
        assert read_status(lines)["logs"][-1].endswith("stream update")

    tasks.clear_logs()
    _push_task_status(is_downloading=False, queue_count=0, progress_percent=100)
    with urllib_request.urlopen(f"{live_server_url}/api/events", timeout=2) as response:
        status = read_status(response)
        assert not status["is_downloading"]
        assert status["progress_percent"] == 100
        assert status["logs"] == []


def test_narrow_topbar_keeps_project_and_output_controls_separate(browser_page):
    page, url, runtime = browser_page
    page.set_viewport_size({"width": 320, "height": 720})
    _goto_studio(page, url)
    export = page.get_by_test_id("export-btn")
    export.wait_for()
    name = _open_project_name_editor(page)
    name.fill("很长的曲目合辑名称 · A long sequence name")
    name.press("Enter")
    page.get_by_test_id("print-save").wait_for()
    console = page.get_by_role("region", name="Task logs")
    for theme in ("light", "dark"):
        assert page.locator("html").get_attribute("data-theme") == theme
        assert page.get_by_test_id("workbench-top-controls").evaluate(
            """header => {
                const rect = selector => header.querySelector(selector).getBoundingClientRect();
                const name = rect('.project-display');
                const project = rect('[data-testid=project-key]');
                const batch = rect('[data-testid=batch-menu-btn]');
                const logs = rect('[data-testid=console-toggle-btn]');
                return !header.closest('.shell') && name.width >= 60 && name.right <= project.left &&
                    project.right <= batch.left && batch.right <= logs.left && batch.top === logs.top;
            }"""
        )
        export.click(trial=True)
        page.get_by_test_id("console-toggle-btn").click()
        console.wait_for()
        assert console.bounding_box()["y"] >= export.bounding_box()["y"] + export.bounding_box()["height"]
        export.click(trial=True)
        page.keyboard.press("Escape")
        console.wait_for(state="hidden")
        if theme == "light":
            page.get_by_test_id("theme-toggle").click()
    runtime.assert_clean()


def test_studio_export_cancel_controlled_api_flows(browser_page):
    page, url, runtime = browser_page
    page.add_init_script(
        "window.__openedUrls = []; window.open = (u) => { window.__openedUrls.push(u); return {}; };"
    )
    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)

    page.get_by_test_id("tab-trim").click()
    page.get_by_test_id("reason-textarea").fill("Studio Verified Copy")
    page.get_by_test_id("reason-textarea").dispatch_event("change")

    page.route(
        "**/api/remotion/studio",
        lambda route: route.fulfill(
            status=500,
            content_type="application/json",
            body=json.dumps({"message": "studio failed", "detail": "studio failed"}),
        ),
    )
    with runtime.allow_http_error("/api/remotion/studio", 500):
        with page.expect_response(
            lambda r: "/api/remotion/studio" in r.url and r.status == 500
        ):
            page.get_by_test_id("studio-btn").click()
        page.wait_for_function(
            "() => (document.querySelector('[data-testid=\"toast-notice\"]')?.innerText || '').includes('studio failed')",
            timeout=5000,
        )
    assert page.get_by_test_id("print-save").get_attribute("data-save-state") == "saved"
    assert page.get_by_test_id("studio-btn").is_enabled()
    assert page.evaluate("window.__openedUrls") == []
    page.unroute("**/api/remotion/studio")

    page.route(
        "**/api/remotion/studio",
        lambda route: route.fulfill(
            status=504,
            content_type="application/json",
            body=json.dumps({"message": "studio timeout", "detail": "studio timeout"}),
        ),
    )
    with runtime.allow_http_error("/api/remotion/studio", 504):
        with page.expect_response(
            lambda r: "/api/remotion/studio" in r.url and r.status == 504
        ):
            page.get_by_test_id("studio-btn").click()
        page.wait_for_function(
            "() => (document.querySelector('[data-testid=\"toast-notice\"]')?.innerText || '').includes('studio timeout')",
            timeout=5000,
        )
    assert page.get_by_test_id("studio-btn").is_enabled()
    assert page.evaluate("window.__openedUrls") == []
    page.unroute("**/api/remotion/studio")

    page.route(
        "**/api/remotion/studio",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"status": "started", "url": "http://127.0.0.1:3022"}),
        ),
    )
    page.route("http://127.0.0.1:3022/**", lambda route: route.fulfill(body="Remotion Studio", content_type="text/html"))
    with page.expect_response(
        lambda r: "/api/remotion/studio" in r.url and r.status == 200
    ):
        page.get_by_test_id("studio-btn").click()
    frame = page.locator('iframe[title="Remotion Studio"]')
    frame.wait_for(state="visible", timeout=5000)
    assert frame.get_attribute("src") == "http://127.0.0.1:3022"
    assert page.evaluate("window.__openedUrls") == []
    page.get_by_role("button", name="WORKSTATION", exact=True).click()
    page.wait_for_function(
        "() => (document.querySelector('[data-testid=\"toast-notice\"]')?.innerText || '').includes('Remotion Studio')",
        timeout=5000,
    )
    page.unroute("http://127.0.0.1:3022/**")
    page.unroute("**/api/remotion/studio")

    page.route(
        "**/api/remotion/render",
        lambda route: route.fulfill(
            status=400,
            content_type="application/json",
            body=json.dumps({"message": "当前已有任务在进行中", "detail": "busy"}),
        ),
    )
    with runtime.allow_http_error("/api/remotion/render", 400):
        with page.expect_response(
            lambda r: "/api/remotion/render" in r.url and r.status == 400
        ):
            page.get_by_test_id("export-btn").click()
        page.wait_for_function(
            "() => (document.querySelector('[data-testid=\"toast-notice\"]')?.innerText || '').includes('busy')",
            timeout=5000,
        )
    page.unroute("**/api/remotion/render")

    render_payloads = []

    def _mock_render_start(route):
        render_payloads.append(route.request.post_data_json)
        _push_task_status(is_rendering=True, current_song="Song A", progress_percent=35)
        tasks.log("Rendered 35%")
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"status": "started", "message": "已在后台启动 Remotion 全片渲染"}),
        )

    page.route("**/api/remotion/render", _mock_render_start)
    workspace = page.locator(".workspace")
    workspace_bounds = workspace.bounding_box()
    page.get_by_test_id("export-btn").click()
    page.get_by_test_id("cancel-render-btn").wait_for(state="visible", timeout=5000)
    _expect_exact(page.get_by_role("progressbar", name="Export progress"), "35%")
    console = page.get_by_role("region", name="Task logs")
    console.wait_for(state="visible")
    assert workspace.bounding_box() == pytest.approx(workspace_bounds, abs=1)
    assert console.bounding_box()["y"] >= workspace_bounds["y"]
    assert page.get_by_test_id("print-export").get_attribute("data-active") == "true"
    tasks.set_progress(progress_percent=75)
    tasks.log("Rendered 75%")
    page.wait_for_function(
        "() => (document.querySelector('[data-testid=\"console-drawer\"]')?.innerText || document.querySelector('[data-testid=\"console-latest-msg\"]')?.innerText || '').includes('Rendered 75%')",
        timeout=8000,
    )
    _push_task_status(is_rendering=False, current_song="", progress_percent=100)
    page.wait_for_function(
        "() => Boolean(document.querySelector('[data-testid=\"export-btn\"]'))",
        timeout=8000,
    )
    assert len(render_payloads) == 1
    assert isinstance(render_payloads[0], dict)
    page.unroute("**/api/remotion/render")

    cancel_state = {"calls": 0}

    def _mock_cancel_post(route):
        cancel_state["calls"] += 1
        _push_task_status(is_rendering=False, current_song="", progress_percent=0)
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"status": "cancelled", "message": "已发送停止渲染信号"}),
        )

    page.route("**/api/remotion/render", _mock_render_start)
    page.route("**/api/remotion/cancel", _mock_cancel_post)

    page.set_viewport_size({"width": 900, "height": 700})
    page.get_by_test_id("theme-toggle").click()
    page.get_by_test_id("export-btn").click()
    page.get_by_test_id("cancel-render-btn").wait_for(state="visible", timeout=5000)
    assert page.get_by_test_id("print-export").evaluate(
        "el => getComputedStyle(el, '::before').backgroundColor"
    ) == "rgb(215, 25, 33)"
    assert page.get_by_test_id("console-toggle-btn").locator(".te-led").evaluate(
        "el => getComputedStyle(el).backgroundColor"
    ) == "rgb(215, 25, 33)"
    page.get_by_test_id("cancel-render-btn").click()
    page.get_by_test_id("export-btn").wait_for(state="visible", timeout=5000)
    assert cancel_state["calls"] == 1
    assert page.get_by_test_id("toast-notice").is_visible()
    assert page.get_by_test_id("toast-notice").locator("..").evaluate(
        "el => getComputedStyle(el).position"
    ) == "static"
    runtime.assert_clean()


def test_multi_viewport_layout_and_long_log_operability(browser_page):
    page, url, runtime = browser_page
    tasks.log(
        "nothing in those days, nothingness was still there, samebeam page 1: "
        + "Unable to download API page: HTTPSConnectionPool(host='www.youtube.com', port=443): " * 5
    )
    cand_calls = []

    def _empty_cands(route):
        cand_calls.append(route.request.url)
        route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps({"status": "ok", "candidates": []}),
        )

    page.route("**/api/candidates*", _empty_cands)

    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)

    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("tab-source").click()
    page.wait_for_function(
        "() => (document.querySelector('[data-testid=\"cand-bay\"]')?.innerText || '').includes('NO CANDIDATES FOUND')",
        timeout=5000,
    )
    page.wait_for_timeout(500)
    assert len(cand_calls) == 1, cand_calls
    page.get_by_test_id("rack-song-0").click()
    page.get_by_test_id("tab-trim").click()

    for w, h in VIEWPORTS:
        page.set_viewport_size({"width": w, "height": h})
        page.wait_for_timeout(120)

        page.get_by_test_id("rack-song-0").click()
        page.get_by_test_id("tab-trim").click()
        if w in (1024, 900):
            page.locator(".deck-body").evaluate("(body) => { body.scrollTop = 0; }")
            _maybe_shot(page, f"chassis_{w}_monitor")
        _assert_no_layout_overflow(
            page,
            required_testids=(
                "brand-plate",
                "project-display",
                "print-save",
                "studio-btn",
                "export-btn",
                "track-rack",
                "rack-intro",
                "rack-song-0",
                "monitor-screen",
                "tape-scrubber",
            ),
        )
        boxes = page.evaluate(
            """() => {
              const brand = document.querySelector('[data-testid="brand-plate"]')?.getBoundingClientRect();
              const rack = document.querySelector('[data-testid="track-rack"]')?.getBoundingClientRect();
              return {
                brandX: brand ? brand.x : -1,
                rackX: rack ? rack.x : -1,
                rackW: rack ? rack.width : 0,
              };
            }"""
        )
        assert boxes["brandX"] >= 0, boxes
        assert boxes["rackX"] >= 0, boxes
        if w == 900:
            assert boxes["rackW"] == pytest.approx(84, abs=1), boxes
            page.get_by_role("button", name="展开曲目列表").click()
            assert page.get_by_test_id("filter-all").is_visible()
            assert page.get_by_test_id("track-rack").bounding_box()["width"] >= 200
            page.get_by_role("button", name="收起曲目列表").click()
            monitor = page.get_by_test_id("monitor-screen")
            page.get_by_test_id("tab-trim").click()
            save_copy = page.get_by_test_id("topbar-save-btn")
            page.get_by_test_id("reason-textarea").fill("Compact editor recommendation")
            with page.expect_response(
                lambda response: response.url.endswith("/api/playlist")
                and response.request.method == "POST"
                and response.ok
            ):
                save_copy.click()
            page.get_by_test_id("toast-notice").wait_for()
            monitor.scroll_into_view_if_needed()
            assert monitor.is_visible()
        elif w == 1024:
            assert boxes["rackW"] == pytest.approx(84, abs=1), boxes
        else:
            assert boxes["rackW"] >= 200, boxes
        if w <= 1060:
            stack = page.evaluate(
                """() => {
                  const sc = document.querySelector('[data-testid="tape-scrubber"]')?.getBoundingClientRect();
                  const ly = document.querySelector('.side-stack')?.getBoundingClientRect();
                  return { scBottom: sc ? sc.bottom : 0, lyTop: ly ? ly.top : 0 };
                }"""
            )
            assert stack["scBottom"] <= stack["lyTop"] + 1, stack
        if w == 1024:
            _maybe_shot(page, "resize_1024_long_log")
        if w == 900:
            _maybe_shot(page, "viewport_900_trim")

        page.get_by_test_id("tab-source").click()
        if w == 1440:
            with page.expect_response(
                lambda r: "/api/candidates" in r.url and r.status == 200
            ):
                page.get_by_test_id("cand-search-btn").click()
            page.wait_for_function(
                "() => (document.querySelector('[data-testid=\"cand-bay\"]')?.innerText || '').includes('NO CANDIDATES FOUND')",
                timeout=3000,
            )
            assert page.get_by_test_id("cand-card-0").count() == 0
            page.get_by_test_id("cand-switch-btn").click()
        _assert_no_layout_overflow(
            page,
            required_testids=(
                "source-mode-video_url",
                "source-mode-local",
                "cand-search-input",
                "cand-search-btn",
            ),
            allow_vertical_scroll_testids=("cand-search-input", "cand-search-btn"),
        )
        if w == 1024:
            _maybe_shot(page, "source_1024")

        page.get_by_test_id("tab-stage").click()
        _assert_no_layout_overflow(
            page,
            required_testids=(
                "fx-visual-select",
                "topbar-save-btn",
            ),
            allow_vertical_scroll_testids=(
                "fx-visual-select",
            ),
        )
        if w == 1024:
            _maybe_shot(page, "stage_1024")

        page.get_by_test_id("tab-cue").click()
        _assert_no_layout_overflow(
            page,
            required_testids=(
                "fx-transition-select",
                "topbar-save-btn",
            ),
            allow_vertical_scroll_testids=(
                "fx-transition-select",
            ),
        )

        page.get_by_test_id("rack-intro").click()
        _assert_no_layout_overflow(
            page,
            required_testids=(
                "intro-enabled-switch",
                "intro-text-input",
                "topbar-save-btn",
            ),
        )
        page.get_by_test_id("intro-subtab-transition").click()
        _assert_no_layout_overflow(
            page,
            required_testids=(
                "global-transition-select",
                "topbar-save-btn",
            ),
            allow_vertical_scroll_testids=("global-transition-select",),
        )

        page.get_by_test_id("rack-song-0").click()
        page.get_by_test_id("console-toggle-btn").click()
        page.get_by_test_id("console-drawer").wait_for(state="visible", timeout=3000)
        _assert_no_layout_overflow(
            page,
            required_testids=("console-drawer", "console-clear-btn"),
            allow_vertical_scroll_testids=("console-drawer", "console-clear-btn"),
        )
        page.get_by_test_id("console-toggle-btn").click()

        if w <= 1024:
            page.get_by_test_id("batch-menu-btn").click()
            page.get_by_test_id("batch-menu-panel").get_by_role(
                "button", name=re.compile(r"导入网易云|网易云歌单")
            ).click()
            _assert_modal_unobstructed(page, "modal-netease-import", ("modal-close-btn",))
            page.keyboard.press("Escape")
            page.get_by_test_id("modal-netease-import").wait_for(state="hidden", timeout=3000)

    runtime.assert_clean()


def test_bili_cancel_race_no_stale_poll(browser_page, monkeypatch):
    page, url, runtime = browser_page
    started = threading.Event()
    gate = threading.Event()
    qr_calls = {"n": 0}
    poll_urls = []

    def _mock_bili_status(*args, **kwargs):
        return {"logged_in": False, "uname": "", "is_vip": False, "vip_label": ""}

    def _mock_bili_qr():
        qr_calls["n"] += 1
        if qr_calls["n"] == 1:
            started.set()
            gate.wait(timeout=3.0)
            return {"qrcode_key": "qr_race_1", "url": "https://example.invalid/qr1"}
        return {"qrcode_key": "qr_race_2", "url": "https://example.invalid/qr2"}

    monkeypatch.setattr(bilibili_mod, "get_bilibili_login_status", _mock_bili_status)
    monkeypatch.setattr(bilibili_mod, "generate_bilibili_qr", _mock_bili_qr)
    monkeypatch.setattr(
        bilibili_mod,
        "poll_bilibili_qr",
        lambda *args, **kwargs: {"status": "waiting", "message": "waiting"},
    )
    page.on("request", lambda req: poll_urls.append(req.url) if "/api/bilibili/qr/poll" in req.url else None)

    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)

    page.get_by_test_id("batch-menu-btn").click()
    menu = page.get_by_test_id("batch-menu-panel")
    bili_btn = menu.get_by_role("button", name=re.compile(r"B站|Bilibili"))
    if bili_btn.count() == 0:
        pytest.skip("Bilibili auth modal is hidden in public default mode")
    bili_btn.click()
    page.get_by_test_id("modal-bili-auth").wait_for(state="visible", timeout=5000)
    assert started.wait(timeout=3.0)
    page.keyboard.press("Escape")
    page.get_by_test_id("modal-bili-auth").wait_for(state="hidden", timeout=3000)
    gate.set()
    page.wait_for_timeout(2300)
    assert poll_urls == [], poll_urls

    page.get_by_test_id("batch-menu-btn").click()
    menu.get_by_role("button", name=re.compile(r"B站|Bilibili")).click()
    page.get_by_test_id("modal-bili-auth").locator(".qr-frame svg").wait_for(
        state="visible", timeout=5000
    )
    page.get_by_test_id("modal-close-btn").click()
    page.get_by_test_id("modal-bili-auth").wait_for(state="hidden", timeout=3000)
    runtime.assert_clean()


def test_track_rack_drag_reorder_media_sync_and_status_shrink(browser_page, seeded_playlist, monkeypatch):
    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)

    orig_save = playlist_service.save_playlist

    def _delayed_save(pl, *args, **kwargs):
        time.sleep(0.25)
        return orig_save(pl, *args, **kwargs)

    monkeypatch.setattr(playlist_service, "save_playlist", _delayed_save)
    media_responses = []
    page.on(
        "response",
        lambda r: media_responses.append((r.url, r.status)) if "/api/media/" in r.url else None,
    )

    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.readyState >= 1 && v.duration >= 3.0; }",
        timeout=6000,
    )

    page.route(
        "**/api/playlist",
        lambda route: route.fulfill(
            status=500,
            content_type="application/json",
            body=json.dumps({"detail": "reorder save error"}),
        )
        if route.request.method == "POST"
        else route.continue_(),
    )
    with runtime.allow_http_error("/api/playlist", 500):
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("rack-song-0").drag_to(page.get_by_test_id("rack-song-1"))
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        assert page.get_by_test_id("save-retry-btn").is_visible()
        assert media_responses and all(status < 400 for _, status in media_responses), media_responses
        assert not any("/api/media/1" in u for u, _ in media_responses), media_responses
        page.unroute("**/api/playlist")

    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        page.get_by_test_id("save-retry-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=6000,
    )
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.readyState >= 1 && v.duration >= 3.0 && !v.error; }",
        timeout=6000,
    )
    assert any("/api/media/1" in u and status in (200, 206) for u, status in media_responses), media_responses
    _expect_contains(page.get_by_test_id("deck-title"), "Song A")
    assert "active" in (page.get_by_test_id("rack-song-1").get_attribute("class") or "")

    media_responses.clear()
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        page.get_by_test_id("rack-song-1").drag_to(page.get_by_test_id("rack-song-0"))
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=6000,
    )
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.readyState >= 1 && v.duration >= 3.0 && !v.error; }",
        timeout=6000,
    )
    assert all(status < 400 for _, status in media_responses), media_responses

    media_responses.clear()
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        page.get_by_test_id("rack-song-0").drag_to(page.get_by_test_id("rack-song-1"))
    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=6000,
    )
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.readyState >= 1 && v.duration >= 3.0 && !v.error; }",
        timeout=6000,
    )
    assert all(status < 400 for _, status in media_responses), media_responses
    assert any("/api/media/1" in u and status in (200, 206) for u, status in media_responses), media_responses
    _expect_contains(page.get_by_test_id("deck-title"), "Song A")
    assert "active" in (page.get_by_test_id("rack-song-1").get_attribute("class") or "")

    persisted = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert [s["title"] for s in persisted["songs"]] == ["Song B", "Song A"]

    _reload_and_hydrate(page, has_songs=True)
    _expect_contains(page.get_by_test_id("rack-song-0"), "Song B")
    _expect_contains(page.get_by_test_id("rack-song-1"), "Song A")

    page.get_by_test_id("rack-song-1").click()
    _expect_contains(page.get_by_test_id("deck-title"), "Song A")
    shrunk_pl = PlaylistConfig(
        output_sequence_name="Shrunk",
        songs=[persisted["songs"][0]],
    ).model_dump()
    page.route(
        "**/api/playlist",
        lambda route: route.fulfill(
            status=200,
            content_type="application/json",
            body=json.dumps(shrunk_pl),
        )
        if route.request.method == "GET"
        else route.continue_(),
    )
    _push_task_status(is_downloading=True, current_song="Song B", progress_percent=50)
    _push_task_status(is_downloading=False, current_song="", progress_percent=100)
    page.wait_for_function(
        "() => document.querySelectorAll('[data-testid^=\"rack-song-\"]').length === 1",
        timeout=5000,
    )
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)
    _expect_contains(page.get_by_test_id("deck-title"), "Song B")
    page.unroute("**/api/playlist")
    runtime.assert_clean()


def test_delete_song_media_cache_and_add_empty_reset(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)
    shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", seeded_playlist / "raw" / "song_b.mp4")
    pl_path = seeded_playlist / "playlist.json"
    pl = json.loads(pl_path.read_text(encoding="utf-8"))
    pl["songs"][1]["file_path"] = "raw/song_b.mp4"
    pl["songs"][1]["normalized_path"] = ""
    pl["songs"][1]["end"] = "0:01.2"
    save_playlist(pl, pl_path)

    _goto_studio(page, url)
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.readyState >= 1 && v.duration >= 4.0; }",
        timeout=6000,
    )

    page.get_by_test_id("transport-play").click()
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && !v.paused; }",
        timeout=3000,
    )
    page.evaluate(
        """(t) => {
          const v = document.querySelector('[data-testid="monitor-video"]');
          v.currentTime = t;
          v.dispatchEvent(new Event('timeupdate'));
        }""",
        1.8,
    )
    page.wait_for_timeout(60)

    page.get_by_test_id("add-track-btn").click()
    page.wait_for_function(
        "() => document.querySelectorAll('[data-testid^=\"rack-song-\"]').length === 3",
        timeout=5000,
    )
    page.get_by_test_id("tab-trim").click()
    page.get_by_role("button", name="播放试听", exact=True).wait_for()
    assert page.locator(".monitor-playhead").inner_text() == "0:00.0"
    assert page.locator(".monitor-duration").inner_text() == "/ —"

    page.get_by_test_id("tab-source").click()
    page.once("dialog", lambda d: d.accept())
    page.get_by_test_id("meta-delete-btn").click()
    page.wait_for_function(
        "() => document.querySelectorAll('[data-testid^=\"rack-song-\"]').length === 2",
        timeout=5000,
    )

    page.get_by_test_id("rack-song-0").click()
    page.get_by_test_id("tab-trim").click()
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.readyState >= 1 && v.duration >= 4.0; }",
        timeout=6000,
    )
    page.get_by_test_id("tab-source").click()

    # Optimistic delete with Undo Toast (no blocking window.confirm)
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        page.get_by_test_id("meta-delete-btn").click()
    page.wait_for_function(
        "() => document.querySelectorAll('[data-testid^=\"rack-song-\"]').length === 1",
        timeout=5000,
    )
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        page.get_by_test_id("toast-undo-btn").click()
    page.wait_for_function(
        "() => document.querySelectorAll('[data-testid^=\"rack-song-\"]').length === 2",
        timeout=5000,
    )

    page.get_by_test_id("rack-song-0").click()
    page.get_by_test_id("tab-source").click()
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        page.get_by_test_id("meta-delete-btn").click()
    page.wait_for_function(
        "() => document.querySelectorAll('[data-testid^=\"rack-song-\"]').length === 1",
        timeout=5000,
    )

    page.get_by_test_id("tab-trim").click()
    _expect_contains(page.get_by_test_id("deck-title"), "Song B")
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.readyState >= 1 && v.duration > 0.5 && v.duration < 2.0; }",
        timeout=6000,
    )

    page.get_by_test_id("tab-source").click()
    page.once("dialog", lambda d: d.accept())
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        page.get_by_test_id("meta-delete-btn").click()
    page.get_by_test_id("empty-state").wait_for(state="visible", timeout=5000)
    after_last = json.loads(pl_path.read_text(encoding="utf-8"))
    assert after_last["songs"] == []
    runtime.assert_clean()


def test_r6_delete_fail_edit_save_reloads_lyrics(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)
    shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", seeded_playlist / "raw" / "song_b.mp4")
    shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", seeded_playlist / "raw" / "song_c.mp4")
    (seeded_playlist / "lyrics" / "song_b.json").write_text(
        json.dumps(
            {
                "lines": [
                    {"time": 0.4, "orig": "Song B bilingual orig", "trans": "第二首双语翻译"},
                ],
                "has_translation": True,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (seeded_playlist / "lyrics" / "song_c.json").write_text(
        json.dumps(
            {
                "lines": [
                    {"time": 0.4, "orig": "Song C bilingual orig", "trans": "第三首双语翻译"},
                ],
                "has_translation": True,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    pl_path = seeded_playlist / "playlist.json"
    pl = json.loads(pl_path.read_text(encoding="utf-8"))
    pl["songs"][1]["file_path"] = "raw/song_b.mp4"
    pl["songs"][1]["lyrics_path"] = "lyrics/song_b.json"
    pl["songs"][1]["end"] = "0:01.2"
    song_c = dict(pl["songs"][1])
    song_c["title"] = "Song C"
    song_c["artist"] = "Artist C"
    song_c["netease_id"] = "1003"
    song_c["file_path"] = "raw/song_c.mp4"
    song_c["lyrics_path"] = "lyrics/song_c.json"
    pl["songs"].append(song_c)
    save_playlist(pl, pl_path)

    page.route("**/api/candidates?*", lambda route: route.fulfill(json={"status": "ok", "candidates": []}))
    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)
    _expect_contains(page.get_by_test_id("deck-title"), "Song A")

    page.get_by_test_id("tab-source").click()
    page.route(
        "**/api/playlist",
        lambda route: route.fulfill(
            status=500,
            content_type="application/json",
            body=json.dumps({"detail": "delete save error"}),
        )
        if route.request.method == "POST"
        else route.continue_(),
    )
    with runtime.allow_http_error("/api/playlist", 500):
        page.once("dialog", lambda d: d.accept())
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("meta-delete-btn").click()
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        _expect_contains(page.get_by_test_id("deck-title"), "Song B")
        page.get_by_test_id("tab-trim").click()
        _expect_contains(page.get_by_test_id("lyrics-panel"), "NO LYRICS LOADED")
        page.get_by_test_id("tab-trim").click()
        page.get_by_test_id("reason-textarea").fill("Updated reason after failed delete")
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'dirty'",
            timeout=3000,
        )
        page.unroute("**/api/playlist")

    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        with page.expect_response(
            lambda r: "/api/lyrics/0" in r.url and r.request.method == "GET" and r.status == 200
        ):
            page.get_by_test_id("topbar-save-btn").click()

    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )
    page.get_by_test_id("tab-trim").click()
    _expect_contains(page.get_by_test_id("lyrics-panel"), "Song B bilingual orig")
    _expect_contains(page.get_by_test_id("lyrics-panel"), "第二首双语翻译")
    assert "NO LYRICS LOADED" not in page.get_by_test_id("lyrics-panel").inner_text()
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.readyState >= 1 && v.duration > 0.5 && v.duration < 2.0 && !v.error; }",
        timeout=6000,
    )

    page.get_by_test_id("tab-source").click()
    page.route(
        "**/api/playlist",
        lambda route: route.fulfill(
            status=500,
            content_type="application/json",
            body=json.dumps({"detail": "delete save error 2"}),
        )
        if route.request.method == "POST"
        else route.continue_(),
    )
    with runtime.allow_http_error("/api/playlist", 500):
        page.once("dialog", lambda d: d.accept())
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("meta-delete-btn").click()
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        _expect_contains(page.get_by_test_id("deck-title"), "Song C")
        page.get_by_test_id("tab-trim").click()
        _expect_contains(page.get_by_test_id("lyrics-panel"), "NO LYRICS LOADED")
        page.unroute("**/api/playlist")

    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        with page.expect_response(
            lambda r: "/api/lyrics/0" in r.url and r.request.method == "GET" and r.status == 200
        ):
            page.keyboard.press("Control+s")

    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=5000,
    )
    _expect_contains(page.get_by_test_id("lyrics-panel"), "Song C bilingual orig")
    _expect_contains(page.get_by_test_id("lyrics-panel"), "第三首双语翻译")
    persisted = json.loads(pl_path.read_text(encoding="utf-8"))
    assert [s["title"] for s in persisted["songs"]] == ["Song C"]
    runtime.assert_clean()


def test_r6_reorder_fail_gates_upload_and_refetch_indices(browser_page, seeded_playlist, monkeypatch):
    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)
    shutil.copyfile(FIXTURE_MEDIA_DIR / "color-video.mp4", seeded_playlist / "raw" / "song_b.mp4")
    (seeded_playlist / "lyrics" / "song_b.json").write_text(
        json.dumps(
            {
                "lines": [
                    {"time": 0.4, "orig": "Song B lyric", "trans": "第二首译文"},
                ],
                "has_translation": True,
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    pl_path = seeded_playlist / "playlist.json"
    pl = json.loads(pl_path.read_text(encoding="utf-8"))
    pl["songs"][1]["file_path"] = "raw/song_b.mp4"
    pl["songs"][1]["lyrics_path"] = "lyrics/song_b.json"
    pl["songs"][1]["end"] = "0:01.2"
    save_playlist(pl, pl_path)

    def _mock_fetch_lyrics(song, base_path, force=False, log=None):
        target = base_path / "lyrics" / f"{song.title}.json"
        target.write_text(
            json.dumps(
                {
                    "lines": [
                        {
                            "time": 0.5,
                            "orig": f"Refetched for {song.title}",
                            "trans": f"译文 {song.title}",
                        }
                    ],
                    "has_translation": True,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        song.lyrics_path = f"lyrics/{song.title}.json"
        return target

    monkeypatch.setattr(lyrics_mod, "fetch_and_save_lyrics", _mock_fetch_lyrics)

    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)
    page.wait_for_function(
        "() => { const v = document.querySelector('[data-testid=\"monitor-video\"]'); return v && v.readyState >= 1 && v.duration >= 4.0; }",
        timeout=6000,
    )

    page.route(
        "**/api/playlist",
        lambda route: route.fulfill(
            status=500,
            content_type="application/json",
            body=json.dumps({"detail": "reorder save blocked"}),
        )
        if route.request.method == "POST"
        else route.continue_(),
    )
    upload_requests = []
    req_order = []

    def _track_req(req):
        if req.method == "POST" and ("/api/playlist" in req.url or "/api/upload_media/" in req.url or "/api/lyrics/" in req.url):
            req_order.append((req.method, req.url))
        if "/api/upload_media/" in req.url:
            upload_requests.append(req.url)

    page.on("request", _track_req)

    with runtime.allow_http_error("/api/playlist", 500):
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("rack-song-0").drag_to(page.get_by_test_id("rack-song-1"))
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        _expect_contains(page.get_by_test_id("deck-title"), "Song A")
        assert "active" in (page.get_by_test_id("rack-song-1").get_attribute("class") or "")

        page.get_by_test_id("tab-source").click()
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("source-mode-local").click()
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("local-upload-input").set_input_files(
                str(FIXTURE_MEDIA_DIR / "color-video.mp4")
            )
        page.wait_for_timeout(150)
        assert upload_requests == []
        assert page.get_by_test_id("print-save").get_attribute("data-save-state") == "error"
        assert page.get_by_test_id("save-retry-btn").is_visible()
        page.unroute("**/api/playlist")

    req_order.clear()
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        with page.expect_response(
            lambda r: "/api/upload_media/1" in r.url and r.request.method == "POST" and r.status == 200
        ):
            page.get_by_test_id("local-upload-input").set_input_files(
                str(FIXTURE_MEDIA_DIR / "color-video.mp4")
            )

    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=6000,
    )
    post_paths = [u for _, u in req_order]
    pl_pos = next(i for i, u in enumerate(post_paths) if "/api/playlist" in u)
    up_pos = next(i for i, u in enumerate(post_paths) if "/api/upload_media/1" in u)
    assert pl_pos < up_pos, post_paths

    persisted = json.loads(pl_path.read_text(encoding="utf-8"))
    assert [s["title"] for s in persisted["songs"]] == ["Song B", "Song A"]
    assert persisted["songs"][0]["file_path"] == "raw/song_b.mp4"
    uploaded = persisted["songs"][1]["file_path"]
    assert re.fullmatch(r"raw/Artist_A_Song_A--[0-9a-f]{12}_local\.mp4", uploaded)
    assert (seeded_playlist / uploaded).is_file()
    assert not list((seeded_playlist / "raw").glob("Artist_B_Song_B*_local.mp4"))

    page.route(
        "**/api/playlist",
        lambda route: route.fulfill(
            status=500,
            content_type="application/json",
            body=json.dumps({"detail": "reorder save blocked 2"}),
        )
        if route.request.method == "POST"
        else route.continue_(),
    )
    with runtime.allow_http_error("/api/playlist", 500):
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("rack-song-1").drag_to(page.get_by_test_id("rack-song-0"))
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        _expect_contains(page.get_by_test_id("deck-title"), "Song A")
        assert "active" in (page.get_by_test_id("rack-song-0").get_attribute("class") or "")
        page.unroute("**/api/playlist")

    req_order.clear()
    page.get_by_test_id("tab-trim").click()
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        with page.expect_response(
            lambda r: "/api/lyrics/0" in r.url and r.request.method == "POST" and r.status == 200
        ):
            page.get_by_test_id("lyrics-fetch-btn").click()

    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=6000,
    )
    refetch_paths = [u for _, u in req_order]
    pl_pos2 = next(i for i, u in enumerate(refetch_paths) if "/api/playlist" in u)
    ly_pos2 = next(i for i, u in enumerate(refetch_paths) if "/api/lyrics/0" in u)
    assert pl_pos2 < ly_pos2, refetch_paths
    page.get_by_test_id("tab-trim").click()
    _expect_contains(page.get_by_test_id("lyrics-panel"), "Refetched for Song A")
    persisted_final = json.loads(pl_path.read_text(encoding="utf-8"))
    assert [s["title"] for s in persisted_final["songs"]] == ["Song A", "Song B"]
    runtime.assert_clean()


def test_r6_add_empty_fail_gates_upload_and_refetch(browser_page, seeded_playlist, monkeypatch):
    page, url, runtime = browser_page
    _seed_sync_lyrics_media(seeded_playlist)
    pl_path = seeded_playlist / "playlist.json"
    pl = json.loads(pl_path.read_text(encoding="utf-8"))
    pl["songs"] = [pl["songs"][0]]
    save_playlist(pl, pl_path)

    def _mock_fetch_lyrics(song, base_path, force=False, log=None):
        target = base_path / "lyrics" / f"fetched_{len(list((base_path / 'lyrics').glob('*.json')))}.json"
        target.write_text(
            json.dumps(
                {
                    "lines": [
                        {
                            "time": 0.5,
                            "orig": f"Refetched for {song.title}",
                            "trans": f"译文 {song.title}",
                        }
                    ],
                    "has_translation": True,
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        song.lyrics_path = f"lyrics/{target.name}"
        return target

    monkeypatch.setattr(lyrics_mod, "fetch_and_save_lyrics", _mock_fetch_lyrics)

    _goto_studio(page, url)
    page.get_by_test_id("deck-title").wait_for(state="visible", timeout=5000)

    upload_requests = []
    lyrics_post_requests = []
    req_order = []

    def _track_req(req):
        if req.method == "POST" and ("/api/playlist" in req.url or "/api/upload_media/" in req.url or "/api/lyrics/" in req.url):
            req_order.append((req.method, req.url))
        if req.method == "POST" and "/api/upload_media/" in req.url:
            upload_requests.append(req.url)
        if req.method == "POST" and "/api/lyrics/" in req.url:
            lyrics_post_requests.append(req.url)

    page.on("request", _track_req)

    page.route(
        "**/api/playlist",
        lambda route: route.fulfill(
            status=500,
            content_type="application/json",
            body=json.dumps({"detail": "add song save blocked"}),
        )
        if route.request.method == "POST"
        else route.continue_(),
    )
    with runtime.allow_http_error("/api/playlist", 500):
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("add-track-btn").click()
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        assert "active" in (page.get_by_test_id("rack-song-1").get_attribute("class") or "")

        page.get_by_test_id("tab-source").click()
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("source-mode-local").click()
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("local-upload-input").set_input_files(
                str(FIXTURE_MEDIA_DIR / "color-video.mp4")
            )
        page.wait_for_timeout(150)
        assert upload_requests == []
        assert page.get_by_test_id("print-save").get_attribute("data-save-state") == "error"
        assert page.get_by_test_id("save-retry-btn").is_visible()
        page.unroute("**/api/playlist")

    req_order.clear()
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        with page.expect_response(
            lambda r: "/api/upload_media/1" in r.url and r.request.method == "POST" and r.status == 200
        ):
            page.get_by_test_id("local-upload-input").set_input_files(
                str(FIXTURE_MEDIA_DIR / "color-video.mp4")
            )

    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=6000,
    )
    post_paths = [u for _, u in req_order]
    pl_pos = next(i for i, u in enumerate(post_paths) if "/api/playlist" in u)
    up_pos = next(i for i, u in enumerate(post_paths) if "/api/upload_media/1" in u)
    assert pl_pos < up_pos, post_paths

    persisted = json.loads(pl_path.read_text(encoding="utf-8"))
    assert [s["title"] for s in persisted["songs"]] == ["Song A", "未命名曲目"]
    uploaded_rel = persisted["songs"][1]["file_path"]
    assert uploaded_rel.startswith("raw/") and uploaded_rel.endswith("_local.mp4")
    assert (seeded_playlist / uploaded_rel).is_file()

    page.route(
        "**/api/playlist",
        lambda route: route.fulfill(
            status=500,
            content_type="application/json",
            body=json.dumps({"detail": "add song save blocked 2"}),
        )
        if route.request.method == "POST"
        else route.continue_(),
    )
    with runtime.allow_http_error("/api/playlist", 500):
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("add-track-btn").click()
        page.wait_for_function(
            "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'error'",
            timeout=5000,
        )
        assert "active" in (page.get_by_test_id("rack-song-2").get_attribute("class") or "")

        page.get_by_test_id("tab-trim").click()
        with page.expect_response(
            lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 500
        ):
            page.get_by_test_id("lyrics-fetch-btn").click()
        page.wait_for_timeout(150)
        assert lyrics_post_requests == []
        assert page.get_by_test_id("print-save").get_attribute("data-save-state") == "error"
        assert page.get_by_test_id("save-retry-btn").is_visible()
        page.unroute("**/api/playlist")

    req_order.clear()
    with page.expect_response(
        lambda r: "/api/playlist" in r.url and r.request.method == "POST" and r.status == 200
    ):
        with page.expect_response(
            lambda r: "/api/lyrics/2" in r.url and r.request.method == "POST" and r.status == 200
        ):
            page.get_by_test_id("lyrics-fetch-btn").click()

    page.wait_for_function(
        "() => document.querySelector('[data-testid=\"print-save\"]')?.getAttribute('data-save-state') === 'saved'",
        timeout=6000,
    )
    refetch_paths = [u for _, u in req_order]
    pl_pos2 = next(i for i, u in enumerate(refetch_paths) if "/api/playlist" in u)
    ly_pos2 = next(i for i, u in enumerate(refetch_paths) if "/api/lyrics/2" in u)
    assert pl_pos2 < ly_pos2, refetch_paths
    page.get_by_test_id("tab-trim").click()
    _expect_contains(page.get_by_test_id("lyrics-panel"), "Refetched for 未命名曲目")
    persisted_final = json.loads(pl_path.read_text(encoding="utf-8"))
    assert [s["title"] for s in persisted_final["songs"]] == ["Song A", "未命名曲目", "未命名曲目"]
    runtime.assert_clean()


def test_monitor_headers_align_with_inspector_in_both_edit_modes(browser_page):
    page, url, runtime = browser_page
    _goto_studio(page, url)

    def vertical_center(box):
        return box["y"] + box["height"] / 2

    monitor = page.locator(".monitor-module-header")
    track_screen = page.locator(".monitor-col .screen-stage")
    track_screen.wait_for()
    assert page.get_by_test_id("lyrics-offset-readout").evaluate("""readout => {
      const original = readout.textContent;
      readout.textContent = '+92.1s';
      const header = readout.closest('.lyric-offset-bay');
      const title = header.querySelector('.panel-legend').getBoundingClientRect();
      const toolbar = header.querySelector('.lyrics-toolbar').getBoundingClientRect();
      const sameRow = Math.abs((title.top + title.bottom) - (toolbar.top + toolbar.bottom)) <= 2;
      const noOverlap = title.right <= toolbar.left && toolbar.right <= header.getBoundingClientRect().right;
      readout.textContent = original;
      return sameRow && noOverlap;
    }""")

    for tab in ("trim", "source", "stage"):
        page.get_by_test_id(f"tab-{tab}").click()
        right = page.locator(".track-panel-tabs")
        assert vertical_center(monitor.bounding_box()) == pytest.approx(vertical_center(right.bounding_box()), abs=2)
    stage = page.locator(".track-inspector .stage-layout")
    assert stage.locator(".meta-col").bounding_box()["width"] == pytest.approx(stage.bounding_box()["width"], abs=1)
    row = page.get_by_test_id("tape-scrubber").locator(".transport-row")
    row_bounds = row.bounding_box()
    play = row.get_by_test_id("transport-play").bounding_box()
    out = row.get_by_test_id("io-out-box").bounding_box()
    assert play["x"] == pytest.approx(row_bounds["x"], abs=1)
    assert out["x"] + out["width"] == pytest.approx(row_bounds["x"] + row_bounds["width"], abs=1)
    assert vertical_center(play) == pytest.approx(vertical_center(out), abs=1)
    assert track_screen.bounding_box()["height"] > 220

    page.get_by_role("tab", name="Sequence Edit").click()
    sequence = page.locator(".sequence-monitor .screen-stage")
    sequence.wait_for()
    right = page.locator(".sequence-inspector-tabs")
    assert vertical_center(monitor.bounding_box()) == pytest.approx(vertical_center(right.bounding_box()), abs=2)
    assert sequence.bounding_box()["height"] > 160
    runtime.assert_clean()


def test_sequence_editor_column_can_be_resized(browser_page):
    page, url, runtime = browser_page
    page.goto(url)
    page.get_by_role("tab", name="Sequence Edit").click()
    divider = page.get_by_role("separator", name="调整全片编辑右栏宽度")
    divider.wait_for()
    inspector = page.locator(".full-inspector")
    initial = inspector.bounding_box()["width"]
    bounds = divider.bounding_box()
    x = bounds["x"] + bounds["width"] / 2
    y = bounds["y"] + bounds["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x - 64, y, steps=4)
    page.mouse.up()
    assert inspector.bounding_box()["width"] == pytest.approx(initial + 64, abs=1)
    page.reload()
    page.get_by_role("tab", name="Sequence Edit").click()
    divider.wait_for()
    assert inspector.bounding_box()["width"] == pytest.approx(initial + 64, abs=1)
    divider.dblclick()
    assert inspector.bounding_box()["width"] == pytest.approx(initial, abs=1)
    page.set_viewport_size({"width": 1024, "height": 768})
    assert divider.is_hidden()
    runtime.assert_clean()


def test_sequence_preview_grows_with_workspace(browser_page):
    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1920, "height": 900})
    page.goto(url)
    page.get_by_role("tab", name="Sequence Edit").click()
    stage = page.locator(".sequence-monitor .screen-stage")
    picture = stage.locator(":scope > div").first
    picture.wait_for()
    short = picture.bounding_box()
    short_stage = stage.bounding_box()
    page.set_viewport_size({"width": 1920, "height": 1280})
    tall = picture.bounding_box()
    tall_stage = stage.bounding_box()
    assert tall_stage["height"] > short_stage["height"]
    for video, viewport in ((short, short_stage), (tall, tall_stage)):
        assert video["height"] == pytest.approx(min(viewport["height"], viewport["width"] * 9 / 16), abs=1)
        assert video["width"] / video["height"] == pytest.approx(16 / 9, abs=0.02)
    divider = page.get_by_role("separator", name="调整全片编辑右栏宽度")
    divider.focus()
    divider.press("ArrowLeft")
    assert picture.bounding_box()["height"] < tall["height"]
    chassis = page.locator(".fx-workbench > .shell")
    grip = page.get_by_role("button", name="调整工作台尺寸")
    initial = chassis.bounding_box()
    grip_bounds = grip.bounding_box()
    x = grip_bounds["x"] + grip_bounds["width"] / 2
    y = grip_bounds["y"] + grip_bounds["height"] / 2
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 30, y + 40, steps=5)
    page.mouse.up()
    resized = chassis.bounding_box()
    assert resized["width"] > initial["width"]
    assert resized["height"] > initial["height"]
    assert page.locator(".sequence-tape-track").bounding_box()["height"] == pytest.approx(44, abs=1)
    page.get_by_role("tab", name="Track Edit").click()
    for dimension in ("width", "height"):
        assert chassis.bounding_box()[dimension] == pytest.approx(resized[dimension], abs=1)
    runtime.assert_clean()


def test_sequence_editor_edits_copy_for_rack_selection(browser_page, seeded_playlist):
    page, url, runtime = browser_page
    shutil.copyfile(FIXTURE_MEDIA_DIR / "project-review.mp4", seeded_playlist / "processed" / "song_a_norm.mp4")
    page.goto(url)
    track_mode = page.get_by_role("tab", name="Track Edit")
    sequence_mode = page.get_by_role("tab", name="Sequence Edit")
    track_mode.wait_for()
    assert track_mode.get_attribute("aria-selected") == "true"
    monitor = page.get_by_test_id("monitor-screen")
    monitor.wait_for()
    track_monitor = monitor.bounding_box()
    track_height = page.get_by_test_id("tape-scrubber").locator(".scrubber-track").bounding_box()["height"]
    sequence_mode.click()
    assert sequence_mode.get_attribute("aria-selected") == "true"
    assert track_mode.get_attribute("aria-selected") == "false"
    _expect_exact(page.get_by_test_id("export-size-estimate"), "· ≈ 11 MB")
    page.get_by_test_id("rack-song-0").click()
    editor = page.get_by_test_id("sequence-review-inspector").get_by_test_id("reason-textarea")
    editor.wait_for()
    assert page.get_by_role("group", name="Sequence clips").count() == 0
    _expect_contains(monitor, "SEQUENCE")
    sequence_monitor = monitor.bounding_box()
    for dimension in ("x", "y", "width"):
        assert sequence_monitor[dimension] == pytest.approx(track_monitor[dimension], abs=1)
    inspector = page.locator(".full-inspector")
    clip = inspector.get_by_test_id("selected-sequence-clip")
    _expect_contains(clip, "Song A")
    assert clip.locator("dt").all_text_contents() == ["Sequence", "Source"]
    inspector.get_by_test_id("sequence-tab-stage").click()
    assert inspector.get_by_test_id("fx-rack").is_visible()
    inspector.get_by_test_id("sequence-tab-cue").click()
    assert inspector.get_by_test_id("cue-view").is_visible()
    inspector.get_by_test_id("sequence-tab-clip").click()
    editor.wait_for()
    page.get_by_test_id("meter-strip").wait_for()
    playhead = page.get_by_role("slider", name="Sequence playhead")
    playhead.wait_for()
    tape = page.locator(".sequence-tape-track")
    transport = page.locator(".sequence-transport")
    assert transport.get_by_test_id("transport-play").count() == 1
    play_box = transport.get_by_test_id("transport-play").bounding_box()
    tape_box = tape.bounding_box()
    assert play_box["y"] >= tape_box["y"] + tape_box["height"]
    assert tape_box["height"] == pytest.approx(track_height, abs=1)
    assert tape.locator(".sequence-segment-marks").count() == 1
    waveform_path = page.locator('[data-testid="sequence-tape-waveform"][data-state="ready"] .tape-waveform-peaks')
    waveform_path.wait_for(state="attached")
    peaks = [float(x) for x in re.findall(r"M([\d.]+),", waveform_path.get_attribute("d"))]
    column_width = 1000 / int(tape_box["width"] // 1.5)
    assert len(peaks) > 20
    assert peaks[0] == pytest.approx(column_width / 2, abs=0.01)
    assert all(b - a == pytest.approx(column_width, abs=0.02) for a, b in zip(peaks, peaks[1:]))
    assert 150 < max(peaks) < 190
    assert tape.locator(".tape-waveform-gaps").get_attribute("d")
    _maybe_shot(page, "sequence_tape")
    marks = tape.locator(".sequence-segment-mark")
    assert marks.count() == 2
    assert marks.nth(0).get_attribute("data-selected") == "true"
    assert tape.locator(".sequence-transition-band").count() == 1
    page.mouse.move(tape_box["x"] + tape_box["width"] * 0.1, tape_box["y"] + 10)
    page.mouse.down()
    page.mouse.move(tape_box["x"] + tape_box["width"] * 0.75, tape_box["y"] + 10, steps=5)
    page.mouse.up()
    assert int(playhead.input_value()) / int(playhead.get_attribute("max")) == pytest.approx(0.75, abs=0.01)
    playhead.press("End")
    assert "Song B" in playhead.get_attribute("aria-valuetext")
    bounds = tape.bounding_box()
    tape.hover(position={"x": bounds["width"] - 10, "y": 10})
    _expect_contains(tape.locator(".sequence-tape-hint"), "Song B")
    assert marks.nth(1).get_attribute("data-selected") == "true"
    assert playhead.input_value() == playhead.get_attribute("max")
    assert page.get_by_test_id("rack-song-1").get_attribute("aria-pressed") == "true"
    page.get_by_test_id("rack-song-0").click()
    zoom = transport.get_by_role("button", name="放大聚焦当前选中片段")
    play_key = transport.get_by_test_id("transport-play")
    fullscreen_key = page.locator(".sequence-monitor .monitor-module-header").get_by_test_id("fullscreen-btn")
    assert zoom.bounding_box()["y"] == pytest.approx(play_key.bounding_box()["y"], abs=1)
    background = "element => getComputedStyle(element).backgroundColor"
    assert play_key.evaluate(background) == fullscreen_key.evaluate(background)
    overview_end = int(playhead.get_attribute("max"))
    zoom.click()
    assert zoom.get_attribute("aria-pressed") is None
    assert page.get_by_test_id("sequence-tape-zoom-reset").is_visible()
    assert int(playhead.get_attribute("max")) < overview_end
    zoomed_bounds = tape.bounding_box()
    tape.click(position={"x": zoomed_bounds["width"] / 2, "y": 10})
    assert int(playhead.input_value()) / int(playhead.get_attribute("max")) == pytest.approx(0.5, abs=0.02)
    zoom.click()
    assert int(playhead.get_attribute("max")) == overview_end
    assert marks.count() == 2
    editor.fill("Sequence editor recommendation")
    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=print-save]').dataset.saveState === 'saved'"
    )
    page.get_by_test_id("rack-song-1").click()
    assert editor.input_value() != "Sequence editor recommendation"
    assert marks.nth(1).get_attribute("data-selected") == "true"
    page.get_by_test_id("rack-intro").click()
    assert editor.count() == 0
    page.reload()
    page.get_by_role("tab", name="Sequence Edit").click()
    page.get_by_test_id("rack-song-0").click()
    assert editor.input_value() == "Sequence editor recommendation"
    runtime.assert_clean()



def test_sequence_trims_both_sides_of_a_junction_independently(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    source = FIXTURE_MEDIA_DIR / "project-review.mp4"
    shutil.copyfile(source, seeded_playlist / "processed/song_a_norm.mp4")
    shutil.copyfile(source, seeded_playlist / "raw/song_b.mp4")
    playlist["songs"][0].update(start="0:01", end="0:03")
    playlist["songs"][1].update(start="0:01", end="0:03", file_path="raw/song_b.mp4", transition_style="none")
    save_playlist(playlist, path)

    page, url, _ = browser_page
    page.goto(url)
    page.get_by_role("tab", name="Sequence Edit").click()
    page.get_by_test_id("rack-song-0").click()
    tape = page.locator(".sequence-tape-track")
    outgoing = tape.get_by_role("button", name="裁剪 Song A 出点")
    incoming = tape.get_by_role("button", name="裁剪 Song B 入点")
    expect(outgoing).to_be_visible()
    expect(incoming).to_be_visible()
    _maybe_shot(page, "sequence-trim-handles")

    def drag_out(ratio, cancel=False):
        grip = outgoing.bounding_box()
        width = tape.bounding_box()["width"]
        x = grip["x"] + grip["width"] / 2
        y = grip["y"] + grip["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + width * ratio, y, steps=5)
        expect(tape.locator(".sequence-trim-guide")).to_be_attached()
        if cancel:
            page.keyboard.press("Escape")
        page.mouse.up()
        expect(tape.locator(".sequence-trim-guide")).to_have_count(0)

    undo = page.get_by_test_id("undo-btn")
    drag_out(0.1, cancel=True)
    expect(undo).to_be_disabled()
    drag_out(0.1)
    expect(undo).to_be_enabled()
    incoming.press("Shift+ArrowRight")
    undo.click()
    assert page.get_by_test_id("redo-btn").is_enabled()
    page.get_by_test_id("redo-btn").click()

    with page.expect_response(lambda r: r.url.endswith("/api/playlist") and r.request.method == "POST" and r.ok):
        page.get_by_test_id("topbar-save-btn").click()
    song_a, song_b = json.loads(path.read_text())["songs"]
    assert song_a["start"] == "0:01"
    assert 3.35 < float(song_a["end"].split(":")[-1]) < 3.45
    assert song_b["start"] == "0:01.5"
    assert song_b["end"] == "0:03"
    assert song_b["transition_style"] == "none"


def test_sequence_premounts_the_next_video_before_a_hard_cut(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    shutil.copyfile(seeded_playlist / "raw/song_a.mp4", seeded_playlist / "raw/song_b.mp4")
    playlist["songs"][1].update(file_path="raw/song_b.mp4", transition_style="none")
    save_playlist(playlist, path)

    page, url, _ = browser_page
    page.goto(url)
    page.get_by_role("tab", name="Sequence Edit").click()
    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("sequence-tab-cue").click()
    page.get_by_test_id("cue-preview-transition-btn").click()

    playhead = page.get_by_role("slider", name="Sequence playhead")
    assert int(playhead.input_value()) < 240
    incoming = page.locator('.sequence-monitor video[src*="song_b.mp4"]')
    expect(incoming).to_have_count(1)
    assert incoming.evaluate("""video => {
      const ancestors = [];
      for (let element = video.parentElement; element; element = element.parentElement) {
        ancestors.push(element);
      }
      return video.paused && ancestors.some(element => getComputedStyle(element).opacity === '0');
    }""")


def test_cached_audio_transition_keeps_time_on_first_play_and_replay(browser_page, seeded_playlist):
    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["intro"]["enabled"] = False
    playlist["transition"].update(audio_style="equal_power", audio_duration=0.8)
    for index, song in enumerate(playlist["songs"]):
        video = f"raw/bridge-{index}.mp4"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "project-review.mp4", seeded_playlist / video)
        song.update(start="0:01", end="0:04", file_path=video, normalized_path="", audio_path="")
    playlist["songs"][1]["transition_style"] = "none"
    save_playlist(playlist, path)

    page, url, _ = browser_page
    rendered = page.request.post(f"{url}/api/audio-transitions/render", data={"force": True})
    assert rendered.ok and rendered.json()["rendered"] == 1
    manifest = seeded_playlist / "processed/audio_transitions/manifest.json"
    entry, = json.loads(manifest.read_text())["entries"].values()
    mix_start = 180 - entry["before_cut_frames"]
    page.add_init_script("""(() => {
      window.mixEvents = [];
      for (const type of ['loadstart', 'playing', 'seeking']) {
        document.addEventListener(type, event => {
          if (event.target instanceof HTMLAudioElement &&
              (event.target.src.startsWith('blob:') || event.target.src.includes('/audio_transitions/'))) {
            window.mixEvents.push({
              type,
              frame: Number(document.querySelector('[aria-label="Sequence playhead"]').value),
              offset: event.target.currentTime,
            });
          }
        }, true);
      }
    })()""")

    page.goto(url)
    page.get_by_role("tab", name="Sequence Edit").click()
    page.get_by_test_id("rack-song-0").click()
    playhead = page.get_by_role("slider", name="Sequence playhead")

    def seek(frame):
        playhead.evaluate("""(slider, frame) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, String(frame));
          slider.dispatchEvent(new Event('input', {bubbles: true}));
        }""", frame)

    def check_mix(start):
        page.wait_for_function(
            """frame => Number(document.querySelector('[aria-label="Sequence playhead"]').value) > frame""",
            arg=mix_start + entry["duration_frames"] + 8,
        )
        events = page.evaluate("window.mixEvents.splice(0)")
        loads = [event for event in events if event["type"] == "loadstart"]
        assert len(loads) == 1, events
        playing = [event for event in events if event["type"] == "playing"]
        assert playing and playing[0]["frame"] >= start - 1, events
        offsets = [event["offset"] for event in events]
        assert offsets == sorted(offsets), events
        return playing[0]["offset"]

    with page.expect_response(lambda res: res.ok and res.url.endswith(entry["path"])) as preloaded:
        seek(mix_start - 24)
    assert preloaded.value.request.resource_type == "fetch"
    assert preloaded.value.finished() is None
    assert page.locator('audio[src*="audio_transitions/"], audio[src^="blob:"]').count() == 0

    play = page.get_by_test_id("transport-play")
    play.click()
    check_mix(mix_start)

    seek(mix_start - 12)
    check_mix(mix_start)

    play.click()
    seek(mix_start + 12)
    play.click()
    assert check_mix(mix_start + 12) == pytest.approx(0.2, abs=0.05)


def test_sequence_playback_follows_songs_and_clips(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["intro"]["enabled"] = False
    playlist["songs"][0]["clips"] = [
        {"start": "0:00.0", "end": "0:01.2", "reason": "First clip"},
        {"start": "0:00.0", "end": "0:01.2", "reason": "Second clip"},
    ]
    playlist["songs"][1]["end"] = "0:03.0"
    playlist["songs"][1]["reason"] = "Second song"
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    page.goto(url)
    page.get_by_role("tab", name="Sequence Edit").click()
    page.get_by_test_id("rack-song-0").click()
    marks = page.locator(".sequence-segment-mark")
    editor = page.get_by_test_id("reason-textarea")
    expect(editor).to_have_value("First clip")
    assert marks.count() == 3
    transport = page.get_by_role("group", name="Sequence playback")
    play = transport.get_by_role("button", name="播放完整序列", exact=True)
    loop = transport.get_by_role("button", name=re.compile(r"(开启|关闭)序列循环"))
    previous_clip = transport.get_by_role("button", name="跳到上一个片段")
    next_clip = transport.get_by_role("button", name="跳到下一个片段")
    expect(previous_clip).to_be_disabled()
    next_clip.hover()
    expect(page.get_by_role("tooltip")).to_have_text("跳到下一个片段")
    next_clip.click()
    expect(editor).to_have_value("Second clip")
    next_clip.click()
    expect(editor).to_have_value("Second song")
    expect(next_clip).to_be_disabled()
    previous_clip.click()
    expect(editor).to_have_value("Second clip")
    previous_clip.click()
    expect(editor).to_have_value("First clip")
    play.click()

    expect(marks.nth(1)).to_have_attribute("data-selected", "true")
    expect(page.get_by_test_id("rack-song-0")).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_role("combobox", name="Selected clip")).to_have_value("1")
    expect(editor).to_have_value("Second clip")

    expect(marks.nth(2)).to_have_attribute("data-selected", "true")
    expect(page.get_by_test_id("rack-song-1")).to_have_attribute("aria-pressed", "true")
    expect(page.locator(".sequence-clip")).to_contain_text("Song B")
    expect(editor).to_have_value("Second song")
    pause = transport.get_by_role("button", name="暂停序列播放", exact=True)
    pause.click()
    loop.click()
    expect(loop).to_have_attribute("aria-pressed", "true")
    playhead = transport.get_by_role("slider", name="Sequence playhead")
    playhead.press("End")
    for _ in range(12):
        playhead.press("ArrowLeft")
    play.click()
    expect(editor).to_have_value("First clip")
    expect(pause).to_be_visible()
    pause.click()
    loop.click()
    expect(loop).to_have_attribute("aria-pressed", "false")
    runtime.assert_clean()


def test_hud_companion_tri_deck_and_live_preview(browser_page, seeded_playlist):
    import sys
    from playwright.sync_api import expect

    _seed_sync_lyrics_media(seeded_playlist)
    path = seeded_playlist / "playlist.json"

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1860, "height": 1000})
    _goto_studio(page, url)

    hud = page.get_by_test_id("hud-companion")
    fx = page.get_by_test_id("fx-companion")
    shell = page.locator(".shell")

    expect(hud).to_be_visible()
    expect(fx).to_be_visible()
    hud_box = hud.bounding_box()
    shell_box = shell.bounding_box()
    fx_box = fx.bounding_box()
    assert hud_box["x"] + hud_box["width"] <= shell_box["x"] + 1
    assert fx_box["x"] >= shell_box["x"] + shell_box["width"] - 1

    hud_toggle = page.get_by_test_id("hud-companion-toggle")
    hud_toggle.click()
    expect(hud).to_be_hidden()
    page.wait_for_function("""() => {
      const shell = document.querySelector('.shell').getBoundingClientRect();
      const surface = document.querySelector('.workbench-surface');
      return Math.abs(parseFloat(surface.style.getPropertyValue('--workbench-case-left')) - shell.left) < 1
        && Math.abs(parseFloat(surface.style.getPropertyValue('--workbench-case-width')) - shell.width) < 1;
    }""", timeout=3000)
    hud_toggle.click()
    expect(hud).to_be_visible()

    page.get_by_role("button", name="切换到 FX 特效预览").click()
    card = page.locator('[data-hud-part="card"]')
    expect(card).to_have_attribute("data-hud-layout", "wide_bar")

    reason = page.locator('[data-hud-part="reason"]')
    expect(reason).to_have_css("text-align", "right")
    hud.get_by_test_id("hud-reason-align-left").click()
    expect(reason).to_have_css("text-align", "left")
    expect(reason).to_have_attribute("style", re.compile(r"width: 62\.5%"))
    width = hud.get_by_role("spinbutton", name="理由框宽度 exact value")
    height = hud.get_by_role("spinbutton", name="理由框高度 exact value")
    width.fill("45")
    width.press("Enter")
    height.fill("20")
    height.press("Enter")
    expect(reason).to_have_attribute("style", re.compile(r"width: 45%"))
    expect(reason).to_have_css("height", "216px")
    expect(reason.locator(":scope > div")).to_have_css("-webkit-line-clamp", "3")

    hud.get_by_test_id("hud-layout-compact_float").click()
    hud.get_by_test_id("hud-preset-dark_matte").click()
    expect(card).to_have_attribute("data-hud-layout", "compact_float")
    expect(card).to_have_attribute("data-hud-preset", "dark_matte")

    page.keyboard.press("Meta+s" if sys.platform == "darwin" else "Control+s")
    page.wait_for_function(
        """async () => {
          const res = await fetch('/api/playlist');
          const data = await res.json();
          return data.hud_style?.layout === 'compact_float' && data.hud_style?.card_preset === 'dark_matte' && data.hud_style?.reason_align === 'left'
            && data.hud_style?.reason_width === 45 && data.hud_style?.reason_height === 20;
        }""",
        timeout=5000,
    )
    saved = json.loads(path.read_text())
    assert saved["hud_style"]["layout"] == "compact_float"
    assert saved["hud_style"]["card_preset"] == "dark_matte"

    hud.get_by_test_id("hud-scope-song").click()
    hud.get_by_test_id("hud-layout-minimal_center").click()
    hud.get_by_test_id("hud-reason-align-right").click()
    expect(reason).to_have_css("text-align", "right")
    expect(card).to_have_attribute("data-hud-layout", "minimal_center")
    hud.get_by_test_id("hud-apply-song").click()
    expect(hud.get_by_test_id("hud-clear-song")).to_be_visible()
    saved = json.loads(path.read_text())
    assert saved["songs"][0]["hud_style"]["layout"] == "minimal_center"
    assert saved["songs"][0]["hud_style"]["reason_align"] == "right"

    hud.get_by_test_id("hud-clear-song").click()
    expect(hud.get_by_test_id("hud-clear-song")).to_be_hidden()
    expect(card).to_have_attribute("data-hud-layout", "compact_float")
    saved = json.loads(path.read_text())
    assert "hud_style" not in saved["songs"][0]
    expect(reason).to_have_css("text-align", "left")
    runtime.assert_clean()


def test_clip_overlays_warning_and_outro_can_be_edited_and_previewed(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("rack-song-0").click()
    page.get_by_test_id("tab-overlays").click()
    page.get_by_role("button", name="添加背景模糊遮罩").click()
    page.get_by_label("上传叠加素材").set_input_files(FIXTURE_MEDIA_DIR / "cover.png")
    image_layer = page.get_by_role("group", name="2 · cover.png")
    expect(image_layer).to_be_visible()
    image_layer.get_by_role("button", name="预览此处").click()
    expect(page.locator('.song-effect-preview img[src*="/overlays/"]')).to_be_visible()
    page.get_by_test_id("topbar-save-btn").click()
    saved = seeded_playlist / "playlist.json"
    page.wait_for_timeout(350)
    assert len(json.loads(saved.read_text())["songs"][0]["clips"][0]["overlays"]) == 2

    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("tab-cue").click()
    page.get_by_role("switch", name="Enable Cue Warning").click()
    page.get_by_label("Warning Copy").fill("Next track")
    page.get_by_label("Warning Style").select_option("center")
    page.get_by_role("button", name="预览此处").click()
    expect(page.locator(".sequence-monitor").get_by_text("Next track", exact=True)).to_be_visible()

    page.get_by_test_id("rack-intro").click()
    page.get_by_role("switch", name="启用结尾文案").click()
    page.get_by_label("结尾文案（用空行分页）").fill("The finale")
    page.get_by_role("button", name="预览此处").click()
    expect(page.locator(".sequence-monitor").get_by_text("The finale", exact=True)).to_be_visible()
    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_timeout(350)
    saved_playlist = json.loads(saved.read_text())
    assert saved_playlist["outro"]["text"] == "The finale"
    assert saved_playlist["songs"][1]["incoming_warning"]["style"] == "center"
    runtime.assert_clean()


def test_lyric_glow_transition_can_be_selected_and_timed_in_fx_companion(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("rack-song-0").click()
    page.get_by_test_id("tab-cue").click()
    _select_fx_preset(page, "fx-transition-select", "lyric_glow")

    card = page.get_by_test_id("fx-card-lyric_glow")
    expect(card).to_be_visible()
    seconds = card.get_by_role("spinbutton", name="恢复 MV 画面 exact value")
    expect(seconds).to_have_value("3")
    seconds.fill("2.4")
    seconds.press("Enter")
    expect(card.get_by_test_id("fx-lyric-glow-return")).to_have_attribute("aria-valuenow", "2.4")
    with page.expect_response(lambda response: response.url.endswith("/api/playlist") and response.request.method == "POST"):
        card.get_by_role("button", name="保存入场设置").click()
    saved = json.loads((seeded_playlist / "playlist.json").read_text())["songs"][0]
    assert saved["transition_style"] == "lyric_glow"
    assert saved["lyric_glow_return"] == 2.4

    card.get_by_role("button", name="定位到发光歌词入场位置").click()
    entry = page.locator(".sequence-monitor [data-lyric-glow]")
    expect(entry).to_be_visible()
    expect(entry.locator(":scope > div").first).to_have_css("opacity", "1")
    runtime.assert_clean()


@pytest.mark.parametrize("use_shortcut", [False, True])
def test_saving_commits_browsed_transition(browser_page, seeded_playlist, use_shortcut):
    import sys
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("tab-cue").click()
    if use_shortcut:
        page.get_by_role("tab", name="Sequence Edit").click()
        page.get_by_test_id("sequence-tab-cue").click()
    _select_fx_preset(page, "fx-transition-select", "dip_to_black", confirm=False)
    readout = page.get_by_test_id("fx-transition-select-readout")
    expect(readout).to_have_attribute("data-pending", "true")
    with page.expect_response(lambda response: response.url.endswith("/api/playlist") and response.request.method == "POST"):
        if use_shortcut:
            page.keyboard.press("Meta+s" if sys.platform == "darwin" else "Control+s")
        else:
            page.get_by_test_id("topbar-save-btn").click()
    expect(readout).to_have_attribute("data-pending", "false")
    saved = json.loads((seeded_playlist / "playlist.json").read_text())["songs"]
    assert saved[1]["transition_style"] == "dip_to_black"
    assert saved[0]["transition_style"] == "inherit"
    page.get_by_role("button", name="定位到入场转场").click()
    expect(page.locator(".sequence-monitor")).to_be_visible()
    runtime.assert_clean()


def test_track_rack_restores_song_and_scroll_after_reload(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"].extend(
        {"title": f"Track {index}", "artist": "Fixture"} for index in range(3, 43)
    )
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    _goto_studio(page, url)
    rack = page.get_by_test_id("track-rack")
    track = rack.get_by_role("button", name="Track 24", exact=True)
    track.click()
    expect(track).to_have_attribute("aria-pressed", "true")
    rack_list = rack.locator(".rack-list")
    scroll = rack_list.evaluate("list => list.scrollTop")
    assert scroll > 100

    with runtime.allow_request_failure("/api/lyrics/"):
        page.reload(wait_until="domcontentloaded")
        expect(track).to_have_attribute("aria-pressed", "true")
    assert rack_list.evaluate("list => list.scrollTop") == pytest.approx(scroll, abs=1)

    sequence_mode = page.get_by_role("tab", name="Sequence Edit")
    sequence_mode.click()
    expect(page.locator(".sequence-monitor")).to_be_visible()
    sequence_scroll = rack_list.evaluate("list => { list.scrollTop = 450; return list.scrollTop; }")
    with runtime.allow_request_failure("/api/lyrics/"):
        page.reload(wait_until="domcontentloaded")
        expect(sequence_mode).to_have_attribute("aria-selected", "true")
        expect(page.locator(".sequence-monitor")).to_be_visible()
    assert rack_list.evaluate("list => list.scrollTop") == pytest.approx(sequence_scroll, abs=1)
    page.get_by_role("tab", name="Track Edit").click()

    saved = json.loads(path.read_text())
    saved["songs"].insert(2, saved["songs"].pop(23))
    save_playlist(saved, path)
    with runtime.allow_request_failure("/api/lyrics/"):
        page.reload(wait_until="domcontentloaded")
        expect(track).to_have_attribute("data-testid", "rack-song-2")
        expect(track).to_have_attribute("aria-pressed", "true")
    runtime.assert_clean()


def test_workspace_restores_edit_mode_and_inspector_tabs_after_reload(browser_page):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    track_mode = page.get_by_role("tab", name="Track Edit")
    sequence_mode = page.get_by_role("tab", name="Sequence Edit")

    for label in ("Source", "Lyrics & Copy", "Stage & FX", "Entry & Cue", "Overlays"):
        tab = page.get_by_role("tab", name=label, exact=True)
        tab.click()
        page.reload(wait_until="domcontentloaded")
        expect(track_mode).to_have_attribute("aria-selected", "true")
        expect(tab).to_have_attribute("aria-selected", "true")

    sequence_mode.click()
    expect(page.locator(".sequence-monitor")).to_be_visible()
    for label, content in (("Stage & FX", "fx-rack"), ("Entry & Cue", "cue-view")):
        sequence_tab = page.get_by_role("tab", name=label, exact=True)
        sequence_tab.click()
        page.reload(wait_until="domcontentloaded")
        expect(sequence_mode).to_have_attribute("aria-selected", "true")
        expect(sequence_tab).to_have_attribute("aria-selected", "true")
        expect(page.get_by_test_id("sequence-review-inspector").get_by_test_id(content)).to_be_visible()

    track_mode.click()
    expect(page.get_by_role("tab", name="Overlays", exact=True)).to_have_attribute("aria-selected", "true")
    page.reload(wait_until="domcontentloaded")
    expect(track_mode).to_have_attribute("aria-selected", "true")
    expect(page.get_by_role("tab", name="Overlays", exact=True)).to_have_attribute("aria-selected", "true")
    sequence_mode.click()
    expect(page.get_by_role("tab", name="Entry & Cue", exact=True)).to_have_attribute("aria-selected", "true")
    track_mode.click()

    # Legacy sessionStorage tab value 'copy' migrates cleanly to 'trim' (Lyrics & Copy)
    page.evaluate(
        """() => {
          const key = Object.keys(sessionStorage).find(k => k.includes('workspace') || k.includes('mrv'));
          if (key) {
            const obj = JSON.parse(sessionStorage.getItem(key) || '{}');
            obj.tab = 'copy';
            sessionStorage.setItem(key, JSON.stringify(obj));
          }
        }"""
    )
    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_role("tab", name="Lyrics & Copy", exact=True)).to_have_attribute("aria-selected", "true")
    runtime.assert_clean()


def test_cover_mv_backdrop_and_visual_stage_save(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    _seed_sync_lyrics_media(seeded_playlist)
    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text())
    playlist["songs"][0]["visual_effect"] = "mv"
    playlist["songs"][0]["clips"] = [{"start": "0:01.0", "end": "0:03.0", "visual_effect": "lyric_stage"}]
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1700, "height": 1000})
    _goto_studio(page, url)

    page.get_by_test_id("tab-stage").click()
    readout = page.get_by_test_id("fx-visual-select-readout")
    expect(readout).to_have_attribute("data-value", "lyric_stage")
    readout.click()
    page.get_by_role("menuitemradio", name="封面", exact=True).click()
    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_function(
        """async () => {
          const res = await fetch('/api/playlist');
          const data = await res.json();
          return data.songs[0].visual_effect === 'cover' && !data.songs[0].clips?.[0]?.visual_effect;
        }""",
        timeout=5000,
    )

    lab = page.get_by_test_id("fx-companion")
    lab.get_by_test_id("fx-bg-source-2").click()
    expect(page.get_by_test_id("audio-stage-mv-backdrop")).to_be_visible()
    expect(page.get_by_test_id("audio-stage-cover")).to_be_visible()
    page.get_by_test_id("print-save").click()
    page.wait_for_function(
        """async () => {
          const res = await fetch('/api/playlist');
          const data = await res.json();
          return data.songs[0].visual_params?.bg_source === 2;
        }""",
        timeout=5000,
    )

    lab.get_by_test_id("fx-companion-effect-readout").click()
    lab.get_by_role("menuitemradio", name="侧立封面 + 歌词", exact=True).click()
    lab.get_by_test_id("fx-apply-song").click()
    page.wait_for_function(
        """async () => {
          const res = await fetch('/api/playlist');
          const data = await res.json();
          return data.songs[0].visual_effect === 'lyric_stage';
        }""",
        timeout=5000,
    )
    runtime.assert_clean()


def test_overlay_timeline_keyframe_handles_and_stamp_in_out(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("rack-song-0").click()
    page.get_by_test_id("tab-overlays").click()
    page.get_by_role("button", name="添加背景模糊遮罩").click()

    expect(page.get_by_test_id("overlay-timeline")).to_be_visible()
    ruler = page.get_by_test_id("overlay-timeline-ruler")
    rbox = ruler.bounding_box()
    page.mouse.click(rbox["x"] + rbox["width"] * 0.25, rbox["y"] + rbox["height"] / 2)
    page.wait_for_timeout(150)
    page.get_by_test_id("overlay-stamp-in").click()

    end_handle = page.get_by_test_id("overlay-handle-end-0")
    hbox = end_handle.bounding_box()
    page.mouse.move(hbox["x"] + hbox["width"] / 2, hbox["y"] + hbox["height"] / 2)
    page.mouse.down()
    page.mouse.move(rbox["x"] + rbox["width"] * 0.75, hbox["y"] + hbox["height"] / 2, steps=5)
    page.mouse.up()

    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_function(
        """async () => {
          const res = await fetch('/api/playlist');
          const data = await res.json();
          const ov = data.songs[0].clips?.[0]?.overlays?.[0];
          return Boolean(ov && ov.start > 0.5 && ov.end > ov.start + 1);
        }""",
        timeout=5000,
    )
    runtime.assert_clean()


def test_incoming_black_interlude_renders_and_persists(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("tab-cue").click()
    page.get_by_role("switch", name="Enable Black Interlude").click()
    page.get_by_label("Interlude Copy").fill("最后一首")
    page.get_by_test_id("cue-row-black").get_by_role("button", name="预览此处").click()
    expect(page.locator(".sequence-monitor").get_by_test_id("black-interlude")).to_be_visible()
    expect(page.locator(".sequence-monitor").get_by_text("最后一首", exact=True)).to_be_visible()
    page.get_by_test_id("sequence-tab-cue").click()
    page.get_by_test_id("topbar-save-btn").click()
    page.wait_for_function(
        """async () => {
          const res = await fetch('/api/playlist');
          const data = await res.json();
          return data.songs[1].incoming_black?.duration === 2 && data.songs[1].incoming_black?.text === '最后一首';
        }""",
        timeout=5000,
    )
    runtime.assert_clean()


def test_metadata_save_commits_visual_transition_fx_and_hud_drafts(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("tab-cue").click()
    hud = page.get_by_test_id("hud-companion")
    fx = page.get_by_test_id("fx-companion")
    hud.get_by_test_id("hud-reason-align-left").click()
    fx.get_by_role("button", name="背景粒子").click()
    _select_fx_preset(page, "fx-transition-select", "dip_to_black", confirm=False)
    expect(page.get_by_test_id("fx-transition-select-readout")).to_have_attribute("data-pending", "true")
    page.get_by_test_id("tab-stage").click()
    _select_fx_preset(page, "fx-visual-select", "cover", confirm=False)
    expect(page.get_by_test_id("fx-visual-select-readout")).to_have_attribute("data-pending", "true")
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "dirty")

    with page.expect_response(lambda response: response.url.endswith("/api/playlist") and response.request.method == "POST"):
        page.get_by_test_id("topbar-save-btn").click()
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "saved")
    saved = json.loads((seeded_playlist / "playlist.json").read_text())
    song = saved["songs"][0]
    assert song["transition_style"] == "dip_to_black"
    assert song["visual_effect"] == "cover"
    assert "background_particles" in song["visual_modifiers"]
    assert saved["hud_style"]["reason_align"] == "left"

    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_test_id("fx-visual-select-readout")).to_have_attribute("data-value", "cover")
    page.get_by_test_id("tab-cue").click()
    expect(page.get_by_test_id("fx-transition-select-readout")).to_have_attribute("data-value", "dip_to_black")
    runtime.assert_clean()


def test_failed_visual_stage_save_can_be_retried(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)
    page.get_by_test_id("tab-stage").click()
    _select_fx_preset(page, "fx-visual-select", "cover", confirm=False)

    def fail_write(route):
        if route.request.method == "POST":
            route.fulfill(status=500, json={"detail": "test write failure"})
        else:
            route.continue_()

    endpoint = f"{url}/api/playlist"
    page.route(endpoint, fail_write)
    with runtime.allow_http_error("/api/playlist", 500):
        page.get_by_test_id("topbar-save-btn").click()
        expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "error")
    page.unroute(endpoint, fail_write)
    expect(page.get_by_test_id("fx-visual-select-readout")).to_have_attribute("data-value", "cover")
    page.get_by_test_id("save-retry-btn").click()
    expect(page.get_by_test_id("print-save")).to_have_attribute("data-save-state", "saved")
    saved = json.loads((seeded_playlist / "playlist.json").read_text())
    assert saved["songs"][0]["visual_effect"] == "cover"
    runtime.assert_clean()


def test_multiclip_explicit_fx_scope_switch_and_reset(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    _seed_sync_lyrics_media(seeded_playlist)
    page, url, runtime = browser_page
    _goto_studio(page, url)

    page.get_by_test_id("tab-stage").click()
    # Single clip: scope bar is hidden
    expect(page.get_by_test_id("fx-scope-bar")).to_have_count(0)

    # Add Clip 2: scope bar appears, defaults to 'track' since Clip 2 has no override
    page.get_by_test_id("add-clip-btn").click()
    scope_bar = page.get_by_test_id("fx-scope-bar")
    expect(scope_bar).to_be_visible()
    expect(scope_bar.get_by_role("tab", name="TRACK", exact=True)).to_have_attribute("aria-selected", "true")

    # Switch explicitly to Clip 2 scope and enable a modifier
    page.get_by_test_id("fx-scope-clip").click()
    expect(scope_bar.get_by_role("tab", name="CLIP 2", exact=True)).to_have_attribute("aria-selected", "true")
    page.get_by_test_id("fx-mod-float_3d").click()
    expect(page.get_by_test_id("fx-mod-float_3d")).to_have_attribute("aria-pressed", "true")
    expect(page.get_by_test_id("fx-scope-status")).to_contain_text("自定义")
    expect(page.get_by_test_id("fx-scope-reset")).to_be_visible()

    # FX Companion stays synced on scope + modifier edits
    fx = page.get_by_test_id("fx-companion")
    if not fx.is_visible():
        page.get_by_test_id("fx-companion-toggle").click()
    expect(fx.get_by_role("tab", name="CLIP 2", exact=True)).to_have_attribute("aria-selected", "true")
    expect(fx.get_by_role("button", name="3D 悬浮")).to_have_attribute("aria-pressed", "true")
    fx.get_by_role("button", name="复古胶片").click()
    expect(page.get_by_test_id("fx-mod-retro_crt")).to_have_attribute("aria-pressed", "true")

    # Switching back to Track scope syncs both panels and shows Track modifiers unchanged
    page.get_by_test_id("fx-scope-track").click()
    expect(page.get_by_test_id("fx-mod-float_3d")).to_have_attribute("aria-pressed", "false")
    expect(fx.get_by_role("tab", name="TRACK", exact=True)).to_have_attribute("aria-selected", "true")
    expect(fx.get_by_role("button", name="3D 悬浮")).to_have_attribute("aria-pressed", "false")

    # Switch back to Clip 2 scope -> float_3d is still on, then reset to inherit (also clears clip draft)
    page.get_by_test_id("fx-scope-clip").click()
    expect(page.get_by_test_id("fx-mod-float_3d")).to_have_attribute("aria-pressed", "true")
    page.get_by_test_id("fx-scope-reset").click()
    expect(page.get_by_test_id("fx-scope-reset")).to_have_count(0)
    expect(page.get_by_test_id("fx-mod-float_3d")).to_have_attribute("aria-pressed", "false")
    expect(page.get_by_test_id("fx-mod-retro_crt")).to_have_attribute("aria-pressed", "false")
    expect(fx.get_by_role("button", name="3D 悬浮")).to_have_attribute("aria-pressed", "false")
    runtime.assert_clean()


def test_fx_modifier_disabled_reason_for_missing_audio_and_conflict(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)

    # Song B (rack-song-1) has no media/audio -> audio-required modifiers are disabled with reason
    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("tab-stage").click()
    beat_pulse = page.get_by_test_id("fx-mod-beat_pulse")
    expect(beat_pulse).to_be_disabled()
    expect(beat_pulse).to_have_attribute("data-disabled-reason", "需要音频")
    expect(page.get_by_test_id("fx-mod-float_3d")).to_be_enabled()

    # Song A (rack-song-0) has media -> audio modifiers enabled; selecting lyric_stage disables flow_lyrics with conflict reason
    page.get_by_test_id("rack-song-0").click()
    expect(beat_pulse).to_be_enabled()
    flow_lyrics = page.get_by_test_id("fx-mod-flow_lyrics")
    expect(flow_lyrics).to_be_enabled()
    _select_fx_preset(page, "fx-visual-select", "lyric_stage")
    expect(flow_lyrics).to_be_disabled()
    expect(flow_lyrics).to_have_attribute("data-disabled-reason", re.compile("互斥"))
    runtime.assert_clean()


def test_multiclip_hook_selection_updates_active_clip_only(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    _seed_sync_lyrics_media(seeded_playlist)
    pl_path = seeded_playlist / "playlist.json"
    pl = json.loads(pl_path.read_text(encoding="utf-8"))
    song_id = pl["songs"][0].get("song_id") or "song_a"
    pl["songs"][0]["song_id"] = song_id
    pl["songs"][0]["beat_path"] = f"processed/beats/{song_id}.json"
    save_playlist(pl, pl_path)

    beats_dir = seeded_playlist / "processed" / "beats"
    beats_dir.mkdir(parents=True, exist_ok=True)
    (beats_dir / f"{song_id}.json").write_text(
        json.dumps({
            "bpm": 120.0,
            "bpm_confidence": 0.94,
            "beats": [0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5, 4.0],
            "downbeats": [0.5, 2.5],
            "beats_per_bar": 4,
            "duration": 4.5,
            "highlights": [
                {"start": 2.0, "end": 4.0, "score": 0.95},
            ],
        }),
        encoding="utf-8",
    )

    page, url, runtime = browser_page
    _goto_studio(page, url)
    expect(page.get_by_test_id("monitor-beat-readout")).to_be_visible()
    expect(page.get_by_test_id("beat-snap-toggle")).to_be_visible()

    in_readout = page.get_by_test_id("io-in-box").locator(".io-readout")
    out_readout = page.get_by_test_id("io-out-box").locator(".io-readout")
    expect(in_readout).to_have_text("0:01.0")
    expect(out_readout).to_have_text("0:04.5")

    # Add Clip 2, switch to Entry & Cue tab (RHYTHM & HOOK), and apply Hook #1 to Clip 2
    page.get_by_test_id("add-clip-btn").click()
    page.get_by_test_id("tab-cue").click()
    expect(page.get_by_test_id("beat-meta-row")).to_be_visible()
    expect(page.get_by_test_id("beat-highlights-select")).to_be_visible()
    page.get_by_test_id("beat-highlights-select").select_option("0")
    expect(in_readout).to_have_text("0:02.0")
    expect(out_readout).to_have_text("0:04.0")

    # Clip 1 must remain unchanged
    page.get_by_test_id("clip-pill-0").click()
    expect(in_readout).to_have_text("0:01.0")
    expect(out_readout).to_have_text("0:04.5")

    # Persist and verify both clips in playlist.json
    with page.expect_response(lambda r: r.url.endswith("/api/playlist") and r.request.method == "POST" and r.ok):
        page.get_by_test_id("topbar-save-btn").click()
    saved = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    clips = saved["songs"][0]["clips"]
    assert len(clips) == 2
    assert (clips[0]["start"], clips[0]["end"]) == ("0:01.0", "0:04.5")
    assert (clips[1]["start"], clips[1]["end"]) == ("0:02.0", "0:04.0")
    runtime.assert_clean()


def test_companion_undo_redo_covers_fx_hud_drafts_apply_and_intro(browser_page, seeded_playlist):
    import sys
    from playwright.sync_api import expect

    _seed_sync_lyrics_media(seeded_playlist)
    mod = "Meta" if sys.platform == "darwin" else "Control"

    page, url, runtime = browser_page
    page.set_viewport_size({"width": 1860, "height": 1000})
    _goto_studio(page, url)

    fx = page.get_by_test_id("fx-companion")
    hud = page.get_by_test_id("hud-companion")
    undo_btn = page.get_by_test_id("undo-btn")
    redo_btn = page.get_by_test_id("redo-btn")
    expect(fx).to_be_visible()
    expect(hud).to_be_visible()
    expect(undo_btn).to_be_disabled()

    # 1. FX Companion draft edit -> Mod+Z while focused on a slider/knob undoes it, Mod+Shift+Z redoes it
    beat_chip = fx.get_by_role("button", name="鼓点脉冲")
    expect(beat_chip).to_have_attribute("aria-pressed", "false")
    beat_chip.click()
    expect(beat_chip).to_have_attribute("aria-pressed", "true")
    expect(fx.locator(".fx-companion-draft")).to_be_visible()
    expect(undo_btn).to_be_enabled()

    # Focus a RotaryKnob slider inside FX Companion and press Mod+Z (must not be blocked by slider guard)
    fx.get_by_test_id("fx-companion-effect").focus()
    page.keyboard.press(f"{mod}+z")
    expect(beat_chip).to_have_attribute("aria-pressed", "false")
    expect(fx.locator(".fx-companion-draft")).to_have_count(0)
    expect(redo_btn).to_be_enabled()

    page.keyboard.press(f"{mod}+Shift+z")
    expect(beat_chip).to_have_attribute("aria-pressed", "true")
    expect(fx.locator(".fx-companion-draft")).to_be_visible()

    # 2. Apply FX Companion -> Undo reverts the applied playlist state cleanly (no stale draft)
    with page.expect_response(lambda r: r.url.endswith("/api/playlist") and r.request.method == "POST" and r.ok):
        fx.get_by_role("button", name="应用到当前曲目").click()
    expect(fx.locator(".fx-companion-draft")).to_have_count(0)
    expect(beat_chip).to_have_attribute("aria-pressed", "true")

    undo_btn.click()
    expect(beat_chip).to_have_attribute("aria-pressed", "false")
    expect(fx.locator(".fx-companion-draft")).to_have_count(0)

    redo_btn.click()
    expect(beat_chip).to_have_attribute("aria-pressed", "true")

    # 3. HUD Companion edit inside 00 INTRO view -> Mod+Z works even though DeckEditControls is unmounted
    page.get_by_test_id("rack-intro").click()
    hud_left = hud.get_by_test_id("hud-reason-align-left")
    hud_left.click()
    expect(hud.locator(".fx-companion-draft")).to_be_visible()

    page.keyboard.press(f"{mod}+z")
    expect(hud.locator(".fx-companion-draft")).to_have_count(0)

    page.keyboard.press(f"{mod}+Shift+z")
    expect(hud.locator(".fx-companion-draft")).to_be_visible()

    # 4. Continuous slow drag (>700ms hold with pause) on a RotaryKnob counts as ONE undo step
    knob = hud.get_by_role("slider", name="圆角")
    knob.scroll_into_view_if_needed()
    expect(knob).to_be_visible()
    initial_radius = knob.get_attribute("aria-valuenow")
    box = knob.bounding_box()
    cx = box["x"] + box["width"] / 2
    cy = box["y"] + box["height"] / 2
    page.mouse.move(cx, cy)
    page.mouse.down()
    page.mouse.move(cx, cy - 30, steps=4)
    page.wait_for_timeout(750)
    page.mouse.move(cx, cy - 70, steps=4)
    page.mouse.up()
    final_radius = knob.get_attribute("aria-valuenow")
    assert final_radius != initial_radius

    # One single Mod+Z must jump straight back to initial_radius (not an intermediate tick)
    page.keyboard.press(f"{mod}+z")
    expect(knob).to_have_attribute("aria-valuenow", initial_radius)
    runtime.assert_clean()


def test_intro_global_index_order_toggle_updates_rack_preview_and_persists(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    page, url, runtime = browser_page
    _goto_studio(page, url)

    page.get_by_test_id("rack-intro").click()
    expect(page.get_by_test_id("index-order-badge")).to_have_text("#01 → #02")
    expect(page.get_by_test_id("rack-song-0").locator(".rack-num")).to_have_text("01")
    expect(page.get_by_test_id("rack-song-1").locator(".rack-num")).to_have_text("02")

    page.get_by_test_id("index-order-desc").click()
    expect(page.get_by_test_id("index-order-badge")).to_have_text("#02 → #01")
    expect(page.get_by_test_id("rack-song-0").locator(".rack-num")).to_have_text("02")
    expect(page.get_by_test_id("rack-song-1").locator(".rack-num")).to_have_text("01")

    page.get_by_test_id("rack-song-0").click()
    expect(page.locator(".deck-command-bar .deck-index")).to_have_text("02")
    page.get_by_role("button", name="切换到 FX 特效预览").click()
    expect(page.locator(".song-effect-preview").get_by_text("#02", exact=True)).to_be_visible()

    with page.expect_response(lambda r: r.url.endswith("/api/playlist") and r.request.method == "POST" and r.ok):
        page.get_by_test_id("topbar-save-btn").click()

    saved = json.loads((seeded_playlist / "playlist.json").read_text(encoding="utf-8"))
    assert saved["index_order"] == "desc"

    page.reload(wait_until="domcontentloaded")
    expect(page.get_by_test_id("rack-song-0").locator(".rack-num")).to_have_text("02")
    expect(page.get_by_test_id("rack-song-1").locator(".rack-num")).to_have_text("01")
    page.get_by_test_id("rack-intro").click()
    expect(page.get_by_test_id("index-order-badge")).to_have_text("#02 → #01")
    expect(page.get_by_test_id("index-order-desc").locator("xpath=..")).to_have_attribute("aria-selected", "true")
    runtime.assert_clean()


def test_sequence_dual_track_overlap_toggle_drag_persist_and_replay(browser_page, seeded_playlist):
    from playwright.sync_api import expect

    path = seeded_playlist / "playlist.json"
    playlist = json.loads(path.read_text(encoding="utf-8"))
    playlist["intro"]["enabled"] = False
    playlist["transition"].update(video_style="cross_dissolve", video_duration=0.4, audio_style="equal_power")
    for index, song in enumerate(playlist["songs"]):
        video = f"raw/dual-track-{index}.mp4"
        shutil.copyfile(FIXTURE_MEDIA_DIR / "project-review.mp4", seeded_playlist / video)
        song.update(start="0:01", end="0:04", file_path=video, normalized_path="", audio_path="")
    save_playlist(playlist, path)

    page, url, runtime = browser_page
    _goto_studio(page, url)

    page.get_by_role("tab", name="Sequence Edit").click()
    toggle = page.get_by_test_id("sequence-track-lanes-toggle")
    track = page.get_by_test_id("sequence-tape-track")

    # Default view is 1T with waveform + ruler; switching 1T -> 2T keeps identical 60px height (16px ruler + 44px body, matching Track Edit)
    expect(toggle).to_have_attribute("data-lanes", "1T")
    expect(page.get_by_test_id("sequence-timeline-ruler")).to_be_visible()
    expect(page.get_by_test_id("sequence-dual-lanes")).to_be_hidden()
    h_1t = track.bounding_box()["height"]
    assert 59 <= h_1t <= 61, f"Expected 60px unified NLE height (16px ruler + 44px body), got {h_1t}px"

    toggle.click()
    expect(toggle).to_have_attribute("data-lanes", "2T")
    expect(page.get_by_test_id("sequence-timeline-ruler")).to_be_visible()
    expect(page.get_by_test_id("sequence-dual-lanes")).to_be_visible()
    expect(page.get_by_test_id("sequence-lane-a")).to_be_visible()
    expect(page.get_by_test_id("sequence-lane-b")).to_be_visible()
    expect(page.get_by_test_id("sequence-lane-clip-0")).to_have_attribute("data-lane", "A")
    expect(page.get_by_test_id("sequence-lane-clip-1")).to_have_attribute("data-lane", "B")
    assert page.locator('[data-testid^="sequence-tape-waveform"]').count() == 0
    h_2t = track.bounding_box()["height"]
    assert abs(h_2t - h_1t) <= 1.0, f"1T/2T height mismatch: 1T={h_1t}px, 2T={h_2t}px"
    assert page.evaluate("window.localStorage.getItem('mrv_sequence_track_lanes')") == "2T"

    # Clicking on the top timecode ruler scrubs playhead cleanly in 2T
    ruler = page.get_by_test_id("sequence-timeline-ruler")
    ruler_box = ruler.bounding_box()
    playhead = page.get_by_role("slider", name="Sequence playhead")
    max_before = int(playhead.get_attribute("max") or "0")
    page.mouse.click(ruler_box["x"] + ruler_box["width"] * 0.72, ruler_box["y"] + ruler_box["height"] * 0.5)
    scrubbed_frame = int(playhead.input_value())
    assert scrubbed_frame > max_before * 0.55

    # Clicking Track A clip selects Song 1 without jumping the playhead
    clip0 = page.get_by_test_id("sequence-lane-clip-0")
    clip0.click()
    expect(clip0).to_have_attribute("data-selected", "true")
    assert abs(int(playhead.input_value()) - scrubbed_frame) <= 1

    # Toggle 2T -> 1T -> 2T and verify localStorage persistence
    toggle.click()
    expect(toggle).to_have_attribute("data-lanes", "1T")
    expect(page.get_by_test_id("sequence-dual-lanes")).to_be_hidden()
    assert page.evaluate("window.localStorage.getItem('mrv_sequence_track_lanes')") == "1T"

    toggle.click()
    expect(toggle).to_have_attribute("data-lanes", "2T")
    expect(page.get_by_test_id("sequence-dual-lanes")).to_be_visible()
    assert page.evaluate("window.localStorage.getItem('mrv_sequence_track_lanes')") == "2T"

    # Select Song 2 and set OVERLAP numerically in Entry & Cue
    page.get_by_test_id("rack-song-1").click()
    page.get_by_test_id("sequence-tab-cue").click()
    overlap_input = page.get_by_test_id("cue-audio-overlap-input")
    expect(overlap_input).to_be_visible()
    overlap_input.fill("1.0")
    overlap_input.press("Enter")

    expect(page.get_by_test_id("sequence-overlap-zone-0")).to_be_visible()
    expect(page.get_by_test_id("sequence-overlap-audition-0")).to_be_visible()
    clip0_box = page.get_by_test_id("sequence-lane-clip-0").bounding_box()
    clip1_box = page.get_by_test_id("sequence-lane-clip-1").bounding_box()
    assert clip0_box is not None and clip1_box is not None
    assert clip1_box["x"] < clip0_box["x"] + clip0_box["width"] - 8

    # Keyboard nudge (+0.1s) on focused 2T clip and double-click reset (with undo)
    clip1 = page.get_by_test_id("sequence-lane-clip-1")
    clip1.focus()
    clip1.press("ArrowLeft")
    assert float(overlap_input.input_value()) == pytest.approx(1.1, abs=0.02)
    clip1.dblclick()
    assert float(overlap_input.input_value() or "0") == 0
    page.get_by_test_id("undo-btn").click()
    assert float(overlap_input.input_value()) == pytest.approx(1.1, abs=0.02)

    # Drag clip 1 body horizontally left in 2T mode; Track A clip 0 must NOT drift mid-drag (viewport scale locked)
    clip0_before = clip0.bounding_box()
    clip1_box = clip1.bounding_box()
    cx = clip1_box["x"] + clip1_box["width"] * 0.5
    cy = clip1_box["y"] + clip1_box["height"] * 0.5
    page.mouse.move(cx, cy)
    page.mouse.down()
    page.mouse.move(cx - 48, cy, steps=6)
    clip0_mid = clip0.bounding_box()
    assert abs(clip0_mid["x"] - clip0_before["x"]) <= 0.5, f"Track A drifted x mid-drag: {clip0_before} -> {clip0_mid}"
    assert abs(clip0_mid["width"] - clip0_before["width"]) <= 0.5, f"Track A drifted width mid-drag: {clip0_before} -> {clip0_mid}"
    page.mouse.up()

    after_drag_val = float(overlap_input.input_value())
    assert after_drag_val > 1.15

    # Per-clip edge trim handle and draggable fade-in corner handle exist on 2T clip
    expect(page.get_by_test_id("sequence-clip-trim-1-out")).to_be_attached()
    fade_in_handle = page.get_by_test_id("sequence-fade-1-in")
    expect(fade_in_handle).to_be_attached()
    fbox = fade_in_handle.bounding_box()
    assert fbox is not None
    page.mouse.move(fbox["x"] + fbox["width"] * 0.5, fbox["y"] + fbox["height"] * 0.5)
    page.mouse.down()
    page.mouse.move(fbox["x"] + fbox["width"] * 0.5 + 32, fbox["y"] + fbox["height"] * 0.5, steps=4)
    page.mouse.up()
    # Double-click fade handle to restore default auto crossfade
    fade_in_handle.dblclick()

    # Click overlap tag to audition from 1.5s before overlapStart
    page.get_by_test_id("sequence-overlap-audition-0").click()
    page.wait_for_timeout(200)
    page.get_by_test_id("transport-play").click()  # pause after audition check

    # Save & reload persistence
    with page.expect_response(lambda r: r.url.endswith("/api/playlist") and r.request.method == "POST" and r.ok):
        page.get_by_test_id("topbar-save-btn").click()

    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["songs"][1]["audio_overlap"] == pytest.approx(after_drag_val, abs=0.02)

    page.reload(wait_until="domcontentloaded")
    page.get_by_role("tab", name="Sequence Edit").click()
    expect(page.get_by_test_id("sequence-track-lanes-toggle")).to_have_attribute("data-lanes", "2T")
    expect(page.get_by_test_id("sequence-overlap-zone-0")).to_be_visible()

    # Playback through overlap + backward-seek replay
    playhead = page.get_by_role("slider", name="Sequence playhead")
    total_max = int(playhead.get_attribute("max") or "0")
    assert total_max > 0 and total_max < 360  # shortened by audio_overlap

    def seek(frame):
        playhead.evaluate("""(slider, frame) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, String(frame));
          slider.dispatchEvent(new Event('input', {bubbles: true}));
        }""", frame)

    overlap_frames = round(after_drag_val * 60)
    overlap_start = 180 - overlap_frames
    play = page.get_by_test_id("transport-play")

    seek(max(0, overlap_start - 12))
    play.click()
    page.wait_for_function(
        """target => Number(document.querySelector('[aria-label="Sequence playhead"]').value) > target""",
        arg=min(total_max - 2, overlap_start + 20),
    )
    # Backward seek before overlap start and replay cleanly
    seek(max(0, overlap_start - 15))
    page.wait_for_function(
        """target => Number(document.querySelector('[aria-label="Sequence playhead"]').value) > target""",
        arg=min(total_max - 2, overlap_start + 20),
    )
    play.click()
    runtime.assert_clean()

