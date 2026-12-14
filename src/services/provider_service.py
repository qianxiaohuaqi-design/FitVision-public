"""
FitVision 2.0 - 换装引擎凭证与配额安全服务 (Provider Service)
职责：
1. 管理多引擎状态（Decart Lucy / Vidu S2 / 本地 Mock）；
2. 签发短期 Client Token，防止永久密钥泄漏至浏览器；
3. 提供真实的 API 连通性测速与网络延迟监控 (Ping & Latency)；
4. 界面化配置持久化保存至 .env 环境变量文件。
"""

import os
import time
import urllib.request
import urllib.error
import urllib.parse
import logging
import json
import tempfile
import hashlib
from datetime import datetime, timezone
from src.environment import load_env, read_env
from pathlib import Path
from typing import Dict, Any, Optional

logger = logging.getLogger("fitvision.provider")

WORK_DIR = Path(__file__).resolve().parent.parent.parent
ENV_PATH = WORK_DIR / ".env"

class ProviderService:
    def __init__(self, env_path=None, *, isolated_env=None):
        self._isolated = isolated_env is not None
        self.env_map = dict(isolated_env or {})
        self.env_path = None if self._isolated else (env_path or ENV_PATH)
        if not self._isolated:
            self.load_env_file()
        getv = (lambda k, d="": str(self.env_map.get(k, d) or "")) if self._isolated else (lambda k, d="": os.getenv(k, d))
        self.decart_key = getv("DECART_API_KEY", "")
        self.decart_model = getv("DECART_MODEL", "lucy-vton-latest")
        self.vidu_key = getv("VIDU_API_KEY", "")
        self.vidu_host = (getv("VIDU_HOST", "api.vidu.cn") or "api.vidu.cn").strip().removeprefix("https://").removeprefix("http://").rstrip("/")
        self.dashscope_key = getv("DASHSCOPE_API_KEY", "")
        self.kling_access_key = getv("KLING_ACCESS_KEY", "")
        self.kling_secret_key = getv("KLING_SECRET_KEY", "")
        self.custom_image_key = getv("CUSTOM_IMAGE_API_KEY", "")
        self.custom_image_base = getv("CUSTOM_IMAGE_API_BASE", "")
        self.custom_image_model = getv("CUSTOM_IMAGE_MODEL", "")
        self.max_session_duration = 300  # 5分钟安全急停门禁
        # The browser requests this only after preparing the SDK and reference image.
        # A shorter dial window also lets recovery begin sooner after the user stops.
        self.client_token_ttl = 30

    def load_env_file(self):
        """读取 .env 文件填充环境变量"""
        try:
            load_env(self.env_path)
        except (OSError, UnicodeError):
            logger.warning("读取本地配置失败")

    def save_env_keys(self, keys: Dict[str, str]) -> bool:
        """持久化保存 API 密钥至 .env 文件并同步至当前进程"""
        temporary = None
        allowed = {
            "DECART_API_KEY", "VIDU_API_KEY", "VIDU_HOST",
            "DASHSCOPE_API_KEY", "KLING_ACCESS_KEY", "KLING_SECRET_KEY",
            "CUSTOM_IMAGE_API_KEY", "CUSTOM_IMAGE_API_BASE", "CUSTOM_IMAGE_MODEL", "CUSTOM_IMAGE_PROTOCOL",
            "DEFAULT_PHOTO_PROVIDER", "DEFAULT_TRIAL_DURATION", "DEFAULT_MIRRORED",
            "LLM_API_KEY", "LLM_API_BASE", "LLM_MODEL",
        }
        if not set(keys) <= allowed or any(not isinstance(v, str) or any(c in v for c in "\r\n\x00") for v in keys.values()):
            return False
        try:
            current_env = read_env(self.env_path)
            current_env.update(keys)
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=self.env_path.parent, delete=False) as f:
                temporary = Path(f.name)
                f.write("# FitVision 2.0 本地配置\n")
                for k, v in sorted(current_env.items()):
                    f.write(f"{k}={json.dumps(v, ensure_ascii=False)}\n")
                f.flush()
                os.fsync(f.fileno())
            os.replace(temporary, self.env_path)
            self.apply_settings(keys)
            return True
        except (OSError, UnicodeError, ValueError):
            logger.error("本地配置保存失败")
            return False
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)

    def apply_settings(self, keys):
        if self._isolated:
            self.env_map.update(keys)
        else:
            os.environ.update(keys)
        if "DECART_API_KEY" in keys:
            self.decart_key = keys["DECART_API_KEY"]
        if "VIDU_API_KEY" in keys:
            self.vidu_key = keys["VIDU_API_KEY"]
        if "VIDU_HOST" in keys:
            raw_host = (keys["VIDU_HOST"] or "api.vidu.cn").strip().removeprefix("https://").removeprefix("http://").rstrip("/")
            self.vidu_host = raw_host or "api.vidu.cn"
        if "DASHSCOPE_API_KEY" in keys:
            self.dashscope_key = keys["DASHSCOPE_API_KEY"]
        if "KLING_ACCESS_KEY" in keys:
            self.kling_access_key = keys["KLING_ACCESS_KEY"]
        if "KLING_SECRET_KEY" in keys:
            self.kling_secret_key = keys["KLING_SECRET_KEY"]
        if "CUSTOM_IMAGE_API_KEY" in keys:
            self.custom_image_key = keys["CUSTOM_IMAGE_API_KEY"]
        if "CUSTOM_IMAGE_API_BASE" in keys:
            self.custom_image_base = keys["CUSTOM_IMAGE_API_BASE"]
        if "CUSTOM_IMAGE_MODEL" in keys:
            self.custom_image_model = keys["CUSTOM_IMAGE_MODEL"]

    def ping_provider(self, provider_id: str) -> Dict[str, Any]:
        """Probe a public endpoint; this cannot verify credentials or generation."""
        start = time.monotonic()
        if provider_id == "mock_realtime":
            return {
                "ok": True,
                "latency_ms": 1,
                "message": "本地模拟换装引擎 · 零网络延迟"
            }
        endpoints = {
            "decart_lucy": ("https://api.decart.ai", "Decart 网关"),
            "vidu_stream": ("https://platform.vidu.cn", "Vidu 官网"),
        }
        if provider_id not in endpoints:
            return {"ok": False, "latency_ms": 0, "message": "未知引擎"}
        url, label = endpoints[provider_id]
        status = None
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "FitVision/2.0"})
            with urllib.request.urlopen(req, timeout=4.0) as response:
                status = response.status
        except urllib.error.HTTPError as response:
            # A missing root route is still an HTTP response from the gateway.
            status = response.code
            response.close()
        except OSError:
            pass
        reachable = status is not None
        ok = reachable and (200 <= status < 400 or status == 404)
        if reachable:
            detail = "仅确认网络可达" if ok else "网络可达，但端点返回异常状态"
            message = f"{label}已响应（HTTP {status}）；{detail}，未验证鉴权或试穿"
        else:
            message = f"{label}连接失败或超时；未验证鉴权或试穿"
        return {
            "ok": ok,
            "network_reachable": reachable,
            "http_status": status,
            "authentication_verified": False,
            "capability_verified": False,
            "latency_ms": int((time.monotonic() - start) * 1000),
            "message": message,
        }

    def get_providers_status(self) -> Dict[str, Any]:
        """获取所有可用引擎的配置与就绪状态"""
        return {
            "vidu_stream": {
                "id": "vidu_stream",
                "name": "生数科技 Vidu S2 (实时流式换装)",
                "type": "rtc",
                "configured": bool(self.vidu_key),
                "model": "vidu-s2-editing",
                "host": self.vidu_host,
                "is_default": True,
            },
            "dashscope_aitryon": {
                "id": "dashscope_aitryon",
                "name": "阿里云百炼 · 通义 OutfitAnyone (高清定格试穿)",
                "type": "photo",
                "configured": bool(self.dashscope_key),
                "model": "aitryon-plus",
                "is_default": False,
            },
            "kling_tryon": {
                "id": "kling_tryon",
                "name": "快手可灵 Kling (高清定格试穿)",
                "type": "photo",
                "configured": bool(self.kling_access_key and self.kling_secret_key),
                "model": "kolors-virtual-try-on-v1-5",
                "is_default": False,
            },
            "custom_image_tryon": {
                "id": "custom_image_tryon",
                "name": "通用生图 API (OpenAI / 多模态兼容)",
                "type": "photo",
                "configured": bool(self.custom_image_key and self.custom_image_base and self.custom_image_model),
                "model": self.custom_image_model,
                "is_default": False,
            },
        }

    def mint_decart_token(self, origin: str | None = None, *, max_session_duration: int | None = None) -> Dict[str, Any]:
        """Only expose a validated, short-lived upstream credential; never fail open."""
        def failure(code, message):
            return {"success": False, "code": code, "error": message}

        key = self.decart_key
        if not key:
            return failure("PROVIDER_NOT_CONFIGURED", "未配置 Decart 凭证")
        duration = self.max_session_duration if max_session_duration is None else max_session_duration
        if type(duration) is not int or not 10 <= duration <= self.max_session_duration:
            return failure("INVALID_SESSION_DURATION", "会话时长需为 10–300 秒范围内的整数")
        request_body = {
            "expiresIn": self.client_token_ttl,
            "allowedModels": [self.decart_model],
            "constraints": {"realtime": {"maxSessionDuration": duration}},
        }
        if origin:
            request_body["allowedOrigins"] = [origin]
        try:
            req = urllib.request.Request(
                "https://api.decart.ai/v1/client/tokens",
                data=json.dumps(request_body).encode("utf-8"),
                headers={"Content-Type": "application/json", "X-API-KEY": key},
                method="POST",
            )
            # Do not forward the permanent credential through HTTP redirects.
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None
            opener = urllib.request.build_opener(NoRedirect())
            with opener.open(req, timeout=3.5) as response:
                if response.status != 200:
                    raise ValueError("upstream rejected token")
                raw = response.read(65537)
                if len(raw) > 65536:
                    raise ValueError("oversized token response")
                body = json.loads(raw.decode("utf-8"))
            if not isinstance(body, dict):
                raise ValueError("invalid response")
            if body.get("constraints", {}).get("realtime", {}).get("maxSessionDuration") != duration:
                raise ValueError("unconfirmed session constraint")
            permissions = body.get("permissions") or {}
            if permissions.get("models") != [self.decart_model] or (origin and permissions.get("origins") != [origin]):
                raise ValueError("unconfirmed token scope")
            token = body.get("apiKey")
            if (not isinstance(token, str) or not 16 <= len(token) <= 16384
                    or any(c.isspace() for c in token) or key in token):
                raise ValueError("invalid client credential")
            expiry = body.get("expiresAt")
            if not isinstance(expiry, str):
                raise ValueError("missing expiry")
            expires_at = datetime.fromisoformat(expiry.replace("Z", "+00:00"))
            if expires_at.tzinfo is None:
                raise ValueError("expiry without timezone")
            remaining = (expires_at - datetime.now(timezone.utc)).total_seconds()
            if not 1 < remaining <= self.client_token_ttl + 30:
                raise ValueError("expiry outside request scope")
        except Exception:
            logger.warning("Decart 短期凭证申请失败；未下发配置密钥")
            return failure("TOKEN_UNAVAILABLE", "短期凭证申请失败，未启动远端连接；请检查服务商配置")
        return {
            "success": True,
            "_credential_fingerprint": hashlib.sha256(key.encode()).hexdigest(),
            "apiKey": token,
            "client_token": token,
            "model": self.decart_model,
            "transport": "webrtc",
            "maxSessionDuration": duration,
            "expiresAt": expiry,
            "expiresIn": int(remaining),
        }

    def credential_fingerprint(self):
        """Internal correlation only; never return a credential or its hash to the UI."""
        return hashlib.sha256(self.decart_key.encode()).hexdigest() if self.decart_key else None

    def get_realtime_quota(self):
        """Read account activity without starting or terminating any provider session."""
        key = self.decart_key
        if not key:
            return {"success": False, "code": "PROVIDER_NOT_CONFIGURED"}
        try:
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None
            request = urllib.request.Request("https://api.decart.ai/v1/realtime/quota",
                headers={"X-API-KEY": key, "Accept": "application/json"})
            with urllib.request.build_opener(NoRedirect()).open(request, timeout=4) as result:
                if result.status != 200:
                    raise ValueError("unexpected status")
                raw = result.read(16385)
                if len(raw) > 16384:
                    raise ValueError("oversized response")
                body = json.loads(raw)
            if not isinstance(body, dict) or "active" not in body:
                raise ValueError("missing activity")
            active = body["active"]
            if active is not None and (type(active) is not int or active < 0):
                raise ValueError("invalid activity")
            quota = {"success": True, "active": active, "_credential_fingerprint": hashlib.sha256(key.encode()).hexdigest()}
            if "limit" in body and (body["limit"] is None or type(body["limit"]) is int and body["limit"] >= 0):
                quota["limit"] = body["limit"]
            return quota
        except Exception:
            return {"success": False, "code": "QUOTA_UNAVAILABLE"}

    def vidu_normalized_key(self) -> str:
        raw = (self.vidu_key or "").strip()
        return raw[6:].strip() if raw.startswith("Token ") else raw

    def vidu_auth_header(self) -> str:
        token = self.vidu_normalized_key()
        return f"Token {token}" if token else ""

    def vidu_credential_fingerprint(self) -> Optional[str]:
        token = self.vidu_normalized_key()
        return hashlib.sha256(token.encode()).hexdigest() if token else None

    def vidu_allowed_host(self) -> str:
        host = (self.vidu_host or "api.vidu.cn").strip().removeprefix("https://").removeprefix("http://").rstrip("/")
        return host if host in {"api.vidu.cn", "api.vidu.com"} else "api.vidu.cn"

    def create_vidu_editing_session(self, image_url: str, *, editing_type: str = "virtual_tryon") -> Dict[str, Any]:
        """Create a Vidu S2-Editing realtime session server-side; never leak API key or client_secret to browser."""
        def failure(code, message):
            return {"success": False, "code": code, "error": message}

        auth = self.vidu_auth_header()
        if not auth:
            return failure("PROVIDER_NOT_CONFIGURED", "未配置 Vidu API Key")
        if editing_type not in {"virtual_tryon", "style_transfer", "subject_replacement", "background_replacement"}:
            return failure("INVALID_EDITING_TYPE", "不支持的 Vidu 编辑模式")
        if not isinstance(image_url, str) or not (
            image_url.startswith("data:image/") or image_url.startswith("https://") or image_url.startswith("http://") or image_url.startswith("ssupload:?id=")
        ):
            return failure("INVALID_IMAGE_URL", "服装参考图格式无效")
        host = self.vidu_allowed_host()
        payload = json.dumps({"image_url": image_url, "editing_type": editing_type}).encode("utf-8")
        try:
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None
            # Bypass local system proxy for China mainland api.vidu.cn to prevent TLS/routing failures.
            handlers = [NoRedirect()]
            if host == "api.vidu.cn":
                handlers.append(urllib.request.ProxyHandler({}))
            req = urllib.request.Request(
                f"https://{host}/live/s_editing/realtime",
                data=payload,
                headers={"Authorization": auth, "Content-Type": "application/json", "Accept": "application/json"},
                method="POST",
            )
            with urllib.request.build_opener(*handlers).open(req, timeout=20.0) as response:
                if response.status != 200:
                    raise ValueError(f"http {response.status}")
                raw = response.read(131073)
                if len(raw) > 131072:
                    raise ValueError("oversized response")
                body = json.loads(raw.decode("utf-8"))
            live = body.get("live") if isinstance(body, dict) else None
            rtc = body.get("rtc") if isinstance(body, dict) else None
            render_uid = body.get("render_uid") if isinstance(body, dict) else None
            live_id = live.get("id") if isinstance(live, dict) else None
            if not isinstance(live_id, str) or not live_id or not isinstance(rtc, dict) or not rtc.get("token") or not render_uid:
                raise ValueError("incomplete vidu response")
            expire_raw = rtc.get("token_expire_at")
            now_ts = time.time()
            try:
                expire_ts = float(expire_raw) if expire_raw is not None else now_ts + 1800
            except (TypeError, ValueError):
                expire_ts = now_ts + 1800
            if expire_ts > 1e12:
                expire_ts /= 1000.0
            if expire_ts <= now_ts + 5 or expire_ts > now_ts + 172800:
                live_dur = live.get("live_duration")
                fallback_ttl = int(live_dur) if isinstance(live_dur, (int, float)) and 60 <= live_dur <= 86400 else 1800
                expire_ts = now_ts + fallback_ttl
            expires_at = datetime.fromtimestamp(expire_ts, tz=timezone.utc).isoformat()
            return {
                "success": True,
                "transport": "vidu_rtc",
                "host": host,
                "live": live,
                "rtc": rtc,
                "render_uid": str(render_uid),
                "expiresAt": expires_at,
                "_client_secret": str(body.get("client_secret") or ""),
                "_credential_fingerprint": self.vidu_credential_fingerprint(),
            }
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                err_body = json.loads(exc.read(4096).decode("utf-8", errors="ignore"))
                detail = str((err_body.get("error") or {}).get("message") or err_body.get("message") or "")[:120]
            except Exception:
                pass
            logger.warning("Vidu S2 实时会话创建失败 HTTP %s", exc.code)
            if exc.code in {401, 403}:
                return failure("VIDU_AUTH_FAILED", "Vidu 密钥鉴权失败或地区不匹配，请检查 VIDU_API_KEY 与区域设置")
            if exc.code == 429:
                return failure("VIDU_CONCURRENCY_LIMIT", "Vidu 并发会话已达上限，请先结束旧会话")
            return failure("VIDU_CREATE_FAILED", f"Vidu 实时会话创建失败（HTTP {exc.code}）{('：' + detail) if detail else ''}")
        except Exception:
            logger.warning("Vidu S2 实时会话创建失败")
            return failure("VIDU_UNAVAILABLE", "无法连接 Vidu 实时换装服务，请检查网络或配置")

    def get_vidu_live_status(self, live_id: str) -> Dict[str, Any]:
        """Query Vidu S2 live session state (waiting/prepared/on_live/ending/ended) for authoritative recovery."""
        auth = self.vidu_auth_header()
        if not auth or not isinstance(live_id, str) or not live_id:
            return {"success": False, "code": "PROVIDER_NOT_CONFIGURED"}
        host = self.vidu_allowed_host()
        try:
            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None
            handlers = [NoRedirect()]
            if host == "api.vidu.cn":
                handlers.append(urllib.request.ProxyHandler({}))
            req = urllib.request.Request(
                f"https://{host}/live/v1/lives/{urllib.parse.quote(live_id, safe='')}",
                headers={"Authorization": auth, "Accept": "application/json"},
            )
            with urllib.request.build_opener(*handlers).open(req, timeout=5.0) as response:
                if response.status != 200:
                    raise ValueError("unexpected status")
                body = json.loads(response.read(32769).decode("utf-8"))
            live = body.get("live") if isinstance(body, dict) else None
            if not isinstance(live, dict) or not isinstance(live.get("status"), str):
                raise ValueError("missing live status")
            return {
                "success": True,
                "live_id": str(live.get("id") or live_id),
                "status": live["status"],
                "billed_seconds": live.get("billed_seconds"),
                "credits_cost": live.get("credits_cost"),
                "_credential_fingerprint": self.vidu_credential_fingerprint(),
            }
        except Exception:
            return {"success": False, "code": "VIDU_STATUS_UNAVAILABLE"}

    def mint_vidu_token(self) -> Dict[str, Any]:
        """Retain legacy route safety contract; Vidu S2 uses server-side session + WS proxy without exposing API keys."""
        return {
            "success": False,
            "code": "PROVIDER_UNAVAILABLE",
            "error": "Vidu 密钥仅保留在服务端；请通过 /api/v2/realtime 实时通道连接",
        }
