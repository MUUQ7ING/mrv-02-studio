# MRV-02 Studio

**AI-Assisted Deterministic Music Video Orchestration & Production Workbench**

[English](README.md) · [简体中文](README.zh-CN.md) · [Architecture](docs/ARCHITECTURE.md) · [Benchmarks & Evals](docs/BENCHMARKS.md) · [User Guide](docs/USER_GUIDE.md)

[![CI](https://img.shields.io/badge/Tests-190%2B%20pytest%20%2B%2012%20AST%20Guards-22c55e)](#benchmarks--verification)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-GitHub%20Pages-ff5e2b)](https://muuq7ing.github.io/mrv-02-studio/)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-3776ab)](#quick-start)

**MRV-02 Studio** turns music playlists and local media into beat-locked, 1080p 60 fps music recommendation videos. It pairs **hybrid AI orchestration and audio signal analysis** with a **durable local-first FastAPI/SQLite backend** and a **deterministic Remotion rendering engine** where live browser previews match final MP4 exports frame for frame.

<p align="center">
  <img src="docs/assets/hero-preview.png" alt="MRV-02 Studio Workstation" width="100%" />
</p>

> **[Try the Interactive Demo in Your Browser →](https://muuq7ing.github.io/mrv-02-studio/)** *(Runs statically · 1.35 MB bundle · No install required)*
>
> Preloaded with 3 original CC0 synth tracks (`120 / 124 / 128 BPM`, Camelot `8B → 8B → 9B`), real beat grids & waveforms, pre-rendered 48 kHz PCM WAV transitions, live FFT audio-reactive visuals, and an interactive **AI Director** replay exported from a live DeepSeek run.
>
> Use the top quick bar to jump straight in: **`[AI DIRECTOR]`** (inspect harmonic routing, Diff approval & Undo) · **`[BEAT SYNC]`** (scrub beat-locked waveforms & WAV transitions) · **`[3D / FX]`** (explore the procedural WebGL2 hardware view & live FX rack).

---

## Visual Tour

| AI Director & Human-in-the-Loop Diff | 4×3 Multimodal Contact Sheet |
| :---: | :---: |
| ![AI Director HITL Diff & Approval](docs/assets/demo-01-director.gif) | ![Director Contact Sheet 4x3 Multimodal Scout](docs/assets/demo-02-contact-sheet.png) |
| Harmonic DP ordering, schema-constrained LLM planning, automatic beat-alignment repair, and selective Diff approval with 50-step Undo. | Samples 3 timeline frames (20% / 50% / 80%) per candidate and filters static covers via pixel motion before calling a vision/text model. |

| Beat-Locked Transitions & 48 kHz WAV Mix | Procedural WebGL2 3D Workstation |
| :---: | :---: |
| ![Sequence Beat Sync & PCM WAV Audio Mix](docs/assets/demo-03-beat-sync.gif) | ![Procedural WebGL2 3D Braun Workstation](docs/assets/demo-04-3d-fx.gif) |
| Visual cuts and pre-rendered 48 kHz PCM WAV transitions (`bass_swap`, `filter_sweep`, `echo_out`) stay cleanly decoupled without AAC priming drift. | Built without external 3D model files: procedural matte chassis, custom OLED glass shader, and inverse-matrix `matrix3d` DOM projection. |

---

## Highlights

### AI Orchestration & Audio Intelligence

- **Playlist Director Agent (`backend/director_agent.py`, `backend/qa_verifier.py`)**
  Pure LLM prompting breaks down quickly on structured video timelines. MRV-02 splits the job into a bounded 4-step workflow:
  1. **Deterministic routing**: Held-Karp DP (`N ≤ 12`, greedy + 2-opt for larger sets) optimizes Camelot key compatibility, BPM continuity, and energy arc.
  2. **Constrained generation**: A single strict-schema LLM call proposes visual stages, modifiers, transitions, and track commentary.
  3. **In-memory QA & self-repair**: `qa_verifier` checks schema validity, reveal-adjusted beat alignment (`≤ 3 frames`), modifier conflicts, and copy grounding in `< 20 ms`, snapping off-beat junctions deterministically and running at most one targeted LLM repair.
  4. **Human-in-the-loop approval**: The job pauses in `WAITING_APPROVAL` and hands a selective `PlaylistChanges` Diff to the UI, wired directly into the 50-step Undo stack.

  In live `deepseek-chat` evaluation across 18 multi-genre playlists, pure LLM prompting scored **5.6% schema pass / 0% beat alignment (`P95 14,241f`)**, while the hybrid agent reached **100% schema & QA pass (`P95 1f = 16.7 ms`)**, lifted Camelot compatibility from **67.2% → 98.0%**, and averaged **`$0.00236` per playlist**.

- **Zero-Download Contact Sheet Scouting (`backend/mv_scout.py`, `backend/ai_runtime.py`)**
  Instead of downloading full candidate videos or sending 12 separate frames to a model, MRV-02 samples 3 timeline snapshots per candidate, runs local pixel-MAD motion scoring (raising `Precision@1` from **63.3% → 86.7%** and static-cover rejection from **57.1% → 100%** in `~2 ms` at `$0` cost), and composites them into a single labeled 4×3 contact sheet with 4-tier graceful fallback. All LLM calls go through standard OpenAI-compatible HTTP APIs (DeepSeek, OpenAI, Gemini, or local Ollama), with third-party metadata sanitized and fenced inside `<untrusted_data>` XML tags.

- **Hybrid MIR & Lyric Synchronization (`backend/beatmap.py`, `backend/lyrics_sync.py`)**
  Neural beat and chorus detection (`CPJKU/beat_this` + `pychorus`) runs in an isolated subprocess with `--batch-stdin` startup amortization, backed by a zero-dependency NumPy fallback (STFT, Ellis DP beat tracking, and 24-key Camelot detection). Nonlinear lyric synchronization uses CENS + MrMsDTW to handle music videos with intro skits or mid-track pauses.

### Local-First Engine & Deterministic Rendering

- **Durable SQLite WAL Job Runtime (`backend/job_store.py`, `backend/job_runner.py`)**
  Long-running AI, media, and render tasks persist across four WAL-mode tables (`jobs`, `job_steps`, `job_events`, `llm_traces`) behind `JobStore` and `WorkerBackend` protocols. Supports idempotency keys, step-level `input_hash` checkpoints, crash-restart orphan recovery, non-blocking HITL approvals, `Last-Event-ID` resumable SSE, rotating JSONL logs with `contextvars` trace IDs, and `/healthz`, `/readyz`, `/api/metrics`.

- **End-to-End Type Safety & Local Concurrency (`backend/schema.py`, `backend/playlist_service.py`)**
  A single Pydantic v2 schema (`allow_inf_nan=False`, deterministic UUID5 IDs) generates TypeScript types for both `web/` and `remotion/` via `scripts/export_types.py` (enforced in CI). Local edits use canonical SHA-256 `revision` optimistic locking (`409` rebase), business-key async writebacks to prevent lost updates, atomic `fsync + os.replace` writes, reference-counted media GC, disk LRU eviction, loopback/LAN token auth, SSRF DNS checks, and streaming upload validation.

- **48 kHz PCM WAV DSP, Dual-Track NLE Timeline & Frame-Exact Rendering (`backend/audio_transitions.py`, `remotion/src/`)**
  Supports both pre-rendered 48 kHz PCM WAV bridges (`bass_swap`, `filter_sweep`, `echo_out`, eliminating ~21 ms AAC priming drift) and real-time A/B dual-track audio overlap mixing (`audio_overlap`, per-clip `audio_fade_in/out`) in a compact 60 px 1T/2T NLE timeline with timecode ruler, locked-scale drag, and instant overlap audition. Both the browser `<Player>` and offline 1080p 60 fps MP4 exports share one deterministic React render tree (AST-guarded against `Math.random` / `Date.now` across `remotion/src/`, with 30 s windowed FFT caching and a deterministic Apple Music-style fluid cover backdrop for audio-only tracks).

- **Tactile Hardware-Inspired Workbench & Portable Packaging (`docs/UI_WORKSTATION_SPEC.md`, `desktop/`)**
  Inspired by Braun and Teenage Engineering consoles, featuring Track Rack Camelot/BPM harmonic compatibility highlights, pure-audio waveform trimming, system font discovery (`GET /api/fonts`) for HUD and lyrics, ascending/descending track numbering, CSS `@layer` cascade guards, and standalone macOS / no-install Windows portable bundles (`build:win-portable`).

---

## System Architecture

```mermaid
flowchart TB
    subgraph Client["Web Studio (React 19 · WebGL2 · Remotion Player)"]
        UI["2D / Procedural 3D Console & Dynamic Island"]
        Player["Deterministic 60fps Player + Windowed FFT"]
        Demo["Static CC0 Demo & Live-Exported Trace Replay"]
    end

    subgraph API["FastAPI Layer (server.py · api/)"]
        Auth["Loopback / LAN Auth & Streaming Upload Guards"]
        Schema["Pydantic v2 Schema -> export_types.py"]
        SSE["Last-Event-ID SSE & Revision OCC"]
    end

    subgraph AI["AI Orchestration & Audio Intelligence"]
        Director["Playlist Director Agent (Held-Karp DP + qa_verifier)"]
        Scout["Multimodal Contact Sheet Scout (OpenAI-Compat API)"]
        MIR["Beatmap & DTW Sync (beat_this + Pure-NumPy Fallback)"]
    end

    subgraph Media["Media Pipeline & Durable Storage"]
        DSP["48kHz PCM WAV Transitions (SVF / LR2 / Echo)"]
        Render["Remotion 1080p60 Export + qa_junctions.py"]
        Store["SQLite WAL Jobs + Atomic IO + Disk LRU"]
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

## Benchmarks & Verification

Full methodology, live JSON/Markdown reports, and reproduction steps live in **[docs/BENCHMARKS.md](docs/BENCHMARKS.md)**.

| Area | Measured Result | How to Verify |
| --- | --- | --- |
| **Test Suite** | **190 fast pytest cases passing** (280+ incl. Playwright E2E) | `.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py` |
| **Static Architecture Guards** | **12 AST / regex rules** (layer boundaries, determinism across `remotion/src/`, CSS `@layer` order, UI spec, read-only app isolation) | `.venv/bin/pytest -v tests/test_architecture_rules.py` |
| **Concurrency & Job Durability** *(local)* | **0 lost updates** (`442.3 ops/s` OCC) · **`28.8k jobs/s`** SQLite WAL enqueue · **`0.92 ms`** crash recovery · **0 dropped** across 20 SSE subscribers (`P95 0.138 ms`) | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **48 kHz PCM WAV Transitions** *(local)* | 3 junctions cold render **`720 ms`** · content-addressed cache hit **`0.71 ms`** (`256 MB` LRU) | `.venv/bin/python scripts/bench_pipeline.py --markdown` |
| **Track A: Live Director Eval** *(`deepseek-chat`, 18 playlists)* | Pure LLM `5.6%` Schema / `0%` Beat-Align (`P95 14,241f`) → **Hybrid `100%` Schema & QA (`P95 1f = 16.7 ms`)**, Camelot **`67.2% → 98.0%`**, `168` snapped junctions, **`$0.00236 / playlist`** | [docs/BENCHMARKS.md](docs/BENCHMARKS.md#2-track-a--playlist-director-agent-live-api--deepseek-deepseek-chat--18-scenarios) |
| **Track B: Live Scout Ablation** *(`deepseek-chat`, 30 cases)* | Heuristic `63.3%` → **+MAD `86.7%` (`+23.4 pp`, Static `100%`, `$0`, `2 ms`)** → Text-LLM `86.7%` (`30/30` ok, `100%` Schema/Injection guard, `$0.00034`); live VLM row marked *TBD* (`85` vs `12×85` formula) | [docs/BENCHMARKS.md](docs/BENCHMARKS.md#3-track-b--mv-scout-candidate-ranking-ablation-live-deepseek-chat--30-cases--120-candidates) |
| **Schema Type Sync** | Single Pydantic schema → `web/` & `remotion/` TypeScript types | `.venv/bin/python scripts/export_types.py --check` |

---

## Quick Start

Requires **Python 3.10+**, **Node.js 22+**, and **FFmpeg**.

```bash
git clone https://github.com/MUUQ7ING/mrv-02-studio.git
cd mrv-02-studio

# 1. Python environment
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt

# 2. Frontend & Remotion dependencies
npm --prefix remotion ci
npm --prefix web ci
npm --prefix web run build

# 3. Optional: seed with the bundled example playlist
cp playlist.example.json playlist.json

# 4. Start the local workstation (http://127.0.0.1:8022)
.venv/bin/python server.py
```

### Preview the Static CC0 Demo Locally (No Backend Needed)

```bash
VITE_MRV_PUBLIC_DEMO=1 MRV_BASE_PATH=/ npm --prefix web run dev
```

### Run Tests, Benchmarks & Live Evals

```bash
# Schema contract check
.venv/bin/python scripts/export_types.py --check

# Fast test suite
.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py

# Backend concurrency, SQLite WAL, DSP cache & SSE benchmarks
.venv/bin/python scripts/bench_pipeline.py --markdown

# Live AI evaluations (BYOK) — or pass --mode offline for zero-cost CI pipeline checks
DEEPSEEK_API_KEY="sk-..." .venv/bin/python scripts/run_evals.py --mode live --track director --markdown -
OPENAI_API_KEY="sk-..."   .venv/bin/python scripts/run_evals.py --mode live --track mv_scout --markdown -
```

---

## License & Media Notice

Released under the [MIT License](LICENSE). Built-in demo tracks, cover art, lyrics, and trace fixtures are original CC0 assets. When importing your own local media or connecting third-party APIs, please ensure you hold the necessary rights and follow the respective terms of service.
