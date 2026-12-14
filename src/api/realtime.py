"""Legacy route compatibility with local request guards and honest stop observations."""
from fastapi import APIRouter, HTTPException, Request
from datetime import datetime
import sqlite3
from src.api.security import require_account


def create_realtime_router(provider, sessions, *, external_enabled=False, vault=None):
    router = APIRouter(prefix="/api/realtime")

    def guard(request: Request):
        # A cross-site form cannot add this header; no CORS permission is granted here.
        host = request.url.hostname
        origin = request.headers.get("origin")
        if (host not in {"127.0.0.1", "localhost", "::1"}
                or not request.client or request.client.host not in {"127.0.0.1", "::1"}
                or request.headers.get("x-fitvision-client") != "local-v1"
                or (origin and origin != str(request.base_url).rstrip("/"))):
            raise HTTPException(403, "仅允许本机同源显式操作")

    def lookup(sid):
        if not isinstance(sid, str) or len(sid) != 32:
            raise HTTPException(404, "会话不存在")
        try:
            if sessions.permission(sid) is not None:
                raise HTTPException(404, "会话不存在")
            return sessions.get(sid)
        except KeyError:
            raise HTTPException(404, "会话不存在") from None

    @router.post("/session/start")
    def start(payload: dict, request: Request):
        guard(request)
        if payload.get("consent") is not True:
            raise HTTPException(403, "开始前需确认本次图片/视频传输与费用")
        pid = payload.get("provider_id")
        if pid == "vidu_stream":
            raise HTTPException(409, "Vidu S2 实时换装请通过 /api/v2/realtime 接口使用")
        if pid != "mock_realtime" and not external_enabled:
            raise HTTPException(403, "外部试穿尚未开放；未创建云端会话")
        if vault is not None and pid != "mock_realtime":
            require_account(request)
        try:
            return {"ok": True, "session": sessions.create(pid)}
        except ValueError:
            raise HTTPException(409, "服务商不可用，或已有未确认的云端会话；请先核对旧会话") from None

    @router.post("/decart/client-token")
    def token(payload: dict, request: Request):
        guard(request)
        if not external_enabled:
            raise HTTPException(403, "外部试穿尚未开放；未请求凭证")
        user = None
        if vault is not None:
            user = require_account(request)
        sid = payload.get("session_id")
        lookup(sid)
        try:
            sessions.claim_token(sid, "decart_lucy")
        except ValueError:
            raise HTTPException(409, "本次凭证已申请或会话不再有效；不会自动重试") from None
        if vault is not None and user is not None:
            try:
                vault.record_for_user(user["user_id"], "decart_token_attempt")
            except sqlite3.Error:
                sessions.token_failed(sid)
                raise HTTPException(503, "本机活动记录无法写入，未申请试穿凭证") from None
        result = dict(provider.mint_decart_token(str(request.base_url).rstrip("/")))
        if not result.get("success"):
            sessions.token_failed(sid)
            raise HTTPException(503, result)
        if sessions.get(sid)["status"] != "connecting":
            raise HTTPException(409, "会话已取消，未下发本次短期凭证")
        try:
            expiry = datetime.fromisoformat(result["expiresAt"].replace("Z", "+00:00"))
            if expiry.tzinfo is None:
                raise ValueError("expiry without timezone")
            sessions.record_delivery(sid, result.pop("_credential_fingerprint", None), expiry.timestamp())
        except (KeyError, ValueError, TypeError, AttributeError):
            sessions.token_failed(sid)
            raise HTTPException(409, "凭证交付证据不完整，未交付凭证") from None
        return result

    @router.post("/vidu/client-token")
    def vidu_token(request: Request):
        guard(request)
        raise HTTPException(503, provider.mint_vidu_token())

    @router.post("/session/observe")
    def observe(payload: dict, request: Request):
        guard(request)
        sid = payload.get("session_id")
        lookup(sid)
        try:
            return {"ok": True, "session": sessions.observe(sid, payload.get("status"))}
        except ValueError:
            raise HTTPException(409, "会话状态不允许此更新") from None

    @router.get("/session/{sid}")
    def get(sid: str, request: Request):
        guard(request)
        return {"ok": True, "session": lookup(sid)}

    @router.post("/session/stop")
    def stop(payload: dict, request: Request):
        guard(request)
        sid = payload.get("session_id")
        lookup(sid)
        session = sessions.stop(sid, payload.get("local_disconnected") is True)
        return {"ok": True, "stopped": session["status"] == "stopped", "session": session}

    @router.post("/session/stop-all")
    def stop_all(payload: dict, request: Request):
        guard(request)
        # Scope cleanup to explicitly known IDs; never stop other browser sessions globally.
        ids = payload.get("session_ids")
        if not isinstance(ids, list) or not ids or len(ids) > 20:
            raise HTTPException(422, "需要本页面明确的会话 ID 列表")
        result = []
        for sid in ids:
            try:
                lookup(sid)
                result.append(sessions.stop(sid))
            except HTTPException:
                result.append({"id": sid if isinstance(sid, str) else None, "status": "unknown", "remote_confirmed": False})
        return {"ok": True, "stopped_all": False, "sessions": result}

    return router
