import json
import os
from pathlib import Path

from fastapi.testclient import TestClient

import server
from backend import playlist_service
from backend.schema import RUNTIME_SONG_FIELDS, PlaylistConfig, SongItem, save_playlist


def _write_beat_file(base_dir: Path, rel_path: str, payload: dict) -> Path:
    target = base_dir / rel_path
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(payload), encoding="utf-8")
    return target


def test_playlist_snapshot_hydrates_bpm_and_key(isolated_env):
    _write_beat_file(
        isolated_env,
        "processed/beats/s1.json",
        {
            "bpm": 128.4,
            "beats": [0.5, 1.0],
            "key": {"tonic": "C", "mode": "major", "camelot": "8B", "confidence": 0.91},
        },
    )
    _write_beat_file(
        isolated_env,
        "processed/beats/s2.json",
        {
            "bpm": 96.0,
            "beats": [0.6, 1.2],
        },
    )
    corrupt = isolated_env / "processed" / "beats" / "corrupt.json"
    corrupt.parent.mkdir(parents=True, exist_ok=True)
    corrupt.write_text("{not valid json", encoding="utf-8")

    pl = PlaylistConfig(
        songs=[
            SongItem(title="Track 1", artist="A", beat_path="processed/beats/s1.json"),
            SongItem(title="Track 2", artist="B", beat_path="processed/beats/s2.json"),
            SongItem(title="Track 3", artist="C", beat_path="processed/beats/corrupt.json"),
            SongItem(title="Track 4", artist="D", beat_path=""),
        ]
    )
    save_playlist(pl, isolated_env / "playlist.json")

    snap = playlist_service.playlist_snapshot()
    songs = snap["songs"]

    assert songs[0]["has_beat"] is True
    assert songs[0]["detected_bpm"] == 128.4
    assert songs[0]["camelot_key"] == "8B"
    assert songs[0]["musical_key"] == "C major"

    assert songs[1]["has_beat"] is True
    assert songs[1]["detected_bpm"] == 96.0
    assert songs[1]["camelot_key"] == ""
    assert songs[1]["musical_key"] == ""

    assert songs[2]["has_beat"] is True
    assert songs[2]["detected_bpm"] is None
    assert songs[2]["camelot_key"] == ""
    assert songs[2]["musical_key"] == ""

    assert songs[3]["has_beat"] is False
    assert songs[3]["detected_bpm"] is None
    assert songs[3]["camelot_key"] == ""
    assert songs[3]["musical_key"] == ""

    with TestClient(server.app, base_url="http://127.0.0.1", client=("127.0.0.1", 50000)) as client:
        resp = client.get("/api/playlist")
        assert resp.status_code == 200
        api_songs = resp.json()["songs"]
        assert api_songs[0]["detected_bpm"] == 128.4
        assert api_songs[0]["camelot_key"] == "8B"
        assert api_songs[0]["musical_key"] == "C major"


def test_playlist_snapshot_beat_summary_mtime_cache(isolated_env, monkeypatch):
    beat_file = _write_beat_file(
        isolated_env,
        "processed/beats/cached.json",
        {
            "bpm": 124.0,
            "key": {"tonic": "A", "mode": "minor", "camelot": "8A"},
        },
    )
    pl = PlaylistConfig(
        songs=[SongItem(title="Cached Track", artist="A", beat_path="processed/beats/cached.json")]
    )
    save_playlist(pl, isolated_env / "playlist.json")
    playlist_service._BEAT_SUMMARY_CACHE.clear()

    read_calls = []
    real_read_text = Path.read_text

    def tracked_read_text(self, *args, **kwargs):
        if self.resolve() == beat_file.resolve():
            read_calls.append(self)
        return real_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", tracked_read_text)

    first = playlist_service.playlist_snapshot()
    assert first["songs"][0]["detected_bpm"] == 124.0
    assert first["songs"][0]["camelot_key"] == "8A"
    assert len(read_calls) == 1

    # Second call hits stat-keyed cache without re-reading the beat JSON
    second = playlist_service.playlist_snapshot()
    assert second["songs"][0]["detected_bpm"] == 124.0
    assert second["songs"][0]["camelot_key"] == "8A"
    assert len(read_calls) == 1

    # Updating the beat file (size & mtime) invalidates cache and refreshes fields
    beat_file.write_text(
        json.dumps(
            {
                "bpm": 132.5,
                "key": {"tonic": "G", "mode": "major", "camelot": "9B"},
            }
        ),
        encoding="utf-8",
    )
    st = beat_file.stat()
    os.utime(beat_file, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000))

    third = playlist_service.playlist_snapshot()
    assert third["songs"][0]["detected_bpm"] == 132.5
    assert third["songs"][0]["camelot_key"] == "9B"
    assert third["songs"][0]["musical_key"] == "G major"
    assert len(read_calls) == 2


def test_runtime_harmony_fields_stripped_on_save_and_patch(isolated_env):
    for field in ("detected_bpm", "camelot_key", "musical_key"):
        assert field in RUNTIME_SONG_FIELDS

    _write_beat_file(
        isolated_env,
        "processed/beats/strip.json",
        {
            "bpm": 120.0,
            "key": {"tonic": "D", "mode": "minor", "camelot": "7A"},
        },
    )
    pl = PlaylistConfig(
        songs=[SongItem(title="Strip Track", artist="A", beat_path="processed/beats/strip.json")]
    )
    save_playlist(pl, isolated_env / "playlist.json")

    snap = playlist_service.playlist_snapshot()
    rev_before = snap["revision"]
    assert snap["songs"][0]["detected_bpm"] == 120.0
    assert snap["songs"][0]["camelot_key"] == "7A"
    assert snap["songs"][0]["musical_key"] == "D minor"

    # Revision ignores runtime harmony fields
    assert playlist_service.compute_playlist_revision(snap) == rev_before

    # Saving snapshot strips runtime harmony fields from disk
    playlist_service.save_playlist(snap)
    raw_disk = json.loads((isolated_env / "playlist.json").read_text(encoding="utf-8"))
    for field in ("detected_bpm", "camelot_key", "musical_key"):
        assert field not in raw_disk["songs"][0]

    # Patching with runtime harmony fields ignores them
    song_id = snap["songs"][0]["song_id"]
    updated, _ = playlist_service.patch_song(
        song_id,
        {
            "artist": "Updated Artist",
            "detected_bpm": 199.0,
            "camelot_key": "1A",
            "musical_key": "Ab minor",
        },
    )
    assert updated["artist"] == "Updated Artist"
    raw_after_patch = json.loads((isolated_env / "playlist.json").read_text(encoding="utf-8"))
    for field in ("detected_bpm", "camelot_key", "musical_key"):
        assert field not in raw_after_patch["songs"][0]
