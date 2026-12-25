"""Strongly-typed durable Job management, HITL approval, and AiTraceSnapshot API routes."""

from __future__ import annotations

from typing import Any, Literal, Optional

from fastapi import APIRouter, Query
from pydantic import BaseModel, Field

from backend import job_runner as job_runner_mod
from backend import job_store as job_store_mod
from backend.errors import ApiError

router = APIRouter()


class JobRecordModel(BaseModel):
    job_id: str
    project_id: str
    kind: str
    idempotency_key: Optional[str] = None
    status: str
    progress: int
    payload: dict[str, Any] = Field(default_factory=dict)
    result: Any = None
    approval_token: Optional[str] = None
    approval_status: Optional[str] = None
    error_code: Optional[str] = None
    error_message: Optional[str] = None
    created_at: float
    started_at: Optional[float] = None
    finished_at: Optional[float] = None
    updated_at: float


class JobStepModel(BaseModel):
    step_id: str
    job_id: str
    step_name: str
    step_index: int
    status: str
    attempt: int
    input_hash: Optional[str] = None
    output: Any = None
    summary: str = ""
    duration_ms: int = 0
    error_message: Optional[str] = None
    started_at: float
    finished_at: Optional[float] = None


class LlmTraceModel(BaseModel):
    trace_id: str
    job_id: Optional[str] = None
    step_id: Optional[str] = None
    provider: str
    model: str
    call_kind: str
    prompt_tokens: int = 0
    completion_tokens: int = 0
    estimated_cost_usd: float = 0.0
    latency_ms: int = 0
    schema_valid: bool = True
    repair_attempts: int = 0
    fallback_mode: str = "none"
    artifact_path: Optional[str] = None
    meta: dict[str, Any] = Field(default_factory=dict)
    created_at: float


class TraceStepSummary(BaseModel):
    step: str
    status: str
    latency_ms: int
    summary: str


class TraceMetricsSummary(BaseModel):
    prompt_tokens: int
    completion_tokens: int
    estimated_cost_usd: float
    total_latency_ms: int
    schema_valid: bool
    qa_passed: bool
    repair_attempts: int
    fallback_mode: str


class AiTraceSnapshotResponse(BaseModel):
    trace_id: str
    job_id: str
    mode: Literal["live", "replay"] = "live"
    workflow: str
    approval_status: Optional[str] = None
    approval_token: Optional[str] = None
    steps: list[TraceStepSummary] = Field(default_factory=list)
    metrics: TraceMetricsSummary
    artifact: dict[str, Any] = Field(default_factory=dict)


class JobListResponse(BaseModel):
    jobs: list[JobRecordModel]
    count: int


class JobDetailResponse(BaseModel):
    job: JobRecordModel
    steps: list[JobStepModel]
    traces: list[LlmTraceModel]
    trace_snapshot: AiTraceSnapshotResponse


class JobActionResponse(BaseModel):
    status: str
    job_id: str
    job_status: str


class JobApproveRequest(BaseModel):
    approval_token: str = Field(..., min_length=1)
    expected_revision: Optional[str] = None
    selected_song_ids: Optional[list[str]] = None


class JobApproveResponse(BaseModel):
    status: str
    job_id: str
    approval_status: str
    revision: str
    applied_song_ids: list[str]


class JobRejectRequest(BaseModel):
    approval_token: Optional[str] = None
    reason: str = ""


class JobRejectResponse(BaseModel):
    status: str
    job_id: str
    approval_status: str


def _sanitize_job(job: dict[str, Any]) -> dict[str, Any]:
    """Only expose one-time approval_token while the job is actively WAITING_APPROVAL."""
    if job.get("status") != "WAITING_APPROVAL" and job.get("approval_token") is not None:
        return {**job, "approval_token": None}
    return job


@router.get("/api/jobs", response_model=JobListResponse)
def list_jobs_api(
    limit: int = Query(50, ge=1, le=200),
    status: Optional[str] = Query(None),
    kind: Optional[str] = Query(None),
):
    store = job_store_mod.get_job_store()
    rows = [_sanitize_job(row) for row in store.list_jobs(limit=limit, status=status, kind=kind)]
    return {"jobs": rows, "count": len(rows)}


@router.get("/api/jobs/{job_id}", response_model=JobDetailResponse)
def get_job_detail_api(job_id: str):
    store = job_store_mod.get_job_store()
    job = store.get_job(job_id)
    if job is None:
        raise ApiError(404, f"任务不存在: {job_id}")
    snapshot = store.export_trace_snapshot(job_id)
    assert snapshot is not None
    return {
        "job": _sanitize_job(job),
        "steps": store.list_steps(job_id),
        "traces": store.list_llm_traces(job_id),
        "trace_snapshot": snapshot,
    }


@router.get("/api/jobs/{job_id}/trace", response_model=AiTraceSnapshotResponse)
def get_job_trace_api(job_id: str):
    store = job_store_mod.get_job_store()
    snapshot = store.export_trace_snapshot(job_id)
    if snapshot is None:
        raise ApiError(404, f"任务不存在: {job_id}")
    return snapshot


@router.post("/api/jobs/{job_id}/cancel", response_model=JobActionResponse)
def cancel_job_api(job_id: str):
    return job_runner_mod.get_job_runner().cancel(job_id)


@router.post("/api/jobs/{job_id}/resume", response_model=JobActionResponse)
def resume_job_api(job_id: str):
    return job_runner_mod.get_job_runner().resume(job_id)


@router.post("/api/jobs/{job_id}/approve", response_model=JobApproveResponse)
def approve_job_api(job_id: str, req: JobApproveRequest):
    return job_runner_mod.get_job_runner().approve(
        job_id,
        approval_token=req.approval_token,
        expected_revision=req.expected_revision,
        selected_song_ids=req.selected_song_ids,
    )


@router.post("/api/jobs/{job_id}/reject", response_model=JobRejectResponse)
def reject_job_api(job_id: str, req: JobRejectRequest):
    return job_runner_mod.get_job_runner().reject(
        job_id,
        approval_token=req.approval_token,
        reason=req.reason,
    )
