"""Structured JSONL logging with contextvars propagation and request-ID middleware."""

from __future__ import annotations

import contextlib
import contextvars
import json
import logging
from logging.handlers import RotatingFileHandler
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from fastapi import FastAPI, Request

from backend.settings import settings

request_id_var: contextvars.ContextVar[str] = contextvars.ContextVar("mrv_request_id", default="")
job_id_var: contextvars.ContextVar[str] = contextvars.ContextVar("mrv_job_id", default="")
step_id_var: contextvars.ContextVar[str] = contextvars.ContextVar("mrv_step_id", default="")

_CONFIG_LOCK = threading.RLock()
_BOUND_LOG_FILE: Path | None = None
_FILE_HANDLER: RotatingFileHandler | None = None

_STDLIB_RECORD_ATTRS = frozenset({
    "name", "msg", "args", "levelname", "levelno", "pathname", "filename", "module",
    "exc_info", "exc_text", "stack_info", "lineno", "funcName", "created", "msecs",
    "relativeCreated", "thread", "threadName", "processName", "process", "taskName",
    "message", "asctime",
})


class JsonlFormatter(logging.Formatter):
    """Emit one compact UTF-8 JSON object per log record with active trace context."""

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": datetime.fromtimestamp(record.created, tz=timezone.utc).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "logger": record.name,
            "msg": record.getMessage(),
        }
        req_id = getattr(record, "request_id", None) or request_id_var.get()
        j_id = getattr(record, "job_id", None) or job_id_var.get()
        s_id = getattr(record, "step_id", None) or step_id_var.get()
        if req_id:
            payload["request_id"] = req_id
        if j_id:
            payload["job_id"] = j_id
        if s_id:
            payload["step_id"] = s_id

        extra: dict[str, Any] = {}
        for key, value in record.__dict__.items():
            if key in _STDLIB_RECORD_ATTRS or key in {"request_id", "job_id", "step_id"} or key.startswith("_"):
                continue
            extra[key] = value
        if extra:
            payload["extra"] = extra

        if record.exc_info:
            payload["exc"] = self.formatException(record.exc_info)

        return json.dumps(payload, ensure_ascii=False, default=str)


@contextlib.contextmanager
def bind_log_context(
    *,
    request_id: str | None = None,
    job_id: str | None = None,
    step_id: str | None = None,
) -> Iterator[None]:
    """Bind request/job/step IDs into contextvars for the duration of a block."""
    tokens: list[tuple[contextvars.ContextVar[str], contextvars.Token[str]]] = []
    if request_id is not None:
        tokens.append((request_id_var, request_id_var.set(request_id)))
    if job_id is not None:
        tokens.append((job_id_var, job_id_var.set(job_id)))
    if step_id is not None:
        tokens.append((step_id_var, step_id_var.set(step_id)))
    try:
        yield
    finally:
        for var, token in reversed(tokens):
            var.reset(token)


def log_file_path() -> Path:
    """Writable JSONL log target inside cache_dir (never inside read-only app_dir)."""
    return settings.cache_dir / "logs" / "studio.jsonl"


def configure_logging(level: int = logging.INFO) -> logging.Logger:
    """Configure root 'mrv' logger with rotating JSONL file handler in cache_dir."""
    global _BOUND_LOG_FILE, _FILE_HANDLER

    root_logger = logging.getLogger("mrv")
    root_logger.setLevel(level)
    root_logger.propagate = False

    target = log_file_path()
    with _CONFIG_LOCK:
        if _BOUND_LOG_FILE != target or _FILE_HANDLER is None or _FILE_HANDLER not in root_logger.handlers:
            if _FILE_HANDLER is not None:
                root_logger.removeHandler(_FILE_HANDLER)
                try:
                    _FILE_HANDLER.close()
                except Exception:
                    pass
                _FILE_HANDLER = None
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                handler = RotatingFileHandler(
                    str(target),
                    maxBytes=5 * 1024 * 1024,
                    backupCount=3,
                    encoding="utf-8",
                )
                handler.setLevel(level)
                handler.setFormatter(JsonlFormatter())
                root_logger.addHandler(handler)
                _FILE_HANDLER = handler
                _BOUND_LOG_FILE = target
            except OSError:
                _BOUND_LOG_FILE = None

        if not any(
            isinstance(h, logging.StreamHandler) and not isinstance(h, RotatingFileHandler)
            for h in root_logger.handlers
        ):
            stream_handler = logging.StreamHandler()
            stream_handler.setLevel(logging.WARNING)
            stream_handler.setFormatter(logging.Formatter("[%(levelname)s] %(name)s: %(message)s"))
            root_logger.addHandler(stream_handler)

    return root_logger


def get_logger(name: str = "mrv") -> logging.Logger:
    """Return a child logger under the 'mrv' hierarchy, ensuring JSONL binding."""
    configure_logging()
    if name == "mrv" or name.startswith("mrv."):
        return logging.getLogger(name)
    return logging.getLogger(f"mrv.{name}")


def attach_request_id_middleware(app: FastAPI) -> None:
    """Attach HTTP middleware that propagates X-Request-Id and emits structured request logs."""
    logger = get_logger("http")

    @app.middleware("http")
    async def request_context_middleware(request: Request, call_next):
        configure_logging()
        incoming = (request.headers.get("x-request-id") or "").strip()[:64]
        req_id = incoming or f"req_{uuid.uuid4().hex[:12]}"
        started = time.monotonic()
        with bind_log_context(request_id=req_id):
            try:
                response = await call_next(request)
            except Exception:
                elapsed_ms = int((time.monotonic() - started) * 1000)
                logger.exception(
                    "HTTP request failed",
                    extra={
                        "method": request.method,
                        "path": request.url.path,
                        "latency_ms": elapsed_ms,
                    },
                )
                raise
            elapsed_ms = int((time.monotonic() - started) * 1000)
            response.headers["X-Request-Id"] = req_id
            if request.url.path != "/api/events":
                logger.info(
                    "HTTP request completed",
                    extra={
                        "method": request.method,
                        "path": request.url.path,
                        "status_code": response.status_code,
                        "latency_ms": elapsed_ms,
                    },
                )
            return response
