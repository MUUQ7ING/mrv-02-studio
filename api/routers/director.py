from __future__ import annotations

from typing import Literal, Optional

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from backend import director_agent as director_agent_mod
from backend import playlist_service
from backend.errors import ApiError

router = APIRouter()


class DirectorPlanRequest(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    instruction: str = Field(default="", max_length=600)
    energy_arc: Literal["build_up", "chill_wave", "peak_middle"] = "build_up"
    energy_curve: Optional[Literal["build_up", "chill_wave", "peak_middle"]] = None
    target_duration_sec: Optional[float] = Field(default=None, ge=15.0, le=1800.0)
    project_id: Optional[str] = Field(default=None, max_length=64)
    use_llm: bool = True
    idempotency_key: Optional[str] = Field(default=None, max_length=128)


class DirectorPlanResponse(BaseModel):
    status: str
    job_id: str
    project_id: str
    kind: str = director_agent_mod.DIRECTOR_JOB_KIND
    workflow: str = director_agent_mod.DIRECTOR_JOB_KIND
    message: str


@router.post("/api/director/plan", response_model=DirectorPlanResponse)
def submit_director_plan_api(req: DirectorPlanRequest):
    from backend import job_runner as job_runner_mod

    playlist = playlist_service.load_playlist()
    songs = playlist.get("songs") or []
    if not songs:
        raise ApiError(400, "当前歌单为空，无法启动 AI 编导规划")

    project_id = str(req.project_id or playlist.get("project_id") or "default")
    effective_arc = req.energy_curve or req.energy_arc
    runner = job_runner_mod.get_job_runner()
    director_agent_mod.register_director_handler(runner)

    submitted = runner.submit(
        director_agent_mod.DIRECTOR_JOB_KIND,
        {
            "instruction": req.instruction.strip(),
            "energy_arc": effective_arc,
            "target_duration_sec": req.target_duration_sec,
            "use_llm": req.use_llm,
        },
        project_id=project_id,
        idempotency_key=req.idempotency_key,
    )
    job_obj = submitted[0] if isinstance(submitted, tuple) else submitted
    if isinstance(job_obj, dict):
        job_id = str(job_obj.get("job_id") or "")
        status = str(job_obj.get("status") or "queued").lower()
    else:
        job_id = str(job_obj)
        status = "queued"

    return DirectorPlanResponse(
        status=status,
        job_id=job_id,
        project_id=project_id,
        kind=director_agent_mod.DIRECTOR_JOB_KIND,
        workflow=director_agent_mod.DIRECTOR_JOB_KIND,
        message=f"已提交 AI 编导任务 ({effective_arc})，正在执行 MIR 路由与 QA 校验",
    )
