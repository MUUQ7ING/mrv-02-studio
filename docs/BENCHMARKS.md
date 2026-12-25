# MRV-02 Studio — Engineering Benchmarks & Pipeline Verification

[English README](../README.md) · [简体中文 README](../README.zh-CN.md) · [Architecture](ARCHITECTURE.md)

This report separates **live local backend performance benchmarks** (`scripts/bench_pipeline.py`) from **deterministic offline AI pipeline integration checks** (`scripts/run_evals.py --mode offline`) and **live LLM/VLM evaluation commands** (`--mode live`).

> **Strict Methodology Disclosure**
> - **Section 1 (Backend Systems Benchmark)**: **Live local measurements** executed directly on real SQLite WAL storage, 48 kHz NumPy DSP transitions, FastAPI OCC handlers, and the in-process SSE event bus (`Darwin arm64`, Python `3.15.2`, FFmpeg `9.0.2`).
> - **Sections 2 & 3 (AI Pipeline Integration Checks — `mode=offline`)**: Offline mode uses **oracle-mocked LLM/VLM responses derived from fixture labels** so CI can deterministically verify schema enforcement, Held-Karp DP routing, `qa_verifier` beat-snapping, repair retries, and 4-tier fallbacks without network flakiness. **Offline numbers validate pipeline wiring and deterministic system invariants only — they do NOT measure real LLM/VLM model accuracy.** Real model accuracy columns remain `TBD` until executed with a live API key (`--mode live`).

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

## 2. Track A — Playlist Director Pipeline Integration Checks *(offline, oracle-mocked LLM)*

Dataset: **18 multi-genre CC0 / synthetic playlist scenarios** (`evals/director/`).

> **Note**: In `--mode offline`, mock LLM responses are constructed from scenario fixtures. The checks below verify **deterministic system properties** (Held-Karp DP optimality, in-memory `qa_verifier` latency and beat snapping, strict Pydantic validation, and fallback guarantees) rather than live LLM creative quality.

<!-- BENCHMARK_SLOT:EVAL_DIRECTOR_START -->
| Check / System Property | Deterministic Verification (`mode=offline`) | Live Model Accuracy (`mode=live`) |
| --- | --- | --- |
| **Held-Karp DP Harmonic & BPM Routing** (`N ≤ 12`, pure MIR) | Verified optimal against brute-force permutations (`tests/test_director_agent.py`); raises Camelot compatibility `67.2% → 98.0%` and lowers median BPM jump `7.7 → 4.3` across 18 scenarios | Same deterministic MIR layer (`0` LLM calls) |
| **In-Memory `qa_verifier` & Beat Snapping** | Pure-memory verification `< 20 ms` (offline P95 `4 ms`); snaps out-of-phase cuts within `|Δ| ≤ 1f` (`≤ 16.7 ms` @60fps) on all 18 scenarios | Same deterministic guardrail (`|Δ| ≤ 3f` invariant) |
| **Schema Validation + Repair Retry + Fallback Invariant** | Strict Pydantic v2 validation + max 1 targeted repair retry + deterministic baseline fallback guarantees `100%` schema-valid, QA-passing output regardless of upstream LLM failures | `TBD` — run: `DEEPSEEK_API_KEY=... .venv/bin/python scripts/run_evals.py --mode live --track director --markdown -` |
| **Live Copy Grounding & Creative Quality** | *Not measured offline (oracle-mocked)* | `TBD` — run `--mode live` |
<!-- BENCHMARK_SLOT:EVAL_DIRECTOR_END -->

---

## 3. Track B — Director Contact Sheet Pipeline Integration Checks *(offline, oracle-mocked VLM)*

Dataset: **30 desensitized, zero-scraper candidate cases (120 candidates total)** (`evals/mv_scout/`).

> **Note**: In `--mode offline`, mock VLM/LLM scorers inspect fixture labels to verify 4-tier degradation and JSON parsing paths. Offline pass rates **must not** be cited as VLM precision; only deterministic signal layers and analytical vision-token pricing formulas apply offline.

<!-- BENCHMARK_SLOT:EVAL_SCOUT_START -->
| Component / Property | Deterministic / Analytical Fact (`mode=offline`) | Live Model Evaluation (`mode=live`) |
| --- | --- | --- |
| **Local Pixel-MAD Static-Cover Pre-Filter** (real PIL/NumPy, `0` LLM) | Real pixel-MAD across 20% / 50% / 80% frames flags synthetic static covers with `0` API calls and `0` vision tokens | Same deterministic pre-filter |
| **4×3 Director Contact Sheet Vision Token Formula** *(analytical OpenAI vision pricing)* | Single `detail: "low"` contact sheet = **`85` tokens** vs. 12 separate images (`12 × 85 = 1,020` low / `~3,060` high) → **`-91.7%` (low) / `-97.2%` (high)** theoretical vision-token reduction | Verify actual `usage.prompt_tokens` via `--mode live` |
| **XML `<untrusted_data>` Isolation & 4-Tier Degradation** | Verified wiring across `agent_vlm → agent_llm → heuristic_storyboard → heuristic` with strict XML boundary escaping | Same runtime guardrail |
| **Live VLM Precision@1 / Noise Rejection** | *Not measured offline (oracle-mocked)* | `TBD` — run: `OPENAI_API_KEY=... .venv/bin/python scripts/run_evals.py --mode live --track mv_scout --markdown -` |
<!-- BENCHMARK_SLOT:EVAL_SCOUT_END -->

---

## 4. Reproducibility Commands & Environment Specification

```bash
# 1. Backend concurrency, SQLite WAL durability, DSP cache, and SSE fan-out stress suite (live local)
.venv/bin/python scripts/bench_pipeline.py --markdown

# 2. Offline AI pipeline integration checks (oracle-mocked, CI-safe, zero API cost)
.venv/bin/python scripts/run_evals.py --mode offline --markdown -

# 3. Real LIVE model evaluation (BYOK — DeepSeek / OpenAI / Gemini OpenAI-compatible API)
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track director --markdown -
OPENAI_API_KEY="sk-..."   .venv/bin/python scripts/run_evals.py --mode live --track all --markdown -

# 4. Export trace snapshots into the static CC0 online demo (web/public/demo/traces/)
.venv/bin/python scripts/run_evals.py --mode offline --export-demo-traces
```

<!-- BENCHMARK_SLOT:ENV_START -->
- **Hardware / OS**: Apple Silicon (`Darwin arm64`)
- **Runtime Versions**: Python `3.15.2` · Node.js `v26.13.1` · FFmpeg `9.0.2`
- **Verification Scope**: Section 1 = **live local measurements**; Sections 2 & 3 = **offline pipeline integration checks (oracle-mocked LLM/VLM)** + live API evaluation commands (`--mode live`)
<!-- BENCHMARK_SLOT:ENV_END -->
