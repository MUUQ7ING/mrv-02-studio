#!/usr/bin/env python3
"""Dual-track AI evaluation runner for MRV-02 Studio.

Usage:
  .venv/bin/python scripts/run_evals.py --mode offline
  .venv/bin/python scripts/run_evals.py --mode live --track director --markdown eval_report.md
  .venv/bin/python scripts/run_evals.py --mode offline --export-demo-traces --demo-traces-dir web/public/demo/traces
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

from evals.director.scenarios import evaluate_director_track  # noqa: E402
from evals.mv_scout.dataset import evaluate_mv_scout_track  # noqa: E402


def _load_dotenv_file(path: Optional[Path]) -> None:
    if path is None or not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        key = k.strip()
        val = v.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val


def _cfg_from_vlm_env() -> Optional[dict[str, Any]]:
    vlm_key = os.environ.get("VLM_API_KEY", "").strip()
    vlm_base = os.environ.get("VLM_BASE_URL", "").strip().rstrip("/")
    vlm_model = os.environ.get("VLM_MODEL", "").strip()
    if vlm_key and vlm_base and vlm_model:
        return {
            "provider_mode": "api",
            "base_url": vlm_base,
            "api_key": vlm_key,
            "model": vlm_model,
            "vision_enabled": True,
        }
    return None


OFFLINE_ORACLE_DISCLAIMER = (
    "NOTE: offline mode uses oracle-mocked LLM responses; metrics validate pipeline wiring, not model quality."
)


def render_markdown_report(results: dict[str, Any]) -> str:
    is_offline = results.get("mode") == "offline"
    lines = [
        f"# MRV-02 Studio Dual-Track AI Eval Report (`mode={results['mode']}`)",
        "",
    ]
    if is_offline:
        lines.extend([f"> {OFFLINE_ORACLE_DISCLAIMER}", ""])
    if "director" in results:
        d_sys = results["director"]["systems"]
        track_a_title = (
            "## Track A: Playlist Director Pipeline Integration Check (18 Scenarios · offline, oracle-mocked LLM)"
            if is_offline
            else "## Track A: Playlist Director Agent (18 Multi-Genre Scenarios · live)"
        )
        lines.extend([
            track_a_title,
            "",
            "| System | Schema Pass | QA Full Pass | Beat-Align (<=3f) | Beat Delta P95 | Camelot Before->After | BPM Jump Med Before->After | Copy Grounding | Avg Cost (USD) | Latency P50 / P95 (ms) |",
            "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
        ])
        for label, key in (
            ("Pure LLM Baseline", "pure_llm_baseline"),
            ("Hybrid MIR + QA Self-Repair", "hybrid_mir_qa_agent"),
        ):
            m = d_sys[key]
            lines.append(
                f"| **{label}** | {m['schema_pass_rate']*100:.1f}% | {m['qa_full_pass_rate']*100:.1f}% | "
                f"{m['qa_beat_align_pass_rate']*100:.1f}% | {m['max_beat_delta_p95_frames']:.0f}f | "
                f"{m['camelot_compat_before']*100:.1f}% -> {m['camelot_compat_after']*100:.1f}% | "
                f"{m['bpm_jump_median_before']:.1f} -> {m['bpm_jump_median_after']:.1f} | "
                f"{m['copy_grounding_score']*100:.1f}% | ${m['avg_cost_usd']:.5f} | "
                f"{m['latency_p50_ms']:.0f} / {m['latency_p95_ms']:.0f} |"
            )
        lines.append("")

    if "mv_scout" in results:
        abl = results["mv_scout"]["ablations"]
        track_b_title = (
            "## Track B: MV Scout Contact Sheet Pipeline Integration Check (30 Desensitized Cases · offline, oracle-mocked LLM)"
            if is_offline
            else "## Track B: MV Scout Director Contact Sheet Ablation (30 Desensitized Cases / 120 Candidates · live)"
        )
        lines.extend([
            track_b_title,
            "",
            "| Ablation | Precision@1 | Static Rejection Recall | Noise Rejection | Schema Pass | Visual Tokens (vs 12-img) | Avg Cost (USD) | Latency P50 / P95 (ms) |",
            "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
        ])
        for label, key in (
            ("Heuristic Only", "heuristic_only"),
            ("Heuristic + Storyboard MAD", "heuristic_storyboard_mad"),
            ("Text-Only LLM", "text_only_llm"),
            ("VLM Director Contact Sheet (detail:low)", "vlm_contact_sheet"),
        ):
            if key not in abl:
                continue
            m = abl[key]
            sp = f"{m['schema_pass_rate']*100:.1f}%" if m["schema_pass_rate"] is not None else "n/a"
            vt = (
                f"{m['avg_visual_tokens']} (-{m['visual_token_saving_vs_12_low_pct']:.1f}% low / -{m['visual_token_saving_vs_12_high_pct']:.1f}% high)"
                if m["avg_visual_tokens"] > 0
                else "0"
            )
            lines.append(
                f"| **{label}** | {m['precision_at_1']*100:.1f}% | {m['static_rejection_recall']*100:.1f}% | "
                f"{m['noise_rejection_recall']*100:.1f}% | {sp} | {vt} | ${m['avg_cost_usd']:.5f} | "
                f"{m['latency_p50_ms']:.0f} / {m['latency_p95_ms']:.0f} |"
            )
        lines.append("")
    return "\n".join(lines)


def export_demo_traces(results: dict[str, Any], target_dir: Path) -> list[Path]:
    target_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    if "director" in results and results["director"].get("demo_trace_snapshot"):
        out = target_dir / "director_replay.json"
        out.write_text(
            json.dumps(results["director"]["demo_trace_snapshot"], ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        written.append(out)
    if "mv_scout" in results and results["mv_scout"].get("demo_trace_snapshot"):
        out = target_dir / "scout_replay.json"
        out.write_text(
            json.dumps(results["mv_scout"]["demo_trace_snapshot"], ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        written.append(out)
    return written


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run MRV-02 Studio Dual-Track AI Evals.")
    parser.add_argument("--mode", choices=("offline", "live"), default="offline")
    parser.add_argument("--track", choices=("all", "director", "mv_scout"), default="all")
    parser.add_argument("--limit", type=int, default=None, help="Optional cap on scenario/case count")
    parser.add_argument("--env-file", type=Path, default=None, help="Optional dotenv file to load into process env")
    parser.add_argument("--skip-vlm", action="store_true", help="Skip VLM Contact Sheet ablation in mv_scout track")
    parser.add_argument("--polite-delay", type=float, default=0.0, help="Delay seconds between live mv_scout calls")
    parser.add_argument("--json", type=Path, default=None, help="Optional JSON output path")
    parser.add_argument("--markdown", type=Path, default=None, help="Optional Markdown report path")
    parser.add_argument(
        "--export-demo-traces",
        action="store_true",
        help="Write replay trace snapshots matching AiTraceSnapshot into --demo-traces-dir",
    )
    parser.add_argument(
        "--demo-traces-dir",
        type=Path,
        default=ROOT_DIR / "web" / "public" / "demo" / "traces",
        help="Directory for --export-demo-traces output",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    _load_dotenv_file(args.env_file)
    payload: dict[str, Any] = {"mode": args.mode, "track": args.track}
    if args.mode == "offline":
        payload["note"] = OFFLINE_ORACLE_DISCLAIMER

    if args.track in ("all", "director"):
        payload["director"] = evaluate_director_track(mode=args.mode, limit=args.limit)
    if args.track in ("all", "mv_scout"):
        payload["mv_scout"] = evaluate_mv_scout_track(
            mode=args.mode,
            vlm_cfg_override=_cfg_from_vlm_env() if args.mode == "live" else None,
            skip_vlm=args.skip_vlm,
            limit=args.limit,
            polite_delay_sec=args.polite_delay,
        )

    md = render_markdown_report(payload)
    print(md)

    if args.json:
        args.json.parent.mkdir(parents=True, exist_ok=True)
        clean = {
            k: ({sk: sv for sk, sv in v.items() if sk != "demo_trace_snapshot"} if isinstance(v, dict) else v)
            for k, v in payload.items()
        }
        args.json.write_text(json.dumps(clean, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    if args.markdown:
        args.markdown.parent.mkdir(parents=True, exist_ok=True)
        args.markdown.write_text(md + "\n", encoding="utf-8")

    if args.export_demo_traces:
        written = export_demo_traces(payload, args.demo_traces_dir)
        for path in written:
            print(f"Exported demo trace: {path}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
