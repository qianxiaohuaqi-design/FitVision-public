from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field
from typing import Literal
from src.api.contracts import ApiError, response
from src.api.security import require_account, request_workspace


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    DECART_API_KEY: str = ""
    VIDU_API_KEY: str = ""
    VIDU_HOST: str = ""
    DASHSCOPE_API_KEY: str = ""
    DASHSCOPE_MODEL: str = ""
    DASHSCOPE_API_BASE: str = ""
    KLING_API_KEY: str = ""
    KLING_MODEL: str = ""
    KLING_ACCESS_KEY: str = ""
    KLING_SECRET_KEY: str = ""
    CUSTOM_IMAGE_API_KEY: str = ""
    CUSTOM_IMAGE_API_BASE: str = ""
    CUSTOM_IMAGE_MODEL: str = ""
    CUSTOM_IMAGE_PROTOCOL: str = ""
    DEFAULT_PHOTO_PROVIDER: str = ""
    DEFAULT_TRIAL_DURATION: str = ""
    DEFAULT_MIRRORED: str = ""
    LLM_API_KEY: str = ""
    LLM_API_BASE: str = ""
    LLM_MODEL: str = ""
    clear_keys: list[Literal[
        "DECART_API_KEY", "VIDU_API_KEY", "DASHSCOPE_API_KEY",
        "KLING_API_KEY", "KLING_ACCESS_KEY", "KLING_SECRET_KEY", "CUSTOM_IMAGE_API_KEY", "LLM_API_KEY"
    ]] = Field(default_factory=list, max_length=8)
    expected_revision: str | None = Field(default=None, max_length=64)


def settings_router(context):
    router = APIRouter(prefix="/api/v2")

    def _reveal(request: Request, key_name: str, code: str, message: str):
        require_account(request)
        if context.public_origin:
            raise ApiError(404, "KEY_REVEAL_UNAVAILABLE", "公网版不返回已保存的密钥，可直接替换")
        settings = request_workspace(request).settings
        key = settings.vault.value(key_name) if settings.vault is not None else ""
        if not key:
            raise ApiError(404, code, message)
        return response(request, {"key": key})

    @router.get("/settings")
    def get_settings(request: Request):
        return response(request, request_workspace(request).settings.get())

    @router.put("/settings")
    def save_settings(payload: SettingsUpdate, request: Request):
        require_account(request)
        workspace = request_workspace(request)
        settings = workspace.settings
        changes = payload.model_dump(exclude_unset=True, exclude={"clear_keys", "expected_revision"})
        if context.hosted and (payload.clear_keys or not set(changes) <= settings.vault.preferences):
            raise ApiError(403, "HOSTED_LOCKED", "平台模式由运营方统一配置服务")
        if context.public_origin and (
                changes.get("VIDU_API_KEY") or changes.get("VIDU_HOST") or "VIDU_API_KEY" in payload.clear_keys):
            with workspace.realtime.lock:
                if workspace.realtime.recovery()["sessions"]:
                    raise ApiError(409, "TRIAL_CONFIGURATION_LOCKED", "请停止实时试衣并核实后再替换 Vidu 配置")
                data = settings.save(changes, payload.clear_keys, payload.expected_revision)
            return response(request, data)
        return response(
            request,
            settings.save(changes, payload.clear_keys, payload.expected_revision),
        )

    @router.post("/settings/vidu-key/reveal")
    def reveal_vidu_key(request: Request):
        return _reveal(request, "VIDU_API_KEY", "VIDU_KEY_NOT_SAVED", "当前账号尚未保存 Vidu 密钥")

    @router.post("/settings/decart-key/reveal")
    def reveal_decart_key(request: Request):
        return _reveal(request, "DECART_API_KEY", "DECART_KEY_NOT_SAVED", "当前账号尚未保存 Decart 密钥")

    @router.post("/settings/llm-key/reveal")
    def reveal_llm_key(request: Request):
        return _reveal(request, "LLM_API_KEY", "LLM_KEY_NOT_SAVED", "当前账号尚未保存 AI 顾问密钥")

    @router.post("/settings/custom-image-key/reveal")
    def reveal_custom_image_key(request: Request):
        return _reveal(request, "CUSTOM_IMAGE_API_KEY", "CUSTOM_IMAGE_KEY_NOT_SAVED", "当前账号尚未保存自定义生图密钥")

    @router.get("/providers/capabilities")
    def capabilities(request: Request):
        return response(request, request_workspace(request).settings.get()["providers"])

    return router
