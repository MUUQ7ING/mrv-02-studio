import struct

from backend import system_fonts


def _sfnt(names, code_pages=0, base=0):
    """Build a minimal font holding only the `name` and `OS/2` tables; names = [(name id, language, text)]."""
    strings = b""
    records = b""
    for name_id, language, text in names:
        raw = text.encode("utf-16-be")
        records += struct.pack(">6H", 3, 1, language, name_id, len(raw), len(strings))
        strings += raw
    name = struct.pack(">3H", 0, len(names), 6 + len(records)) + records + strings
    os2 = struct.pack(">H", 4) + bytes(76) + struct.pack(">II", code_pages, 0)
    start = base + 12 + 2 * 16
    directory = struct.pack(">4sIII", b"name", 0, start, len(name))
    directory += struct.pack(">4sIII", b"OS/2", 0, start + len(name), len(os2))
    return b"\0\1\0\0" + struct.pack(">4H", 2, 0, 0, 0) + directory + name + os2


def _list(monkeypatch, folder):
    monkeypatch.setattr(system_fonts, "_font_dirs", lambda: [folder, folder / "missing"])
    return system_fonts.list_font_families()


def test_families_are_named_sorted_and_flagged(tmp_path, monkeypatch):
    simplified, japanese = 1 << 18, 1 << 17
    (tmp_path / "nested").mkdir()
    (tmp_path / "nested" / "serif.otf").write_bytes(_sfnt(
        [(1, 0x409, "Demo Serif SC Heavy"), (16, 0x409, "Demo Serif SC"), (16, 0x804, "示例宋体")], simplified))
    (tmp_path / "serif-bold.ttf").write_bytes(_sfnt([(1, 0x409, "Demo Serif SC"), (1, 0x804, "示例宋体")], simplified))
    (tmp_path / "gothic.ttf").write_bytes(_sfnt([(1, 0x409, "Demo Gothic"), (1, 0x411, "見本ゴシック")], japanese))
    (tmp_path / "latin.TTF").write_bytes(_sfnt([(1, 0x409, "Demo Sans")]))

    assert _list(monkeypatch, tmp_path) == [
        {"family": "Demo Serif SC", "label": "示例宋体", "chinese": True},
        {"family": "Demo Gothic", "label": "見本ゴシック", "chinese": False},
        {"family": "Demo Sans", "label": "Demo Sans", "chinese": False},
    ]


def test_collections_list_every_face(tmp_path, monkeypatch):
    header = 12 + 2 * 4
    first = _sfnt([(1, 0x409, "Demo One")], base=header)
    second = _sfnt([(1, 0x409, "Demo Two")], base=header + len(first))
    offsets = struct.pack(">II", header, header + len(first))
    (tmp_path / "pair.ttc").write_bytes(b"ttcf" + struct.pack(">HHI", 1, 0, 2) + offsets + first + second)
    assert [font["family"] for font in _list(monkeypatch, tmp_path)] == ["Demo One", "Demo Two"]


def test_broken_private_and_unsafe_fonts_are_left_out(tmp_path, monkeypatch):
    (tmp_path / "empty.ttf").write_bytes(b"")
    (tmp_path / "cut.otf").write_bytes(_sfnt([(1, 0x409, "Cut Off")])[:40])
    (tmp_path / "private.ttf").write_bytes(_sfnt([(1, 0x409, ".System Font")]))
    (tmp_path / "quote.ttf").write_bytes(_sfnt([(1, 0x409, 'Bad" Name')]))
    (tmp_path / "notes.txt").write_text("not a font")
    assert _list(monkeypatch, tmp_path) == []


def test_fonts_endpoint(client, tmp_path, monkeypatch):
    (tmp_path / "latin.ttf").write_bytes(_sfnt([(1, 0x409, "Demo Sans")]))
    monkeypatch.setattr(system_fonts, "_font_dirs", lambda: [tmp_path])
    assert client.get("/api/fonts").json() == {
        "fonts": [{"family": "Demo Sans", "label": "Demo Sans", "chinese": False}]
    }
