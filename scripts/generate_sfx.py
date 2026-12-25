"""Generate deterministic transition SFX assets (whoosh, riser, impact) using ffmpeg."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_SFX_DIR = ROOT_DIR / "remotion" / "public" / "sfx"

SFX_FILENAMES: tuple[str, ...] = ("whoosh.m4a", "riser.m4a", "impact.m4a")


def _find_ffmpeg() -> str:
    env_path = os.environ.get("FFMPEG_PATH", "").strip()
    if env_path and Path(env_path).is_file():
        return env_path
    found = shutil.which("ffmpeg") or shutil.which("ffmpeg.exe")
    if found:
        return found
    for candidate in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"):
        if Path(candidate).is_file():
            return candidate
    raise RuntimeError("ffmpeg executable not found in PATH or FFMPEG_PATH")


def _run_ffmpeg_to_m4a(ffmpeg: str, filter_args: list[str], out_path: Path) -> Path:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = out_path.with_name(f".{out_path.stem}.tmp.m4a")
    cmd = [
        ffmpeg,
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        *filter_args,
        "-ar",
        "48000",
        "-ac",
        "2",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-movflags",
        "+faststart",
        str(tmp_path),
    ]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    except subprocess.TimeoutExpired as exc:
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(f"ffmpeg timed out generating {out_path.name}") from exc

    if proc.returncode != 0 or not tmp_path.is_file() or tmp_path.stat().st_size == 0:
        tmp_path.unlink(missing_ok=True)
        raise RuntimeError(
            f"ffmpeg failed generating {out_path.name}: {proc.stderr.strip()}"
        )

    tmp_path.replace(out_path)
    return out_path


def _generate_whoosh(ffmpeg: str, out_path: Path) -> Path:
    # 0.7s deterministic bandpass-shaped white-noise whoosh peaking at center (0.35s).
    return _run_ffmpeg_to_m4a(
        ffmpeg,
        [
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=color=white:seed=42:duration=0.7:sample_rate=48000",
            "-af",
            (
                "highpass=f=240,lowpass=f=2600,bandpass=f=950:width_type=q:w=0.9,"
                "afade=t=in:st=0:d=0.35:curve=qsin,"
                "afade=t=out:st=0.35:d=0.35:curve=qsin,"
                "volume=1.6"
            ),
        ],
        out_path,
    )


def _generate_riser(ffmpeg: str, out_path: Path) -> Path:
    # 2.0s exponential upward sweep (180 Hz -> 1440 Hz) + subtle filtered noise swell.
    chirp_expr = (
        "0.45*min(1,t/0.02)*(t/2)*(t/2)*"
        "sin(2*PI*180*0.9617967*(pow(8,t/2)-1))"
    )
    return _run_ffmpeg_to_m4a(
        ffmpeg,
        [
            "-f",
            "lavfi",
            "-i",
            f"aevalsrc='{chirp_expr}':s=48000:d=2.0",
            "-f",
            "lavfi",
            "-i",
            "anoisesrc=color=pink:seed=108:duration=2.0:sample_rate=48000",
            "-filter_complex",
            (
                "[1:a]highpass=f=600,lowpass=f=4200,"
                "afade=t=in:st=0:d=1.95:curve=exp,volume=0.22[noise];"
                "[0:a][noise]amix=inputs=2:duration=first:normalize=0,"
                "afade=t=out:st=1.96:d=0.04:curve=qsin"
            ),
        ],
        out_path,
    )


def _generate_impact(ffmpeg: str, out_path: Path) -> Path:
    # 0.8s punchy sub-bass pitch drop (120 Hz -> 40 Hz) with exponential decay.
    impact_expr = (
        "0.9*min(1,t/0.003)*exp(-5.5*t)*"
        "sin(2*PI*(40*t + 8*(1-exp(-10*t))))"
    )
    return _run_ffmpeg_to_m4a(
        ffmpeg,
        [
            "-f",
            "lavfi",
            "-i",
            f"aevalsrc='{impact_expr}':s=48000:d=0.8",
            "-af",
            "lowpass=f=320,afade=t=out:st=0.72:d=0.08:curve=qsin",
        ],
        out_path,
    )


def ensure_sfx_files(
    output_dir: Path | None = None,
    *,
    force: bool = False,
) -> dict[str, Path]:
    """Ensure whoosh.m4a, riser.m4a, and impact.m4a exist in *output_dir*."""
    target_dir = Path(output_dir) if output_dir is not None else DEFAULT_SFX_DIR
    generators = {
        "whoosh": (target_dir / "whoosh.m4a", _generate_whoosh),
        "riser": (target_dir / "riser.m4a", _generate_riser),
        "impact": (target_dir / "impact.m4a", _generate_impact),
    }

    missing = [
        (key, path, fn)
        for key, (path, fn) in generators.items()
        if force or not path.is_file() or path.stat().st_size == 0
    ]
    if missing:
        ffmpeg = _find_ffmpeg()
        for _key, path, fn in missing:
            fn(ffmpeg, path)

    return {key: path for key, (path, _fn) in generators.items()}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Generate deterministic transition SFX files (whoosh, riser, impact) into remotion/public/sfx/."
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=DEFAULT_SFX_DIR,
        help="Destination directory (default: remotion/public/sfx)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Regenerate SFX files even if they already exist",
    )
    args = parser.parse_args(argv)
    paths = ensure_sfx_files(args.output_dir, force=args.force)
    for name, path in paths.items():
        print(f"generated {name}: {path} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
