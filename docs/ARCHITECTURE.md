# MRV-02 Studio — System Architecture

This document captures the technical architecture, consistency invariants, deterministic media pipeline, hybrid AI/MIR design, and local-to-cloud portability boundaries of **MRV-02 Studio**. For reproducible stress metrics and AI ablation tables, see [BENCHMARKS.md](BENCHMARKS.md).

---

## 1. Layered System Topology & AST Guardrails

MRV-02 enforces strict unidirectional layering verified automatically on every test run by `tests/test_architecture_rules.py`:

1. **Composition Entry (`server.py`)**: Thin ASGI assembly only (`create_app`, ≤120 lines, forbidden from importing `subprocess`, `shutil`, or `tempfile`).
2. **HTTP & SSE Gateway (`api/`)**: Domain-split FastAPI routers (`playlist`, `projects`, `media`, `lyrics`, `sources`, `download`, `render`, `system`) + fail-closed loopback/LAN authentication middleware (`api/access.py`). Routers are AST-blocked from importing `subprocess` or `shutil` directly.
3. **Domain Services (`backend/`)**: Schema validation, optimistic concurrency, media/DSP processing, MIR beat/lyric analysis, API-only multimodal scouting, and task execution.
4. **Deterministic Render Engine (`remotion/src/`)**: Frame-addressed React/TypeScript video composition shared verbatim between live browser `<Player>` previews and headless 1080p 60 fps MP4 exports, including a deterministic procedural fluid cover backdrop (`FluidBackdrop.tsx`), real-time A/B dual-track audio overlap mixing, and ascending/descending track numbering.
5. **Interactive Workstation (`web/src/`)**: React 19 + Vite workspace with explicit CSS `@layer` cascade ordering, isolated 60 fps external stores, Track Rack Camelot/BPM harmonic highlights, pure-audio waveform trimming, compact 1T/2T NLE sequence lanes, installed system font selection (`GET /api/fonts`), procedural WebGL2 3D chassis projection, and static CC0 demo replay (`web/src/api/publicDemo.ts`).
6. **Optional Offline Desktop Shell (`desktop/`)**: Electron wrapper for macOS and no-install Windows portable folders (`build:win-portable`), enforcing four-directory separation (`MRV_APP_DIR` read-only vs. `MRV_DATA_DIR`, `MRV_CONFIG_DIR`, `MRV_CACHE_DIR` writable—verified under `chmod 0o555` in CI).

---

## 2. Three-Tier Single-Source Schema Contract

`backend/schema.py` is the sole truth source for timeline configuration:

- **Validation Invariants**: Pydantic v2 models enforce `allow_inf_nan=False`, bounded numeric domains, regex-validated relative asset paths, cross-field `@model_validator` rules, and deterministic UUID5 `song_id` derivation.
- **Runtime Field Stripping**: Derived status flags and harmonic telemetry (`RUNTIME_SONG_FIELDS`, such as `has_file`, `has_audio`, `has_beat`, `detected_bpm`, `camelot_key`, `musical_key`) are injected dynamically on `GET /api/playlist` and stripped unconditionally before persistence.
- **Codegen Sync**: `scripts/export_types.py` generates synchronized TypeScript definitions into `web/src/types/generated.ts` and `remotion/src/types/generated.ts`. CI runs `export_types.py --check` to prevent drift.

---

## 3. Local-First Concurrency, Crash Safety & Resource Hygiene

Without requiring an external database server, the storage layer maintains database-grade local invariants:

- **Optimistic Concurrency Control (OCC)**: `backend/playlist_service.py` hashes canonical runtime-stripped playlist JSON into a 16-char SHA-256 `revision`. Mutations (`POST /api/playlist`, `PATCH /api/songs/{song_id}`) check `expected_revision`, returning `HTTP 409` on stale writes and supporting structured `PlaylistChanges` diffs with order conflict detection.
- **Lost-Update Prevention**: Background media workers never blindly overwrite array indices. `backend/pipeline.py:update_song_under_lock` re-resolves songs by stable business key (`make_song_key` / `resolve_song_index`) and applies minimal field patches under lock—preserving concurrent user edits or reorders.
- **Crash-Safe Atomic IO**: All persistent JSON, WAV manifests, and uploaded assets write via same-directory `tempfile.mkstemp → flush + os.fsync → os.replace`.
- **Cross-Project Reference-Counted GC**: Removing a song or project scans the active timeline and all `playlist_projects/*/playlist.json` references before reclaiming unreferenced media.
- **Bounded Disk LRU Eviction & Upload Safety**:
  - `backend/audio_transitions.py` evicts unreferenced transition WAV caches beyond a configurable byte budget (`MRV_AUDIO_TRANSITION_CACHE_MAX_MB`, default 256 MB) while protecting active manifest entries.
  - `backend/remotion_runner.py` prunes old export bundles (`MRV_EXPORT_BUNDLE_MAX_MB` / max count).
  - `backend/media_upload.py` and `backend/overlay_assets.py` enforce streaming byte limits (`413`), extension allowlists, magic-byte signatures, and `ffprobe` container checks (`400`).
  - `backend/preprocess.py` validates remote cover URLs fail-closed on DNS errors.

---

## 4. Deterministic Rendering & Dual-Clock Audio/Video Decoupling

### Frame-Level Determinism
- Every visual animation, particle field, glitch slice, and beat pulse in `remotion/src/` is a pure function of `(frame, fps, inputProps, windowedAudioData, beatMap)`.
- `tests/test_architecture_rules.py` statically enforces zero `Math.random` and zero `Date.now` across all of `remotion/src/` (all stochastic textures use seeded `remotion.random(seed)` or integer hash noise).
- `AudioAnalysisProvider` shares a single 30-second sliding-window audio decode per segment with a 256-slot FFT LRU cache, and `CompactPreviewProvider` scales non-fullscreen live canvas backing buffers to `2/3` resolution while keeping fullscreen and offline MP4 exports at full 1080p.

### Independent Audio & Video Transitions
```mermaid
sequenceDiagram
    participant Out as Outgoing Segment A
    participant Bridge as Pre-rendered 48kHz PCM WAV Bridge
    participant In as Incoming Segment B
    participant WebAudio as Web Audio Clock

    Note over Out,In: Shared edit point = Incoming Clip Start Frame (independent of visual reveal offset)
    Out->>Bridge: Preload WAV bytes -> Blob URL (1.25s before cut, unmounted from audio pool)
    Out->>Out: Dry audio ends cleanly at (cut - before_cut_frames)
    Bridge->>WebAudio: Mount Audio element at exact start frame (locked playbackSrc)
    In->>In: Visual TransitionSeries overlaps independently using REVEAL[style]
    In->>WebAudio: Dry incoming audio resumes seamlessly after bridge
    Note over WebAudio: Backward seek keeps Web Audio context alive to prevent playback drift
```

- **Why Uncompressed PCM WAV + Dual-Track Overlap?** Encoded AAC streams carry ~21 ms encoder priming padding, causing audible clicks and phase shifts at sample-accurate DJ crossfades. Pre-rendering Cytomic SVF filter sweeps, 160 Hz Linkwitz-Riley 2nd-order bass swaps, and BPM-synced echo tails into 48 kHz stereo PCM WAV eliminates codec priming drift; when a junction enables explicit `audio_overlap > 0`, the WAV bridge is bypassed in favor of frame-accurate A/B dual-track mixing with configurable per-song / per-clip `audio_fade_in` and `audio_fade_out` ramps.
- **Automated Junction QA**: `scripts/qa_junctions.py` replicates the Remotion transition reveal timeline math, computes beat-frame deltas (`deltaA / deltaB`), and renders `-6f..+6f` contact strips for regression inspection.

---

## 5. Hybrid AI & MIR Architecture

### Perception & Signal Layer (Deterministic + Neural)
- **Beat & Structure Tracking (`backend/beatmap.py`)**:
  - Primary path: Isolated `.venv-beats` subprocess invoking `CPJKU/beat_this` + `pychorus`, with `--batch-stdin` support (`analyze_songs_beats_batch`) to amortize PyTorch startup across playlists and `FFMPEG_PATH` propagation.
  - Fallback path: Zero-dependency pure-NumPy STFT, low-band onset flux, autocorrelation tempo estimator with harmonic disambiguation, Ellis (2007) dynamic-programming beat tracker, bar-level Chroma self-similarity highlights, and Krumhansl-Schmuckler 24-key / Camelot wheel mapping.
- **Nonlinear Lyric Synchronization (`backend/lyrics_sync.py` + `scripts/sync_mv_lyrics_worker.py`)**:
  - Compares MV audio against a local reference audio track (or optional external `AudioProvider`) via 10 Hz CENS + MrMsDTW (with pure-NumPy CENS+DTW fallback).
  - Selects global linear `lyrics_offset` when residual `std <= 0.28s` and `p90 <= 0.45s`, otherwise applies monotonic per-line timestamp warping while preserving `orig_time`.

### Multimodal Scouting (`backend/mv_scout.py`)
- **API-Only Execution**: Standard OpenAI-compatible HTTP endpoints (cloud BYOK or local Ollama/vLLM). No shell/CLI subprocess execution.
- **Prompt-Injection Defense**: Untrusted metadata passes through `sanitize_untrusted_text` (strips control/bidi chars, normalizes whitespace, escapes `<`/`>`/`&`, caps length) and is enclosed in `<untrusted_data field="...">` XML blocks.
- **Visual Compression**: Composites 4 candidates × 3 sampled timeline frames (20% / 50% / 80%) into a single labeled 4×3 **Director Contact Sheet** with local pixel-MAD static-frame pre-filtering, cutting visual token overhead by ~83% compared to 12 separate images.

### Unified Runtime & `AiTraceSnapshot` Contract
To prevent split logging/SSE/state pipelines between backend jobs and AI agents, the runtime converges onto a single SQLite WAL workspace database (`.mrv-studio.db`, four tables: `jobs`, `job_steps`, `job_events`, `llm_traces`) and a unified frontend replay/live projection (`AiTraceSnapshot`):

- **SQLite WAL Tables**:
  - `jobs`: `job_id`, `project_id`, `kind`, `idempotency_key`, `status` (`QUEUED | RUNNING | WAITING_APPROVAL | RETRYING | SUCCEEDED | FAILED | CANCELLED | INTERRUPTED`), `progress`, `payload_json`, `result_json`, `approval_token`, timestamps.
  - `job_steps`: `step_id`, `job_id`, `step_name`, `status` (`PENDING | RUNNING | SUCCEEDED | REPAIRED | FALLBACK | FAILED | SKIPPED`), `attempt`, `input_hash`, `output_json`, `duration_ms`.
  - `job_events`: monotonic `seq` (maps directly to SSE `id` / `Last-Event-ID`), `job_id`, `event_type`, `payload_json`.
  - `llm_traces`: `trace_id`, `job_id`, `step_id`, `provider`, `model`, `prompt_tokens`, `completion_tokens`, `estimated_cost_usd`, `latency_ms`, `schema_valid`, `repair_attempts`, `fallback_mode`, `meta_json`.
- **HITL Non-Blocking Approval**: When the **Playlist Director Agent** completes `MIR_ROUTE → DIRECTOR_GENERATE → QA_VERIFY_REPAIR`, it persists the proposed `PlaylistChanges` patch and `approval_token`, transitions the job to `WAITING_APPROVAL`, emits an `approval_required` SSE event, and **releases the worker thread immediately**. Approving via `POST /api/jobs/{job_id}/approve` verifies `approval_token` + `expected_revision` and integrates directly with the frontend 50-step Undo stack.

---

## 6. Local-to-Cloud Portability Mapping

Every stateful local subsystem is isolated behind narrow Python Protocol boundaries so the engine scales from a single workstation to a multi-tenant cloud pipeline without rewriting core domain logic:

| Concern | Local-First Implementation | Protocol / Boundary | Cloud Production Equivalent |
| --- | --- | --- | --- |
| **Audio Source Resolution** | `LocalAudioProvider` (local files / CC0) | `AudioProvider` (`backend/cover_video.py`) | Object-storage signed asset resolver |
| **Job Queue & Checkpoints** | SQLite WAL 4-table store + local worker (`backend/job_store.py`, `job_runner.py`) | `JobStore` / `WorkerBackend` / `StepContext` | PostgreSQL + Redis / Temporal worker queue |
| **Media & Cache Storage** | Local `MRV_DATA_DIR` + LRU disk eviction | `settings` path resolvers | S3 / GCS bucket + CDN signed URLs |
| **Video Rendering** | Local Node/Remotion + POSIX `killpg` | `backend/remotion_runner.py` | Stateless containerized Remotion render fleet / Lambda |
| **Telemetry & AI Tracing** | JSONL logs + SQLite `llm_traces` | `StepContext.log` / `record_llm_trace` | OpenTelemetry + Prometheus + Langfuse/Datadog |
