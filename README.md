# MRV-02 Studio — Hybrid AI Agentic & Deterministic Media Workbench

[English](README.md) · [简体中文](README.zh-CN.md) · [Architecture](docs/ARCHITECTURE.md) · [Benchmarks & Evals](docs/BENCHMARKS.md) · [User Guide](docs/USER_GUIDE.md)

[![CI](https://img.shields.io/badge/CI-pytest%20%2B%20TS%20%2B%20AST%20Guards-22c55e)](#verified-engineering-metrics)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776ab)](#quick-start)
[![React 19 + Remotion 4](https://img.shields.io/badge/Frontend-React%2019%20%2B%20Remotion%204-ff5e2b)](#system-architecture)

**MRV-02 Studio** is a local-first, AI-assisted deterministic audio-video orchestration engine and production workstation. It transforms raw music tracks and timelines into beat-locked, 1080p 60 fps MP4 compilations by combining **hybrid multimodal AI + MIR perception**, **durable local-first backend engineering**, and a **deterministic browser-to-MP4 Remotion rendering pipeline**.

> **Live CC0 Interactive Demo (Zero Backend Setup, Zero HTTP 501)**
> Includes 3 original CC0 synth tracks (`120 / 124 / 128 BPM`, Camelot `8B → 8B → 9B`), offline-computed MIR beat grids & waveforms, pre-rendered 48 kHz PCM WAV DJ transitions, real-time FFT visualizers, and interactive **AI Director / Contact Sheet Trace Replay** (with live undoable `PlaylistChanges` Diff).
>
> **Interactive Demo Scenarios** (available directly from the top Dynamic Island bar):
> `[AI DIRECTOR]` Replay MIR harmonic sorting, strict DSL diff, QA repair & apply with 50-step Undo · `[BEAT SYNC]` Inspect beat-locked waveforms & 48 kHz PCM WAV junctions · `[3D / FX]` Explore the procedural WebGL2 workstation & real-time FX companion.

---

## Two Core Engineering Pillars

### Pillar A — Hybrid AI Orchestration, MIR Perception & Evals

- **Zero-Download Director Contact Sheet (VLM Token Compression)**: Instead of downloading full candidate videos or sending 12 separate frames, `backend/mv_scout.py` samples 20% / 50% / 80% timeline snapshots, runs local pixel-MAD static-cover pre-filtering, and composites top candidates into a single numbered 4×3 contact sheet (`detail: "low"`) for one-shot VLM reranking (`0.68 VLM + 0.32 Heuristic` fusion) with 4-tier graceful degradation (`agent_vlm → agent_llm → heuristic_storyboard → heuristic`).
- **API-Only & Prompt-Injection Hardened**: Strictly standard OpenAI-compatible HTTP API (cloud BYOK or zero-key local Ollama / vLLM; zero local CLI subprocess execution). All untrusted third-party metadata is sanitized (`sanitize_untrusted_text`) and fenced inside `<untrusted_data>` XML boundaries.
- **Hybrid Neural + Pure-NumPy MIR**: Subprocess-isolated `CPJKU/beat_this` (RoPE Transformer) + `pychorus` with `--batch-stdin` cold-start amortization, backed by a zero-dependency pure-NumPy fallback (STFT + low-band flux + Ellis DP beat tracker + Camelot 24-key detection).
- **Nonlinear MV-to-Audio Lyric Alignment**: CENS + MrMsDTW (`scripts/sync_mv_lyrics_worker.py` with pure-NumPy fallback) automatically selects global linear offset vs. per-line non-linear timestamp warp while preserving `orig_time` for idempotent re-runs.
- **Playlist Director Agent (`backend/director_agent.py` + `backend/qa_verifier.py`)**: Bounded ≤4-step state-graph orchestration (`MIR_ROUTE` Held-Karp DP harmonic ordering → strict JSON Schema LLM planning → in-memory `qa_verifier` beat-alignment self-repair → `WAITING_APPROVAL` HITL Patch Diff integrated with the frontend 50-step Undo stack), backed by a dual-track offline/live Eval harness (`scripts/run_evals.py`).

### Pillar B — Durable Local-First Systems & Deterministic Media Engine

- **Three-Tier Single-Source Schema Contract**: `backend/schema.py` (Pydantic v2, `allow_inf_nan=False`, deterministic UUID5 `song_id`) generates TypeScript contracts for both `web/` and `remotion/` via `scripts/export_types.py`, CI-enforced with `--check`.
- **Durable SQLite WAL Job Runtime & Structured Observability**: Four-table workspace database (`jobs`, `job_steps`, `job_events`, `llm_traces`) behind `JobStore` / `WorkerBackend` Protocols with step-level `input_hash` checkpoints, crash-restart orphan recovery (`RUNNING → INTERRUPTED`), non-blocking `WAITING_APPROVAL` HITL tokens, `Last-Event-ID` resumable SSE, JSONL rotating logs (`contextvars` trace propagation), `/healthz`, `/readyz`, and `/api/metrics`.
- **Database-Grade Local Concurrency & Crash Safety**: Canonical SHA-256 `revision` optimistic concurrency control (`409` on conflict + fine-grained `PlaylistChanges` rebase), business-key async writeback preventing lost updates during long media jobs, `mkstemp → fsync → os.replace` atomic persistence, cross-project ref-counted media GC, and bounded disk LRU eviction for audio transitions and export bundles.
- **Security & Resource Hardening**: Fail-closed loopback / LAN session-token auth (`HttpOnly` + `SameSite=Strict` + `hmac.compare_digest`), fail-closed SSRF DNS validation, and streaming upload size/extension/magic-byte/`ffprobe` verification.
- **Priming-Free 48 kHz PCM WAV DSP & Dual-Clock Playback**: Pre-rendered uncompressed PCM WAV transition bridges (Cytomic SVF filter sweep, 160 Hz LR2 bass swap, BPM-synced echo) eliminate ~21 ms AAC codec priming pops; `AudioTransitionLayer.tsx` preloads Blob URLs while locking playback sources and keeping the Web Audio clock alive across backward seeks.
- **100% Deterministic Browser-to-MP4 Rendering**: Browser `<Player>` and offline 1080p 60 fps FFmpeg/Remotion export share one React/TS render tree (`remotion/src/`), with 30 s windowed FFT LRU caching, zero `Math.random` / `Date.now` (CI-enforced across all of `remotion/src/`), and automated frame-delta QA inspection (`scripts/qa_junctions.py`).
- **Creative Engineering Differentiator (≤10% Scope)**: A Braun / Teenage Engineering inspired hardware workstation built with procedural WebGL2 PBR geometry, custom OLED glass shader, inverse-matrix `matrix3d` DOM projection (zero external 3D models), and a **Design-as-Code** UI specification (`docs/UI_WORKSTATION_SPEC.md`) enforced by AST/regex rules in CI.

---

## System Architecture

```mermaid
flowchart TB
    subgraph Client["Web Workstation (React 19 + WebGL2 + Remotion Player)"]
        UI["2D / Procedural 3D Hardware Console & Dynamic Island"]
        Player["Shared Deterministic Remotion Player (60fps + Windowed FFT)"]
        Demo["Static CC0 Demo & AI Trace Replay Layer"]
    end

    subgraph API["FastAPI Gateway & Contracts (server.py + api/)"]
        Auth["Loopback / LAN Token Guard & Streaming Upload Validator"]
        Schema["Pydantic v2 Single-Source Schema -> export_types.py"]
        SSE["Backpressured SSE Event Stream & Revision OCC"]
    end

    subgraph AI["Pillar A: Hybrid AI & MIR Layer"]
        Scout["API-Only Multimodal Scout (4x3 Contact Sheet + XML Isolation)"]
        Director["Playlist Director Agent (Held-Karp DP + qa_verifier Self-Repair)"]
        MIR["Beatmap Engine (beat_this --batch-stdin + Pure-NumPy DP + DTW)"]
    end

    subgraph Media["Pillar B: Deterministic Media & Storage Layer"]
        DSP["48kHz PCM WAV Transitions (SVF Sweep / LR2 Bass Swap / Echo)"]
        Render["Remotion 1080p60 Renderer + qa_junctions.py Frame Verifier"]
        Store["SQLite WAL 4-Table Jobs + Atomic fsync/replace + Disk LRU"]
    end

    UI --> Auth
    Player <--> DSP
    Demo -.-> Player
    Auth --> Schema --> SSE
    API --> Scout
    API --> Director
    API --> MIR
    MIR --> DSP
    Director --> Render
    API --> Store
    DSP --> Render
```

---

## 60-Second Core Demo Walkthrough

| Window | Segment | Engineering Signal Demonstrated |
| --- | --- | --- |
| `00–08s` | **Rendered Result First** | 1080p 60 fps beat-locked transition between original CC0 synth tracks with word-timed lyrics & live FFT visualizers |
| `08–24s` | **AI Director & HITL Diff** | MIR extracts BPM/Camelot → Playlist Director produces harmonic order + constrained DSL + `qa_junctions` self-repair → 1-click apply & Undo |
| `24–30s` | **Contact Sheet Compression** | Single 4×3 director contact sheet filtering out static-cover audio traps in one VLM call |
| `30–46s` | **Backend & DSP Precision** | Sequence waveform downbeat snapping (`±35 ms`), independent visual/audio transition encoders, pre-rendered PCM WAV mix & state telemetry |
| `46–54s` | **Deterministic Parity** | Real-time FX companion parameter tuning matching offline MP4 output frame-for-frame |
| `54–60s` | **Creative Engineering & Verification** | Brief 3D hardware chassis inspection → green `pytest` + AST guardrails + architecture summary |

---

## Verified Engineering Metrics

| Category | Metric | Verification Command / Source |
| --- | --- | --- |
| **Automated Test Suite** | **169 fast pytest cases passed** (250+ total incl. Playwright E2E: SQLite WAL jobs, Director HITL, OCC, MIR/DTW, DSP, Remotion TS) | `.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py` |
| **Architecture & Compliance Guards** | **11 automated AST / regex rules** (layer boundaries, zero `Math.random`/`Date.now` in `remotion/src/`, UI spec, read-only app dir, compliance blocklist) | `.venv/bin/pytest -v tests/test_architecture_rules.py` |
| **Backend Concurrency & Durability** *(live local)* | **0 lost updates** (`442.3 ops/s` OCC) · **`28.8k jobs/s`** single-process SQLite WAL local enqueue · **`0.92 ms`** crash recovery · **0 dropped** across 20 SSE subscribers | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **48 kHz PCM WAV DSP Transitions** *(live local)* | 3 junctions cold render **`720 ms`** · content-addressed cache hit **`0.71 ms`** (`0 ms` AAC priming drift, 256 MB LRU) | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **AI Pipeline & System Invariants** | Held-Karp DP proven optimal (`N ≤ 12`); `qa_verifier` `< 20 ms` guarantees schema-valid, beat-aligned fallback; 4×3 contact sheet = `85` vs. `12 × 85` vision tokens *(analytical pricing formula)*; live model accuracy runnable via `--mode live` | [docs/BENCHMARKS.md](docs/BENCHMARKS.md) |
| **Cross-Tier Type Safety** | Single Pydantic schema → dual TS targets (`web/` & `remotion/`) | `.venv/bin/python scripts/export_types.py --check` |
| **Static CC0 Online Demo** | **`1.35 MB` total bundle** (3 original CC0 tracks, MIR beatmaps, waveforms, lyrics, 2 PCM WAV bridges, AI replay traces; **0 HTTP 501**) | `VITE_MRV_PUBLIC_DEMO=1 npm --prefix web run build` |

---

## Quick Start

Requires **Python 3.10+**, **Node.js 22+**, and **FFmpeg**.

```bash
# 1. Create Python environment and install core dependencies
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt

# 2. Install Remotion & Web workspace dependencies and build the frontend
npm --prefix remotion ci
npm --prefix web ci
npm --prefix web run build

# 3. Copy the clean CC0 example timeline (optional; server starts cleanly even without it)
cp playlist.example.json playlist.json

# 4. Launch the local workstation (http://127.0.0.1:8022)
.venv/bin/python server.py
```

### Run the Interactive CC0 Demo Locally (No Backend Needed)

```bash
VITE_MRV_PUBLIC_DEMO=1 MRV_BASE_PATH=/ npm --prefix web run dev
```

### Verification & Quality Gates

```bash
# Verify Pydantic -> TypeScript schema parity
.venv/bin/python scripts/export_types.py --check

# Run fast backend, MIR, AI, DSP, Remotion TS, and architecture tests
.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py

# Run backend concurrency, WAL durability, DSP cache, and SSE fan-out benchmarks
.venv/bin/python scripts/bench_pipeline.py --markdown

# Run offline AI pipeline integration checks (oracle-mocked) or live BYOK model evals
.venv/bin/python scripts/run_evals.py --mode offline --markdown -
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track director --markdown -

# Dry-run frame-accurate transition reveal QA
.venv/bin/python scripts/qa_junctions.py --dry-run
```

---

## Completed Milestones & Next Steps

- [x] **SQLite WAL 4-Table Task State Machine** (`jobs`, `job_steps`, `job_events`, `llm_traces`): durable checkpoints, per-resource concurrency locks, crash-recovery resume, and `Last-Event-ID` resumable SSE.
- [x] **Structured Observability**: JSONL rotating logs with `contextvars` trace propagation, `/healthz`, `/readyz`, and `/api/metrics` (latency, error rate, and LLM token/cost ledger).
- [x] **Playlist Director Agent & Live HITL UI**: Bounded ≤4-step orchestration (Held-Karp DP harmonic sort → strict JSON Schema generation → `qa_verifier` automated beat-alignment repair → `WAITING_APPROVAL` HITL Diff with selective song approval & 50-step Undo).
- [x] **Offline Pipeline Checks, Live Eval Harness & Backend Benchmarks**: Reproducible local backend stress benchmarks (`scripts/bench_pipeline.py`) and dual-track eval harness (`scripts/run_evals.py`, supporting CI offline checks & BYOK `--mode live`) documented in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).
- [ ] **Optional Cloud Worker Adapter**: Plug PostgreSQL + distributed render workers behind the existing `JobStore` / `WorkerBackend` Protocols for multi-tenant cloud deployment.

---

## Legal & Compliance Notice

MRV-02 Studio is a **local-first media editing, MIR analysis, and deterministic video rendering workbench**.

- All bundled demo audio, cover art, lyrics, and contact-sheet fixtures in this repository are **100% original CC0 / synthetic assets**.
- This repository contains **no copyrighted audio/video files**, **no reverse-engineered private authentication**, and **no DRM circumvention or gray-market media scrapers**.
- Optional public URL metadata/media adapters and external `AudioProvider` plugins are strictly user-supplied; users are solely responsible for ensuring they hold appropriate rights and comply with all applicable copyright laws and third-party Terms of Service.

## License

Released under the [MIT License](LICENSE).
