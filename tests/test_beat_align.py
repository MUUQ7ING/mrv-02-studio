import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest


BASE_PATH = Path(__file__).resolve().parent.parent
REMOTION_DIR = BASE_PATH / "remotion"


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
    entry.write_text(ts_source, encoding="utf-8")

    build = subprocess.run(
        [
            str(esbuild),
            str(entry),
            "--bundle",
            "--format=esm",
            "--platform=node",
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


def test_beat_align_transition_frames_and_reveal_table(tmp_path: Path):
    beat_align_path = json.dumps(str(REMOTION_DIR / "src" / "utils" / "beatAlign.ts"))
    result = _run_ts_check(
        tmp_path,
        f"""
import {{
  REVEAL,
  transitionFrames,
  audioTransitionFrames,
  innerClipTransitionFrames,
}} from {beat_align_path};

const makePlaylist = (transition: Record<string, unknown>) => ({{
  output_sequence_name: 'test',
  resolution: {{ width: 1920, height: 1080 }},
  fps: 60,
  intro: {{ enabled: false, text: '', auto_duration: true, duration: 8, bg_mode: 'black', bg_image: '' }},
  transition: {{
    video_style: 'cross_dissolve',
    video_duration: 0.6,
    audio_duration: 0.8,
    video_beats: null,
    audio_beats: null,
    bass_swap: false,
    sfx: 'none',
    ...transition,
  }},
  songs: [],
}}) as any;

const song120 = {{ bpm: 120 }} as any;
const song150 = {{ bpm: 150 }} as any;
const songNoBpm = {{ bpm: null }} as any;

const out = {{
  reveal: REVEAL,
  beat2_120: transitionFrames(makePlaylist({{ video_beats: 2 }}), song120, 60),
  beat1_5_150: transitionFrames(makePlaylist({{ video_beats: 1.5 }}), song150, 60),
  fallbackNoBeats: transitionFrames(makePlaylist({{ video_beats: null, video_duration: 0.6 }}), song120, 60),
  fallbackNoBpm: transitionFrames(makePlaylist({{ video_beats: 2, video_duration: 0.6 }}), songNoBpm, 60),
  audioBeat2_120: audioTransitionFrames(makePlaylist({{ audio_beats: 2 }}), song120, 60),
  audioFallback: audioTransitionFrames(makePlaylist({{ audio_beats: null, audio_duration: 0.8 }}), song120, 60),
  innerBeat: innerClipTransitionFrames(makePlaylist({{ video_beats: 2 }}), song120, 60),
  innerFallback: innerClipTransitionFrames(makePlaylist({{ video_beats: null }}), song120, 60),
}};
console.log(JSON.stringify(out));
""",
    )

    reveal = result["reveal"]
    expected_reveal = {
        "wipe": 0.05,
        "slide": 0.05,
        "curtain_split": 0.1,
        "blur_slide": 0.35,
        "cross_dissolve": 0.4,
        "zoom_blur": 0.4,
        "cross_zoom": 0.5,
        "whip_pan": 0.5,
        "flash_white": 0.5,
        "flip": 0.5,
        "dip_to_black": 0.55,
        "light_leak": 0.45,
        "light_leak_warm": 0.45,
        "light_leak_cool": 0.45,
        "none": 0,
        "lyric_glow": 0,
    }
    for style, ratio in expected_reveal.items():
        assert reveal[style] == pytest.approx(ratio)

    assert result["beat2_120"] == 60  # 2 * 60 / 120 * 60 = 60 frames
    assert result["beat1_5_150"] == 36  # 1.5 * 60 / 150 * 60 = 36 frames
    assert result["fallbackNoBeats"] == 36  # 0.6 * 60
    assert result["fallbackNoBpm"] == 36  # 0.6 * 60
    assert result["audioBeat2_120"] == 60
    assert result["audioFallback"] == 48  # 0.8 * 60
    assert result["innerBeat"] == 30  # min(2, 1) * 60 / 120 * 60 = 30 frames
    assert result["innerFallback"] == 21  # round(0.35 * 60)


def test_align_junction_math_and_phrase_weighting(tmp_path: Path):
    beat_align_path = json.dumps(str(REMOTION_DIR / "src" / "utils" / "beatAlign.ts"))
    result = _run_ts_check(
        tmp_path,
        f"""
import {{ alignJunction, snapTimeToBeat, REVEAL }} from {beat_align_path};

const makeMap = (bpm: number, downbeats: number[], phrases: number[], duration = 60) => ({{
  version: 1,
  source: 'audio/test.m4a',
  source_mtime_ns: 0,
  source_size: 0,
  duration,
  bpm,
  bpm_confidence: 0.95,
  beats: downbeats,
  downbeats,
  beats_per_bar: 4,
  strength: downbeats.map(() => 0.8),
  phrases,
  bar_energy: downbeats.map(() => 0.5),
  drops: [],
  breaks: [],
  highlights: [],
  key: null,
}}) as any;

// 120 BPM => 1 bar = 2.0s, search window ±2 bars = ±4.0s
const mapA = makeMap(120, [2, 4, 6, 8, 10, 12, 14, 16, 18, 20], [4, 12, 20]);
const mapB = makeMap(120, [1, 3, 5, 7, 9, 11, 13, 15], [5, 13]);

// Case 1: cross_dissolve (r = 0.4), D = 60 frames @ 60fps => D_sec = 1.0s
// clipA.end = 12.7 -> targetRevealA = 12.7 - 0.6 = 12.1 -> snaps to phrase 12.0 -> aEnd = 12.0 + 0.6 = 12.6
// clipB.start = 4.5 -> targetRevealB = 4.5 + 0.4 = 4.9 -> snaps to phrase 5.0 -> bStart = 5.0 - 0.4 = 4.6
const exact = alignJunction(
  {{ start: '0:02', end: '0:12.7' }},
  {{ start: '0:04.5', end: '0:20' }},
  mapA,
  mapB,
  'cross_dissolve',
  60,
  60,
);

// Case 2: phrase weighting x2
// targetRevealA = 10.0 - 0.5 = 9.5 (whip_pan r = 0.5, D = 60 @ 60fps)
// downbeat at 9.0 (dist 0.5, eff 0.5) vs phrase at 10.3 (dist 0.8, eff 0.4) -> phrase 10.3 must win!
const phraseMap = makeMap(120, [5.0, 7.0, 9.0, 10.3, 13.0], [10.3]);
const phraseWins = alignJunction(
  {{ start: '0:00', end: '0:10.0' }},
  {{ start: '0:00', end: '0:15.0' }},
  phraseMap,
  null,
  'whip_pan',
  60,
  60,
);

// When phrase is too far (11.1, dist 1.6 -> eff 0.8 > 0.5), closer downbeat 9.0 wins
const downbeatWinsMap = makeMap(120, [5.0, 7.0, 9.0, 11.1, 13.0], [11.1]);
const downbeatWins = alignJunction(
  {{ start: '0:00', end: '0:10.0' }},
  {{ start: '0:00', end: '0:15.0' }},
  downbeatWinsMap,
  null,
  'whip_pan',
  60,
  60,
);

// Case 3: snapTimeToBeat
const snappedInTol = snapTimeToBeat(11.92, mapA, 0.25);
const unsnappedOutTol = snapTimeToBeat(11.2, mapA, 0.25);

console.log(JSON.stringify({{
  exact,
  phraseWins,
  downbeatWins,
  snappedInTol,
  unsnappedOutTol,
  rCross: REVEAL.cross_dissolve,
}}));
""",
    )

    assert result["exact"]["aEnd"] == pytest.approx(12.6, abs=1e-3)
    assert result["exact"]["bStart"] == pytest.approx(4.6, abs=1e-3)
    # Reveal check: A's reveal is aEnd - (1 - 0.4) * 1.0 = 12.0; B's reveal is bStart + 0.4 * 1.0 = 5.0
    assert result["exact"]["aEnd"] - (1 - result["rCross"]) * 1.0 == pytest.approx(12.0, abs=1e-3)
    assert result["exact"]["bStart"] + result["rCross"] * 1.0 == pytest.approx(5.0, abs=1e-3)

    # Phrase boundary at 10.3 wins -> aEnd = 10.3 + 0.5 = 10.8
    assert result["phraseWins"]["aEnd"] == pytest.approx(10.8, abs=1e-3)
    # Closer downbeat at 9.0 wins -> aEnd = 9.0 + 0.5 = 9.5
    assert result["downbeatWins"]["aEnd"] == pytest.approx(9.5, abs=1e-3)

    assert result["snappedInTol"] == pytest.approx(12.0, abs=1e-3)
    assert result["unsnappedOutTol"] == pytest.approx(11.2, abs=1e-3)


def test_segments_beat_quantized_duration_and_reveal_metadata(tmp_path: Path):
    segments_path = json.dumps(str(REMOTION_DIR / "src" / "utils" / "segments.ts"))
    result = _run_ts_check(
        tmp_path,
        f"""
import {{
  expandPlaylistSegments,
  getPlaylistDurationFrames,
}} from {segments_path};

const playlist = {{
  output_sequence_name: 'beat-quantized',
  resolution: {{ width: 1920, height: 1080 }},
  fps: 60,
  intro: {{ enabled: false, text: '', auto_duration: true, duration: 8, bg_mode: 'black', bg_image: '' }},
  transition: {{
    video_style: 'whip_pan',
    video_duration: 0.6,
    audio_duration: 0.8,
    video_beats: 2,
    audio_beats: 4,
    bass_swap: false,
    sfx: 'none',
  }},
  songs: [
    {{
      title: 'Song A',
      artist: 'Artist A',
      album: '',
      netease_id: '1',
      youtube_url: '',
      media_source: 'local',
      start: '0:00',
      end: '0:10',
      clips: [],
      file_path: 'raw/a.mp4',
      audio_path: '',
      normalized_path: '',
      cover_url: '',
      cover_path: '',
      reason: '',
      reason_mode: 'auto',
      reason_timings: [],
      transition_style: 'inherit',
      visual_effect: 'mv',
      visual_modifiers: [],
      lyrics_path: '',
      lyrics_offset: 0,
      lyrics_enabled: true,
      beat_path: '',
      bpm: 120,
      beat_shift: 0,
      palette: null,
      shadow_boost: 'auto',
      detected_bright: {{}},
    }},
    {{
      title: 'Song B',
      artist: 'Artist B',
      album: '',
      netease_id: '2',
      youtube_url: '',
      media_source: 'local',
      start: '0:00',
      end: '0:08',
      clips: [
        {{ start: '0:00', end: '0:04', reason: '', reason_mode: 'auto', reason_timings: [] }},
        {{ start: '0:06', end: '0:10', reason: '', reason_mode: 'auto', reason_timings: [] }},
      ],
      file_path: 'raw/b.mp4',
      audio_path: '',
      normalized_path: '',
      cover_url: '',
      cover_path: '',
      reason: '',
      reason_mode: 'auto',
      reason_timings: [],
      transition_style: 'inherit',
      visual_effect: 'mv',
      visual_modifiers: [],
      lyrics_path: '',
      lyrics_offset: 0,
      lyrics_enabled: true,
      beat_path: '',
      bpm: 150,
      beat_shift: 0,
      palette: null,
      shadow_boost: 'auto',
      detected_bright: {{}},
    }},
    {{
      title: 'Song C',
      artist: 'Artist C',
      album: '',
      netease_id: '3',
      youtube_url: '',
      media_source: 'local',
      start: '0:00',
      end: '0:05',
      clips: [],
      file_path: 'raw/c.mp4',
      audio_path: '',
      normalized_path: '',
      cover_url: '',
      cover_path: '',
      reason: '',
      reason_mode: 'auto',
      reason_timings: [],
      transition_style: 'cross_dissolve',
      visual_effect: 'mv',
      visual_modifiers: [],
      lyrics_path: '',
      lyrics_offset: 0,
      lyrics_enabled: true,
      beat_path: '',
      bpm: null,
      beat_shift: 0,
      palette: null,
      shadow_boost: 'auto',
      detected_bright: {{}},
    }},
  ],
}} as any;

const segments = expandPlaylistSegments(playlist, 60);
const totalFrames = getPlaylistDurationFrames(playlist, 60);
console.log(JSON.stringify({{
  totalFrames,
  segments: segments.map((s) => ({{
    title: s.song.title,
    clipIndex: s.clipIndex,
    startFrame: s.startFrame,
    durationFrames: s.durationFrames,
    transitionAfterStyle: s.transitionAfterStyle,
    transitionAfterFrames: s.transitionAfterFrames,
    audioInFrames: s.audioInFrames,
    audioOutFrames: s.audioOutFrames,
    revealFrame: s.revealFrame,
    isBeatMode: s.isBeatMode,
    outgoingBpm: s.outgoingBpm,
  }})),
}}));
""",
    )

    segs = result["segments"]
    assert len(segs) == 4

    # Seg 0 (Song A, 10s = 600f, bpm 120):
    # video_beats = 2 => 2 * 60 / 120 * 60 = 60f, audio_beats = 4 => 120f
    # whip_pan r = 0.5 => revealFrame = 0 + 600 - 60 + round(0.5 * 60) = 570
    assert segs[0]["startFrame"] == 0
    assert segs[0]["durationFrames"] == 600
    assert segs[0]["transitionAfterFrames"] == 60
    assert segs[0]["audioOutFrames"] == 120
    assert segs[0]["revealFrame"] == 570
    assert segs[0]["isBeatMode"] is True
    assert segs[0]["outgoingBpm"] == 120

    # Seg 1 (Song B clip 0, 4s = 240f, bpm 150):
    # starts at 600 - 60 = 540
    # inner clip transition: min(2, 1) * 60 / 150 * 60 = 24f (cross_dissolve r = 0.4)
    # revealFrame = 540 + 240 - 24 + round(0.4 * 24) = 756 + 10 = 766
    assert segs[1]["startFrame"] == 540
    assert segs[1]["durationFrames"] == 240
    assert segs[1]["transitionAfterFrames"] == 24
    assert segs[1]["audioInFrames"] == 120  # outgoing song A's audio_beats
    assert segs[1]["audioOutFrames"] == 24
    assert segs[1]["revealFrame"] == 766
    assert segs[1]["isBeatMode"] is True

    # Seg 2 (Song B clip 1, 4s = 240f, bpm 150):
    # starts at 540 + 240 - 24 = 756
    # cross-song to Song C (cross_dissolve r = 0.4): 2 * 60 / 150 * 60 = 48f
    # revealFrame = 756 + 240 - 48 + round(0.4 * 48) = 948 + 19 = 967
    assert segs[2]["startFrame"] == 756
    assert segs[2]["durationFrames"] == 240
    assert segs[2]["transitionAfterFrames"] == 48
    assert segs[2]["audioOutFrames"] == 96  # 4 * 60 / 150 * 60 = 96f
    assert segs[2]["revealFrame"] == 967
    assert segs[2]["isBeatMode"] is True

    # Seg 3 (Song C, 5s = 300f, bpm null):
    # starts at 756 + 240 - 48 = 948
    assert segs[3]["startFrame"] == 948
    assert segs[3]["durationFrames"] == 300
    assert segs[3]["transitionAfterFrames"] == 0
    assert segs[3]["revealFrame"] is None
    assert segs[3]["isBeatMode"] is False
    assert segs[3]["outgoingBpm"] is None

    # Total duration: 600 - 60 + 240 - 24 + 240 - 48 + 300 = 1248
    assert result["totalFrames"] == 1248


def test_beat_align_determinism():
    src = (REMOTION_DIR / "src" / "utils" / "beatAlign.ts").read_text(encoding="utf-8")
    assert "Math.random" not in src
    assert "Date.now" not in src


def test_audio_crossfade_duration_is_independent_of_video(tmp_path: Path):
    src = REMOTION_DIR / "src"
    segments = json.dumps(str(src / "utils/segments.ts"))
    transitions = json.dumps(str(src / "utils/audioTransitions.ts"))
    layer = json.dumps(str(src / "components/AudioTransitionLayer.tsx"))
    result = _run_ts_check(
        tmp_path,
        f"""
import {{ expandPlaylistSegments }} from {segments};
import {{ resolvePlaylistAudioJunctions }} from {layer};
import {{ computeTransitionAwareVolume }} from {transitions};

function timing(style: string, videoSecs: number, audioSecs: number) {{
  const playlist = {{
    transition: {{ video_style: style, video_duration: videoSecs, audio_duration: audioSecs }},
    songs: [{{ start: '0:00', end: '0:03' }}, {{ start: '0:02', end: '0:05', audio_path: 'b.wav' }}],
  }};
  const segments = expandPlaylistSegments(playlist, 60);
  const {{ junctions, cuesBySegment }} = resolvePlaylistAudioJunctions(segments, playlist, 60, null, '/media');
  const cut = segments[1].startFrame;
  const volume = (index: number, time: number) => {{
    const segment = segments[index];
    return computeTransitionAwareVolume(
      time + cut - segment.startFrame,
      segment.durationFrames, segment.audioInFrames, segment.audioOutFrames, cuesBySegment.get(index)!,
    );
  }};
  return {{
    videoFrames: segments[0].transitionAfterFrames,
    audioFrames: junctions[0]?.durationInFrames ?? 0,
    beforeCut: cut - (junctions[0]?.from ?? cut),
    sourceStart: junctions[0]?.sourceStart,
    midway: volume(0, -24),
    atCut: [volume(0, 0), volume(1, 0)],
  }};
}}
console.log(JSON.stringify({{
  dissolve: timing('cross_dissolve', 0.6, 0.8),
  longDissolve: timing('cross_dissolve', 1.2, 0.8),
  lightLeak: timing('light_leak', 0.6, 0.8),
  shortAudio: timing('cross_dissolve', 0.6, 0.2),
  noAudio: timing('cross_dissolve', 0.6, 0),
}}));
""",
    )
    for style, frames in [("dissolve", 36), ("longDissolve", 72), ("lightLeak", 0)]:
        assert result[style] == {
            "videoFrames": frames, "audioFrames": 48, "beforeCut": 48,
            "sourceStart": 72, "midway": pytest.approx(2**-0.5), "atCut": [0, 1],
        }
    assert result["shortAudio"]["videoFrames"] == result["noAudio"]["videoFrames"] == 36
    assert result["shortAudio"]["audioFrames"] == 12
    assert result["noAudio"]["audioFrames"] == 0
