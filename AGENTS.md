# AGENTS.md

- Stack: FastAPI (`server.py`, `api/routers/`, `backend/`), React + TypeScript + Vite (`web/src/`), Remotion (`remotion/src/`), Electron (`desktop/`).
- Rules:
  - Beat maps live in `processed/beats/<song_id>.json`.
  - Remotion render code (`remotion/src/`) must stay deterministic (no `Math.random` / `Date.now`; use `remotion.random(seed)` or pure math).
  - Re-run `scripts/export_types.py` after any `backend/schema.py` change; never hand-edit `web/src/types/generated.ts` or `remotion/src/types/generated.ts`.
  - Follow `docs/UI_WORKSTATION_SPEC.md` for all workstation UI hierarchy, icons, English hardware short labels, and Chinese `.control-tooltip` hover tips (enforced by `tests/test_architecture_rules.py`).
  - Keep the public repository 100% compliant: no third-party reverse-engineered auth/audio scrapers, no personal `playlist.json`, no cookie dumps, and no subscription CLI subprocess execution in public code.
- Sequence playback changes must preserve audio and video transition independence and cover backward-seek replay. See `docs/ARCHITECTURE.md` and `docs/USER_GUIDE.md`.
- Commands:
  - Build: `npm --prefix web run build`
  - Demo build: `VITE_MRV_PUBLIC_DEMO=1 MRV_BASE_PATH=/mrv-02-studio/ npm --prefix web run build`
  - Types: `.venv/bin/python scripts/export_types.py --check`
  - Test: `.venv/bin/pytest -v -m "not slow" --ignore=tests/test_frontend_e2e.py`
  - QA: `.venv/bin/python scripts/qa_junctions.py --dry-run`
