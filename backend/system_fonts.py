"""List the font families installed on this machine, which is also the machine that renders the video."""

from __future__ import annotations

import os
import struct
import sys
from functools import lru_cache
from pathlib import Path
from typing import BinaryIO, Iterator

FONT_SUFFIXES = {".ttf", ".otf", ".ttc", ".otc"}

FAMILY = 1
TYPOGRAPHIC_FAMILY = 16
WINDOWS, MACINTOSH = 3, 1
ENGLISH_US = 0x409
# Names shown to a Chinese reader, best first: zh-CN, zh-SG, zh-TW, zh-HK, zh-MO, ja.
LOCAL_LANGUAGES = (0x804, 0x1004, 0x404, 0xC04, 0x1404, 0x411)

# OS/2 code page bit. Japanese and Traditional Chinese fonts have their own bits and miss many simplified glyphs.
SIMPLIFIED_CHINESE = 1 << 18


def _font_dirs() -> list[Path]:
    home = Path.home()
    if sys.platform == "darwin":
        assets = Path("/System/Library/AssetsV2")
        return [
            Path("/System/Library/Fonts"),
            Path("/Library/Fonts"),
            home / "Library" / "Fonts",
            *sorted(assets.glob("com_apple_MobileAsset_Font*")),
        ]
    if os.name == "nt":
        roots = (("WINDIR", "Fonts"), ("LOCALAPPDATA", "Microsoft/Windows/Fonts"))
        return [Path(os.environ[name], folder) for name, folder in roots if os.environ.get(name)]
    return [
        Path("/usr/share/fonts"),
        Path("/usr/local/share/fonts"),
        home / ".fonts",
        home / ".local" / "share" / "fonts",
    ]


def _read_at(handle: BinaryIO, offset: int, length: int) -> bytes:
    handle.seek(offset)
    data = handle.read(length)
    if len(data) != length:
        raise ValueError("Truncated font file")
    return data


def _faces(handle: BinaryIO) -> Iterator[dict[bytes, tuple[int, int]]]:
    """Yield the table directory ({tag: (offset, length)}) of every face in the file."""
    starts = [0]
    if _read_at(handle, 0, 4) == b"ttcf":
        count = struct.unpack(">I", _read_at(handle, 8, 4))[0]
        starts = list(struct.unpack(f">{count}I", _read_at(handle, 12, 4 * count)))
    for start in starts:
        count = struct.unpack(">H", _read_at(handle, start + 4, 2))[0]
        records = _read_at(handle, start + 12, 16 * count)
        yield {
            tag: (offset, length)
            for tag, _checksum, offset, length in struct.iter_unpack(">4sIII", records)
        }


def _names(handle: BinaryIO, tables: dict[bytes, tuple[int, int]]) -> dict[tuple[int, int], str]:
    """Return {(name id, Windows language id): text} for the family names of a face."""
    offset, length = tables[b"name"]
    data = _read_at(handle, offset, length)
    count, storage = struct.unpack(">HH", data[2:6])
    names: dict[tuple[int, int], str] = {}
    for platform, _encoding, language, name_id, size, start in struct.iter_unpack(
        ">6H", data[6:6 + 12 * count]
    ):
        if name_id not in (FAMILY, TYPOGRAPHIC_FAMILY):
            continue
        raw = data[storage + start:storage + start + size]
        if platform == WINDOWS:
            text = raw.decode("utf-16-be", errors="ignore")
        elif platform == MACINTOSH and language == 0:
            language, text = ENGLISH_US, raw.decode("mac-roman", errors="ignore")
        else:
            continue
        text = text.replace("\0", "").strip()
        if text:
            names.setdefault((name_id, language), text)
    return names


def _supports_chinese(handle: BinaryIO, tables: dict[bytes, tuple[int, int]]) -> bool:
    if b"OS/2" not in tables:
        return False
    offset, length = tables[b"OS/2"]
    data = _read_at(handle, offset, length)
    if struct.unpack(">H", data[:2])[0] >= 1 and len(data) >= 82:
        return bool(struct.unpack(">I", data[78:82])[0] & SIMPLIFIED_CHINESE)
    return False


@lru_cache(maxsize=None)
def _families_in(path: str, _mtime_ns: int, _size: int) -> tuple[tuple[str, str, bool], ...]:
    """Return (family, display label, supports Chinese) for every face; unreadable files count as empty."""
    found = []
    try:
        with open(path, "rb") as handle:
            for tables in _faces(handle):
                names = _names(handle, tables)
                family_id = TYPOGRAPHIC_FAMILY if (TYPOGRAPHIC_FAMILY, ENGLISH_US) in names else FAMILY
                family = names.get((family_id, ENGLISH_US)) or next(
                    (text for (name_id, _), text in names.items() if name_id == family_id), ""
                )
                label = next(
                    (names[(family_id, lang)] for lang in LOCAL_LANGUAGES if (family_id, lang) in names),
                    family,
                )
                found.append((family, label, _supports_chinese(handle, tables)))
    except (OSError, ValueError, KeyError, struct.error):
        return ()
    return tuple(found)


def list_font_families() -> list[dict[str, str | bool]]:
    """Installed families as {family, label, chinese}: simplified Chinese ones first, Chinese names before Latin."""
    families: dict[str, dict[str, str | bool]] = {}
    for directory in _font_dirs():
        for root, _dirs, files in os.walk(directory):
            for name in files:
                path = Path(root, name)
                if path.suffix.lower() not in FONT_SUFFIXES:
                    continue
                try:
                    stat = path.stat()
                except OSError:
                    continue
                for family, label, chinese in _families_in(str(path), stat.st_mtime_ns, stat.st_size):
                    # Names starting with a dot are private to the system; quotes would break the CSS name.
                    if not family or family.startswith(".") or any(c in family for c in '"\\;{}<>'):
                        continue
                    known = families.setdefault(family, {"family": family, "label": label, "chinese": chinese})
                    known["chinese"] = known["chinese"] or chinese
                    if known["label"] == family:
                        known["label"] = label
    return sorted(
        families.values(),
        key=lambda font: (not font["chinese"], str(font["label"])[0].isascii(), str(font["label"]).casefold()),
    )
