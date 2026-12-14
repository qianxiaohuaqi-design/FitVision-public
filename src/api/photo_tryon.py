"""API v2 routes for HD Static Photo Try-On scoped per authenticated user workspace."""
from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool
from src.api.contracts import response, ApiError
from src.api.wardrobe import reviewed_workspace


def photo_tryon_router(context, *, enabled=False):
    router = APIRouter(prefix="/api/v2/photo-tryon")

    @router.get("/jobs")
    def list_jobs(request: Request):
        return response(request, {"jobs": reviewed_workspace(request).photo_tryon.list_jobs()})

    @router.post("/jobs")
    async def create_job(
        request: Request,
        person_image: UploadFile = File(...),
        provider: str = Form(...),
        model: str = Form(""),
        draft_revision: int = Form(...),
        expected_revision: str | None = Form(None),
        transfer_approved: bool = Form(False),
        fees_approved: bool = Form(False),
    ):
        workspace = reviewed_workspace(request)
        if not enabled:
            raise ApiError(403, "PHOTO_PREVIEW_DISABLED", "高清静态试穿暂未启用")
        try:
            raw = await person_image.read(10 * 1024 * 1024 + 1)
        finally:
            await person_image.close()
        if len(raw) > 10 * 1024 * 1024:
            raise ApiError(413, "PHOTO_SIZE", "照片请控制在 10 MB 以内")
        job = await run_in_threadpool(
            workspace.photo_tryon.submit_job,
            expected_revision=expected_revision,
            provider=provider,
            model=model or None,
            person_raw=raw,
            person_filename=person_image.filename or "person.png",
            person_content_type=person_image.content_type,
            draft_revision=draft_revision,
            transfer_approved=transfer_approved,
            fees_approved=fees_approved,
        )
        return response(request, job)

    @router.get("/jobs/{job_id}")
    def poll_job(job_id: str, request: Request, expected_revision: str | None = None):
        service = reviewed_workspace(request).photo_tryon
        return response(request, service.poll_job(job_id, expected_revision) if enabled else service.get_job_record(job_id))

    @router.get("/jobs/{job_id}/result")
    def get_result(job_id: str, request: Request):
        return Response(
            content=reviewed_workspace(request).photo_tryon.read_asset(job_id, "result"),
            media_type="image/png",
            headers={"Cache-Control": "no-store"},
        )

    @router.get("/jobs/{job_id}/person")
    def get_person(job_id: str, request: Request):
        return Response(
            content=reviewed_workspace(request).photo_tryon.read_asset(job_id, "person"),
            media_type="image/png",
            headers={"Cache-Control": "no-store"},
        )

    @router.delete("/jobs/{job_id}")
    def delete_job(job_id: str, request: Request):
        return response(request, reviewed_workspace(request).photo_tryon.delete_job(job_id))

    return router
