"""Configuration UI exposes readiness without returning stored secrets."""
import os
import sqlite3
import threading
import uuid
from pathlib import Path
from urllib.parse import urlsplit
from src.api.contracts import ApiError
from src.environment import read_env


class SettingsService:
    def __init__(self, path: Path, external_enabled=False, provider=None, model_limits=None, vault=None,
                 strict_isolated: bool = False, public: bool = False):
        self.path, self.external_enabled, self.provider = path, external_enabled, provider
        self.model_limits = model_limits
        self.vault = vault
        self.strict_isolated = strict_isolated
        self.public = public
        self.lock = threading.RLock()
        self._signature = None
        self._revision = None
        if vault is not None:
            self._apply(vault.values())

    def _apply(self, changes):
        if self.provider:
            self.provider.apply_settings(changes)
        elif not self.strict_isolated:
            os.environ.update(changes)

    def resolved_env(self) -> dict[str, str]:
        defaults = {
            "LLM_API_BASE": "https://api.deepseek.com/v1",
            "LLM_MODEL": "deepseek-flash" if self.public else "deepseek-chat",
            "VIDU_HOST": "api.vidu.cn",
            "DASHSCOPE_MODEL": "qwen-image-3.0-pro",
            "DASHSCOPE_API_BASE": "https://dashscope.aliyuncs.com",
            "KLING_MODEL": "kling-image-o1",
            "CUSTOM_IMAGE_PROTOCOL": "openai_images",
            "DEFAULT_TRIAL_DURATION": "60",
            "DEFAULT_MIRRORED": "1",
        }
        if self.strict_isolated:
            values = self.vault.values() if self.vault is not None else {}
        else:
            values = read_env(self.path)
            values.update({key: value for key, value in os.environ.items() if value})
        merged = dict(defaults)
        merged.update({k: v for k, v in values.items() if isinstance(v, str) and v != ""})
        if (merged["LLM_API_BASE"].strip().rstrip("/") in {"https://api.deepseek.com", "https://api.deepseek.com/v1"}
                and merged["LLM_MODEL"].strip().lower() in {"deepseek-chat", "deepseek-reasoner"}):
            # Retired official IDs map to the supported Flash model without rewriting the saved account.
            merged["LLM_MODEL"] = "deepseek-flash"
        return merged

    def secret_value(self, name: str) -> str:
        with self.lock:
            if self.strict_isolated:
                return (self.vault.value(name) if self.vault is not None else "").strip()
            if self.vault is not None:
                val = self.vault.value(name)
                if val:
                    return val.strip()
            env_val = os.getenv(name, "").strip()
            if env_val:
                return env_val
            return str(read_env(self.path).get(name, "")).strip()

    def get(self):
        with self.lock:
            return self._get()

    def model_client(self, *, expected_revision=None):
        from src.services.llm_service import LLMService

        with self.lock:
            if expected_revision is not None and expected_revision != self._get()["revision"]:
                raise ApiError(409, "MODEL_SETTINGS_CHANGED", "服务设置已变化，消息未发送。请刷新后重新核对模型")
            env = self.resolved_env()
            client = LLMService(
                api_key=env.get("LLM_API_KEY", ""),
                base_url=env.get("LLM_API_BASE", "https://api.deepseek.com/v1"),
                model=env.get("LLM_MODEL", "deepseek-chat"),
                strict_isolated=self.strict_isolated,
            )
            if hasattr(self.vault, "claim_model"):
                client.on_request = self.vault.claim_model
            return client

    def _get(self):
        watched = (
            "LLM_API_KEY", "DECART_API_KEY", "VIDU_API_KEY", "VIDU_HOST",
            "DASHSCOPE_API_KEY", "DASHSCOPE_MODEL", "DASHSCOPE_API_BASE",
            "KLING_API_KEY", "KLING_MODEL", "KLING_ACCESS_KEY", "KLING_SECRET_KEY",
            "CUSTOM_IMAGE_API_KEY", "CUSTOM_IMAGE_API_BASE", "CUSTOM_IMAGE_MODEL", "CUSTOM_IMAGE_PROTOCOL",
            "DEFAULT_PHOTO_PROVIDER", "DEFAULT_TRIAL_DURATION", "DEFAULT_MIRRORED",
            "LLM_API_BASE", "LLM_MODEL",
        )
        env = self.resolved_env()
        signature = tuple((key, env.get(key)) for key in watched)
        if signature != self._signature:
            self._signature, self._revision = signature, uuid.uuid4().hex
        base = env.get("LLM_API_BASE", "https://api.deepseek.com/v1")
        try:
            parsed = urlsplit(base)
        except ValueError:
            base, parsed = "", urlsplit("")
        if parsed.username or parsed.password or parsed.query or parsed.fragment:
            base = ""
        vidu_host = (env.get("VIDU_HOST", "api.vidu.cn") or "api.vidu.cn").strip().removeprefix("https://").removeprefix("http://").rstrip("/")
        if vidu_host not in {"api.vidu.cn", "api.vidu.com"}:
            vidu_host = "api.vidu.cn"
        custom_img_base = (env.get("CUSTOM_IMAGE_API_BASE", "") or "").strip().rstrip("/")
        if custom_img_base:
            try:
                p_img = urlsplit(custom_img_base)
                if p_img.scheme not in {"https", "http"} or not p_img.hostname or p_img.username or p_img.password or p_img.query or p_img.fragment:
                    custom_img_base = ""
            except ValueError:
                custom_img_base = ""
        custom_img_model = (env.get("CUSTOM_IMAGE_MODEL", "") or "").strip()
        custom_img_proto = (env.get("CUSTOM_IMAGE_PROTOCOL", "openai_images") or "openai_images").strip()
        if custom_img_proto not in {"openai_images", "openai_chat_image"}:
            custom_img_proto = "openai_images"
        raw_photo = (env.get("DEFAULT_PHOTO_PROVIDER", "") or "").strip()
        default_photo_provider = raw_photo if raw_photo in {"dashscope_aitryon", "kling_tryon", "custom_image_tryon"} else ""
        raw_dur = (env.get("DEFAULT_TRIAL_DURATION", "60") or "60").strip()
        default_trial_duration = int(raw_dur) if raw_dur in {"0", "30", "60", "120", "300"} else 60
        raw_mir = (env.get("DEFAULT_MIRRORED", "1") or "1").strip()
        default_mirrored = raw_mir != "0"
        configured = {
            key: bool(env.get(key, ""))
            for key in ("DECART_API_KEY", "VIDU_API_KEY", "DASHSCOPE_API_KEY", "KLING_API_KEY", "KLING_ACCESS_KEY", "KLING_SECRET_KEY", "CUSTOM_IMAGE_API_KEY", "LLM_API_KEY")
        }
        configured["KLING_TRYON"] = bool(configured["KLING_API_KEY"] or configured["KLING_ACCESS_KEY"])
        configured["CUSTOM_IMAGE_TRYON"] = bool(configured["CUSTOM_IMAGE_API_KEY"] and custom_img_base and custom_img_model)
        saved_in_vault = {
            key: (self.vault is not None and bool(self.vault.value(key)))
            for key in ("DECART_API_KEY", "VIDU_API_KEY", "DASHSCOPE_API_KEY", "KLING_API_KEY", "KLING_ACCESS_KEY", "KLING_SECRET_KEY", "CUSTOM_IMAGE_API_KEY", "LLM_API_KEY")
        }
        return {"revision": self._revision,
                "configured": configured,
                "saved_keys": saved_in_vault,
                "vidu_host": vidu_host,
                "dashscope_model": (env.get("DASHSCOPE_MODEL", "qwen-image-3.0-pro") or "qwen-image-3.0-pro").strip(),
                "dashscope_base": (env.get("DASHSCOPE_API_BASE", "https://dashscope.aliyuncs.com") or "https://dashscope.aliyuncs.com").strip().rstrip("/"),
                "kling_model": (env.get("KLING_MODEL", "kling-image-o1") or "kling-image-o1").strip(),
                "custom_image_base": custom_img_base,
                "custom_image_model": custom_img_model,
                "custom_image_protocol": custom_img_proto,
                "default_photo_provider": default_photo_provider,
                "default_trial_duration": default_trial_duration,
                "default_mirrored": default_mirrored,
                "llm_base": base,
                "llm_model": env.get("LLM_MODEL", "deepseek-chat"),
                "external_calls_enabled": self.external_enabled,
                "local_account_enabled": self.vault is not None,
                "public_profile": self.public,
                "vidu_key_saved": saved_in_vault["VIDU_API_KEY"],
                "decart_key_saved": saved_in_vault["DECART_API_KEY"],
                "llm_key_saved": saved_in_vault["LLM_API_KEY"],
                "custom_image_key_saved": saved_in_vault["CUSTOM_IMAGE_API_KEY"],
                "model_request_limits": self.model_limits,
                "providers": [
                    {"id": "vidu_stream", "kind": "realtime", "region": "cn", "capability": "candidate" if configured["VIDU_API_KEY"] else "unconfigured", "verified": True},
                    {"id": "dashscope_aitryon", "kind": "photo", "region": "cn", "capability": "candidate" if configured["DASHSCOPE_API_KEY"] else "unconfigured", "verified": False},
                    {"id": "kling_tryon", "kind": "photo", "region": "cn", "capability": "candidate" if configured["KLING_TRYON"] else "unconfigured", "verified": False},
                    {"id": "custom_image_tryon", "kind": "photo", "region": "custom", "capability": "candidate" if configured["CUSTOM_IMAGE_TRYON"] else "unconfigured", "verified": False},
                    {"id": "mock_realtime", "kind": "realtime", "region": "local", "capability": "local_only", "verified": True},
                ]}

    def save(self, changes, clear_keys=None, expected_revision=None):
        with self.lock:
            return self._save(changes, clear_keys or [], expected_revision)

    def _save(self, changes, clear_keys, expected_revision):
        from src.services.provider_service import ProviderService
        allowed = {
            "DECART_API_KEY", "VIDU_API_KEY", "VIDU_HOST",
            "DASHSCOPE_API_KEY", "DASHSCOPE_MODEL", "DASHSCOPE_API_BASE",
            "KLING_API_KEY", "KLING_MODEL", "KLING_ACCESS_KEY", "KLING_SECRET_KEY",
            "CUSTOM_IMAGE_API_KEY", "CUSTOM_IMAGE_API_BASE", "CUSTOM_IMAGE_MODEL", "CUSTOM_IMAGE_PROTOCOL",
            "DEFAULT_PHOTO_PROVIDER", "DEFAULT_TRIAL_DURATION", "DEFAULT_MIRRORED",
            "LLM_API_KEY", "LLM_API_BASE", "LLM_MODEL",
        }
        if not isinstance(changes, dict) or not set(changes) <= allowed or any(not isinstance(v, str) or len(v) > 4000 for v in changes.values()):
            raise ApiError(422, "INVALID_SETTINGS", "配置字段无效")
        if any(any(c in value for c in "\r\n\x00") for value in changes.values()):
            raise ApiError(422, "INVALID_SETTINGS", "配置不能包含换行或控制字符")
        secrets = {"DECART_API_KEY", "VIDU_API_KEY", "DASHSCOPE_API_KEY", "KLING_API_KEY", "KLING_ACCESS_KEY", "KLING_SECRET_KEY", "CUSTOM_IMAGE_API_KEY", "LLM_API_KEY"}
        if not isinstance(clear_keys, list) or any(key not in secrets for key in clear_keys):
            raise ApiError(422, "INVALID_CLEAR_KEYS", "只能明确清除服务凭据")
        if any(changes.get(key, "").strip() for key in clear_keys):
            raise ApiError(422, "CONFLICTING_SETTINGS", "同一凭据不能同时替换和清除")
        if expected_revision is not None and expected_revision != self.get()["revision"]:
            raise ApiError(409, "REVISION_CONFLICT", "配置已在其他窗口修改，请重读核对")
        changes = {k: v.strip() for k, v in changes.items() if v.strip()}
        if self.public:
            if (not set(changes) <= {"VIDU_API_KEY", "VIDU_HOST", "LLM_API_KEY", "LLM_API_BASE", "LLM_MODEL",
                                    "DEFAULT_TRIAL_DURATION", "DEFAULT_MIRRORED"}
                    or not set(clear_keys) <= {"VIDU_API_KEY", "LLM_API_KEY"}):
                raise ApiError(422, "UNSUPPORTED_PUBLIC_SETTINGS", "公网版仅支持 Vidu 与 DeepSeek")
            if changes.get("LLM_API_BASE", "https://api.deepseek.com/v1").rstrip("/") not in {
                    "https://api.deepseek.com", "https://api.deepseek.com/v1"}:
                raise ApiError(422, "PUBLIC_MODEL_ENDPOINT", "公网版仅支持 DeepSeek 官方 HTTPS 地址")
            if changes.get("LLM_MODEL", "deepseek-flash") not in {"deepseek-flash", "deepseek-v4-pro"}:
                raise ApiError(422, "PUBLIC_MODEL_UNAVAILABLE", "请选择 DeepSeek Flash 或 DeepSeek V4 Pro")
            if changes.get("DEFAULT_TRIAL_DURATION") == "0":
                raise ApiError(422, "PUBLIC_TRIAL_DURATION_REQUIRED", "公网试衣需选择有限时长")
        if "VIDU_HOST" in changes:
            normalized_host = changes["VIDU_HOST"].removeprefix("https://").removeprefix("http://").rstrip("/")
            if normalized_host not in {"api.vidu.cn", "api.vidu.com"}:
                raise ApiError(422, "INVALID_VIDU_HOST", "Vidu 服务区域仅支持 api.vidu.cn（中国站）或 api.vidu.com（全球站）")
            changes["VIDU_HOST"] = normalized_host
        if "CUSTOM_IMAGE_PROTOCOL" in changes:
            if changes["CUSTOM_IMAGE_PROTOCOL"] not in {"openai_images", "openai_chat_image"}:
                raise ApiError(422, "INVALID_IMAGE_PROTOCOL", "生图协议仅支持 openai_images 或 openai_chat_image")
        if "DEFAULT_PHOTO_PROVIDER" in changes:
            if changes["DEFAULT_PHOTO_PROVIDER"] not in {"dashscope_aitryon", "kling_tryon", "custom_image_tryon"}:
                raise ApiError(422, "INVALID_PHOTO_PROVIDER", "默认生图服务仅支持通义、可灵或通用生图 API")
        if "DEFAULT_TRIAL_DURATION" in changes:
            if changes["DEFAULT_TRIAL_DURATION"] not in {"0", "30", "60", "120", "300"}:
                raise ApiError(422, "INVALID_TRIAL_DURATION", "默认试衣时长仅支持手动结束（0）或 30/60/120/300 秒")
        if "DEFAULT_MIRRORED" in changes:
            if changes["DEFAULT_MIRRORED"] not in {"0", "1"}:
                raise ApiError(422, "INVALID_MIRROR_SETTING", "镜像偏好仅支持开启或关闭")
        for endpoint_key in ("LLM_API_BASE", "CUSTOM_IMAGE_API_BASE", "DASHSCOPE_API_BASE"):
            if endpoint_key in changes:
                try:
                    url = urlsplit(changes[endpoint_key])
                    url.port
                except ValueError:
                    raise ApiError(422, "INVALID_LLM_ENDPOINT", "服务端点格式无效") from None
                if url.scheme not in {"https", "http"} or not url.hostname or url.username or url.password or url.query or url.fragment:
                    raise ApiError(422, "INVALID_LLM_ENDPOINT", "服务端点需为无内嵌凭证/查询参数的 HTTP(S) 地址")
                if endpoint_key in {"CUSTOM_IMAGE_API_BASE", "DASHSCOPE_API_BASE"}:
                    changes[endpoint_key] = changes[endpoint_key].rstrip("/")
        changes.update({key: "" for key in clear_keys})
        if self.vault is not None:
            try:
                if changes:
                    self.vault.save(changes)
                    self._apply(changes)
            except (OSError, sqlite3.Error):
                raise ApiError(503, "SETTINGS_WRITE_FAILED", "无法写入本机凭据库") from None
            return self.get()
        provider = self.provider or ProviderService(env_path=self.path)
        if not provider.save_env_keys(changes):
            raise ApiError(503, "SETTINGS_WRITE_FAILED", "配置未保存，请检查本地写入权限")
        return self.get()
