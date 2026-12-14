"""Classify a single explicitly approved review image. No wardrobe mutation here."""
import asyncio

from fastapi import APIRouter, File, Form, Request, UploadFile

from src.api.contracts import ApiError, response
from src.api.wardrobe import reviewed_workspace
from src.services.intake_vision import prepare_image, suggest
from src.services.image_assets import MAX_BYTES
from src.services.llm_service import supports_vision_model


def intake_router(context):
    router = APIRouter(prefix="/api/v2/intake")

    @router.post("/suggest")
    async def classify(request: Request, file: UploadFile = File(), approved: str = Form(""),
                       expected_revision: str = Form(min_length=1, max_length=64)):
        try:
            ws = reviewed_workspace(request)
            if not ws.external_enabled or approved != "true":
                raise ApiError(403, "INTAKE_APPROVAL_REQUIRED", "本次识别需要确认使用外部视觉模型及费用")
            image = await asyncio.to_thread(prepare_image, await file.read(MAX_BYTES + 1),
                                            file.filename or "", file.content_type)
            llm = ws.settings.model_client(expected_revision=expected_revision)
            if not llm.api_key or not supports_vision_model(llm.model):
                raise ApiError(409, "INTAKE_MODEL_UNAVAILABLE", "请先在 AI 穿搭顾问设置中配置支持看图的模型")
            with ws.model_calls.acquire():
                return response(request, await suggest(llm, image))
        finally:
            await file.close()

    return router
