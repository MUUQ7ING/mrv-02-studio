import json
import threading
from backend.schema import (
    IntroConfig,
    PlaylistConfig,
    RUNTIME_SONG_FIELDS,
    SongClip,
    SongItem,
    TransitionConfig,
    load_playlist,
    save_playlist,
)


def test_load_missing_returns_defaults(tmp_path):
    pl = load_playlist(tmp_path / "nonexistent.json")
    assert pl.fps == 60
    assert pl.resolution.width == 1920
    assert pl.resolution.height == 1080
    assert pl.songs == []
    assert pl.intro.enabled is False
    assert pl.transition.video_style == "cross_dissolve"


def test_strip_runtime_fields_on_save(tmp_path):
    target = tmp_path / "playlist.json"
    raw = {
        "output_sequence_name": "CleanTest",
        "songs": [
            {
                "title": "Track 1",
                "artist": "Art 1",
                "has_file": True,
                "file_size_mb": 42.5,
                "has_cover": True,
                "has_normalized": True,
                "has_lyrics": True,
                "has_audio": True,
                "audio_size_mb": 9.1,
            }
        ],
    }
    save_playlist(raw, target)
    persisted = json.loads(target.read_text(encoding="utf-8"))
    song = persisted["songs"][0]
    for k in RUNTIME_SONG_FIELDS:
        assert k not in song


def test_multi_clip_and_reason_modes_roundtrip(tmp_path):
    target = tmp_path / "playlist.json"
    pl = PlaylistConfig(
        output_sequence_name="MultiClip",
        intro=IntroConfig(enabled=True, text="Page 1\n\nPage 2", auto_duration=False, duration=12.5, bg_mode="blur_first_song"),
        transition=TransitionConfig(video_style="light_leak", video_duration=0.8, audio_duration=1.0),
        songs=[
            SongItem(
                title="Drop Song",
                artist="DJ",
                clips=[
                    SongClip(start="0:10.0", end="0:25.5", reason="P1\n\nP2", reason_mode="manual", reason_timings=[0.0, 7.5]),
                    SongClip(start="1:05.0", end="1:20.0", reason="Second drop", reason_mode="auto"),
                ],
                visual_effect="vinyl_spin",
                visual_modifiers=["beat_pulse", "glitch"],
                transition_style="whip_pan",
            )
        ],
    )
    save_playlist(pl, target)
    loaded = load_playlist(target)
    assert loaded.intro.enabled is True
    assert loaded.intro.duration == 12.5
    assert loaded.transition.video_style == "light_leak"
    assert len(loaded.songs[0].clips) == 2
    assert loaded.songs[0].clips[0].reason_timings == [0.0, 7.5]
    assert loaded.songs[0].visual_modifiers == ["beat_pulse", "glitch"]


def test_concurrent_atomic_saves_never_corrupt(tmp_path):
    target = tmp_path / "playlist.json"
    errors = []

    def writer(n):
        try:
            for i in range(15):
                pl = PlaylistConfig(
                    output_sequence_name=f"W{n}-{i}",
                    songs=[SongItem(title=f"T{n}_{i}", artist="A")],
                )
                save_playlist(pl, target)
                loaded = load_playlist(target)
                assert loaded.output_sequence_name.startswith("W")
        except Exception as e:
            errors.append(e)

    threads = [threading.Thread(target=writer, args=(k,)) for k in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert errors == []
    final = load_playlist(target)
    assert len(final.songs) == 1


def test_hud_style_roundtrip_and_validation(tmp_path):
    import pytest
    from pydantic import ValidationError
    from backend.schema import HudStyleParams

    target = tmp_path / "playlist.json"
    pl = PlaylistConfig(
        hud_style=HudStyleParams(
            layout="compact_float",
            card_preset="dark_matte",
            bar_opacity=72,
            bar_blur=20,
            font_preset="sans",
            shadow_style="glow",
            shadow_strength=130,
            text_motion="blur_in",
            index_color="#f5efe6",
            show_album=False,
        ),
        songs=[
            SongItem(
                title="Track 1",
                artist="Artist 1",
                hud_style=HudStyleParams(layout="minimal_center", title_size=52, show_lyrics=False),
            )
        ],
    )
    save_playlist(pl, target)
    loaded = load_playlist(target)
    assert loaded.hud_style is not None
    assert loaded.hud_style.layout == "compact_float"
    assert loaded.hud_style.card_preset == "dark_matte"
    assert loaded.hud_style.show_album is False
    assert loaded.songs[0].hud_style is not None
    assert loaded.songs[0].hud_style.layout == "minimal_center"
    assert loaded.songs[0].hud_style.title_size == 52
    assert loaded.songs[0].hud_style.show_lyrics is False

    assert HudStyleParams(font_family="Source Han Serif SC").font_family == "Source Han Serif SC"
    assert HudStyleParams(font_family="").font_family == ""
    with pytest.raises(ValidationError):
        HudStyleParams(font_family='X"; background: url(http://example.com)')

    with pytest.raises(ValidationError):
        HudStyleParams(index_color="not-a-hex")

    with pytest.raises(ValidationError):
        HudStyleParams(bar_opacity=150)


def test_beat_sync_schema_fields_roundtrip_and_validation(tmp_path):
    import pytest
    from pydantic import ValidationError
    from backend.schema import PaletteConfig, VisualParams

    target = tmp_path / "playlist.json"
    pl = PlaylistConfig(
        transition=TransitionConfig(
            video_style="cross_dissolve",
            video_beats=2.0,
            audio_beats=4.0,
            bass_swap=True,
            sfx="riser_impact",
        ),
        songs=[
            SongItem(
                title="Beat Song",
                artist="Producer",
                beat_path="processed/beats/beat1.json",
                bpm=124.0,
                beat_shift=0.25,
                palette=PaletteConfig(bg="#0b0c10", primary="#1f2833", accent="#66fcf1"),
                visual_params=VisualParams(beat_decay=200, beat_accent=150, beat_lead=-15),
            )
        ],
    )
    save_playlist(pl, target)
    loaded = load_playlist(target)
    assert loaded.transition.video_beats == 2.0
    assert loaded.transition.audio_beats == 4.0
    assert loaded.transition.bass_swap is True
    assert loaded.transition.sfx == "riser_impact"
    song = loaded.songs[0]
    assert song.beat_path == "processed/beats/beat1.json"
    assert song.bpm == 124.0
    assert song.beat_shift == 0.25
    assert song.palette is not None
    assert song.palette.accent == "#66fcf1"
    assert song.visual_params is not None
    assert song.visual_params.beat_decay == 200
    assert song.visual_params.beat_accent == 150
    assert song.visual_params.beat_lead == -15

    with pytest.raises(ValidationError):
        SongItem(title="Bad BPM", artist="A", bpm=300.0)
    with pytest.raises(ValidationError):
        SongItem(title="Bad Shift", artist="A", beat_shift=0.8)
    with pytest.raises(ValidationError):
        PaletteConfig(bg="not-hex", primary="#000000", accent="#ffffff")
    with pytest.raises(ValidationError):
        TransitionConfig(video_beats=12.0)
    with pytest.raises(ValidationError):
        VisualParams(beat_decay=50)


def test_index_order_roundtrip_and_validation(tmp_path):
    import pytest
    from pydantic import ValidationError

    assert PlaylistConfig().index_order == "asc"

    target = tmp_path / "playlist.json"
    pl = PlaylistConfig(
        index_order="desc",
        songs=[SongItem(title="Track 1", artist="A"), SongItem(title="Track 2", artist="B")],
    )
    save_playlist(pl, target)
    loaded = load_playlist(target)
    assert loaded.index_order == "desc"

    with pytest.raises(ValidationError):
        PlaylistConfig(index_order="random")
