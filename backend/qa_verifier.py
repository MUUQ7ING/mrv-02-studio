"""In-memory deterministic QA verifier and beat-alignment auto-snapper (<20ms, zero Remotion)."""

from __future__ import annotations

import copy
import json
import math
import re
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Optional

from pydantic import ValidationError

from backend import audio_transitions as audio_trans_mod
from backend.schema import PlaylistConfig
from backend.settings import settings

# Keep in sync with remotion/src/utils/beatAlign.ts and scripts/qa_junctions.py
REVEAL: dict[str, float] = {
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
    "light_leak_neon": 0.45,
    "light_leak_warm": 0.45,
    "light_leak_cool": 0.45,
    "color_flood": 0.55,
    "cover_match": 0.6,
    "title_mask": 0.3,
    "none": 0.0,
    "lyric_glow": 0.0,
}

VALID_VISUAL_EFFECTS: tuple[str, ...] = ("mv", "cover", "lyric_stage", "fluid")
FLUID_CONFLICT_MODIFIERS: frozenset[str] = frozenset({
    "beat_pulse",
    "float_3d",
    "vinyl_sleeve",
})
VALID_VISUAL_MODIFIERS: tuple[str, ...] = (
    "beat_pulse",
    "float_3d",
    "glitch",
    "retro_crt",
    "vinyl_sleeve",
    "spectrum_terrain",
    "background_particles",
    "flow_lyrics",
    "waveform_aura",
    "cyber_hud",
    "grid_background",
    "radial_spectrum",
    "led_vu_matrix",
    "neon_ribbons",
)
AUDIO_VIZ_MODIFIERS: frozenset[str] = frozenset({
    "spectrum_terrain",
    "waveform_aura",
    "cyber_hud",
    "radial_spectrum",
    "led_vu_matrix",
    "neon_ribbons",
})
BANNED_COPY_PHRASES: tuple[str, ...] = (
    "作为AI",
    "作为一个AI",
    "As an AI",
    "一首非常好听的歌",
    "强烈推荐大家去听",
    "绝对不容错过的一首神曲",
    "TODO",
    "FIXME",
)

DEFAULT_VIDEO_TRANSITION_SECS = 0.6
DEFAULT_INNER_CLIP_SECS = 0.35
MIN_CLIP_DURATION_SECS = 1.0
PHRASE_MATCH_TOLERANCE_SECS = 0.05
_QUOTED_LYRIC_RE = re.compile(r"[「“\"]([^「」“”\"\n]{6,60})[」”\"]")


def parse_time(raw: Any) -> float:
    if isinstance(raw, (int, float)):
        val = float(raw)
        return val if math.isfinite(val) else 0.0
    s = str(raw or "").strip()
    if not s:
        return 0.0
    sign = -1.0 if s.startswith("-") else 1.0
    if sign < 0:
        s = s[1:].strip()
    parts = s.split(":")
    try:
        if len(parts) == 3:
            total = int(parts[0]) * 3600 + int(parts[1]) * 60 + float(parts[2])
        elif len(parts) == 2:
            total = int(parts[0]) * 60 + float(parts[1])
        else:
            total = float(s)
        return sign * total if math.isfinite(total) else 0.0
    except ValueError:
        return 0.0


def format_time(seconds: float) -> str:
    clamped = max(0.0, round(float(seconds), 3))
    mins = int(clamped // 60)
    rem = round(clamped - mins * 60, 3)
    if rem >= 60.0:
        mins += 1
        rem = 0.0
    if abs(rem - round(rem)) < 1e-6:
        return f"{mins}:{int(round(rem)):02d}"
    rem_str = f"{rem:06.3f}".rstrip("0").rstrip(".")
    if "." in rem_str and len(rem_str.split(".")[0]) == 1:
        rem_str = "0" + rem_str
    return f"{mins}:{rem_str}"


def get_reveal_ratio(style: str) -> float:
    return REVEAL.get(style, 0.4)


def _is_valid_bpm(bpm: Any) -> bool:
    return isinstance(bpm, (int, float)) and math.isfinite(float(bpm)) and float(bpm) > 0.0


def resolve_incoming_style(song: dict[str, Any], playlist: dict[str, Any]) -> str:
    style = song.get("transition_style")
    if style and style != "inherit":
        return str(style)
    trans = playlist.get("transition") or {}
    return str(trans.get("video_style") or "cross_dissolve")


def transition_frames(playlist: dict[str, Any], outgoing_song: dict[str, Any], fps: int) -> int:
    safe_fps = max(1, fps)
    trans = playlist.get("transition") or {}
    video_beats = trans.get("video_beats")
    bpm = outgoing_song.get("bpm")
    if (
        isinstance(video_beats, (int, float))
        and math.isfinite(float(video_beats))
        and float(video_beats) > 0.0
        and _is_valid_bpm(bpm)
    ):
        return max(1, round(((float(video_beats) * 60.0) / float(bpm)) * safe_fps))
    secs = max(0.0, float(trans.get("video_duration", DEFAULT_VIDEO_TRANSITION_SECS)))
    return round(secs * safe_fps)


def inner_clip_transition_frames(
    playlist: dict[str, Any], outgoing_song: dict[str, Any], fps: int
) -> int:
    safe_fps = max(1, fps)
    trans = playlist.get("transition") or {}
    video_beats = trans.get("video_beats")
    bpm = outgoing_song.get("bpm")
    if (
        isinstance(video_beats, (int, float))
        and math.isfinite(float(video_beats))
        and float(video_beats) > 0.0
        and _is_valid_bpm(bpm)
    ):
        inner_beats = min(float(video_beats), 1.0)
        return max(1, round(((inner_beats * 60.0) / float(bpm)) * safe_fps))
    return round(DEFAULT_INNER_CLIP_SECS * safe_fps)


def _resolve_beatmap(
    song: dict[str, Any],
    base_dir: Optional[Path],
    beatmaps_by_song_id: Optional[dict[str, dict[str, Any]]] = None,
) -> Optional[dict[str, Any]]:
    sid = str(song.get("song_id") or "").strip()
    if beatmaps_by_song_id and sid and sid in beatmaps_by_song_id:
        return beatmaps_by_song_id[sid]
    beat_path = str(song.get("beat_path") or "").strip()
    if not beat_path:
        return None
    root = base_dir or settings.base_dir
    candidate = Path(beat_path)
    if not candidate.is_absolute():
        candidate = root / candidate
    if not candidate.is_file():
        return None
    try:
        data = json.loads(candidate.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def _nearest_downbeat_delta_frames(
    source_sec: float, beatmap: Optional[dict[str, Any]], fps: int
) -> Optional[int]:
    if not beatmap:
        return None
    candidates = beatmap.get("downbeats") or beatmap.get("beats") or []
    valid = [float(t) for t in candidates if isinstance(t, (int, float)) and math.isfinite(float(t))]
    if not valid:
        return None
    nearest = min(valid, key=lambda t: abs(t - source_sec))
    return int(round((source_sec - nearest) * fps))


@dataclass
class JunctionInfo:
    index: int
    song_a_index: int
    song_b_index: int
    song_a_id: str
    song_b_id: str
    song_a_title: str
    song_b_title: str
    style: str
    reveal_ratio: float
    transition_frames: int
    reveal_frame: int
    delta_a_frames: Optional[int]
    delta_b_frames: Optional[int]
    a_duration_sec: float
    b_duration_sec: float
    overlap_frames: int = 0
    step_overlap_frames: int = 0


@dataclass
class QaViolation:
    code: str
    message: str
    song_id: str = ""
    junction_index: Optional[int] = None
    auto_fixable: bool = False


@dataclass
class QaVerificationReport:
    passed: bool
    schema_valid: bool
    max_beat_delta_frames: int
    total_duration_sec: float
    junctions: list[dict[str, Any]] = field(default_factory=list)
    violations: list[dict[str, Any]] = field(default_factory=list)
    harmonic_metrics: dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _parse_overlap_frames(
    raw_overlap: Any,
    dur_a_frames: int,
    dur_b_frames: int,
    fps: int,
) -> int:
    if isinstance(raw_overlap, bool) or not isinstance(raw_overlap, (int, float)):
        return 0
    val = float(raw_overlap)
    if not math.isfinite(val) or val <= 0.0:
        return 0
    max_overlap = math.floor(min(dur_a_frames, dur_b_frames) * 0.85)
    return max(0, min(round(val * fps), max_overlap))


def compute_junctions(
    playlist: dict[str, Any],
    *,
    fps: Optional[int] = None,
    base_dir: Optional[Path] = None,
    beatmaps_by_song_id: Optional[dict[str, dict[str, Any]]] = None,
) -> tuple[list[JunctionInfo], int]:
    """Compute segment timeline and per-junction reveal beat deltas strictly in memory."""
    eff_fps = max(1, int(fps or playlist.get("fps") or 60))
    songs = playlist.get("songs") or []

    flat: list[dict[str, Any]] = []
    for song_idx, song in enumerate(songs):
        clips = song.get("clips") or []
        if not clips:
            clips = [{"start": song.get("start", "0:00"), "end": song.get("end", "0:30")}]
        for clip_idx, clip in enumerate(clips):
            start_s = parse_time(clip.get("start"))
            end_s = parse_time(clip.get("end"))
            secs = max(MIN_CLIP_DURATION_SECS, end_s - start_s)
            flat.append(
                {
                    "song": song,
                    "song_index": song_idx,
                    "clip_index": clip_idx,
                    "clip": clip,
                    "clip_start_sec": start_s,
                    "clip_end_sec": end_s,
                    "clip_dur_sec": max(0.0, end_s - start_s),
                    "duration_frames": max(eff_fps, round(secs * eff_fps)),
                }
            )

    beatmap_cache: dict[int, Optional[dict[str, Any]]] = {}

    def get_bm(song_idx: int, song: dict[str, Any]) -> Optional[dict[str, Any]]:
        if song_idx not in beatmap_cache:
            beatmap_cache[song_idx] = _resolve_beatmap(song, base_dir, beatmaps_by_song_id)
        return beatmap_cache[song_idx]

    cursor = 0
    prev_step_overlap = 0
    junctions: list[JunctionInfo] = []
    for idx, item in enumerate(flat):
        start_frame = cursor
        dur = item["duration_frames"]
        nxt = flat[idx + 1] if idx + 1 < len(flat) else None

        if nxt is None:
            cursor += dur
            continue

        song_a = item["song"]
        song_b = nxt["song"]
        black_frames = 0
        trans_frames = 0
        overlap_after_frames = 0
        step_overlap_frames = 0
        style = "none"

        if nxt["song_index"] == item["song_index"]:
            style = "cross_dissolve"
            trans_frames = inner_clip_transition_frames(playlist, song_a, eff_fps)
            overlap_after_frames = _parse_overlap_frames(
                nxt["clip"].get("audio_overlap"), dur, nxt["duration_frames"], eff_fps
            )
            step_overlap_frames = max(overlap_after_frames, trans_frames)
        else:
            incoming_black = song_b.get("incoming_black") or {}
            black_dur = float(incoming_black.get("duration") or 0.0)
            if black_dur > 0.0:
                black_frames = max(1, round(black_dur * eff_fps))
            else:
                overlap_after_frames = _parse_overlap_frames(
                    song_b.get("audio_overlap"), dur, nxt["duration_frames"], eff_fps
                )
                style = resolve_incoming_style(song_b, playlist)
                v_frames = transition_frames(playlist, song_a, eff_fps)
                if style in ("light_leak", "light_leak_neon", "none", "lyric_glow"):
                    trans_frames = 0
                    step_overlap_frames = overlap_after_frames
                else:
                    trans_frames = v_frames
                    step_overlap_frames = max(overlap_after_frames, trans_frames)

        if black_frames == 0 and overlap_after_frames > 0:
            # Mirror segments.ts: prevent incoming and outgoing overlaps on the same segment from colliding.
            room_after_prev = max(0, dur - prev_step_overlap)
            if overlap_after_frames > room_after_prev:
                overlap_after_frames = room_after_prev
            step_overlap_frames = max(overlap_after_frames, trans_frames)

        if black_frames == 0:
            r = get_reveal_ratio(style)
            if overlap_after_frames > 0:
                overlap_start = start_frame + dur - step_overlap_frames
                midpoint = overlap_start + (step_overlap_frames // 2)
                trans_start = midpoint - (trans_frames // 2)
                if trans_frames > 0:
                    reveal_frame = trans_start + round(r * trans_frames)
                else:
                    reveal_frame = midpoint
            else:
                if trans_frames > 0:
                    reveal_frame = start_frame + dur - trans_frames + round(r * trans_frames)
                else:
                    reveal_frame = start_frame + dur

            next_start_frame = start_frame + dur - step_overlap_frames
            a_src_sec = item["clip_start_sec"] + (reveal_frame - start_frame) / eff_fps
            b_src_sec = nxt["clip_start_sec"] + (reveal_frame - next_start_frame) / eff_fps

            delta_a = _nearest_downbeat_delta_frames(
                a_src_sec, get_bm(item["song_index"], song_a), eff_fps
            )
            delta_b = _nearest_downbeat_delta_frames(
                b_src_sec, get_bm(nxt["song_index"], song_b), eff_fps
            )

            junctions.append(
                JunctionInfo(
                    index=len(junctions),
                    song_a_index=item["song_index"],
                    song_b_index=nxt["song_index"],
                    song_a_id=str(song_a.get("song_id") or ""),
                    song_b_id=str(song_b.get("song_id") or ""),
                    song_a_title=str(song_a.get("title") or f"Track {item['song_index'] + 1}"),
                    song_b_title=str(song_b.get("title") or f"Track {nxt['song_index'] + 1}"),
                    style=style,
                    reveal_ratio=r,
                    transition_frames=trans_frames,
                    reveal_frame=reveal_frame,
                    delta_a_frames=delta_a,
                    delta_b_frames=delta_b,
                    a_duration_sec=round(item["clip_dur_sec"], 3),
                    b_duration_sec=round(nxt["clip_dur_sec"], 3),
                    overlap_frames=overlap_after_frames,
                    step_overlap_frames=step_overlap_frames,
                )
            )

        prev_step_overlap = step_overlap_frames if black_frames == 0 else 0
        cursor += dur - step_overlap_frames + black_frames

    return junctions, max(eff_fps, cursor)


def _collect_downbeat_candidates(beatmap: dict[str, Any]) -> list[tuple[float, bool]]:
    phrases = [
        float(p)
        for p in (beatmap.get("phrases") or [])
        if isinstance(p, (int, float)) and math.isfinite(float(p))
    ]
    raw_base = beatmap.get("downbeats") or beatmap.get("beats") or []
    base = [
        float(t)
        for t in raw_base
        if isinstance(t, (int, float)) and math.isfinite(float(t))
    ]

    def _is_phrase(t: float) -> bool:
        return any(abs(p - t) <= PHRASE_MATCH_TOLERANCE_SECS for p in phrases)

    out: list[tuple[float, bool]] = [(t, _is_phrase(t)) for t in base]
    for p in phrases:
        if not any(abs(t - p) <= PHRASE_MATCH_TOLERANCE_SECS for t, _ in out):
            out.append((p, True))
    return out


def _find_best_snap(
    target_sec: float,
    beatmap: Optional[dict[str, Any]],
    window_sec: float,
    to_result,
    min_result: float,
    max_result: float,
) -> Optional[float]:
    if not beatmap:
        return None
    candidates = _collect_downbeat_candidates(beatmap)
    if not candidates:
        return None

    best_res: Optional[float] = None
    best_score = float("inf")
    best_dist = float("inf")
    for cand_t, is_phrase in candidates:
        dist = abs(cand_t - target_sec)
        if dist > window_sec + 1e-9:
            continue
        res = float(to_result(cand_t))
        if res < min_result - 1e-9 or res > max_result + 1e-9:
            continue
        eff_dist = dist / 2.0 if is_phrase else dist
        if eff_dist < best_score - 1e-9 or (abs(eff_dist - best_score) <= 1e-9 and dist < best_dist):
            best_score = eff_dist
            best_dist = dist
            best_res = res
    return best_res


def _get_song_edge_clip(song: dict[str, Any], *, is_last: bool) -> dict[str, Any]:
    clips = song.get("clips")
    if isinstance(clips, list) and len(clips) > 0:
        return clips[-1] if is_last else clips[0]
    return song


def _set_song_edge_time(song: dict[str, Any], *, is_end: bool, new_sec: float) -> None:
    formatted = format_time(new_sec)
    clips = song.get("clips")
    if isinstance(clips, list) and len(clips) > 0:
        target = clips[-1] if is_end else clips[0]
        target["end" if is_end else "start"] = formatted
        if len(clips) == 1:
            song["end" if is_end else "start"] = formatted
    else:
        song["end" if is_end else "start"] = formatted


def snap_junctions_to_beats(
    playlist: dict[str, Any],
    *,
    fps: Optional[int] = None,
    base_dir: Optional[Path] = None,
    beatmaps_by_song_id: Optional[dict[str, dict[str, Any]]] = None,
    max_delta_frames: int = 3,
) -> tuple[dict[str, Any], int]:
    """Deterministically snap out-of-tolerance junction cut points onto nearest downbeats/phrases."""
    updated = copy.deepcopy(playlist)
    eff_fps = max(1, int(fps or updated.get("fps") or 60))
    songs = updated.get("songs") or []
    if len(songs) < 2:
        return updated, 0

    junctions, _ = compute_junctions(
        updated, fps=eff_fps, base_dir=base_dir, beatmaps_by_song_id=beatmaps_by_song_id
    )
    repaired_count = 0

    for j in junctions:
        if j.song_a_index == j.song_b_index:
            continue
        need_a = j.delta_a_frames is not None and abs(j.delta_a_frames) > max_delta_frames
        need_b = j.delta_b_frames is not None and abs(j.delta_b_frames) > max_delta_frames
        if not need_a and not need_b:
            continue

        song_a = songs[j.song_a_index]
        song_b = songs[j.song_b_index]
        bm_a = _resolve_beatmap(song_a, base_dir, beatmaps_by_song_id)
        bm_b = _resolve_beatmap(song_b, base_dir, beatmaps_by_song_id)

        d_sec = j.transition_frames / float(eff_fps)
        step = j.step_overlap_frames
        if j.overlap_frames > 0:
            head_frames = (
                (step // 2) - (j.transition_frames // 2) + round(j.reveal_ratio * j.transition_frames)
                if j.transition_frames > 0
                else (step // 2)
            )
            tail_frames = step - head_frames
            head_sec = head_frames / float(eff_fps)
            tail_sec = tail_frames / float(eff_fps)
        else:
            head_sec = j.reveal_ratio * d_sec
            tail_sec = (1.0 - j.reveal_ratio) * d_sec

        min_safe_dur = max(MIN_CLIP_DURATION_SECS, d_sec + 2.0, (step / float(eff_fps)) + 1.0)
        changed = False

        if need_a and bm_a:
            clip_a = _get_song_edge_clip(song_a, is_last=True)
            a_start = max(0.0, parse_time(clip_a.get("start")))
            a_end = max(a_start + MIN_CLIP_DURATION_SECS, parse_time(clip_a.get("end")))
            bpm_a = float(bm_a.get("bpm") or song_a.get("bpm") or 120.0)
            bars_a = int(bm_a.get("beats_per_bar") or 4)
            win_a = 2.0 * bars_a * (60.0 / max(bpm_a, 40.0))
            target_reveal_a = a_end - tail_sec
            max_a_end = float(bm_a.get("duration") or 0.0) or float("inf")
            snapped_end = _find_best_snap(
                target_reveal_a,
                bm_a,
                win_a,
                lambda d_a: d_a + tail_sec,
                a_start + min_safe_dur,
                max_a_end,
            )
            if snapped_end is not None and abs(snapped_end - a_end) > 1e-3:
                _set_song_edge_time(song_a, is_end=True, new_sec=snapped_end)
                changed = True

        if need_b and bm_b:
            clip_b = _get_song_edge_clip(song_b, is_last=False)
            b_start = max(0.0, parse_time(clip_b.get("start")))
            b_end = max(b_start + MIN_CLIP_DURATION_SECS, parse_time(clip_b.get("end")))
            bpm_b = float(bm_b.get("bpm") or song_b.get("bpm") or 120.0)
            bars_b = int(bm_b.get("beats_per_bar") or 4)
            win_b = 2.0 * bars_b * (60.0 / max(bpm_b, 40.0))
            target_reveal_b = b_start + head_sec
            max_b_start = max(0.0, b_end - min_safe_dur)
            snapped_start = _find_best_snap(
                target_reveal_b,
                bm_b,
                win_b,
                lambda d_b: d_b - head_sec,
                0.0,
                max_b_start,
            )
            if snapped_start is not None and abs(snapped_start - b_start) > 1e-3:
                _set_song_edge_time(song_b, is_end=False, new_sec=snapped_start)
                changed = True

        if changed:
            repaired_count += 1

    return updated, repaired_count


def compute_harmonic_metrics(
    songs: list[dict[str, Any]],
    *,
    base_dir: Optional[Path] = None,
    beatmaps_by_song_id: Optional[dict[str, dict[str, Any]]] = None,
) -> dict[str, Any]:
    bpms: list[Optional[float]] = []
    keys: list[Optional[str]] = []
    for song in songs:
        bm = _resolve_beatmap(song, base_dir, beatmaps_by_song_id)
        bpm = song.get("bpm")
        if bpm is None and bm and isinstance(bm.get("bpm"), (int, float)):
            bpm = float(bm["bpm"])
        bpms.append(float(bpm) if _is_valid_bpm(bpm) else None)
        key_obj = (bm or {}).get("key") if isinstance(bm, dict) else None
        camelot = key_obj.get("camelot") if isinstance(key_obj, dict) else None
        keys.append(str(camelot) if camelot else None)

    n_pairs = max(0, len(songs) - 1)
    compat_hits = 0
    compat_evaluated = 0
    bpm_jumps: list[float] = []
    for idx in range(n_pairs):
        if keys[idx] and keys[idx + 1]:
            compat_evaluated += 1
            if audio_trans_mod.are_keys_compatible(keys[idx], keys[idx + 1]):
                compat_hits += 1
        if bpms[idx] is not None and bpms[idx + 1] is not None:
            # Minimum jump allowing 0.5x / 1x / 2x half/double-time compatibility
            a, b = float(bpms[idx]), float(bpms[idx + 1])
            best_jump = min(abs(a - b * mult) for mult in (0.5, 1.0, 2.0))
            bpm_jumps.append(round(best_jump, 2))

    compat_rate = round(compat_hits / compat_evaluated, 4) if compat_evaluated > 0 else 1.0
    if bpm_jumps:
        sorted_jumps = sorted(bpm_jumps)
        mid = len(sorted_jumps) // 2
        median_jump = (
            sorted_jumps[mid]
            if len(sorted_jumps) % 2 == 1
            else 0.5 * (sorted_jumps[mid - 1] + sorted_jumps[mid])
        )
        max_jump = max(sorted_jumps)
        mean_jump = sum(sorted_jumps) / len(sorted_jumps)
    else:
        median_jump = 0.0
        max_jump = 0.0
        mean_jump = 0.0

    camelot_path = "→".join(k or "?" for k in keys)
    return {
        "camelot_path": camelot_path,
        "camelot_compat": compat_rate,
        "bpm_jump_max": round(max_jump, 2),
        "bpm_jump_mean": round(mean_jump, 2),
        "bpm_jump_median": round(median_jump, 2),
    }


def _normalize_for_grounding(text: str) -> str:
    return re.sub(r"[\s\W_]+", "", (text or "").casefold(), flags=re.UNICODE)


def verify_playlist_plan(
    playlist: dict[str, Any],
    *,
    fps: Optional[int] = None,
    base_dir: Optional[Path] = None,
    beatmaps_by_song_id: Optional[dict[str, dict[str, Any]]] = None,
    lyrics_by_song_id: Optional[dict[str, list[str]]] = None,
    target_duration_sec: Optional[float] = None,
    max_beat_delta_frames: int = 3,
    max_reason_chars: int = 180,
    require_reason: bool = False,
) -> QaVerificationReport:
    """Execute 4 deterministic QA guardrails on a candidate playlist plan in memory."""
    violations: list[QaViolation] = []
    eff_fps = max(1, int(fps or playlist.get("fps") or 60))

    # 1. Strict Pydantic Schema check
    schema_valid = True
    try:
        PlaylistConfig.model_validate(playlist)
    except ValidationError as exc:
        schema_valid = False
        for err in exc.errors()[:6]:
            loc = ".".join(str(p) for p in err.get("loc", ()))
            violations.append(
                QaViolation(
                    code="schema_invalid",
                    message=f"Schema 校验失败 ({loc}): {err.get('msg')}",
                )
            )

    # 2. Junction beat-alignment & clip duration check
    junctions, total_frames = compute_junctions(
        playlist, fps=eff_fps, base_dir=base_dir, beatmaps_by_song_id=beatmaps_by_song_id
    )
    total_duration_sec = round(total_frames / float(eff_fps), 3)
    max_delta = 0

    for j in junctions:
        if j.delta_a_frames is not None:
            max_delta = max(max_delta, abs(j.delta_a_frames))
        if j.delta_b_frames is not None:
            max_delta = max(max_delta, abs(j.delta_b_frames))
        if j.song_a_index != j.song_b_index:
            if j.delta_a_frames is not None and abs(j.delta_a_frames) > max_beat_delta_frames:
                violations.append(
                    QaViolation(
                        code="beat_misaligned_out",
                        song_id=j.song_a_id,
                        junction_index=j.index,
                        auto_fixable=True,
                        message=(
                            f"交接 #{j.index + 1} 出场曲《{j.song_a_title}》揭开帧偏离强拍 "
                            f"{j.delta_a_frames:+d}f（允许 ±{max_beat_delta_frames}f）"
                        ),
                    )
                )
            if j.delta_b_frames is not None and abs(j.delta_b_frames) > max_beat_delta_frames:
                violations.append(
                    QaViolation(
                        code="beat_misaligned_in",
                        song_id=j.song_b_id,
                        junction_index=j.index,
                        auto_fixable=True,
                        message=(
                            f"交接 #{j.index + 1} 入场曲《{j.song_b_title}》揭开帧偏离强拍 "
                            f"{j.delta_b_frames:+d}f（允许 ±{max_beat_delta_frames}f）"
                        ),
                    )
                )
            min_dur = (j.transition_frames / float(eff_fps)) + 2.0
            if j.a_duration_sec < min_dur - 1e-3:
                violations.append(
                    QaViolation(
                        code="clip_too_short",
                        song_id=j.song_a_id,
                        junction_index=j.index,
                        message=f"《{j.song_a_title}》片段时长 {j.a_duration_sec:.1f}s 短于安全下限 {min_dur:.1f}s",
                    )
                )
            if j.b_duration_sec < min_dur - 1e-3:
                violations.append(
                    QaViolation(
                        code="clip_too_short",
                        song_id=j.song_b_id,
                        junction_index=j.index,
                        message=f"《{j.song_b_title}》片段时长 {j.b_duration_sec:.1f}s 短于安全下限 {min_dur:.1f}s",
                    )
                )

    # 3. Arrangement & visual modifier guardrails
    if target_duration_sec is not None and target_duration_sec > 0:
        ratio_diff = abs(total_duration_sec - target_duration_sec) / target_duration_sec
        if ratio_diff > 0.10:
            violations.append(
                QaViolation(
                    code="duration_budget_exceeded",
                    message=(
                        f"总时长 {total_duration_sec:.1f}s 超出目标预算 {target_duration_sec:.1f}s ±10% 范围"
                    ),
                )
            )

    cross_styles = [j.style for j in junctions if j.song_a_index != j.song_b_index and j.style != "none"]
    for idx in range(len(cross_styles) - 2):
        if cross_styles[idx] == cross_styles[idx + 1] == cross_styles[idx + 2]:
            violations.append(
                QaViolation(
                    code="transition_repetition",
                    junction_index=idx + 2,
                    message=f"连续 3 次重复使用转场样式 '{cross_styles[idx]}'，缺乏节奏变化",
                )
            )
            break

    songs = playlist.get("songs") or []
    for song in songs:
        sid = str(song.get("song_id") or "")
        title = str(song.get("title") or sid or "Track")
        ve = str(song.get("visual_effect") or "auto")
        if ve != "auto" and ve not in VALID_VISUAL_EFFECTS:
            violations.append(
                QaViolation(
                    code="invalid_visual_effect",
                    song_id=sid,
                    message=f"《{title}》visual_effect '{ve}' 不在合法舞台枚举 {VALID_VISUAL_EFFECTS} 内",
                )
            )

        mods = list(song.get("visual_modifiers") or [])
        if len(mods) > 2:
            violations.append(
                QaViolation(
                    code="too_many_modifiers",
                    song_id=sid,
                    message=f"《{title}》启用了 {len(mods)} 个视觉修饰器（上限 2 个）",
                )
            )
        unknown_mods = [m for m in mods if m not in VALID_VISUAL_MODIFIERS]
        if unknown_mods:
            violations.append(
                QaViolation(
                    code="invalid_visual_modifier",
                    song_id=sid,
                    message=f"《{title}》含非法视觉修饰器: {unknown_mods}",
                )
            )
        if ve == "lyric_stage" and "flow_lyrics" in mods:
            violations.append(
                QaViolation(
                    code="modifier_stage_conflict",
                    song_id=sid,
                    message=f"《{title}》修饰器 'flow_lyrics' 与 'lyric_stage' 舞台互斥",
                )
            )
        if ve == "mv" and "vinyl_sleeve" in mods:
            violations.append(
                QaViolation(
                    code="modifier_stage_conflict",
                    song_id=sid,
                    message=f"《{title}》修饰器 'vinyl_sleeve' 仅适用于封面/歌词舞台，与 'mv' 冲突",
                )
            )
        if ve == "fluid":
            fluid_conflicts = [m for m in mods if m in FLUID_CONFLICT_MODIFIERS]
            if fluid_conflicts:
                violations.append(
                    QaViolation(
                        code="modifier_stage_conflict",
                        song_id=sid,
                        message=f"《{title}》修饰器 {fluid_conflicts} 与 'fluid' 流体舞台互斥",
                    )
                )
        viz_mods = [m for m in mods if m in AUDIO_VIZ_MODIFIERS]
        if len(viz_mods) > 1:
            violations.append(
                QaViolation(
                    code="modifier_viz_conflict",
                    song_id=sid,
                    message=f"《{title}》同时叠加了多个音频可视化修饰器 {viz_mods}（上限 1 个）",
                )
            )
        t_style = str(song.get("transition_style") or "inherit")
        if t_style != "inherit" and t_style not in REVEAL:
            violations.append(
                QaViolation(
                    code="invalid_transition_style",
                    song_id=sid,
                    message=f"《{title}》transition_style '{t_style}' 不在合法转场表内",
                )
            )

        # 4. Copywriting & lyric grounding guardrails
        reason = str(song.get("reason") or "").strip()
        if require_reason and not reason:
            violations.append(
                QaViolation(
                    code="empty_reason",
                    song_id=sid,
                    message=f"《{title}》推荐文案为空",
                )
            )
        if len(reason) > max_reason_chars:
            violations.append(
                QaViolation(
                    code="reason_too_long",
                    song_id=sid,
                    message=f"《{title}》推荐文案长度 {len(reason)} 超出上限 {max_reason_chars}",
                )
            )
        for phrase in BANNED_COPY_PHRASES:
            if phrase.lower() in reason.lower():
                violations.append(
                    QaViolation(
                        code="banned_copy_phrase",
                        song_id=sid,
                        message=f"《{title}》推荐文案包含禁用套话 '{phrase}'",
                    )
                )
                break
        if lyrics_by_song_id is not None and sid in lyrics_by_song_id:
            lyric_corpus = _normalize_for_grounding(" ".join(lyrics_by_song_id[sid]))
            if lyric_corpus:
                for quote_match in _QUOTED_LYRIC_RE.finditer(reason):
                    quoted = _normalize_for_grounding(quote_match.group(1))
                    if len(quoted) >= 6 and quoted not in lyric_corpus:
                        violations.append(
                            QaViolation(
                                code="ungrounded_lyric_quote",
                                song_id=sid,
                                message=(
                                    f"《{title}》文案引用的歌词片段 '{quote_match.group(1)}' "
                                    "未出现在该曲真实歌词中（疑似幻觉）"
                                ),
                            )
                        )
                        break

    harmonic_metrics = compute_harmonic_metrics(
        songs, base_dir=base_dir, beatmaps_by_song_id=beatmaps_by_song_id
    )
    return QaVerificationReport(
        passed=schema_valid and len(violations) == 0,
        schema_valid=schema_valid,
        max_beat_delta_frames=max_delta,
        total_duration_sec=total_duration_sec,
        junctions=[asdict(j) for j in junctions],
        violations=[asdict(v) for v in violations],
        harmonic_metrics=harmonic_metrics,
    )
