"""Single-use, short-lived local trial permissions; no browser assertion proves billing stopped."""
import base64
import hashlib
import io
import sqlite3
import threading
import time
from contextlib import nullcontext
from datetime import datetime
from PIL import Image
from src.api.contracts import ApiError
from src.services.session_service import SessionService


class RealtimeWorkspace:
    def __init__(self, root, catalog, settings, external_enabled=False, creation_gate=None):
        self.root, self.catalog, self.settings = root, catalog, settings
        self.external_enabled = external_enabled
        self.creation_gate = creation_gate
        self.permissions = {}
        self.vidu_handles = {}
        self.vidu_pending = set()
        self.lock = threading.RLock()
        self._sessions = None
        self.last_recovery_query = None

    def _garment_data_uri(self, plan):
        """Encode the authorized garment or composed outfit into a compact JPEG data URI (<=1024px) for Vidu S2."""
        from src.services.trial_reference import experimental_canvas
        mode = plan["mode"]
        if mode == "single":
            with self.catalog.image_rgba(plan["items"][0]["id"]) as rgba:
                rgb = Image.new("RGB", rgba.size, "white")
                rgb.paste(rgba, mask=rgba.getchannel("A"))
        elif mode == "outfit":
            slots = {item["category"]: item["id"] for item in plan["items"]}
            rgb = self.catalog.outfit_canvas(slots)
        else:
            rgb = experimental_canvas(self.catalog, plan)
        with rgb:
            rgb.thumbnail((1024, 1024))
            out = io.BytesIO()
            rgb.save(out, format="JPEG", quality=88)
            encoded = base64.b64encode(out.getvalue()).decode("ascii")
            return f"data:image/jpeg;base64,{encoded}"

    @property
    def sessions(self):
        with self.lock:
            if self._sessions is None:
                self._sessions = SessionService(self.root / "realtime_sessions.sqlite3")
            return self._sessions

    @staticmethod
    def _resolve_mode(requested_mode, draft):
        if requested_mode != "auto":
            return requested_mode
        from src.services.wardrobe_models import piece_ids
        slots = draft["slots"]
        ids = piece_ids(slots)
        if len(ids) == 1:
            return "single"
        if len(ids) == 2 and slots.get("top") and slots.get("bottom"):
            return "outfit"
        return "experimental"

    def authorize(self, owner, provider_id, mode, draft_revision, transfer, fees, experimental=False, max_duration=60):
        if not self.external_enabled:
            raise ApiError(403, "EXTERNAL_TRIAL_DISABLED", "本机外部试穿尚未开放；未申请凭证或连接云端")
        if provider_id != "vidu_stream" or mode not in {"auto", "single", "outfit", "experimental"}:
            raise ApiError(409, "TRIAL_CAPABILITY_UNAVAILABLE", "实时流式换装仅支持生数科技 Vidu S2")
        if transfer is not True or fees is not True:
            raise ApiError(403, "TRIAL_CONSENT_REQUIRED", "必须明确确认本次服装/视频上传及费用")
        if not self.settings.get()["configured"].get("VIDU_API_KEY"):
            raise ApiError(409, "TRIAL_CAPABILITY_UNAVAILABLE", "请先在设置页保存 Vidu API Key 后再开启实时换装")
        if type(max_duration) is not int or (max_duration != 0 and not 10 <= max_duration <= 300):
            raise ApiError(422, "INVALID_SESSION_DURATION", "会话时长需为手动结束（0）或 10–300 秒的整数")
        if self.settings.public and max_duration == 0:
            raise ApiError(422, "PUBLIC_TRIAL_DURATION_REQUIRED", "公网试衣需选择有限时长")
        draft = self.catalog.draft()
        if draft["revision"] != draft_revision:
            raise ApiError(409, "DRAFT_CHANGED", "搭配已变化，请重新确认传输范围")
        resolved_mode = self._resolve_mode(mode, draft)
        if mode == "experimental" and experimental is not True:
            raise ApiError(403, "EXPERIMENT_CONSENT_REQUIRED", "需单独确认多件组合参考图效果")
        from src.services.trial_reference import reference_plan
        plan = reference_plan(self.catalog, resolved_mode)
        if plan["draft_revision"] != draft_revision:
            raise ApiError(409, "DRAFT_CHANGED", "读取试穿计划时搭配已变化")
        ids = [item["id"] for item in plan["items"]]
        with self.lock:
            for sid, old in self.permissions.items():
                if old["expires"] < time.time() and not old["used"]:
                    self.sessions.token_failed(sid)
            permission = {"owner": hashlib.sha256(owner.encode()).hexdigest(), "expires": time.time()+60,
                          "provider_id": "vidu_stream",
                          "draft_revision": draft_revision, "items": ids, "mode": resolved_mode, "used": False,
                          "max_session_duration": max_duration, "experimental": resolved_mode == "experimental"}
            try:
                session = self.sessions.create("vidu_stream", permission)
            except ValueError:
                raise ApiError(409, "UNRESOLVED_CLOUD_SESSION", "上一场实时试衣正在核实结束状态，请稍等几秒再试") from None
            self.permissions[session["id"]] = permission
            return {"session": session, "permission": {k: v for k, v in permission.items() if k != "owner"},
                    "provider_id": "vidu_stream",
                    "max_session_duration": max_duration, "remote_verified": False, "reference": plan}

    def _owned(self, owner, sid):
        with self.lock:
            permission = self.permissions.get(sid) or self.sessions.permission(sid)
            if not permission or permission["owner"] != hashlib.sha256(owner.encode()).hexdigest():
                raise ApiError(404, "TRIAL_NOT_FOUND", "该本机会话没有此试穿许可")
            self.permissions[sid] = permission
            return permission

    def token(self, owner, sid, origin):
        with self.lock:
            permission = self._owned(owner, sid)
            if permission["expires"] < time.time() or permission["used"]:
                raise ApiError(409, "TRIAL_PERMISSION_EXPIRED", "许可已过期或已使用，不自动重试")
            if self.catalog.draft()["revision"] != permission["draft_revision"]:
                self.sessions.token_failed(sid)
                raise ApiError(409, "DRAFT_CHANGED", "搭配已变化，未申请新凭证")
            provider_id = permission.get("provider_id", "decart_lucy")
            permission["used"] = True
            try:
                self.sessions.claim_token(sid, provider_id)
            except ValueError:
                raise ApiError(409, "TRIAL_NOT_ACTIVE", "本次试穿已结束或取消") from None
            if provider_id == "vidu_stream":
                self.vidu_pending.add(sid)
        from src.services.provider_service import ProviderService
        provider = self.settings.provider or ProviderService(env_path=self.settings.path)
        if provider_id == "vidu_stream":
            try:
                return self._issue_vidu_session(sid, permission, provider)
            finally:
                with self.lock:
                    self.vidu_pending.discard(sid)
        if self.settings.vault is not None:
            try:
                self.settings.vault.record("decart_token_attempt")
            except sqlite3.Error:
                self.sessions.token_failed(sid)
                raise ApiError(503, "ACTIVITY_WRITE_FAILED", "本机活动记录无法写入，未申请试穿凭证") from None
        result = dict(provider.mint_decart_token(origin, max_session_duration=permission["max_session_duration"]))
        if not result.get("success") or result.get("maxSessionDuration") != permission["max_session_duration"]:
            self.sessions.token_failed(sid)
            raise ApiError(503, "TRIAL_TOKEN_FAILED", "短期凭证不可用；未下发永久密钥")
        try:
            expiry = datetime.fromisoformat(result["expiresAt"].replace("Z", "+00:00"))
            if expiry.tzinfo is None:
                raise ValueError("expiry without timezone")
            self.sessions.record_delivery(sid, result.pop("_credential_fingerprint", None), expiry.timestamp())
        except (KeyError, ValueError, TypeError, AttributeError):
            self.sessions.token_failed(sid)
            raise ApiError(409, "TRIAL_CANCELLED", "凭证交付条件未满足或试穿已取消，未交付新凭证") from None
        return result

    def _issue_vidu_session(self, sid, permission, provider):
        from src.services.trial_reference import reference_plan
        if self.settings.vault is not None:
            try:
                self.settings.vault.record("vidu_session_attempt")
            except sqlite3.Error:
                self.sessions.token_failed(sid)
                raise ApiError(503, "ACTIVITY_WRITE_FAILED", "本机活动记录无法写入，未创建 Vidu 实时会话") from None
        try:
            plan = reference_plan(self.catalog, permission["mode"])
            if (plan["draft_revision"] != permission["draft_revision"]
                    or [item["id"] for item in plan["items"]] != permission["items"]):
                raise ApiError(409, "DRAFT_CHANGED", "搭配已变化，未创建 Vidu 实时会话")
            image_data_uri = self._garment_data_uri(plan)
        except ApiError:
            self.sessions.token_failed(sid)
            raise
        except Exception:
            self.sessions.token_failed(sid)
            raise ApiError(500, "GARMENT_ENCODE_FAILED", "服装参考图准备失败，未创建 Vidu 会话") from None
        try:
            with self.creation_gate.acquire() if self.creation_gate is not None else nullcontext():
                if self.catalog.draft()["revision"] != permission["draft_revision"]:
                    raise ApiError(409, "DRAFT_CHANGED", "生成参考图时搭配已变化，未创建 Vidu 实时会话")
                with self.lock:
                    if self.sessions.get(sid)["status"] != "connecting":
                        raise ApiError(409, "TRIAL_CANCELLED", "已取消试衣，未向 Vidu 发出本次创建请求")
                if hasattr(self.settings.vault, "claim_trial"):
                    self.settings.vault.claim_trial(permission["max_session_duration"])
                result = dict(provider.create_vidu_editing_session(image_data_uri, editing_type="virtual_tryon"))
        except ApiError:
            self.sessions.token_failed(sid)
            raise
        if not result.get("success"):
            self.sessions.token_failed(sid)
            code = result.get("code") or "VIDU_TOKEN_FAILED"
            safe_messages = {
                "PROVIDER_NOT_CONFIGURED": "未配置 Vidu API Key，请前往设置页填写",
                "VIDU_AUTH_FAILED": "Vidu API Key 无效或未开通 S2 实时换装权限",
                "VIDU_QUOTA_EXCEEDED": "Vidu 账户额度不足或并发已满",
                "VIDU_NETWORK_ERROR": "无法连接到 Vidu 服务，请检查网络",
            }
            raise ApiError(503, code, safe_messages.get(code, "Vidu 实时会话创建失败；密钥未下发至浏览器"))
        client_secret = result.pop("_client_secret", "")
        fingerprint = result.pop("_credential_fingerprint", None)
        try:
            expiry = datetime.fromisoformat(result["expiresAt"].replace("Z", "+00:00"))
            if expiry.tzinfo is None:
                raise ValueError("expiry without timezone")
            live_id = str(result["live"]["id"])
            with self.lock:
                permission["vidu_live_id"] = live_id
                delivered = self.sessions.record_vidu_room(sid, permission, fingerprint, expiry.timestamp())
                if not delivered:
                    raise ApiError(409, "TRIAL_CANCELLED", "试衣已取消，未下发连接凭证，Vidu 房间待核实")
                self.vidu_handles[sid] = {
                    "live_id": live_id,
                    "client_secret": client_secret,
                    "host": result["host"],
                    "owner": permission["owner"],
                    "max_session_duration": permission["max_session_duration"],
                }
        except (KeyError, ValueError, TypeError, AttributeError) as exc:
            import logging
            logging.getLogger("fitvision.realtime").warning("Vidu delivery check failed: %s", exc)
            self.sessions.token_failed(sid)
            raise ApiError(409, "TRIAL_CANCELLED", "Vidu 会话交付证据不完整，未下发连接参数") from None
        return {
            "success": True,
            "transport": "vidu_rtc",
            "live": {"id": live_id},
            "rtc": {"token": result["rtc"]["token"], "user_id": result["rtc"].get("user_id")},
            "render_uid": result["render_uid"],
            "expiresAt": result["expiresAt"],
            "ws_path": f"/api/v2/realtime/vidu/ws/{sid}",
            "maxSessionDuration": permission["max_session_duration"],
        }

    def vidu_ws_target(self, owner, sid):
        with self.lock:
            permission = self._owned(owner, sid)
            if permission.get("provider_id") != "vidu_stream":
                raise ApiError(404, "TRIAL_NOT_FOUND", "非 Vidu 实时会话")
            handle = self.vidu_handles.get(sid)
            if not handle:
                raise ApiError(409, "VIDU_SESSION_CLOSED", "Vidu 会话已结束或已失效，请重新创建")
            if handle.get("claimed"):
                raise ApiError(409, "VIDU_SESSION_CONNECTED", "该 Vidu 会话已有控制连接")
            from src.services.provider_service import ProviderService
            provider = self.settings.provider or ProviderService(env_path=self.settings.path)
            auth = provider.vidu_auth_header()
            if not auth:
                raise ApiError(503, "PROVIDER_NOT_CONFIGURED", "未配置 Vidu API Key")
            handle["claimed"] = True
            return {**handle, "authorization": auth}

    def release_vidu_handle(self, sid):
        with self.lock:
            self.vidu_handles.pop(sid, None)

    def vidu_control_is_active(self, sid):
        with self.lock:
            return sid in self.vidu_handles

    def unclaim_vidu_control(self, sid):
        with self.lock:
            if sid in self.vidu_handles:
                self.vidu_handles[sid]["claimed"] = False

    def recovery(self):
        # Personal loopback workspace metadata only. This does not transfer old permissions.
        return {"sessions": self.sessions.unresolved()}

    def reconcile(self, sid):
        with self.lock:
            try:
                session = self.sessions.get(sid)
                delivery = self.sessions.delivery(sid)
            except KeyError:
                raise ApiError(404, "TRIAL_NOT_FOUND", "试穿记录不存在") from None
            if session["status"] in {"stopped", "not_started"}:
                return session
            if delivery["released"] == 0 and sid in self.vidu_pending:
                return self.sessions.record_check(sid, "provider_request_pending")
            if delivery["released"] == 0 and not delivery["fingerprint"]:
                return self.sessions.token_failed(sid)
            if not delivery["expires_at"] or not delivery["fingerprint"]:
                return self.sessions.record_check(sid, "legacy_evidence_missing")
            from src.services.provider_service import ProviderService
            provider = self.settings.provider or ProviderService(env_path=self.settings.path)
            if session.get("provider") == "vidu_stream":
                fingerprint = provider.vidu_credential_fingerprint()
                if fingerprint != delivery["fingerprint"]:
                    return self.sessions.record_check(sid, "credential_changed")
                live_id = (self.sessions.permission(sid) or {}).get("vidu_live_id")
                if not live_id:
                    return self.sessions.record_check(sid, "legacy_evidence_missing")
                now = time.monotonic()
                if self.last_recovery_query is not None and now - self.last_recovery_query < 1:
                    raise ApiError(429, "RECOVERY_RATE_LIMITED", "请稍后再核实，不会自动重试")
                self.last_recovery_query = now
                status_res = provider.get_vidu_live_status(live_id)
                if status_res.get("success") is not True:
                    return self.sessions.record_check(sid, "provider_query_failed")
                if status_res.get("_credential_fingerprint") != delivery["fingerprint"]:
                    return self.sessions.record_check(sid, "credential_changed")
                if status_res.get("status") == "ended":
                    self.vidu_handles.pop(sid, None)
                    return self.sessions.record_check(sid, "vidu_ended", 0, fingerprint=fingerprint)
                return self.sessions.record_check(sid, "provider_has_active_sessions", 1)
            if time.time() < delivery["expires_at"] + 10:
                return self.sessions.record_check(sid, "credential_window_open")
            fingerprint = provider.credential_fingerprint()
            if fingerprint != delivery["fingerprint"]:
                return self.sessions.record_check(sid, "credential_changed")
            now = time.monotonic()
            if self.last_recovery_query is not None and now-self.last_recovery_query < 1:
                raise ApiError(429, "RECOVERY_RATE_LIMITED", "请稍后再核实，不会自动重试")
            self.last_recovery_query = now
            result = provider.get_realtime_quota()
            if result.get("success") is not True:
                return self.sessions.record_check(sid, "provider_query_failed")
            if result.get("_credential_fingerprint") != delivery["fingerprint"]:
                return self.sessions.record_check(sid, "credential_changed")
            active = result.get("active")
            if active is None and "limit" in result and result["limit"] is None:
                # For uncapped accounts Decart does not report activity. The scoped token
                # still limits how late a session can start and how long it can run.
                duration = (self.sessions.permission(sid) or {}).get("max_session_duration")
                if (type(duration) is int and 10 <= duration <= 300
                        and time.time() >= delivery["expires_at"] + duration + SessionService.DURATION_RECOVERY_GRACE_SECONDS):
                    return self.sessions.record_check(sid, "provider_duration_elapsed", fingerprint=fingerprint)
            if active is None or type(active) is not int or active < 0:
                return self.sessions.record_check(sid, "provider_activity_unknown")
            if active > 0:
                return self.sessions.record_check(sid, "provider_has_active_sessions", active)
            # No old token can dial again, and the matching provider account reports no activity.
            return self.sessions.record_check(sid, "provider_zero", 0, fingerprint=fingerprint)

    def get(self, owner, sid):
        self._owned(owner, sid)
        return self.sessions.get(sid)

    def observe(self, owner, sid, status):
        self._owned(owner, sid)
        try:
            return self.sessions.observe(sid, status)
        except ValueError:
            raise ApiError(409, "INVALID_TRIAL_TRANSITION", "会话不允许此状态更新") from None

    def permit_garment(self, owner, sid, draft_revision, transfer, *, include_image=False):
        permission = self._owned(owner, sid)
        session = self.sessions.get(sid)
        if session["status"] not in {"awaiting_frame", "running"} or not permission["used"]:
            raise ApiError(409, "TRIAL_NOT_RUNNING", "连接未就绪，不能发送热换装指令")
        if transfer is not True:
            raise ApiError(403, "GARMENT_TRANSFER_REQUIRED", "新服装图片需要本次传输确认")
        state = self.catalog.snapshot()
        draft = state["meta"]["draft"]
        if draft["revision"] != draft_revision:
            raise ApiError(409, "DRAFT_CHANGED", "搭配已变化，请重读后确认")
        from src.services.trial_reference import reference_plan
        resolved_mode = self._resolve_mode("auto", draft)
        plan = reference_plan(self.catalog, resolved_mode, state=state)
        ids = [item["id"] for item in plan["items"]]
        result = {"session_id": sid, "draft_revision": draft_revision, "item_ids": ids,
                  "mode": resolved_mode, "remote_applied": False, "reference": plan}
        # Keep encoding outside the session lock so Stop remains available.
        if include_image:
            try:
                result["image_data_uri"] = self._garment_data_uri(plan)
            except ApiError:
                raise
            except Exception:
                raise ApiError(500, "GARMENT_ENCODE_FAILED", "服装参考图准备失败，未发送换装指令") from None
        with self.lock:
            if self.sessions.get(sid)["status"] not in {"awaiting_frame", "running"}:
                raise ApiError(409, "TRIAL_NOT_RUNNING", "连接已变化，未发送换装指令")
            if self.catalog.draft()["revision"] != draft_revision:
                raise ApiError(409, "DRAFT_CHANGED", "准备换装时搭配已变化")
            permission.update(draft_revision=draft_revision, items=ids, mode=resolved_mode)
            self.sessions.save_permission(sid, permission)
        return result

    def stop(self, owner, sid, local_disconnected=False):
        with self.lock:
            permission = self._owned(owner, sid)
            self.vidu_handles.pop(sid, None)
            if not permission["used"]:
                return self.sessions.token_failed(sid)
            return self.sessions.stop(sid, local_disconnected)
