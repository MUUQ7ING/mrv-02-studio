"""Durable step-level DAG JobRunner with fine-grained resource locks and HITL approval pause."""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import hmac
import json
import os
import secrets
import signal
import threading
import time
from typing import Any, Callable, NoReturn, Optional, Protocol, runtime_checkable

from backend import playlist_service
from backend.errors import ApiError
from backend.job_store import JobStore, get_job_store
from backend.logging_setup import bind_log_context, get_logger

_LOGGER = get_logger("job_runner")


class JobCancelledError(Exception):
    """Raised cooperatively when a running job receives a cancellation signal."""


class ApprovalPauseSignal(Exception):
    """Internal control-flow signal releasing the worker thread while awaiting HITL approval."""


@runtime_checkable
class WorkerBackend(Protocol):
    """Execution backend abstraction (local thread pool locally, distributed queue in cloud)."""

    def dispatch(self, fn: Callable[..., Any], *args: Any) -> Any: ...
    def shutdown(self, wait: bool = False) -> None: ...


class LocalThreadWorkerBackend:
    """Default local-first worker pool bounded for desktop/single-host execution."""

    def __init__(self, max_workers: int = 4) -> None:
        self._executor = ThreadPoolExecutor(
            max_workers=max(1, int(max_workers)),
            thread_name_prefix="mrv-job-worker",
        )

    def dispatch(self, fn: Callable[..., Any], *args: Any) -> Any:
        return self._executor.submit(fn, *args)

    def shutdown(self, wait: bool = False) -> None:
        self._executor.shutdown(wait=wait, cancel_futures=False)


def _hash_input(value: Any) -> str:
    raw = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]


def _terminate_subprocess(proc: Any) -> None:
    if proc is None:
        return
    try:
        if proc.poll() is not None:
            return
    except Exception:
        return
    try:
        if os.name != "nt" and isinstance(getattr(proc, "pid", None), int):
            pid = proc.pid
            try:
                if os.getpgid(pid) == pid and pid != os.getpgrp():
                    os.killpg(pid, signal.SIGTERM)
                    return
            except OSError:
                pass
        proc.terminate()
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


class StepContext:
    """Shared execution context injected into both backend pipeline and AI agent handlers."""

    def __init__(
        self,
        *,
        job_id: str,
        project_id: str,
        store: JobStore,
        runner: "JobRunner",
    ) -> None:
        self.job_id = job_id
        self.project_id = project_id
        self.store = store
        self.runner = runner
        self._step_counter = 0
        self.current_step_id: Optional[str] = None
        self.current_step_name: Optional[str] = None
        self._paused_artifact: Optional[dict[str, Any]] = None

    def check_cancelled(self) -> None:
        if self.runner.is_cancelled(self.job_id):
            raise JobCancelledError(f"Job {self.job_id} was cancelled")
        job = self.store.get_job(self.job_id)
        if job is not None and job["status"] == "CANCELLED":
            raise JobCancelledError(f"Job {self.job_id} was cancelled")

    def register_process(self, proc: Any) -> None:
        self.runner.register_process(self.job_id, proc)

    def unregister_process(self, proc: Any) -> None:
        self.runner.unregister_process(self.job_id, proc)

    def log(self, level: str, msg: str, **extra: Any) -> None:
        lvl_name = str(level or "INFO").upper()
        lvl = getattr(__import__("logging"), lvl_name, 20)
        with bind_log_context(job_id=self.job_id, step_id=self.current_step_id or ""):
            _LOGGER.log(lvl, msg, extra=extra or None)
        payload = {"job_id": self.job_id, "step_id": self.current_step_id, "level": lvl_name, "msg": msg}
        if extra:
            payload["extra"] = extra
        self.store.append_event("log", payload, job_id=self.job_id)

    def set_progress(self, progress: int, summary: str = "") -> None:
        clamped = max(0, min(100, int(progress)))
        self.store.update_job(self.job_id, progress=clamped)
        self.store.append_event(
            "job_status",
            {"job_id": self.job_id, "status": "RUNNING", "progress": clamped, "summary": summary},
            job_id=self.job_id,
        )

    def record_llm_trace(self, record: dict[str, Any]) -> dict[str, Any]:
        enriched = {
            **record,
            "job_id": record.get("job_id") or self.job_id,
            "step_id": record.get("step_id") or self.current_step_id,
        }
        saved = self.store.record_llm_trace(enriched)
        self.store.append_event(
            "trace",
            {
                "job_id": self.job_id,
                "step_id": saved["step_id"],
                "trace_id": saved["trace_id"],
                "provider": saved["provider"],
                "model": saved["model"],
                "call_kind": saved["call_kind"],
                "prompt_tokens": saved["prompt_tokens"],
                "completion_tokens": saved["completion_tokens"],
                "estimated_cost_usd": saved["estimated_cost_usd"],
                "latency_ms": saved["latency_ms"],
                "schema_valid": saved["schema_valid"],
                "repair_attempts": saved["repair_attempts"],
                "fallback_mode": saved["fallback_mode"],
            },
            job_id=self.job_id,
        )
        return saved

    def checkpoint(
        self,
        step_name: str,
        input_hash: Any,
        fn: Callable[[], Any],
        *,
        status_fn: Optional[Callable[[Any], str]] = None,
        summary_fn: Optional[Callable[[Any], str]] = None,
    ) -> Any:
        """Execute a step once per (job_id, step_name, input_hash), skipping cached completions on resume."""
        self.check_cancelled()
        self._step_counter += 1
        step_index = self._step_counter
        digest = input_hash if isinstance(input_hash, str) and input_hash else _hash_input(input_hash)

        cached = self.store.get_completed_step(self.job_id, step_name, digest)
        if cached is not None:
            self.store.append_event(
                "step_progress",
                {
                    "job_id": self.job_id,
                    "step_id": cached["step_id"],
                    "step": step_name,
                    "status": cached["status"].lower(),
                    "latency_ms": cached["duration_ms"],
                    "summary": cached["summary"],
                    "cached": True,
                },
                job_id=self.job_id,
            )
            return cached["output"]

        started_row = self.store.record_step_start(self.job_id, step_name, step_index, digest)
        step_id = started_row["step_id"]
        prev_step_id, prev_step_name = self.current_step_id, self.current_step_name
        self.current_step_id = step_id
        self.current_step_name = step_name

        self.store.append_event(
            "step_progress",
            {
                "job_id": self.job_id,
                "step_id": step_id,
                "step": step_name,
                "status": "running",
                "latency_ms": 0,
                "summary": "",
                "cached": False,
            },
            job_id=self.job_id,
        )

        t0 = time.monotonic()
        try:
            with bind_log_context(job_id=self.job_id, step_id=step_id):
                result = fn()
        except ApprovalPauseSignal:
            duration_ms = int((time.monotonic() - t0) * 1000)
            self.store.record_step_finish(
                step_id,
                status="SUCCEEDED",
                output=self._paused_artifact,
                summary=str((self._paused_artifact or {}).get("summary") or "等待人工审阅确认"),
                duration_ms=duration_ms,
            )
            self.store.append_event(
                "step_progress",
                {
                    "job_id": self.job_id,
                    "step_id": step_id,
                    "step": step_name,
                    "status": "succeeded",
                    "latency_ms": duration_ms,
                    "summary": str((self._paused_artifact or {}).get("summary") or "等待人工审阅确认"),
                    "cached": False,
                },
                job_id=self.job_id,
            )
            raise
        except JobCancelledError:
            duration_ms = int((time.monotonic() - t0) * 1000)
            self.store.record_step_finish(
                step_id,
                status="FAILED",
                duration_ms=duration_ms,
                error_message="Job cancelled",
            )
            raise
        except Exception as exc:
            duration_ms = int((time.monotonic() - t0) * 1000)
            self.store.record_step_finish(
                step_id,
                status="FAILED",
                duration_ms=duration_ms,
                error_message=str(exc),
            )
            self.store.append_event(
                "step_progress",
                {
                    "job_id": self.job_id,
                    "step_id": step_id,
                    "step": step_name,
                    "status": "failed",
                    "latency_ms": duration_ms,
                    "summary": str(exc),
                    "cached": False,
                },
                job_id=self.job_id,
            )
            raise
        finally:
            self.current_step_id = prev_step_id
            self.current_step_name = prev_step_name

        duration_ms = int((time.monotonic() - t0) * 1000)
        final_status = (status_fn(result) if status_fn else "SUCCEEDED").upper()
        summary = (
            summary_fn(result)
            if summary_fn
            else (str(result.get("summary") or "") if isinstance(result, dict) else "")
        )
        self.store.record_step_finish(
            step_id,
            status=final_status,
            output=result,
            summary=summary,
            duration_ms=duration_ms,
        )
        self.store.append_event(
            "step_progress",
            {
                "job_id": self.job_id,
                "step_id": step_id,
                "step": step_name,
                "status": final_status.lower(),
                "latency_ms": duration_ms,
                "summary": summary,
                "cached": False,
            },
            job_id=self.job_id,
        )
        return result

    def pause_for_approval(
        self,
        patch_diff: dict[str, Any],
        qa_report: Optional[dict[str, Any]] = None,
        summary: str = "",
        *,
        extra_artifact: Optional[dict[str, Any]] = None,
    ) -> NoReturn:
        """Persist pending HITL diff with one-time token and immediately release worker thread."""
        approval_token = f"tok_{secrets.token_urlsafe(18)}"
        artifact: dict[str, Any] = {**(extra_artifact or {}), "patch_diff": patch_diff}
        if qa_report is not None:
            artifact["qa_report"] = qa_report
        if summary:
            artifact["summary"] = summary
        self._paused_artifact = artifact

        if self.current_step_id is None:
            self._step_counter += 1
            step = self.store.record_step_start(
                self.job_id, "hitl_approval", self._step_counter, _hash_input(patch_diff)
            )
            self.store.record_step_finish(
                step["step_id"],
                status="SUCCEEDED",
                output={"summary": summary or "等待人工审阅确认"},
                summary=summary or "等待人工审阅确认",
                duration_ms=1,
            )

        self.store.update_job(
            self.job_id,
            status="WAITING_APPROVAL",
            approval_status="waiting_approval",
            approval_token=approval_token,
            result=artifact,
            progress=90,
        )
        self.store.append_event(
            "approval_required",
            {
                "job_id": self.job_id,
                "status": "WAITING_APPROVAL",
                "approval_status": "waiting_approval",
                "approval_token": approval_token,
                "summary": summary,
                "qa_report": qa_report or {},
            },
            job_id=self.job_id,
        )
        raise ApprovalPauseSignal()


def _filter_patch_diff(patch_diff: dict[str, Any], selected_song_ids: Optional[list[str]]) -> tuple[dict[str, Any], list[str]]:
    """Filter a PlaylistChanges-shaped patch_diff by optional selected_song_ids subset."""
    songs_map = patch_diff.get("songs") if isinstance(patch_diff.get("songs"), dict) else {}
    all_song_ids = list(songs_map.keys())
    if selected_song_ids is None:
        return dict(patch_diff), all_song_ids

    selected_set = {str(sid) for sid in selected_song_ids}
    filtered_songs = {sid: patch for sid, patch in songs_map.items() if sid in selected_set}
    filtered = {
        **patch_diff,
        "songs": filtered_songs,
    }
    # Only apply global playlist reordering when all songs in the proposed order are selected
    proposed_order = patch_diff.get("order")
    if isinstance(proposed_order, list) and not set(proposed_order).issubset(selected_set):
        filtered.pop("order", None)
        filtered.pop("previous_order", None)
    return filtered, list(filtered_songs.keys())


class JobRunner:
    """Orchestrates durable jobs across partitioned resource semaphores and pluggable WorkerBackend."""

    def __init__(
        self,
        *,
        store_getter: Callable[[], JobStore] = get_job_store,
        worker_backend: Optional[WorkerBackend] = None,
    ) -> None:
        self._store_getter = store_getter
        self._backend: WorkerBackend = worker_backend or LocalThreadWorkerBackend(max_workers=4)
        self._lock = threading.RLock()
        self._handlers: dict[str, tuple[Callable[[StepContext, dict[str, Any]], Any], str]] = {}
        self._resource_locks: dict[str, threading.BoundedSemaphore] = {
            "render_exclusive": threading.BoundedSemaphore(1),
            "media_cpu": threading.BoundedSemaphore(2),
            "llm_quota": threading.BoundedSemaphore(2),
        }
        self._cancelled: set[str] = set()
        self._active_procs: dict[str, set[Any]] = {}
        self._done_events: dict[str, threading.Event] = {}

    @property
    def store(self) -> JobStore:
        return self._store_getter()

    def register_handler(
        self,
        kind: str,
        handler: Callable[[StepContext, dict[str, Any]], Any],
        *,
        lock_name: str = "media_cpu",
    ) -> None:
        with self._lock:
            self._handlers[kind] = (handler, lock_name)

    def has_handler(self, kind: str) -> bool:
        with self._lock:
            return kind in self._handlers

    def is_cancelled(self, job_id: str) -> bool:
        with self._lock:
            return job_id in self._cancelled

    def register_process(self, job_id: str, proc: Any) -> None:
        with self._lock:
            self._active_procs.setdefault(job_id, set()).add(proc)

    def unregister_process(self, job_id: str, proc: Any) -> None:
        with self._lock:
            procs = self._active_procs.get(job_id)
            if procs is not None:
                procs.discard(proc)
                if not procs:
                    self._active_procs.pop(job_id, None)

    def wait_for_job(self, job_id: str, timeout: float = 10.0) -> Optional[dict[str, Any]]:
        """Block until a dispatched job reaches a pause/terminal state (helpful in tests/CLI)."""
        with self._lock:
            ev = self._done_events.get(job_id)
        if ev is not None:
            ev.wait(timeout=timeout)
        return self.store.get_job(job_id)

    def submit(
        self,
        kind: str,
        payload: Optional[dict[str, Any]] = None,
        *,
        project_id: str = "default",
        idempotency_key: Optional[str] = None,
    ) -> tuple[dict[str, Any], bool]:
        with self._lock:
            if kind not in self._handlers:
                raise ApiError(400, f"未注册的任务类型: {kind}")

        store = self.store
        job, created = store.create_job(
            kind,
            payload or {},
            project_id=project_id,
            idempotency_key=idempotency_key,
        )
        if not created:
            return job, False

        job_id = job["job_id"]
        with self._lock:
            self._cancelled.discard(job_id)
            self._done_events[job_id] = threading.Event()

        store.append_event(
            "job_status",
            {"job_id": job_id, "kind": kind, "status": "QUEUED", "progress": 0},
            job_id=job_id,
        )
        self._backend.dispatch(self._execute_job, store, job_id)
        return job, True

    def cancel(self, job_id: str) -> dict[str, Any]:
        store = self.store
        job = store.get_job(job_id)
        if job is None:
            raise ApiError(404, f"任务不存在: {job_id}")
        if job["status"] in {"SUCCEEDED", "FAILED", "CANCELLED"}:
            return {"status": "ok", "job_id": job_id, "job_status": job["status"]}

        with self._lock:
            self._cancelled.add(job_id)
            procs = list(self._active_procs.get(job_id, ()))
        for proc in procs:
            _terminate_subprocess(proc)

        updated = store.update_job(
            job_id,
            status="CANCELLED",
            approval_token=None,
            error_message="任务已手动取消",
            finished_at=time.time(),
        )
        store.append_event(
            "job_status",
            {"job_id": job_id, "status": "CANCELLED"},
            job_id=job_id,
        )
        return {"status": "ok", "job_id": job_id, "job_status": (updated or job)["status"]}

    def resume(self, job_id: str) -> dict[str, Any]:
        store = self.store
        job = store.get_job(job_id)
        if job is None:
            raise ApiError(404, f"任务不存在: {job_id}")
        if job["status"] not in {"FAILED", "INTERRUPTED"}:
            raise ApiError(409, f"当前状态 ({job['status']}) 不支持恢复执行")
        with self._lock:
            if job["kind"] not in self._handlers:
                raise ApiError(400, f"未注册的任务类型: {job['kind']}")
            self._cancelled.discard(job_id)
            self._done_events[job_id] = threading.Event()

        store.update_job(
            job_id,
            status="QUEUED",
            error_code=None,
            error_message=None,
            finished_at=None,
        )
        store.append_event(
            "job_status",
            {"job_id": job_id, "kind": job["kind"], "status": "QUEUED", "resumed": True},
            job_id=job_id,
        )
        self._backend.dispatch(self._execute_job, store, job_id)
        return {"status": "ok", "job_id": job_id, "job_status": "QUEUED"}

    def approve(
        self,
        job_id: str,
        *,
        approval_token: str,
        expected_revision: Optional[str] = None,
        selected_song_ids: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        store = self.store
        job = store.get_job(job_id)
        if job is None:
            raise ApiError(404, f"任务不存在: {job_id}")
        if job["status"] != "WAITING_APPROVAL":
            raise ApiError(409, f"任务当前状态 ({job['status']}) 不可审批")

        expected_token = job.get("approval_token") or ""
        if not expected_token or not approval_token or not hmac.compare_digest(
            approval_token.encode("utf-8"), expected_token.encode("utf-8")
        ):
            raise ApiError(403, "审批令牌无效或已失效")

        artifact = job.get("result") if isinstance(job.get("result"), dict) else {}
        patch_diff = artifact.get("patch_diff")
        if not isinstance(patch_diff, dict):
            raise ApiError(422, "待审批任务缺少有效的 patch_diff 数据")

        filtered_patch, applied_ids = _filter_patch_diff(patch_diff, selected_song_ids)
        if selected_song_ids is not None and not applied_ids and not filtered_patch.get("fields"):
            raise ApiError(422, "请至少选择一项修改进行应用")

        with playlist_service.playlist_lock:
            prev_playlist = playlist_service.load_playlist()
            current_revision = playlist_service.compute_playlist_revision(prev_playlist)
            if expected_revision is not None and expected_revision != current_revision:
                raise ApiError(409, "歌单已在其他位置修改，请刷新后重试")

            filtered_patch.setdefault("project_id", prev_playlist.get("project_id", "default"))
            if filtered_patch["project_id"] != prev_playlist.get("project_id", "default"):
                raise ApiError(409, "当前影片项目已切换，请刷新后重试")

            try:
                changes = playlist_service.PlaylistChanges.model_validate(filtered_patch)
                updated_playlist = playlist_service.apply_playlist_changes(prev_playlist, changes)
                if updated_playlist != prev_playlist:
                    playlist_service.save_playlist(updated_playlist)
            except playlist_service.PlaylistConflict as exc:
                raise ApiError(409, str(exc)) from exc
            except Exception as exc:
                raise ApiError(422, f"应用审批补丁失败: {exc}") from exc

            new_revision = playlist_service.compute_playlist_revision(playlist_service.load_playlist())

        store.update_job(
            job_id,
            status="SUCCEEDED",
            approval_status="approved",
            approval_token=None,
            progress=100,
            finished_at=time.time(),
        )
        store.append_event(
            "job_status",
            {
                "job_id": job_id,
                "status": "SUCCEEDED",
                "approval_status": "approved",
                "revision": new_revision,
                "applied_song_ids": applied_ids,
            },
            job_id=job_id,
        )
        return {
            "status": "ok",
            "job_id": job_id,
            "approval_status": "approved",
            "revision": new_revision,
            "applied_song_ids": applied_ids,
        }

    def reject(
        self,
        job_id: str,
        *,
        approval_token: Optional[str] = None,
        reason: str = "",
    ) -> dict[str, Any]:
        store = self.store
        job = store.get_job(job_id)
        if job is None:
            raise ApiError(404, f"任务不存在: {job_id}")
        if job["status"] != "WAITING_APPROVAL":
            raise ApiError(409, f"任务当前状态 ({job['status']}) 不可拒绝")

        expected_token = job.get("approval_token") or ""
        if approval_token is not None and expected_token:
            if not hmac.compare_digest(approval_token.encode("utf-8"), expected_token.encode("utf-8")):
                raise ApiError(403, "审批令牌无效或已失效")

        store.update_job(
            job_id,
            status="CANCELLED",
            approval_status="rejected",
            approval_token=None,
            error_message=reason.strip() or "已由用户拒绝应用方案",
            finished_at=time.time(),
        )
        store.append_event(
            "job_status",
            {"job_id": job_id, "status": "CANCELLED", "approval_status": "rejected"},
            job_id=job_id,
        )
        return {"status": "ok", "job_id": job_id, "approval_status": "rejected"}

    def _execute_job(self, store: JobStore, job_id: str) -> None:
        done_ev: Optional[threading.Event] = None
        with self._lock:
            done_ev = self._done_events.get(job_id)

        try:
            job = store.get_job(job_id)
            if job is None or job["status"] == "CANCELLED" or self.is_cancelled(job_id):
                return

            with self._lock:
                entry = self._handlers.get(job["kind"])
            if entry is None:
                store.update_job(
                    job_id,
                    status="FAILED",
                    error_code="UNKNOWN_HANDLER",
                    error_message=f"未注册的任务处理器: {job['kind']}",
                    finished_at=time.time(),
                )
                return

            handler, lock_name = entry
            semaphore = self._resource_locks.get(lock_name)

            ctx = StepContext(
                job_id=job_id,
                project_id=job["project_id"],
                store=store,
                runner=self,
            )

            with bind_log_context(job_id=job_id):
                if semaphore is not None:
                    semaphore.acquire()
                try:
                    ctx.check_cancelled()
                    store.update_job(
                        job_id,
                        status="RUNNING",
                        started_at=job["started_at"] or time.time(),
                        progress=max(5, int(job["progress"] or 0)),
                    )
                    store.append_event(
                        "job_status",
                        {"job_id": job_id, "kind": job["kind"], "status": "RUNNING"},
                        job_id=job_id,
                    )
                    result = handler(ctx, dict(job["payload"] or {}))
                finally:
                    if semaphore is not None:
                        semaphore.release()

            store.update_job(
                job_id,
                status="SUCCEEDED",
                progress=100,
                result=result if isinstance(result, (dict, list)) else ({"value": result} if result is not None else {}),
                finished_at=time.time(),
            )
            store.append_event(
                "job_status",
                {"job_id": job_id, "kind": job["kind"], "status": "SUCCEEDED", "progress": 100},
                job_id=job_id,
            )
        except ApprovalPauseSignal:
            # Job already persisted in WAITING_APPROVAL; release thread immediately.
            return
        except JobCancelledError:
            store.update_job(
                job_id,
                status="CANCELLED",
                approval_token=None,
                finished_at=time.time(),
            )
            store.append_event("job_status", {"job_id": job_id, "status": "CANCELLED"}, job_id=job_id)
        except Exception as exc:
            _LOGGER.exception("Job execution failed", extra={"job_id": job_id})
            store.update_job(
                job_id,
                status="FAILED",
                error_code=type(exc).__name__,
                error_message=str(exc),
                finished_at=time.time(),
            )
            store.append_event(
                "job_status",
                {"job_id": job_id, "status": "FAILED", "error": str(exc)},
                job_id=job_id,
            )
        finally:
            with self._lock:
                self._active_procs.pop(job_id, None)
                if done_ev is not None:
                    done_ev.set()


_RUNNER_LOCK = threading.RLock()
_ACTIVE_RUNNER: Optional[JobRunner] = None


def get_job_runner() -> JobRunner:
    global _ACTIVE_RUNNER
    with _RUNNER_LOCK:
        if _ACTIVE_RUNNER is None:
            _ACTIVE_RUNNER = JobRunner(store_getter=get_job_store)
        return _ACTIVE_RUNNER
