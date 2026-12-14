"""Consent and rate limits for the optional local forecast."""
from collections import deque
import threading
import time

from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from src.api.contracts import ApiError, response
from src.api.wardrobe import reviewed_workspace
from src.services.weather import forecast


class CityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    city: str = Field(min_length=2, max_length=50)
    approved: bool = Field(default=False, strict=True)

    @field_validator("city")
    @classmethod
    def city_name(cls, value):
        if sum(c.isalpha() for c in value) < 2 or any(not c.isalpha() and c not in " -·'’" for c in value):
            raise ValueError("请只填写城市名")
        return value.strip()


def weather_router(context):
    router = APIRouter()
    attempts = deque()
    lock = threading.Lock()

    @router.post("/api/v2/weather")
    async def search(request: Request, fields: CityRequest):
        ws = reviewed_workspace(request)
        if not request.headers.get("x-fitvision-owner"):
            raise ApiError(409, "OWNER_CHANGED", "请刷新后再查询")
        if context.public_origin:
            raise ApiError(403, "LOCAL_WEATHER_ONLY", "在线天气仅供本机非商业使用，请手填天气")
        if not fields.approved or not ws.external_enabled:
            raise ApiError(403, "WEATHER_PERMISSION", "请开启外部服务并确认本次查询，或手填天气")
        with lock:
            now = time.monotonic()
            while attempts and attempts[0] <= now - 86400:
                attempts.popleft()
            if len(attempts) >= 2400 or (len(attempts) >= 6 and attempts[-6] > now - 60):
                raise ApiError(429, "WEATHER_RATE_LIMIT", "天气查询次数过多，请稍后重试")
            attempts.append(now)
        return response(request, await forecast(fields.city))

    return router
