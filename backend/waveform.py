import subprocess
from array import array
from functools import lru_cache
from math import sqrt
from pathlib import Path
from sys import byteorder

from backend import preprocess


SAMPLE_RATE = 4000
MAX_SECONDS = 1800
BINS_PER_SECOND = 50
FRAMES_PER_BIN = SAMPLE_RATE // BINS_PER_SECOND
BIN_SECONDS = FRAMES_PER_BIN / SAMPLE_RATE
WaveformBin = tuple[float, float, float]


def decode_pcm_bytes(
    path: str,
    *,
    sample_rate: int,
    channels: int,
    codec: str = "pcm_s16le",
    sample_fmt: str = "s16le",
    max_seconds: int = MAX_SECONDS,
    timeout: int = 15,
) -> bytes | None:
    """Decode the first audio stream of *path* to raw PCM bytes via ffmpeg."""
    ffmpeg = preprocess.find_ffmpeg()
    if not ffmpeg:
        return None
    result = subprocess.run(
        [
            ffmpeg, "-nostdin", "-v", "error", "-i", path, "-map", "0:a:0",
            "-af", f"aresample={sample_rate}:first_pts=0",
            "-ac", str(channels), "-ar", str(sample_rate), "-t", str(max_seconds),
            "-c:a", codec, "-f", sample_fmt, "pipe:1",
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        timeout=timeout,
        check=False,
    )
    if result.returncode or not result.stdout:
        return None
    return result.stdout


@lru_cache(maxsize=48)
def _decode_waveform(path: str, modified_ns: int, size: int) -> tuple[float, tuple[WaveformBin, ...]]:
    raw = decode_pcm_bytes(
        path,
        sample_rate=SAMPLE_RATE,
        channels=2,
        codec="pcm_s16le",
        sample_fmt="s16le",
        max_seconds=MAX_SECONDS,
        timeout=15,
    )
    if not raw:
        return 0, ()
    pcm = array("h", raw)
    if byteorder != "little":
        pcm.byteswap()
    frames = len(pcm) // 2
    if frames >= SAMPLE_RATE * MAX_SECONDS:
        return 0, ()

    bins = []
    for start in range(0, frames * 2, FRAMES_PER_BIN * 2):
        block = pcm[start:start + FRAMES_PER_BIN * 2]
        bins.append((
            round(min(block) / 32768, 4),
            round(max(block) / 32768, 4),
            round(sqrt(sum(sample * sample for sample in block) / len(block)) / 32768, 4),
        ))
    return frames / SAMPLE_RATE, tuple(bins)


def get_waveform(path: str) -> tuple[float, tuple[WaveformBin, ...]]:
    try:
        metadata = Path(path).stat()
        return _decode_waveform(path, metadata.st_mtime_ns, metadata.st_size)
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return 0, ()
