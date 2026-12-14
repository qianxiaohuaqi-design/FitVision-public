"""Multi-user account registration, login, password update, and scoped activity endpoints."""
from contextlib import nullcontext
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from src.api.contracts import response
from src.api.security import require_account


class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid")
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128, repr=False)
    display_name: str = Field(default="", max_length=40)


class PasswordChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    current_password: str = Field(min_length=1, max_length=128, repr=False)
    new_password: str = Field(min_length=8, max_length=128, repr=False)


def account_router(vault, sessions, context=None):
    router = APIRouter(prefix="/api/v2/account")
    public = bool(sessions.public_origin)

    def account_status(info):
        has_users = vault.has_users()
        return {
            "registered": has_users,
            "has_users": has_users,
            "authenticated": info is not None,
            "user_id": info["user_id"] if info else None,
            "username": info["username"] if info else None,
            "display_name": info["display_name"] if info else None,
        }

    @router.get("")
    def status(request: Request):
        return response(request, account_status(sessions.owner_info(request)))

    def change_session(request, user=None):
        if not public:
            if user:
                sessions.login(request, user)
            else:
                sessions.logout(request)
            return status(request)
        sessions.logout(request)
        cookie, csrf = sessions.bootstrap("")
        info = sessions.login(request, user, cookie) if user else None
        result = JSONResponse(response(request, {**account_status(info), "csrf_token": csrf}))
        sessions.set_cookie(result, request, cookie)
        return result

    @router.post("/register")
    def register(payload: Credentials, request: Request):
        if public:
            vault.check_auth_attempt("register", request.client.host if request.client else "")
        user = vault.register(payload.username, payload.password, payload.display_name)
        if context is not None:
            context.workspace_for(user["user_id"])
        vault.record_for_user(user["user_id"], "account_registered")
        return change_session(request, user)

    @router.post("/login")
    def login(payload: Credentials, request: Request):
        if public:
            vault.check_auth_attempt("login", request.client.host if request.client else "")
        with vault.identity_lock(payload.username) if public else nullcontext():
            user = vault.authenticate(payload.username, payload.password)
            if context is not None:
                context.workspace_for(user["user_id"])
            vault.record_for_user(user["user_id"], "account_login")
            return change_session(request, user)

    @router.post("/logout")
    def logout(request: Request):
        return change_session(request)

    @router.patch("/password")
    def change_password(payload: PasswordChange, request: Request):
        info = require_account(request)
        with vault.identity_lock(info["username"]) if public else nullcontext():
            vault.change_password(info["user_id"], payload.current_password, payload.new_password)
            if public:
                sessions.revoke_other_sessions(request, info["user_id"])
        return response(request, {"changed": True})

    @router.get("/activity")
    def activity(request: Request):
        info = require_account(request)
        return response(request, vault.recent_for_user(info["user_id"]))

    return router
