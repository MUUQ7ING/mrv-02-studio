import json
import math
import os
import shutil
import subprocess
from pathlib import Path

import pytest
from pydantic import ValidationError

from backend import audio_transitions
from backend.schema import (
    IncomingBlack,
    PlaylistConfig,
    SongItem,
    TransitionConfig,
    load_playlist,
    save_playlist,
)


BASE_PATH = Path(__file__).resolve().parent.parent
REMOTION_DIR = BASE_PATH / "remotion"
FIXTURE_MEDIA_DIR = Path(__file__).resolve().parent / "fixtures" / "media"


def _node_env() -> dict[str, str]:
    env = os.environ.copy()
    extra = ["/opt/homebrew/bin", "/usr/local/bin"]
    cur = env.get("PATH", "")
    cur_parts = [p for p in cur.split(os.pathsep) if p]
    missing = [p for p in extra if p not in cur_parts]
    if missing:
        env["PATH"] = os.pathsep.join(missing + cur_parts)
    return env


def _run_ts_check(tmp_path: Path, ts_source: str) -> dict:
    if not (REMOTION_DIR / "node_modules").exists():
        pytest.skip("remotion/node_modules not installed")
    env = _node_env()
    node = shutil.which("node", path=env["PATH"])
    esbuild = REMOTION_DIR / "node_modules" / ".bin" / ("esbuild.cmd" if os.name == "nt" else "esbuild")
    if not node or not esbuild.is_file():
        pytest.skip("node or esbuild not found")

    entry = tmp_path / "entry.ts"
    bundle = tmp_path / "bundle.mjs"
    remotion_stub = tmp_path / "remotion_stub.mjs"
    react_stub = tmp_path / "react_stub.mjs"
    remotion_stub.write_text(
        "export const staticFile = (p) => p;\n"
        "export const Audio = () => null;\n"
        "export const Sequence = () => null;\n"
        "export const continueRender = () => {};\n"
        "export const delayRender = () => 0;\n"
        "export const useCurrentFrame = () => 0;\n"
        "export const useRemotionEnvironment = () => ({ isPlayer: false });\n"
        "export const useVideoConfig = () => ({ fps: 60 });\n",
        encoding="utf-8",
    )
    react_stub.write_text(
        "export default {};\n"
        "export const useEffect = () => {};\n"
        "export const useMemo = (fn) => fn();\n"
        "export const useState = (v) => [v, () => {}];\n"
        "export const jsx = () => null;\n"
        "export const jsxs = () => null;\n"
        "export const Fragment = Symbol('Fragment');\n",
        encoding="utf-8",
    )
    entry.write_text(ts_source, encoding="utf-8")

    build = subprocess.run(
        [
            str(esbuild),
            str(entry),
            "--bundle",
            "--format=esm",
            "--platform=node",
            "--jsx=automatic",
            f"--alias:remotion={remotion_stub}",
            f"--alias:react={react_stub}",
            f"--alias:react/jsx-runtime={react_stub}",
            f"--outfile={bundle}",
        ],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert build.returncode == 0, f"esbuild failed:\n{build.stderr}"

    run = subprocess.run(
        [node, str(bundle)],
        capture_output=True,
        text=True,
        env=env,
        check=False,
    )
    assert run.returncode == 0, f"node check failed:\n{run.stderr}\n{run.stdout}"
    return json.loads(run.stdout)


def test_audio_overlap_schema_validation_and_roundtrip(tmp_path: Path):
    target = tmp_path / "playlist.json"

    # Backward compatibility: legacy playlist JSON omitting audio_overlap loads cleanly.
    legacy = {
        "output_sequence_name": "Legacy",
        "songs": [
            {"title": "Track A", "artist": "Artist A"},
            {"title": "Track B", "artist": "Artist B"},
        ],
    }
    target.write_text(json.dumps(legacy), encoding="utf-8")
    loaded_legacy = load_playlist(target)
    assert loaded_legacy.songs[0].audio_overlap is None
    assert loaded_legacy.songs[1].audio_overlap is None

    # Valid roundtrip values (0, 2.75, 30.0)
    pl = PlaylistConfig(
        output_sequence_name="OverlapTest",
        songs=[
            SongItem(title="Track A", artist="Artist A", audio_overlap=0.0),
            SongItem(title="Track B", artist="Artist B", audio_overlap=2.75),
            SongItem(title="Track C", artist="Artist C", audio_overlap=30.0),
        ],
    )
    save_playlist(pl, target)
    loaded = load_playlist(target)
    assert loaded.songs[0].audio_overlap == 0.0
    assert loaded.songs[1].audio_overlap == pytest.approx(2.75)
    assert loaded.songs[2].audio_overlap == 30.0

    # Validation bounds and finiteness
    for bad in (-0.1, 30.1, float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValidationError):
            SongItem(title="Bad", artist="A", audio_overlap=bad)


def test_expand_segments_overlap_duration_clamp_and_midpoint_cut(tmp_path: Path):
    segments_path = json.dumps(str(REMOTION_DIR / "src" / "utils" / "segments.ts"))
    result = _run_ts_check(
        tmp_path,
        f"""
import {{
  expandPlaylistSegments,
  getPlaylistDurationFrames,
}} from {segments_path};

const makeSong = (title: string, extra: Record<string, unknown> = {{}}) => ({{
  title,
  artist: 'Artist',
  album: '',
  netease_id: '',
  youtube_url: '',
  media_source: 'local' as const,
  start: '0:00',
  end: '0:10',
  clips: [],
  file_path: 'raw/' + title + '.mp4',
  audio_path: '',
  normalized_path: '',
  cover_url: '',
  cover_path: '',
  reason: '',
  reason_mode: 'auto' as const,
  reason_timings: [],
  transition_style: 'inherit',
  audio_transition: 'inherit' as const,
  visual_effect: 'mv',
  visual_modifiers: [],
  lyrics_path: '',
  lyrics_offset: 0,
  lyrics_enabled: true,
  beat_path: '',
  bpm: null,
  beat_shift: 0,
  palette: null,
  shadow_boost: 'auto' as const,
  detected_bright: {{}},
  ...extra,
}});

const basePlaylist = {{
  output_sequence_name: 'overlap-math',
  resolution: {{ width: 1920, height: 1080 }},
  fps: 60,
  index_order: 'asc' as const,
  intro: {{ enabled: false, text: '', auto_duration: true, duration: 8, bg_mode: 'black' as const, bg_image: '' }},
  transition: {{
    video_style: 'cross_dissolve',
    video_duration: 0.6,
    audio_duration: 0.8,
    video_beats: null,
    audio_beats: null,
    bass_swap: false,
    audio_style: 'equal_power' as const,
    sfx: 'none' as const,
  }},
}};

// 1) Normal 4s overlap between two 10s songs with 0.6s (36f) cross_dissolve
const plOverlap = {{
  ...basePlaylist,
  songs: [
    makeSong('A'),
    makeSong('B', {{ audio_overlap: 4.0 }}),
  ],
}};
const segsOverlap = expandPlaylistSegments(plOverlap, 60);
const totalOverlap = getPlaylistDurationFrames(plOverlap, 60);

// 2) Excessive 20s overlap clamped to 85% of min(600, 600) = 510 frames
const plClamp = {{
  ...basePlaylist,
  songs: [
    makeSong('A'),
    makeSong('B', {{ audio_overlap: 20.0 }}),
  ],
}};
const segsClamp = expandPlaylistSegments(plClamp, 60);

// 3) Black interlude suppresses overlap
const plBlack = {{
  ...basePlaylist,
  songs: [
    makeSong('A'),
    makeSong('B', {{ audio_overlap: 4.0, incoming_black: {{ duration: 2.0, fade: 0.5, text: '', wake_style: 'none' }} }}),
  ],
}};
const segsBlack = expandPlaylistSegments(plBlack, 60);

// 4) Three-song telescoping with dual overlaps
const plThree = {{
  ...basePlaylist,
  songs: [
    makeSong('A'),
    makeSong('B', {{ audio_overlap: 3.0 }}),
    makeSong('C', {{ audio_overlap: 2.0 }}),
  ],
}};
const segsThree = expandPlaylistSegments(plThree, 60);
const totalThree = getPlaylistDurationFrames(plThree, 60);

console.log(JSON.stringify({{
  segsOverlap,
  totalOverlap,
  segsClamp,
  segsBlack,
  segsThree,
  totalThree,
}}));
""",
    )

    s0, s1 = result["segsOverlap"]
    assert result["totalOverlap"] == 960
    assert s0["overlapAfterFrames"] == 240
    assert s0["stepOverlapFrames"] == 240
    assert s0["transitionAfterFrames"] == 36
    # Overlap [360, 600], midpoint = 480, transStart = 462, transEnd = 498
    assert s0["visualStartFrame"] == 0
    assert s0["visualDurationFrames"] == 498
    assert s1["startFrame"] == 360
    assert s1["visualStartFrame"] == 462
    assert s1["visualDurationFrames"] == 498
    # TransitionSeries total frames telescopes identically
    assert s0["visualDurationFrames"] - s0["transitionAfterFrames"] + s1["visualDurationFrames"] == 960
    # Reveal frame for cross_dissolve (0.4) at transStart=462, T=36 -> 462 + round(14.4) = 476
    assert s0["revealFrame"] == 462 + round(0.4 * 36)

    # 85% clamp
    assert result["segsClamp"][0]["overlapAfterFrames"] == math.floor(600 * 0.85)

    # Black interlude disables overlap
    assert result["segsBlack"][0]["overlapAfterFrames"] == 0
    assert result["segsBlack"][0]["blackAfterFrames"] == 120

    # Three-song telescoping: 600 - 180 + 600 - 120 + 600 = 1500
    t0, t1, t2 = result["segsThree"]
    assert result["totalThree"] == 1500
    ts_total = (
        t0["visualDurationFrames"]
        - t0["transitionAfterFrames"]
        + t1["visualDurationFrames"]
        - t1["transitionAfterFrames"]
        + t2["visualDurationFrames"]
    )
    assert ts_total == 1500
    assert t2["startFrame"] + t2["durationFrames"] == 1500


def test_resolve_audio_junctions_overlap_envelopes_and_hard_overlap(tmp_path: Path):
    segments_path = json.dumps(str(REMOTION_DIR / "src" / "utils" / "segments.ts"))
    audio_layer_path = json.dumps(str(REMOTION_DIR / "src" / "components" / "AudioTransitionLayer.tsx"))
    audio_tx_path = json.dumps(str(REMOTION_DIR / "src" / "utils" / "audioTransitions.ts"))

    result = _run_ts_check(
        tmp_path,
        f"""
import {{ expandPlaylistSegments }} from {segments_path};
import {{
  resolvePlaylistAudioJunctions,
  computeTransitionAudioVolume,
}} from {audio_layer_path};
import {{ computeTransitionAwareVolume }} from {audio_tx_path};

const makeSong = (title: string, extra: Record<string, unknown> = {{}}) => ({{
  song_id: title.toLowerCase(),
  title,
  artist: 'Artist',
  album: '',
  netease_id: '',
  youtube_url: '',
  media_source: 'local' as const,
  start: '0:02',
  end: '0:12',
  clips: [],
  file_path: 'raw/' + title + '.mp4',
  audio_path: '',
  normalized_path: '',
  cover_url: '',
  cover_path: '',
  reason: '',
  reason_mode: 'auto' as const,
  reason_timings: [],
  transition_style: 'inherit',
  audio_transition: 'inherit' as const,
  visual_effect: 'mv',
  visual_modifiers: [],
  lyrics_path: '',
  lyrics_offset: 0,
  lyrics_enabled: true,
  beat_path: '',
  bpm: null,
  beat_shift: 0,
  palette: null,
  shadow_boost: 'auto' as const,
  detected_bright: {{}},
  ...extra,
}});

const basePlaylist = {{
  output_sequence_name: 'overlap-audio',
  resolution: {{ width: 1920, height: 1080 }},
  fps: 60,
  index_order: 'asc' as const,
  intro: {{ enabled: false, text: '', auto_duration: true, duration: 8, bg_mode: 'black' as const, bg_image: '' }},
  transition: {{
    video_style: 'cross_dissolve',
    video_duration: 0.6,
    audio_duration: 0.8,
    video_beats: null,
    audio_beats: null,
    bass_swap: false,
    audio_style: 'equal_power' as const,
    sfx: 'none' as const,
  }},
}};

// Case 1: Default equal-power overlap (4s = 240 frames)
const plDefault = {{
  ...basePlaylist,
  songs: [makeSong('A'), makeSong('B', {{ audio_overlap: 4.0 }})],
}};
const segsDef = expandPlaylistSegments(plDefault, 60);
const resDef = resolvePlaylistAudioJunctions(segsDef, plDefault, 60, null, '/media');
const outJ = resDef.junctions.find(j => j.key === 'overlap-out-0')!;
const inJ = resDef.junctions.find(j => j.key === 'overlap-in-0')!;
const sampleFrames = [0, 60, 120, 180, 239];
const defPowers = sampleFrames.map(f => {{
  const gOut = computeTransitionAudioVolume(outJ, f);
  const gIn = computeTransitionAudioVolume(inJ, f);
  return {{ f, gOut, gIn, power: gOut * gOut + gIn * gIn }};
}});

// Backward-seek determinism check: forward then backward produces identical gains
const seekOrder = [0, 120, 239, 120, 0];
const seekOut = seekOrder.map(f => computeTransitionAudioVolume(outJ, f));
const seekIn = seekOrder.map(f => computeTransitionAudioVolume(inJ, f));

// Dry cue check
const cue0 = resDef.cuesBySegment.get(0)!;
const cue1 = resDef.cuesBySegment.get(1)!;
const dry0Before = computeTransitionAwareVolume(359, segsDef[0].visualDurationFrames, segsDef[0].audioInFrames, segsDef[0].audioOutFrames, cue0);
const dry0AtOverlap = computeTransitionAwareVolume(360, segsDef[0].visualDurationFrames, segsDef[0].audioInFrames, segsDef[0].audioOutFrames, cue0);
const dry1InOverlap = computeTransitionAwareVolume(137, segsDef[1].visualDurationFrames, segsDef[1].audioInFrames, segsDef[1].audioOutFrames, cue1);
const dry1AfterOverlap = computeTransitionAwareVolume(138, segsDef[1].visualDurationFrames, segsDef[1].audioInFrames, segsDef[1].audioOutFrames, cue1);

// Case 2: Custom fade=0 hard overlap (full volume 1.0 on both tracks across entire overlap!)
const plHard = {{
  ...basePlaylist,
  songs: [
    makeSong('A', {{ audio_fade_out: 0 }}),
    makeSong('B', {{ audio_overlap: 4.0, audio_fade_in: 0 }}),
  ],
}};
const segsHard = expandPlaylistSegments(plHard, 60);
const resHard = resolvePlaylistAudioJunctions(segsHard, plHard, 60, null, '/media');
const hardOut = resHard.junctions.find(j => j.key === 'overlap-out-0')!;
const hardIn = resHard.junctions.find(j => j.key === 'overlap-in-0')!;
const hardGains = sampleFrames.map(f => ({{
  f,
  gOut: computeTransitionAudioVolume(hardOut, f),
  gIn: computeTransitionAudioVolume(hardIn, f),
}}));

// Case 3: Custom partial fades (out=1s=60f, in=1.5s=90f inside 4s=240f overlap)
const plPartial = {{
  ...basePlaylist,
  songs: [
    makeSong('A', {{ audio_fade_out: 1.0 }}),
    makeSong('B', {{ audio_overlap: 4.0, audio_fade_in: 1.5 }}),
  ],
}};
const segsPartial = expandPlaylistSegments(plPartial, 60);
const resPartial = resolvePlaylistAudioJunctions(segsPartial, plPartial, 60, null, '/media');
const partOut = resPartial.junctions.find(j => j.key === 'overlap-out-0')!;
const partIn = resPartial.junctions.find(j => j.key === 'overlap-in-0')!;
const partialCheck = {{
  outAt100: computeTransitionAudioVolume(partOut, 100), // still 1.0 (remaining=139 >= 60)
  outAt210: computeTransitionAudioVolume(partOut, 210), // fading (remaining=29 < 60)
  inAt45: computeTransitionAudioVolume(partIn, 45),     // fading (45 < 90)
  inAt100: computeTransitionAudioVolume(partIn, 100),   // full 1.0 (100 >= 90)
}};

console.log(JSON.stringify({{
  outJ,
  inJ,
  cue0,
  cue1,
  defPowers,
  seekOut,
  seekIn,
  dry0Before,
  dry0AtOverlap,
  dry1InOverlap,
  dry1AfterOverlap,
  hardGains,
  partialCheck,
}}));
""",
    )

    assert result["outJ"]["from"] == 360
    assert result["outJ"]["durationInFrames"] == 240
    # Song A clip starts at 0:02 (120f), overlap starts at 360f -> sourceStart = 480f
    assert result["outJ"]["sourceStart"] == 480
    assert result["inJ"]["from"] == 360
    assert result["inJ"]["durationInFrames"] == 240
    # Song B clip starts at 0:02 (120f) -> sourceStart = 120f
    assert result["inJ"]["sourceStart"] == 120

    # Dry audio mutes cleanly at overlap boundaries
    assert result["dry0Before"] == pytest.approx(1.0)
    assert result["dry0AtOverlap"] == 0.0
    assert result["dry1InOverlap"] == 0.0
    assert result["dry1AfterOverlap"] == pytest.approx(1.0)

    # Equal-power crossfade across the entire overlap
    for pt in result["defPowers"]:
        assert pt["power"] == pytest.approx(1.0, abs=0.02)

    # Backward-seek determinism
    assert result["seekOut"][0] == result["seekOut"][4]
    assert result["seekOut"][1] == result["seekOut"][3]
    assert result["seekIn"][0] == result["seekIn"][4]
    assert result["seekIn"][1] == result["seekIn"][3]

    # Custom fade=0 -> full volume 1.0 hard overlap on both tracks
    for pt in result["hardGains"]:
        assert pt["gOut"] == 1.0
        assert pt["gIn"] == 1.0

    # Partial custom fades
    pc = result["partialCheck"]
    assert pc["outAt100"] == 1.0
    assert 0.0 < pc["outAt210"] < 1.0
    assert 0.0 < pc["inAt45"] < 1.0
    assert pc["inAt100"] == 1.0


def test_backend_audio_transitions_skips_overlap_junction(tmp_path: Path):
    (tmp_path / "raw").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(FIXTURE_MEDIA_DIR / "project-review.mp4", tmp_path / "raw" / "a.mp4")
    shutil.copyfile(FIXTURE_MEDIA_DIR / "project-review.mp4", tmp_path / "raw" / "b.mp4")
    pl = PlaylistConfig(
        transition=TransitionConfig(audio_style="equal_power", audio_duration=0.8),
        songs=[
            SongItem(title="A", artist="Art", start="0:01", end="0:04", file_path="raw/a.mp4"),
            SongItem(title="B", artist="Art", start="0:01", end="0:04", file_path="raw/b.mp4", audio_overlap=1.5),
        ],
    )
    res = audio_transitions.render_playlist_audio_transitions(pl, tmp_path, force=True)
    assert res["status"] == "ok"
    assert res["rendered"] == 0
    assert res["total_assets"] == 0
