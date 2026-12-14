"""SSE chat transport; local/template and external-model modes are explicit."""
import json
from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask
from pydantic import BaseModel, ConfigDict, Field
from src.api.contracts import ApiError, response
from src.api.security import require_account, request_workspace


class ConversationCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(default="新对话", min_length=1, max_length=120)


class ConversationDetails(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str | None = Field(default=None, min_length=1, max_length=120)
    archived: bool | None = Field(default=None, strict=True)
    expected_revision: int = Field(ge=1, strict=True)


class ChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=6000)
    request_key: str = Field(min_length=8, max_length=128)
    external: bool = False
    transfer_approved: bool = False
    include_outfit: bool = False
    expected_draft_revision: int | None = Field(default=None, ge=1, strict=True)
    expected_settings_revision: str | None = Field(default=None, max_length=64)
    screen_frame: str | None = Field(default=None, max_length=1_600_000)
    screen_source: str | None = Field(default=None, max_length=24)


class MemoryRun(BaseModel):
    model_config = ConfigDict(extra="forbid")
    transfer_approved: bool = False


class ProposalDecision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    accept: bool = Field(strict=True)


class MemoryGrant(BaseModel):
    model_config = ConfigDict(extra="forbid")
    transfer_approved: bool = False
    max_jobs: int = Field(ge=1, le=10, strict=True)
    expected_policy_revision: int = Field(ge=1, strict=True)


class DiaryGenerate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    title: str = Field(min_length=1, max_length=120)
    date: str
    notes: str = Field(min_length=1, max_length=6000)
    transfer_approved: bool = False
    include_memory: bool = False


def companion_router(context):
    router = APIRouter(prefix="/api/v2/characters")

    @router.get("/{role_id}/conversations")
    def conversations(role_id: str, request: Request):
        return response(request, request_workspace(request).companion.conversations(role_id))

    @router.post("/{role_id}/conversations")
    def create(role_id: str, payload: ConversationCreate, request: Request):
        return response(request, request_workspace(request).companion.create(role_id, payload.title))

    @router.patch("/{role_id}/conversations/{cid}")
    def details(role_id: str, cid: str, payload: ConversationDetails, request: Request):
        return response(request, request_workspace(request).companion.update_details(role_id, cid, payload.expected_revision,
                                                                  payload.title, payload.archived))

    @router.delete("/{role_id}/conversations/{cid}")
    def delete_conversation(role_id: str, cid: str, request: Request):
        return response(request, request_workspace(request).companion.delete_conversation(role_id, cid))

    @router.post("/{role_id}/conversations/{cid}/stream")
    async def stream(role_id: str, cid: str, payload: ChatRequest, request: Request):
        ws = request_workspace(request)
        outfit_state = None
        if payload.external:
            require_account(request)
            if payload.include_outfit:
                outfit_state = ws.catalog.snapshot()
                if payload.expected_draft_revision != outfit_state["meta"]["draft"]["revision"]:
                    raise ApiError(409, "OUTFIT_CHANGED", "搭配已变化，图片未发送。请刷新后重新选择搭配")
        events = ws.companion.prepare(role_id, cid, payload.text, payload.request_key,
                                      payload.external, payload.transfer_approved, payload.include_outfit,
                                      outfit_state=outfit_state, expected_settings_revision=payload.expected_settings_revision,
                                      screen_frame=payload.screen_frame, screen_source=payload.screen_source,
                                      legacy_memory_jobs=False)
        reservation = ws.companion.active[(role_id, cid)]
        async def encode():
            async for event in events:
                yield "data: " + json.dumps(event, ensure_ascii=False) + "\n\n"
        return StreamingResponse(encode(), media_type="text/event-stream",
            headers={"X-Accel-Buffering": "no", "Cache-Control": "no-store"},
            background=BackgroundTask(ws.companion.release_unfinished, role_id, cid, reservation))

    @router.post("/{role_id}/conversations/{cid}/stop")
    async def stop(role_id: str, cid: str, request: Request):
        return response(request, request_workspace(request).companion.cancel(role_id, cid))

    @router.post("/{role_id}/conversations/{cid}/proposals/{proposal_id}")
    def decide(role_id: str, cid: str, proposal_id: str, payload: ProposalDecision, request: Request):
        return response(request, request_workspace(request).companion.decide_proposal(role_id, cid,
                                                                                      proposal_id, payload.accept))

    @router.get("/{role_id}/memory/jobs")
    def jobs(role_id: str, request: Request):
        return response(request, request_workspace(request).memory.jobs(role_id))

    @router.post("/{role_id}/memory/jobs/{job_id}/run")
    async def run_job(role_id: str, job_id: str, payload: MemoryRun, request: Request):
        require_account(request)
        ws = request_workspace(request)
        result = await ws.memory.run(role_id, job_id, transfer_approved=payload.transfer_approved,
                                     external_enabled=context.external_enabled)
        return response(request, result)

    @router.post("/{role_id}/memory/transfer-grant")
    def grant(role_id: str, payload: MemoryGrant, request: Request):
        require_account(request)
        from src.api.contracts import ApiError
        if not context.external_enabled or payload.transfer_approved is not True:
            raise ApiError(403, "MEMORY_TRANSFER_NOT_AUTHORIZED", "尚未开放本次角色记忆传输许可")
        ws = request_workspace(request)
        return response(request, ws.characters.grant_memory_transfer(role_id,
                        payload.expected_policy_revision, payload.max_jobs, ws.memory.scope()))

    @router.post("/{role_id}/diary/generate")
    async def generate_diary(role_id: str, payload: DiaryGenerate, request: Request):
        require_account(request)
        ws = request_workspace(request)
        result = await ws.diary.generate(role_id, payload.title, payload.date, payload.notes,
                                         payload.transfer_approved, payload.include_memory)
        return response(request, result)

    return router
