from __future__ import annotations

import argparse
import sys
import types
from pathlib import Path
from typing import Literal, Union, get_args, get_origin

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from backend import schema
from pydantic import BaseModel

HEADER = "// Generated from backend/schema.py by scripts/export_types.py. Do not edit."
TARGETS = (
    ROOT / "web" / "src" / "types" / "generated.ts",
    ROOT / "remotion" / "src" / "types" / "generated.ts",
)
MODELS = (
    schema.ResolutionConfig,
    schema.IntroConfig,
    schema.OutroConfig,
    schema.IncomingWarning,
    schema.IncomingBlack,
    schema.ClipOverlay,
    schema.TransitionConfig,
    schema.VisualParams,
    schema.HudStyleParams,
    schema.SongClip,
    schema.PaletteConfig,
    schema.SourceMedia,
    schema.SongItem,
    schema.PlaylistConfig,
)


def ts_type(annotation) -> str:
    origin = get_origin(annotation)
    args = get_args(annotation)

    if origin is Literal:
        return " | ".join(
            f"'{arg}'" if isinstance(arg, str) else str(arg).lower() for arg in args
        )
    if origin in (Union, types.UnionType):
        parts = [ts_type(arg) for arg in args if arg is not type(None)]
        if len(parts) == 1:
            return f"{parts[0]} | null"
        return " | ".join(parts)
    if origin in (list, tuple):
        inner = ts_type(args[0]) if args else "unknown"
        return f"{inner}[]"
    if origin is dict:
        value_type = ts_type(args[1]) if len(args) == 2 else "unknown"
        return f"Record<string, {value_type}>"
    if isinstance(annotation, type) and issubclass(annotation, BaseModel):
        return annotation.__name__
    if annotation is str:
        return "string"
    if annotation is bool:
        return "boolean"
    if annotation in (int, float):
        return "number"
    if annotation is dict:
        return "Record<string, unknown>"
    if annotation is type(None):
        return "null"
    return "unknown"


def is_optional(annotation) -> bool:
    origin = get_origin(annotation)
    if origin in (Union, types.UnionType):
        return any(arg is type(None) for arg in get_args(annotation))
    return False


def render_model(model) -> str:
    lines = [f"export interface {model.__name__} {{"]
    for name, field in model.model_fields.items():
        optional = is_optional(field.annotation)
        marker = "?" if optional else ""
        lines.append(f"  {name}{marker}: {ts_type(field.annotation)};")
    if model.model_config.get("extra") == "allow":
        lines.append("  [key: string]: unknown;")
    lines.append("}")
    return "\n".join(lines)


def render() -> str:
    blocks = [HEADER]
    blocks.extend(render_model(model) for model in MODELS)
    return "\n\n".join(blocks) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()

    payload = render()
    stale = []
    for target in TARGETS:
        if args.check:
            current = target.read_text(encoding="utf-8") if target.is_file() else ""
            if current != payload:
                stale.append(target)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(payload, encoding="utf-8")

    if args.check:
        for target in stale:
            print(f"out of date: {target.relative_to(ROOT)}")
        if stale:
            print("run: python scripts/export_types.py")
            return 1
        print("generated types are up to date")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
