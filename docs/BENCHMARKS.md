# MRV-02 Studio — Engineering Benchmarks & Live AI Evaluations

[English README](../README.md) · [简体中文 README](../README.zh-CN.md) · [Architecture](ARCHITECTURE.md)

This report presents **live local backend stress benchmarks** (`scripts/bench_pipeline.py`) and **live dual-track AI evaluation results** (`scripts/run_evals.py --mode live`, recorded on **2026-12-25** using DeepSeek `deepseek-chat`), cleanly separated from deterministic offline CI regression checks (`--mode offline`).

> **Strict Measurement & Honesty Disclosure**
> - **Section 1 (Backend Systems Benchmark)**: **Live local measurements** executed directly on real SQLite WAL storage, 48 kHz NumPy DSP transitions, FastAPI OCC handlers, and the in-process SSE event bus (`Darwin arm64`, Python `3.15.2`, FFmpeg `9.0.2`).
> - **Section 2 (Track A · Playlist Director Agent — 18 Scenarios)**: **100% Live API evaluation** against `deepseek-chat` (`https://api.deepseek.com/v1`), comparing an unconstrained Pure LLM baseline against the Hybrid MIR (Held-Karp DP) + Strict Pydantic DSL + `qa_verifier` Self-Repair architecture.
> - **Section 3 (Track B · MV Scout Ablation — 30 Desensitized Cases / 120 Candidates)**: Deterministic Tiers 1–2 (`Heuristic` / `Heuristic + Storyboard MAD`) and **Tier 3 Live `deepseek-chat` Text-Only LLM (`30/30` live calls, `0` failures)** are real measured results. **Tier 4 (`VLM Director Contact Sheet`) remains `TBD`** because no live VLM endpoint was available during this run; no synthetic or offline numbers are substituted, and vision-token savings (`85` vs. `12 × 85`) are explicitly labeled as analytical OpenAI vision pricing calculations.
> - **CI Offline Regression Mode (`--mode offline`)**: Uses oracle-mocked LLM/VLM stubs strictly to verify pipeline wiring, retry state machines, and deterministic invariants in CI with zero network cost—never cited as model accuracy.

---

## 1. Backend Systems Benchmark *(Live Local Measurement)*

Measured by `.venv/bin/python scripts/bench_pipeline.py --markdown` against an isolated temporary workspace on `Darwin arm64` / Python `3.15.2` (zero external network calls).

<!-- BENCHMARK_SLOT:PIPELINE_START -->
| Benchmark | Workload | Measured Throughput / Latency | Integrity / Guarantee |
| --- | --- | --- | --- |
| **OCC Concurrent PATCH** | 4 threads × 25 ops | `442.3 ops/s` (128 OCC retries) · P50 `3.293 ms` · P95 `28.256 ms` | **0 lost updates** |
| **Single-Process SQLite WAL JobStore** | 50 burst local enqueues + 20 crash recovery | Local enqueue `28,822 jobs/s` (P50 `0.030 ms`) · Crash recovery `0.92 ms` · Resume `0.527 ms` | Idempotency dedup ✓ · Checkpoint skip ✓ |
| **48 kHz PCM WAV DSP Transitions** | 3 junctions (`bass_swap` / `filter_sweep` / `echo_out`) | Cold render `720.0 ms` · Content-addressed cache hit `0.71 ms` | 3/3 cache hits · `0 ms` AAC priming drift |
| **SSE EventBus Fanout** | 20 subscribers × 100 events (2,000 msgs) | Mean `0.092 ms` · P50 `0.091 ms` · P95 `0.138 ms` · P99 `0.205 ms` | **0 dropped** |
<!-- BENCHMARK_SLOT:PIPELINE_END -->

---

## 2. Track A — Playlist Director Agent *(Live API · DeepSeek `deepseek-chat` · 18 Scenarios)*

Evaluated live across **18 multi-genre CC0 / synthetic playlist scenarios** (`evals/director/`, total wall-clock `2m13s`, `36` total Hybrid LLM calls respecting the `<= 2` calls/playlist hard cap, `60,114` prompt + `23,878` completion tokens = **`$0.04250 USD`** total).

<!-- BENCHMARK_SLOT:EVAL_DIRECTOR_START -->
| System *(Live `deepseek-chat`)* | Schema Pass | QA Full Pass | Beat-Align (`\|Δ\| ≤ 3f`) | Beat Delta P95 | Camelot Compat (Before → After) | BPM Jump Med (Before → After) | Copy Grounding | Avg Tokens (In / Out) | Avg Cost (USD) | Latency P50 / P95 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Pure LLM Baseline (`deepseek-chat`)** | 5.6% (1/18) | 0.0% (0/18) | 0.0% (0/18) | 14,241f | 67.2% → 84.8% | 7.7 → 4.1 | 94.4% | 201 / 775 | $0.00091 | 2,651 / 4,442 ms |
| **Hybrid MIR + QA Self-Repair (`deepseek-chat`)** | **100.0% (18/18)** | **100.0% (18/18)** | **100.0% (18/18)** | **1f (16.7 ms)** | **67.2% → 98.0%** | **7.7 → 4.3** | **100.0%** | 3,340 / 1,327 | **$0.00236** | 4,184 / 6,877 ms |
<!-- BENCHMARK_SLOT:EVAL_DIRECTOR_END -->

**Live Diagnostic Breakdown**:
- **Why Pure LLM Fails at Video Editing**: Unconstrained prompting violates strict timeline schema fields (`5.6%` schema pass) and hallucinates out-of-phase clip timestamps (`0.0%` beat-aligned, P95 beat delta `14,241f`).
- **How Hybrid Architecture Closes the Loop**:
  1. **Held-Karp DP (`N ≤ 12`, pure MIR)** mathematically optimizes harmonic/BPM ordering (`Camelot 67.2% → 98.0%`, median BPM jump `7.7 → 4.3`) with `0` LLM calls.
  2. **In-Memory `qa_verifier` (`< 20 ms`)** deterministically snapped **`168` beat-misaligned junctions** back within `<= 3f` (driving P95 delta down to **`1f` = `16.7 ms`** @60fps).
  3. **Targeted Repair + Deterministic Guardrail**: All `18/18` scenarios ran targeted QA verification/repair within the `<= 2` LLM call cap; `3/18` scenarios hit the final deterministic guardrail fallback (resolving residual dual-audio-visualizer conflicts after LLM repair) to uphold the `100%` Schema + QA invariant at **`$0.00236 / playlist`**.

---

## 3. Track B — MV Scout Candidate Ranking Ablation *(Live `deepseek-chat` · 30 Cases / 120 Candidates)*

Evaluated across **30 desensitized, zero-scraper candidate cases (120 candidates total)** (`evals/mv_scout/`). Total wall-clock for Tiers 1–3: `33s`; `30/30` live `deepseek-chat` calls succeeded (`0` failures, `23,314` prompt + `3,546` completion tokens = **`$0.01020 USD`** total).

<!-- BENCHMARK_SLOT:EVAL_SCOUT_START -->
| Ablation Tier | Model / Mode | Succeeded | Precision@1 | Static Rejection Recall | Noise Rejection | Schema Pass | Visual Tokens *(Formula)* | Avg Cost (USD) | Latency P50 / P95 |
| --- | --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Heuristic Only** | Deterministic | 30 / 30 | 63.3% (19/30) | 57.1% | 87.8% | n/a | 0 | $0.00000 | 1 / 1 ms |
| **2. Heuristic + Storyboard MAD** | Deterministic (PIL/NumPy) | 30 / 30 | **86.7% (26/30)** | **100.0%** | **95.6%** | n/a | 0 | $0.00000 | 2 / 2 ms |
| **3. Text-Only LLM** | **`deepseek-chat` (Live)** | **30 / 30** | **86.7% (26/30)** | **100.0%** | **95.6%** | **100.0%** | 0 | **$0.00034** | 917 / 1,220 ms |
| **4. VLM Director Contact Sheet (`detail: low`)** | *Requires live VLM endpoint* | *0 / 30 (TBD)* | *TBD — run `--mode live`* | *TBD* | *TBD* | *TBD* | `85` *(-91.7% vs. `12 × 85` low / -97.2% vs. high)* | *TBD* | *TBD* |
<!-- BENCHMARK_SLOT:EVAL_SCOUT_END -->

**Live Engineering Insight**:
- **Zero-Cost Signal Filtering Pays First**: Adding zero-download 3-frame Storyboard pixel-MAD lifts `Precision@1` from **`63.3% → 86.7% (+23.4 pp)`** and `Static Rejection Recall` from **`57.1% → 100.0% (+42.9 pp)`** at **`$0` cost (~`2 ms`)**, catching all 8 deceptive static-cover traps before any LLM call.
- **Empirical Motivation for the Visual Contact Sheet Tier**: Live `deepseek-chat` achieves `100%` Schema compliance and `100%` Prompt-Injection resistance (all 4 injection trap cases cleanly rejected under `<untrusted_data>` XML fencing), yet plateaus at **`86.7% (26/30)`** specifically on the 4 visual-nuance cases (`lyric_scroll` disguised as `Official Video`) that cannot be separated from text metadata alone—empirically proving why a live VLM Contact Sheet layer is needed once a healthy multimodal endpoint is attached.

---

## 4. Reproducibility Commands & Environment Specification

```bash
# 1. Backend concurrency, SQLite WAL durability, DSP cache, and SSE fan-out stress suite (live local)
.venv/bin/python scripts/bench_pipeline.py --markdown

# 2. Live dual-track AI Evals (BYOK — DeepSeek / OpenAI / Gemini OpenAI-compatible API)
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track director --markdown -
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track mv_scout --skip-vlm --markdown -
OPENAI_API_KEY="sk-..."   .venv/bin/python scripts/run_evals.py --mode live --track mv_scout --markdown -

# 3. Export real live trace snapshots directly into the static CC0 online demo (web/public/demo/traces/)
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track director --export-demo-traces

# 4. CI offline pipeline integration check (oracle-mocked stubs; verifies wiring/guardrails only, not model accuracy)
.venv/bin/python scripts/run_evals.py --mode offline --markdown -
```

<!-- BENCHMARK_SLOT:ENV_START -->
- **Recorded Date**: `2026-12-25`
- **Hardware / OS**: Apple Silicon (`Darwin arm64`)
- **Runtime Versions**: Python `3.15.2` · Node.js `v26.13.1` · FFmpeg `9.0.2`
- **Live Models Verified**: DeepSeek `deepseek-chat` (Track A `18/18` + Track B Text-LLM `30/30`); Track B Tier 4 Live VLM = `TBD` (awaiting healthy multimodal endpoint)
<!-- BENCHMARK_SLOT:ENV_END -->
