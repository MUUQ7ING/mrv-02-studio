"""Durable SQLite WAL four-table JobStore and Cloud-portable JobStore Protocol."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Optional, Protocol, runtime_checkable

from backend.settings import settings

ACTIVE_JOB_STATUSES = ("QUEUED", "RUNNING", "WAITING_APPROVAL", "RETRYING")
TERMINAL_JOB_STATUSES = ("SUCCEEDED", "FAILED", "CANCELLED", "INTERRUPTED")
VALID_JOB_STATUSES = frozenset((*ACTIVE_JOB_STATUSES, *TERMINAL_JOB_STATUSES))
COMPLETED_STEP_STATUSES = frozenset({"SUCCEEDED", "REPAIRED", "FALLBACK"})

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL DEFAULT 'default',
    kind TEXT NOT NULL,
    idempotency_key TEXT,
    status TEXT NOT NULL,
    progress INTEGER NOT NULL DEFAULT 0,
    payload_json TEXT NOT NULL DEFAULT '{}',
    result_json TEXT,
    approval_token TEXT,
    approval_status TEXT,
    error_code TEXT,
    error_message TEXT,
    created_at REAL NOT NULL,
    started_at REAL,
    finished_at REAL,
    updated_at REAL NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_active_idempotency
    ON jobs(idempotency_key)
    WHERE idempotency_key IS NOT NULL
      AND status IN ('QUEUED', 'RUNNING', 'WAITING_APPROVAL', 'RETRYING');

CREATE INDEX IF NOT EXISTS idx_jobs_status_updated
    ON jobs(status, updated_at DESC);

CREATE TABLE IF NOT EXISTS job_steps (
    step_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    step_name TEXT NOT NULL,
    step_index INTEGER NOT NULL,
    status TEXT NOT NULL,
    attempt INTEGER NOT NULL DEFAULT 1,
    input_hash TEXT,
    output_json TEXT,
    summary TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    error_message TEXT,
    started_at REAL NOT NULL,
    finished_at REAL,
    UNIQUE(job_id, step_name, attempt)
);

CREATE INDEX IF NOT EXISTS idx_job_steps_job
    ON job_steps(job_id, step_index ASC, attempt ASC);

CREATE TABLE IF NOT EXISTS job_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_job_events_job
    ON job_events(job_id, seq ASC);

CREATE TABLE IF NOT EXISTS llm_traces (
    trace_id TEXT PRIMARY KEY,
    job_id TEXT REFERENCES jobs(job_id) ON DELETE SET NULL,
    step_id TEXT REFERENCES job_steps(step_id) ON DELETE SET NULL,
    provider TEXT NOT NULL,
    model TEXT NOT NULL,
    call_kind TEXT NOT NULL,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    schema_valid INTEGER NOT NULL DEFAULT 1,
    repair_attempts INTEGER NOT NULL DEFAULT 0,
    fallback_mode TEXT NOT NULL DEFAULT 'none',
    artifact_path TEXT,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at REAL NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_llm_traces_job
    ON llm_traces(job_id, created_at ASC);
"""


def _dumps(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), default=str)


def _loads(raw: Optional[str], default: Any = None) -> Any:
    if raw is None or raw == "":
        return default
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return default


def _percentile(values: list[float], pct: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    idx = min(len(ordered) - 1, max(0, int(round((pct / 100.0) * (len(ordered) - 1)))))
    return round(float(ordered[idx]), 2)


@runtime_checkable
class JobStore(Protocol):
    """Storage abstraction for jobs, steps, events, and LLM traces (SQLite locally, Postgres in cloud)."""

    def ping(self) -> bool: ...
    def create_job(
        self,
        kind: str,
        payload: dict[str, Any],
        *,
        project_id: str = "default",
        idempotency_key: str | None = None,
    ) -> tuple[dict[str, Any], bool]: ...
    def get_job(self, job_id: str) -> Optional[dict[str, Any]]: ...
    def list_jobs(
        self,
        *,
        limit: int = 50,
        status: str | None = None,
        kind: str | None = None,
    ) -> list[dict[str, Any]]: ...
    def update_job(self, job_id: str, **fields: Any) -> Optional[dict[str, Any]]: ...
    def recover_interrupted_jobs(self) -> list[str]: ...
    def record_step_start(
        self,
        job_id: str,
        step_name: str,
        step_index: int,
        input_hash: str,
    ) -> dict[str, Any]: ...
    def record_step_finish(
        self,
        step_id: str,
        *,
        status: str,
        output: Any = None,
        summary: str = "",
        duration_ms: int = 0,
        error_message: str | None = None,
    ) -> Optional[dict[str, Any]]: ...
    def get_completed_step(
        self,
        job_id: str,
        step_name: str,
        input_hash: str,
    ) -> Optional[dict[str, Any]]: ...
    def list_steps(self, job_id: str) -> list[dict[str, Any]]: ...
    def append_event(
        self,
        event_type: str,
        payload: dict[str, Any],
        *,
        job_id: str | None = None,
    ) -> dict[str, Any]: ...
    def list_events_since(
        self,
        last_seq: int,
        *,
        limit: int = 200,
    ) -> list[dict[str, Any]]: ...
    def latest_event_seq(self) -> int: ...
    def record_llm_trace(self, record: dict[str, Any]) -> dict[str, Any]: ...
    def list_llm_traces(self, job_id: str | None = None, *, limit: int = 100) -> list[dict[str, Any]]: ...
    def export_trace_snapshot(self, job_id: str) -> Optional[dict[str, Any]]: ...
    def compute_metrics(self) -> dict[str, Any]: ...
    def subscribe_events(self) -> asyncio.Queue: ...
    def unsubscribe_events(self, subscriber: asyncio.Queue) -> None: ...
    def close(self) -> None: ...


class SQLiteJobStore:
    """Thread-safe SQLite WAL JobStore storing per-workspace durable state in `.mrv-studio.db`."""

    def __init__(self, db_path: Path, *, auto_recover: bool = True) -> None:
        self.db_path = Path(db_path).resolve()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._subscribers: dict[asyncio.Queue, asyncio.AbstractEventLoop] = {}
        self._conn = sqlite3.connect(
            str(self.db_path),
            timeout=5.0,
            check_same_thread=False,
            isolation_level=None,
        )
        self._conn.row_factory = sqlite3.Row
        with self._lock:
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute("PRAGMA synchronous=NORMAL")
            self._conn.execute("PRAGMA foreign_keys=ON")
            self._conn.execute("PRAGMA busy_timeout=5000")
            self._conn.executescript(_SCHEMA_SQL)
        if auto_recover:
            self.recover_interrupted_jobs()

    def close(self) -> None:
        with self._lock:
            self._subscribers.clear()
            try:
                self._conn.close()
            except Exception:
                pass

    def ping(self) -> bool:
        try:
            with self._lock:
                row = self._conn.execute("SELECT 1 AS ok").fetchone()
                return bool(row and row["ok"] == 1)
        except sqlite3.Error:
            return False

    @staticmethod
    def _row_to_job(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "job_id": row["job_id"],
            "project_id": row["project_id"],
            "kind": row["kind"],
            "idempotency_key": row["idempotency_key"],
            "status": row["status"],
            "progress": int(row["progress"]),
            "payload": _loads(row["payload_json"], {}),
            "result": _loads(row["result_json"], None),
            "approval_token": row["approval_token"],
            "approval_status": row["approval_status"],
            "error_code": row["error_code"],
            "error_message": row["error_message"],
            "created_at": float(row["created_at"]),
            "started_at": float(row["started_at"]) if row["started_at"] is not None else None,
            "finished_at": float(row["finished_at"]) if row["finished_at"] is not None else None,
            "updated_at": float(row["updated_at"]),
        }

    @staticmethod
    def _row_to_step(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "step_id": row["step_id"],
            "job_id": row["job_id"],
            "step_name": row["step_name"],
            "step_index": int(row["step_index"]),
            "status": row["status"],
            "attempt": int(row["attempt"]),
            "input_hash": row["input_hash"],
            "output": _loads(row["output_json"], None),
            "summary": row["summary"] or "",
            "duration_ms": int(row["duration_ms"] or 0),
            "error_message": row["error_message"],
            "started_at": float(row["started_at"]),
            "finished_at": float(row["finished_at"]) if row["finished_at"] is not None else None,
        }

    @staticmethod
    def _row_to_event(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "seq": int(row["seq"]),
            "job_id": row["job_id"],
            "event_type": row["event_type"],
            "payload": _loads(row["payload_json"], {}),
            "created_at": float(row["created_at"]),
        }

    @staticmethod
    def _row_to_trace(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "trace_id": row["trace_id"],
            "job_id": row["job_id"],
            "step_id": row["step_id"],
            "provider": row["provider"],
            "model": row["model"],
            "call_kind": row["call_kind"],
            "prompt_tokens": int(row["prompt_tokens"] or 0),
            "completion_tokens": int(row["completion_tokens"] or 0),
            "estimated_cost_usd": float(row["estimated_cost_usd"] or 0.0),
            "latency_ms": int(row["latency_ms"] or 0),
            "schema_valid": bool(row["schema_valid"]),
            "repair_attempts": int(row["repair_attempts"] or 0),
            "fallback_mode": row["fallback_mode"] or "none",
            "artifact_path": row["artifact_path"],
            "meta": _loads(row["meta_json"], {}),
            "created_at": float(row["created_at"]),
        }

    def create_job(
        self,
        kind: str,
        payload: dict[str, Any],
        *,
        project_id: str = "default",
        idempotency_key: str | None = None,
    ) -> tuple[dict[str, Any], bool]:
        now = time.time()
        clean_key = (idempotency_key or "").strip() or None
        job_id = f"job_{uuid.uuid4().hex[:16]}"
        payload_text = _dumps(payload or {})

        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                if clean_key is not None:
                    existing = self._conn.execute(
                        """
                        SELECT * FROM jobs
                        WHERE idempotency_key = ?
                          AND status IN ('QUEUED', 'RUNNING', 'WAITING_APPROVAL', 'RETRYING')
                        LIMIT 1
                        """,
                        (clean_key,),
                    ).fetchone()
                    if existing is not None:
                        self._conn.execute("COMMIT")
                        return self._row_to_job(existing), False

                self._conn.execute(
                    """
                    INSERT INTO jobs (
                        job_id, project_id, kind, idempotency_key, status, progress,
                        payload_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, 'QUEUED', 0, ?, ?, ?)
                    """,
                    (job_id, project_id or "default", kind, clean_key, payload_text, now, now),
                )
                row = self._conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
                self._conn.execute("COMMIT")
                assert row is not None
                return self._row_to_job(row), True
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

    def get_job(self, job_id: str) -> Optional[dict[str, Any]]:
        with self._lock:
            row = self._conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            return self._row_to_job(row) if row is not None else None

    def list_jobs(
        self,
        *,
        limit: int = 50,
        status: str | None = None,
        kind: str | None = None,
    ) -> list[dict[str, Any]]:
        clauses: list[str] = []
        params: list[Any] = []
        if status:
            clauses.append("status = ?")
            params.append(status.upper())
        if kind:
            clauses.append("kind = ?")
            params.append(kind)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        safe_limit = max(1, min(200, int(limit)))
        params.append(safe_limit)
        with self._lock:
            rows = self._conn.execute(
                f"SELECT * FROM jobs {where} ORDER BY created_at DESC LIMIT ?",
                params,
            ).fetchall()
            return [self._row_to_job(r) for r in rows]

    def update_job(self, job_id: str, **fields: Any) -> Optional[dict[str, Any]]:
        allowed = {
            "status", "progress", "result", "approval_token", "approval_status",
            "error_code", "error_message", "started_at", "finished_at",
        }
        updates: list[str] = []
        params: list[Any] = []
        for key, value in fields.items():
            if key not in allowed:
                continue
            if key == "result":
                updates.append("result_json = ?")
                params.append(_dumps(value) if value is not None else None)
            elif key == "progress":
                updates.append("progress = ?")
                params.append(max(0, min(100, int(value))))
            elif key == "status":
                status_val = str(value).upper()
                if status_val not in VALID_JOB_STATUSES:
                    raise ValueError(f"Invalid job status: {value}")
                updates.append("status = ?")
                params.append(status_val)
            else:
                updates.append(f"{key} = ?")
                params.append(value)

        if not updates:
            return self.get_job(job_id)

        updates.append("updated_at = ?")
        params.append(time.time())
        params.append(job_id)

        with self._lock:
            self._conn.execute(
                f"UPDATE jobs SET {', '.join(updates)} WHERE job_id = ?",
                params,
            )
            row = self._conn.execute("SELECT * FROM jobs WHERE job_id = ?", (job_id,)).fetchone()
            return self._row_to_job(row) if row is not None else None

    def recover_interrupted_jobs(self) -> list[str]:
        """Mark stale RUNNING/RETRYING jobs from a previous crash as INTERRUPTED."""
        now = time.time()
        recovered: list[str] = []
        with self._lock:
            rows = self._conn.execute(
                "SELECT job_id, kind FROM jobs WHERE status IN ('RUNNING', 'RETRYING')"
            ).fetchall()
            if not rows:
                return []
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                for row in rows:
                    job_id = row["job_id"]
                    self._conn.execute(
                        """
                        UPDATE jobs
                        SET status = 'INTERRUPTED',
                            error_code = 'PROCESS_INTERRUPTED',
                            error_message = '服务重启导致执行中断，可恢复重跑并跳过已完成步骤',
                            finished_at = ?,
                            updated_at = ?
                        WHERE job_id = ?
                        """,
                        (now, now, job_id),
                    )
                    self._conn.execute(
                        """
                        UPDATE job_steps
                        SET status = 'FAILED',
                            error_message = 'Process interrupted before step completion',
                            finished_at = ?
                        WHERE job_id = ? AND status = 'RUNNING'
                        """,
                        (now, job_id),
                    )
                    recovered.append(job_id)
                self._conn.execute("COMMIT")
            except Exception:
                self._conn.execute("ROLLBACK")
                raise

        for job_id in recovered:
            self.append_event(
                "job_status",
                {"job_id": job_id, "status": "INTERRUPTED", "reason": "process_restarted"},
                job_id=job_id,
            )
        return recovered

    def record_step_start(
        self,
        job_id: str,
        step_name: str,
        step_index: int,
        input_hash: str,
    ) -> dict[str, Any]:
        now = time.time()
        with self._lock:
            row = self._conn.execute(
                "SELECT COALESCE(MAX(attempt), 0) AS max_attempt FROM job_steps WHERE job_id = ? AND step_name = ?",
                (job_id, step_name),
            ).fetchone()
            attempt = int(row["max_attempt"]) + 1 if row else 1
            step_id = f"{job_id}:{step_name}:{attempt}"
            self._conn.execute(
                """
                INSERT INTO job_steps (
                    step_id, job_id, step_name, step_index, status, attempt,
                    input_hash, started_at
                ) VALUES (?, ?, ?, ?, 'RUNNING', ?, ?, ?)
                """,
                (step_id, job_id, step_name, int(step_index), attempt, input_hash, now),
            )
            created = self._conn.execute("SELECT * FROM job_steps WHERE step_id = ?", (step_id,)).fetchone()
            assert created is not None
            return self._row_to_step(created)

    def record_step_finish(
        self,
        step_id: str,
        *,
        status: str,
        output: Any = None,
        summary: str = "",
        duration_ms: int = 0,
        error_message: str | None = None,
    ) -> Optional[dict[str, Any]]:
        now = time.time()
        output_text = _dumps(output) if output is not None else None
        with self._lock:
            self._conn.execute(
                """
                UPDATE job_steps
                SET status = ?,
                    output_json = ?,
                    summary = ?,
                    duration_ms = ?,
                    error_message = ?,
                    finished_at = ?
                WHERE step_id = ?
                """,
                (
                    status.upper(),
                    output_text,
                    summary or "",
                    max(0, int(duration_ms)),
                    error_message,
                    now,
                    step_id,
                ),
            )
            row = self._conn.execute("SELECT * FROM job_steps WHERE step_id = ?", (step_id,)).fetchone()
            return self._row_to_step(row) if row is not None else None

    def get_completed_step(
        self,
        job_id: str,
        step_name: str,
        input_hash: str,
    ) -> Optional[dict[str, Any]]:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT * FROM job_steps
                WHERE job_id = ?
                  AND step_name = ?
                  AND input_hash = ?
                  AND status IN ('SUCCEEDED', 'REPAIRED', 'FALLBACK')
                ORDER BY attempt DESC
                LIMIT 1
                """,
                (job_id, step_name, input_hash),
            ).fetchone()
            return self._row_to_step(row) if row is not None else None

    def list_steps(self, job_id: str) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM job_steps WHERE job_id = ? ORDER BY step_index ASC, attempt ASC",
                (job_id,),
            ).fetchall()
            return [self._row_to_step(r) for r in rows]

    def append_event(
        self,
        event_type: str,
        payload: dict[str, Any],
        *,
        job_id: str | None = None,
    ) -> dict[str, Any]:
        now = time.time()
        payload_text = _dumps(payload or {})
        with self._lock:
            cur = self._conn.execute(
                "INSERT INTO job_events (job_id, event_type, payload_json, created_at) VALUES (?, ?, ?, ?)",
                (job_id, event_type, payload_text, now),
            )
            seq = int(cur.lastrowid)
            event = {
                "seq": seq,
                "job_id": job_id,
                "event_type": event_type,
                "payload": payload or {},
                "created_at": now,
            }
            self._notify_subscribers_locked(event)
            return event

    def list_events_since(
        self,
        last_seq: int,
        *,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(1000, int(limit)))
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM job_events WHERE seq > ? ORDER BY seq ASC LIMIT ?",
                (int(last_seq), safe_limit),
            ).fetchall()
            return [self._row_to_event(r) for r in rows]

    def latest_event_seq(self) -> int:
        with self._lock:
            row = self._conn.execute("SELECT COALESCE(MAX(seq), 0) AS seq FROM job_events").fetchone()
            return int(row["seq"]) if row else 0

    def record_llm_trace(self, record: dict[str, Any]) -> dict[str, Any]:
        now = time.time()
        trace_id = str(record.get("trace_id") or f"trc_{uuid.uuid4().hex[:14]}")
        job_id = record.get("job_id")
        step_id = record.get("step_id")
        provider = str(record.get("provider") or "openai_compatible")
        model = str(record.get("model") or "unknown")
        call_kind = str(record.get("call_kind") or "llm_call")
        prompt_tokens = int(record.get("prompt_tokens", record.get("input_tokens", 0)) or 0)
        completion_tokens = int(record.get("completion_tokens", record.get("output_tokens", 0)) or 0)
        estimated_cost_usd = float(record.get("estimated_cost_usd", record.get("est_cost_usd", 0.0)) or 0.0)
        latency_ms = int(record.get("latency_ms", 0) or 0)
        schema_valid = 1 if record.get("schema_valid", True) else 0
        repair_attempts = int(record.get("repair_attempts", 0) or 0)
        fallback_mode = str(record.get("fallback_mode") or record.get("fallback_used") or "none")
        artifact_path = record.get("artifact_path")
        meta = record.get("meta") if isinstance(record.get("meta"), dict) else {}
        meta_text = _dumps(meta)

        with self._lock:
            self._conn.execute(
                """
                INSERT INTO llm_traces (
                    trace_id, job_id, step_id, provider, model, call_kind,
                    prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms,
                    schema_valid, repair_attempts, fallback_mode, artifact_path,
                    meta_json, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    trace_id, job_id, step_id, provider, model, call_kind,
                    prompt_tokens, completion_tokens, estimated_cost_usd, latency_ms,
                    schema_valid, repair_attempts, fallback_mode, artifact_path,
                    meta_text, now,
                ),
            )
            row = self._conn.execute("SELECT * FROM llm_traces WHERE trace_id = ?", (trace_id,)).fetchone()
            assert row is not None
            return self._row_to_trace(row)

    def list_llm_traces(self, job_id: str | None = None, *, limit: int = 100) -> list[dict[str, Any]]:
        safe_limit = max(1, min(500, int(limit)))
        with self._lock:
            if job_id is not None:
                rows = self._conn.execute(
                    "SELECT * FROM llm_traces WHERE job_id = ? ORDER BY created_at ASC LIMIT ?",
                    (job_id, safe_limit),
                ).fetchall()
            else:
                rows = self._conn.execute(
                    "SELECT * FROM llm_traces ORDER BY created_at DESC LIMIT ?",
                    (safe_limit,),
                ).fetchall()
            return [self._row_to_trace(r) for r in rows]

    def export_trace_snapshot(self, job_id: str) -> Optional[dict[str, Any]]:
        """Project a durable job + steps + llm_traces into the locked AiTraceSnapshot contract."""
        job = self.get_job(job_id)
        if job is None:
            return None
        steps_raw = self.list_steps(job_id)
        traces = self.list_llm_traces(job_id)

        # Keep latest attempt per step_name in step_index order
        latest_by_name: dict[str, dict[str, Any]] = {}
        order_names: list[str] = []
        for step in steps_raw:
            name = step["step_name"]
            if name not in latest_by_name:
                order_names.append(name)
            latest_by_name[name] = step

        projected_steps = [
            {
                "step": name,
                "status": str(latest_by_name[name]["status"]).lower(),
                "latency_ms": int(latest_by_name[name]["duration_ms"]),
                "summary": latest_by_name[name]["summary"] or latest_by_name[name]["error_message"] or "",
            }
            for name in order_names
        ]

        prompt_tokens = sum(t["prompt_tokens"] for t in traces)
        completion_tokens = sum(t["completion_tokens"] for t in traces)
        estimated_cost_usd = round(sum(t["estimated_cost_usd"] for t in traces), 6)
        repair_attempts = sum(t["repair_attempts"] for t in traces)
        non_none_fallbacks = [t["fallback_mode"] for t in traces if t["fallback_mode"] and t["fallback_mode"] != "none"]
        fallback_mode = non_none_fallbacks[-1] if non_none_fallbacks else "none"

        artifact = job["result"] if isinstance(job["result"], dict) else {}
        qa_report = artifact.get("qa_report") if isinstance(artifact.get("qa_report"), dict) else {}
        if "repair_attempts" in qa_report and isinstance(qa_report["repair_attempts"], int):
            repair_attempts = max(repair_attempts, qa_report["repair_attempts"])

        if "schema_valid" in qa_report:
            schema_valid = bool(qa_report["schema_valid"])
        elif traces:
            schema_valid = all(t["schema_valid"] for t in traces)
        else:
            schema_valid = job["status"] != "FAILED"

        if "passed" in qa_report:
            qa_passed = bool(qa_report["passed"])
        elif "schema_valid" in qa_report:
            qa_passed = bool(qa_report["schema_valid"])
        else:
            qa_passed = job["status"] not in {"FAILED", "INTERRUPTED"}

        step_latency_sum = sum(s["latency_ms"] for s in projected_steps)
        if job["started_at"] is not None and job["finished_at"] is not None:
            total_latency_ms = max(step_latency_sum, int((job["finished_at"] - job["started_at"]) * 1000))
        else:
            total_latency_ms = step_latency_sum

        trace_id = traces[-1]["trace_id"] if traces else f"trc_{job_id.removeprefix('job_')[:14]}"
        token_visible = job["approval_token"] if job["status"] == "WAITING_APPROVAL" else None

        return {
            "trace_id": trace_id,
            "job_id": job_id,
            "mode": "live",
            "workflow": job["kind"],
            "approval_status": job["approval_status"],
            "approval_token": token_visible,
            "steps": projected_steps,
            "metrics": {
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "estimated_cost_usd": estimated_cost_usd,
                "total_latency_ms": total_latency_ms,
                "schema_valid": schema_valid,
                "qa_passed": qa_passed,
                "repair_attempts": repair_attempts,
                "fallback_mode": fallback_mode,
            },
            "artifact": artifact,
        }

    def compute_metrics(self) -> dict[str, Any]:
        with self._lock:
            job_rows = self._conn.execute(
                "SELECT kind, status, started_at, finished_at FROM jobs"
            ).fetchall()
            trace_rows = self._conn.execute(
                """
                SELECT prompt_tokens, completion_tokens, estimated_cost_usd,
                       latency_ms, schema_valid, repair_attempts, fallback_mode
                FROM llm_traces
                """
            ).fetchall()

        by_status: dict[str, int] = {}
        by_kind: dict[str, int] = {}
        job_latencies_ms: list[float] = []
        failed_count = 0
        terminal_count = 0
        for row in job_rows:
            st = str(row["status"])
            kd = str(row["kind"])
            by_status[st] = by_status.get(st, 0) + 1
            by_kind[kd] = by_kind.get(kd, 0) + 1
            if st in TERMINAL_JOB_STATUSES:
                terminal_count += 1
            if st in {"FAILED", "INTERRUPTED"}:
                failed_count += 1
            if row["started_at"] is not None and row["finished_at"] is not None:
                job_latencies_ms.append(max(0.0, (float(row["finished_at"]) - float(row["started_at"])) * 1000.0))

        llm_latencies_ms: list[float] = []
        total_prompt = 0
        total_completion = 0
        total_cost = 0.0
        schema_valid_count = 0
        total_repairs = 0
        fallback_counts: dict[str, int] = {}
        for row in trace_rows:
            total_prompt += int(row["prompt_tokens"] or 0)
            total_completion += int(row["completion_tokens"] or 0)
            total_cost += float(row["estimated_cost_usd"] or 0.0)
            llm_latencies_ms.append(float(row["latency_ms"] or 0))
            if row["schema_valid"]:
                schema_valid_count += 1
            total_repairs += int(row["repair_attempts"] or 0)
            fb = str(row["fallback_mode"] or "none")
            fallback_counts[fb] = fallback_counts.get(fb, 0) + 1

        llm_calls = len(trace_rows)
        return {
            "jobs": {
                "total": len(job_rows),
                "by_status": by_status,
                "by_kind": by_kind,
                "failure_rate": round(failed_count / terminal_count, 4) if terminal_count else 0.0,
                "latency_p50_ms": _percentile(job_latencies_ms, 50),
                "latency_p95_ms": _percentile(job_latencies_ms, 95),
            },
            "llm": {
                "calls": llm_calls,
                "prompt_tokens": total_prompt,
                "completion_tokens": total_completion,
                "estimated_cost_usd": round(total_cost, 6),
                "latency_p50_ms": _percentile(llm_latencies_ms, 50),
                "latency_p95_ms": _percentile(llm_latencies_ms, 95),
                "schema_valid_rate": round(schema_valid_count / llm_calls, 4) if llm_calls else 1.0,
                "total_repair_attempts": total_repairs,
                "fallback_counts": fallback_counts,
            },
        }

    def subscribe_events(self) -> asyncio.Queue:
        subscriber: asyncio.Queue = asyncio.Queue(maxsize=256)
        loop = asyncio.get_running_loop()
        with self._lock:
            self._subscribers[subscriber] = loop
        return subscriber

    def unsubscribe_events(self, subscriber: asyncio.Queue) -> None:
        with self._lock:
            self._subscribers.pop(subscriber, None)

    @staticmethod
    def _deliver(subscriber: asyncio.Queue, event: dict[str, Any]) -> None:
        if subscriber.full():
            try:
                subscriber.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            subscriber.put_nowait(event)
        except asyncio.QueueFull:
            pass

    def _notify_subscribers_locked(self, event: dict[str, Any]) -> None:
        if not self._subscribers:
            return
        dead: list[asyncio.Queue] = []
        for subscriber, loop in list(self._subscribers.items()):
            try:
                loop.call_soon_threadsafe(self._deliver, subscriber, event)
            except RuntimeError:
                dead.append(subscriber)
        for subscriber in dead:
            self._subscribers.pop(subscriber, None)


_STORE_LOCK = threading.RLock()
_ACTIVE_STORE: Optional[SQLiteJobStore] = None


def workspace_db_path() -> Path:
    return settings.base_dir / ".mrv-studio.db"


def get_job_store() -> SQLiteJobStore:
    """Return the active SQLiteJobStore, automatically rebinding if settings.base_dir changes."""
    global _ACTIVE_STORE
    target = workspace_db_path().resolve()
    with _STORE_LOCK:
        if _ACTIVE_STORE is not None and _ACTIVE_STORE.db_path == target:
            return _ACTIVE_STORE
        if _ACTIVE_STORE is not None:
            _ACTIVE_STORE.close()
        _ACTIVE_STORE = SQLiteJobStore(target)
        return _ACTIVE_STORE


def reset_job_store() -> None:
    """Close and clear the cached singleton store (primarily for test isolation)."""
    global _ACTIVE_STORE
    with _STORE_LOCK:
        if _ACTIVE_STORE is not None:
            _ACTIVE_STORE.close()
            _ACTIVE_STORE = None
