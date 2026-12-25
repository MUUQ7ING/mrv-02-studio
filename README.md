# MRV-02 Studio — Hybrid AI Agentic & Deterministic Media Workbench

[English](README.md) · [简体中文](README.zh-CN.md) · [Architecture](docs/ARCHITECTURE.md) · [Benchmarks & Evals](docs/BENCHMARKS.md) · [User Guide](docs/USER_GUIDE.md)

[![CI](https://img.shields.io/badge/CI-169%20pytest%20%2B%2011%20AST%20Guards-22c55e)](#verified-engineering-metrics)
[![Live Demo](https://img.shields.io/badge/Live%20CC0%20Demo-GitHub%20Pages-ff5e2b)](https://muuq7ing.github.io/mrv-02-studio/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776ab)](#quick-start)

**MRV-02 Studio** is a local-first, AI-assisted deterministic audio-video orchestration engine and production workstation. It transforms raw music tracks and timelines into beat-locked, 1080p 60 fps MP4 compilations by combining **hybrid multimodal AI + MIR perception**, **durable SQLite WAL local-first backend engineering**, and a **deterministic browser-to-MP4 Remotion rendering pipeline**.

<p align="center">
  <img src="docs/assets/hero-preview.png" alt="MRV-02 Studio Workstation with Live 60fps Audio-Reactive Stage, Beat Grid, and Dynamic Island" width="100%" />
</p>

> **[Launch Live CC0 Interactive Demo →](https://muuq7ing.github.io/mrv-02-studio/)** *(Zero Backend Setup · Zero HTTP 501 · 1.35 MB Bundle)*
> Includes 3 original CC0 synth tracks (`120 / 124 / 128 BPM`, Camelot `8B → 8B → 9B`), offline-computed MIR beat grids & waveforms, pre-rendered 48 kHz PCM WAV DJ transitions, real-time FFT visualizers, and interactive **AI Director / Scout Trace Replay** powered by real DeepSeek live evaluation snapshots (with undoable `PlaylistChanges` Diff).
>
> **Top Dynamic Island Quick Scenarios**: `[AI DIRECTOR]` Inspect MIR harmonic routing, constrained DSL diff & QA self-repair (with 50-step Undo) · `[BEAT SYNC]` Scrub beat-locked waveforms & 48 kHz PCM WAV junctions · `[3D / FX]` Explore the procedural WebGL2 workstation & real-time FX companion.

---

## Visual Showcase

| AI Director Agent & HITL Patch Diff | Zero-Download 4×3 Director Contact Sheet |
| :---: | :---: |
| ![AI Director HITL Diff & Approval](docs/assets/demo-01-director.gif) | ![Director Contact Sheet 4x3 Multimodal Scout](docs/assets/demo-02-contact-sheet.png) |
| Bounded ≤4-step orchestration (Held-Karp DP → strict DSL → `qa_verifier` beat snapping → selective `WAITING_APPROVAL` Diff + 50-step Undo). | Composites 4 candidates × 3 frames (20% / 50% / 80%) + pixel-MAD static-cover pre-filtering (`85` vs. `12 × 85` vision tokens by pricing formula). |

| Beat-Locked Sequence & 48 kHz PCM WAV Mix | Creative Engineering Differentiator (≤10% Scope) |
| :---: | :---: |
| ![Sequence Beat Sync & PCM WAV Audio Mix](docs/assets/demo-03-beat-sync.gif) | ![Procedural WebGL2 3D Braun Workstation](docs/assets/demo-04-3d-fx.gif) |
| Independent visual reveal & pre-rendered PCM WAV DJ transitions (`bass_swap` / `filter_sweep` / `echo_out`) with `0 ms` AAC priming drift. | Zero external 3D models: procedural WebGL2 matte chassis, custom OLED glass shader & inverse-matrix `matrix3d` DOM projection. |

---

## Two Core Engineering Pillars

### Pillar A — Hybrid AI Orchestration, MIR Perception & Live Evals

- **Playlist Director Agent (`backend/director_agent.py` + `backend/qa_verifier.py`)**: Bounded ≤4-step state-graph orchestration (`MIR_ROUTE` Held-Karp DP harmonic ordering → strict JSON Schema LLM planning → in-memory `qa_verifier` beat-alignment self-repair → `WAITING_APPROVAL` HITL Patch Diff integrated with the 50-step Undo stack). In live `deepseek-chat` evaluation across 18 scenarios, Pure LLM prompting scored **5.6% Schema Pass / 0.0% Beat-Align (`P95 Δ 14,241f`)**, whereas the Hybrid architecture achieved **100.0% Schema & QA Pass (`P95 Δ 1f = 16.7 ms`)**, lifted Camelot compatibility **`67.2% → 98.0%`**, and snapped **`168`** junctions at **`$0.00236 / playlist`**.
- **Zero-Download Director Contact Sheet (`backend/mv_scout.py`)**: Samples 20% / 50% / 80% frames, runs local pixel-MAD static-cover pre-filtering (lifting live Track B `Precision@1` from **`63.3% → 86.7% (+23.4 pp)`** and static-cover rejection from **`57.1% → 100.0%`** at `$0` cost in `~2 ms`), and composites candidates into a single 4×3 contact sheet with 4-tier graceful degradation (`agent_vlm → agent_llm → heuristic_storyboard → heuristic`).
- **API-Only & Prompt-Injection Hardened (`backend/ai_runtime.py`)**: Strictly standard OpenAI-compatible HTTP API (DeepSeek / OpenAI / Gemini / zero-key local Ollama; zero local CLI subprocess execution). All untrusted third-party metadata is sanitized (`sanitize_untrusted_text`) and fenced inside `<untrusted_data>` XML tags (`100%` injection rejection in live Track B testing).
- **Hybrid Neural + Pure-NumPy MIR**: Subprocess-isolated `CPJKU/beat_this` (RoPE Transformer) + `pychorus` with `--batch-stdin` cold-start amortization, backed by a zero-dependency pure-NumPy fallback (STFT + Ellis DP beat tracker + Camelot 24-key detection) and CENS + MrMsDTW nonlinear lyric sync (`scripts/sync_mv_lyrics_worker.py`).

### Pillar B — Durable Local-First Systems & Deterministic Media Engine

- **Durable SQLite WAL 4-Table Job Runtime & Structured Observability**: `backend/job_store.py` + `backend/job_runner.py` (`jobs`, `job_steps`, `job_events`, `llm_traces`) behind `JobStore` / `WorkerBackend` Protocols with step-level `input_hash` checkpoints, crash-restart orphan recovery (`RUNNING → INTERRUPTED`), non-blocking `WAITING_APPROVAL` HITL tokens, `Last-Event-ID` resumable SSE, rotating JSONL logs (`contextvars` trace propagation), `/healthz`, `/readyz`, and `/api/metrics`.
- **Three-Tier Single-Source Schema Contract**: `backend/schema.py` (Pydantic v2, `allow_inf_nan=False`, deterministic UUID5 `song_id`) generates TypeScript contracts for both `web/` and `remotion/` via `scripts/export_types.py`, CI-enforced with `--check`.
- **Database-Grade Local Concurrency & Security Hardening**: Canonical SHA-256 `revision` OCC (`409` + fine-grained `PlaylistChanges` rebase), business-key async writeback preventing lost updates, `mkstemp → fsync → os.replace` atomic IO, cross-project ref-counted media GC, bounded disk LRU eviction, fail-closed loopback/LAN token auth, fail-closed SSRF DNS validation, and streaming upload size/extension/magic-byte/`ffprobe` checks.
- **Priming-Free 48 kHz PCM WAV DSP & 100% Deterministic Rendering**: Pre-rendered uncompressed PCM WAV transitions (`backend/audio_transitions.py`) eliminate ~21 ms AAC priming pops; browser `<Player>` and offline 1080p 60 fps MP4 export share one deterministic `remotion/src/` render tree (zero `Math.random` / `Date.now` enforced by AST guards across all of `remotion/src/`, plus 30 s windowed FFT LRU caching).
- **Systems-Driven Creative Engineering (≤10% Scope)**: Braun / Teenage Engineering inspired hardware console (`docs/UI_WORKSTATION_SPEC.md`) enforced as **Design-as-Code** via AST/regex rules in CI.

---

## System Architecture

```mermaid
flowchart TB
    subgraph Client["Web Workstation (React 19 + WebGL2 + Remotion Player)"]
        UI["2D / Procedural 3D Hardware Console & Dynamic Island"]
        Player["Shared Deterministic Remotion Player (60fps + Windowed FFT)"]
        Demo["Static CC0 Demo & Live-Exported AI Trace Replay"]
    end

    subgraph API["FastAPI Gateway & Contracts (server.py + api/)"]
        Auth["Loopback / LAN Token Guard & Streaming Upload Validator"]
        Schema["Pydantic v2 Single-Source Schema -> export_types.py"]
        SSE["Last-Event-ID Resumable SSE & Revision OCC"]
    end

    subgraph AI["Pillar A: Hybrid AI & MIR Layer"]
        Director["Playlist Director Agent (Held-Karp DP + qa_verifier Self-Repair)"]
        Scout["API-Only Multimodal Scout (4x3 Contact Sheet + XML Isolation)"]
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
    API --> Director
    API --> Scout
    API --> MIR
    MIR --> DSP
    Director --> Render
    API --> Store
    DSP --> Render
```

---

## Verified Engineering Metrics

| Category | Measured Result | Verification Command / Source |
| --- | --- | --- |
| **Automated Test Suite** | **169 fast pytest cases passed** (250+ total incl. Playwright E2E: SQLite WAL jobs, Director HITL, OCC, MIR/DTW, DSP, Remotion TS) | `.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py` |
| **Architecture & Compliance Guards** | **11 automated AST / regex rules** (layer boundaries, zero `Math.random`/`Date.now` in `remotion/src/`, UI spec, read-only app dir, compliance blocklist) | `.venv/bin/pytest -v tests/test_architecture_rules.py` |
| **Backend Concurrency & Durability** *(live local)* | **0 lost updates** (`442.3 ops/s` OCC) · **`28.8k jobs/s`** single-process SQLite WAL local enqueue · **`0.92 ms`** crash recovery · **0 dropped** across 20 SSE subscribers (`P95 0.138 ms`) | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **48 kHz PCM WAV DSP Transitions** *(live local)* | 3 junctions cold render **`720 ms`** · content-addressed cache hit **`0.71 ms`** (`0 ms` AAC priming drift, 256 MB LRU) | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **Track A: Live Director Eval** *(`deepseek-chat`, 18 scenarios)* | Pure LLM `5.6%` Schema / `0%` Beat-Align (`P95 14,241f`) → **Hybrid `100%` Schema & QA (`P95 1f = 16.7 ms`)**, Camelot **`67.2% → 98.0%`**, `168` snapped junctions, **`$0.00236 / playlist`** | [docs/BENCHMARKS.md](docs/BENCHMARKS.md#2-track-a--playlist-director-agent-live-api--deepseek-deepseek-chat--18-scenarios) |
| **Track B: Live Scout Ablation** *(`deepseek-chat`, 30 cases)* | Heuristic `63.3%` → **+MAD `86.7%` (`+23.4 pp`, Static `100%`, `$0`, `2 ms`)** → Live Text-LLM `86.7%` (`30/30` ok, `100%` Schema/Injection guard, `$0.00034`); Tier 4 Live VLM = *TBD* (`85` vs `12×85` formula) | [docs/BENCHMARKS.md](docs/BENCHMARKS.md#3-track-b--mv-scout-candidate-ranking-ablation-live-deepseek-chat--30-cases--120-candidates) |
| **Cross-Tier Type Safety** | Single Pydantic schema → dual TS targets (`web/` & `remotion/`) | `.venv/bin/python scripts/export_types.py --check` |
| **Static CC0 Online Demo** | **`1.35 MB` total bundle** (3 original CC0 tracks, MIR beatmaps, waveforms, lyrics, 2 PCM WAV bridges, live-exported DeepSeek traces; **0 HTTP 501**) | [Live Demo](https://muuq7ing.github.io/mrv-02-studio/) |

---

## Quick Start

Requires **Python 3.10+**, **Node.js 22+**, and **FFmpeg**.

```bash
git clone https://github.com/MUUQ7ING/mrv-02-studio.git
cd mrv-02-studio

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

### Verification, Benchmarks & Live Evals

```bash
# Verify Pydantic -> TypeScript schema parity
.venv/bin/python scripts/export_types.py --check

# Run fast backend, MIR, AI, DSP, Remotion TS, and architecture tests
.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py

# Run backend concurrency, SQLite WAL durability, DSP cache, and SSE fan-out benchmarks
.venv/bin/python scripts/bench_pipeline.py --markdown

# Run live BYOK AI evaluations (or --mode offline for zero-cost CI wiring checks)
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track director --markdown -
OPENAI_API_KEY="sk-..."   .venv/bin/python scripts/run_evals.py --mode live --track mv_scout --markdown -
```

---

## Legal & Compliance Notice

MRV-02 Studio is a **local-first media editing, MIR analysis, and deterministic video rendering workbench**.

- All bundled demo audio, cover art, lyrics, and contact-sheet fixtures in this repository are **100% original CC0 / synthetic assets**.
- This repository contains **no copyrighted audio/video files**, **no reverse-engineered private authentication**, and **no DRM circumvention or gray-market media scrapers**.
- Optional public URL metadata/media adapters and external `AudioProvider` plugins are strictly user-supplied; users are solely responsible for ensuring they hold appropriate rights and comply with all applicable copyright laws and third-party Terms of Service.

## License

Released under the [MIT License](LICENSE).
