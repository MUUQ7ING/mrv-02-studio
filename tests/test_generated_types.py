import importlib.util
from pathlib import Path

BASE_PATH = Path(__file__).resolve().parent.parent
GENERATOR_PATH = BASE_PATH / "scripts" / "export_types.py"


def _load_generator():
    spec = importlib.util.spec_from_file_location("mrv_export_types", GENERATOR_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_generated_types_match_schema():
    generator = _load_generator()
    expected = generator.render()
    for target in generator.TARGETS:
        assert target.is_file(), f"missing generated types: {target}"
        assert target.read_text(encoding="utf-8") == expected, (
            f"{target.relative_to(BASE_PATH)} is out of date; run: python scripts/export_types.py"
        )


def test_generated_types_cover_runtime_song_fields():
    from backend.schema import RUNTIME_SONG_FIELDS

    generator = _load_generator()
    payload = generator.render()
    for field in RUNTIME_SONG_FIELDS:
        assert field not in payload, f"{field} must stay a runtime-only field"
