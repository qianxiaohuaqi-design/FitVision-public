"""API v2 envelope, request boundaries, and module registration."""
import os
import uuid
from fastapi import APIRouter, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException
from src.api.contracts import ApiError, failure, response
from src.api.security import LocalSession


def install_platform(app, context):
    public = bool(context.public_origin)
    photo_preview = not public and os.getenv("FITVISION_PHOTO_PREVIEW") == "1"
    sessions = LocalSession(context.public_origin)
    router = APIRouter(prefix="/api/v2")
    app.state.fitvision = context
    app.state.local_sessions = sessions

    @app.middleware("http")
    async def boundary(request: Request, call_next):
        request.state.request_id = uuid.uuid4().hex
        if not request.url.path.startswith("/api/v2"):
            try:
                # Legacy pages/assets expose local wardrobe data as well. A loopback
                # bind alone does not stop cross-site requests or DNS rebinding.
                sessions.check_origin(request)
            except ApiError as exc:
                return JSONResponse(failure(request.state.request_id, exc.code, exc.message),
                                    status_code=exc.status,
                                    headers={"Cache-Control": "no-store", "X-Request-ID": request.state.request_id})
            result = await call_next(request)
            if public:
                result.headers["Strict-Transport-Security"] = "max-age=31536000"
                result.headers["Referrer-Policy"] = "no-referrer"
                result.headers["Content-Security-Policy"] = "base-uri 'self'; object-src 'none'; frame-ancestors 'self'; form-action 'self'"
                result.headers["Permissions-Policy"] = "camera=(self), microphone=()"
                result.headers["X-Content-Type-Options"] = "nosniff"
            return result
        try:
            if request.url.path == "/api/v2/bootstrap" and request.method == "GET":
                sessions.check_origin(request)
            else:
                sessions.require(request)
            if request.method not in {"GET", "HEAD", "OPTIONS"}:
                guest_action = request.url.path in {"/api/v2/account/login", "/api/v2/account/register",
                                                   "/api/v2/account/logout"}
                if public and not guest_action and sessions.owner_info(request) is None:
                    raise ApiError(401, "LOCAL_ACCOUNT_REQUIRED", "请先登录账号")
                max_body = 8 * 1024 if public and guest_action else 12 * 1024 * 1024
                total, chunks = 0, []
                async for chunk in request.stream():
                    total += len(chunk)
                    if total > max_body:
                        raise ApiError(413, "REQUEST_TOO_LARGE", "请求内容超过大小限制")
                    chunks.append(chunk)
                request._body = b"".join(chunks)
            result = await call_next(request)
        except ApiError as exc:
            result = JSONResponse(failure(request.state.request_id, exc.code, exc.message, exc.details), status_code=exc.status)
        except Exception:
            result = JSONResponse(failure(request.state.request_id, "INTERNAL_ERROR", "操作结果未确认，请刷新重读并核对请求编号，不要直接重复提交"), status_code=500)
        result.headers["X-Request-ID"] = request.state.request_id
        result.headers["Cache-Control"] = "no-store"
        result.headers["X-Content-Type-Options"] = "nosniff"
        return result

    @app.exception_handler(ApiError)
    async def domain_error(request: Request, exc: ApiError):
        return JSONResponse(failure(getattr(request.state, "request_id", uuid.uuid4().hex), exc.code, exc.message, exc.details), status_code=exc.status)

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        if not request.url.path.startswith("/api/v2"):
            return JSONResponse({"detail": [{"loc": e["loc"], "msg": e["msg"]} for e in exc.errors()]}, status_code=422)
        details = [{"field": ".".join(map(str, e["loc"])), "type": e["type"]} for e in exc.errors()]
        return JSONResponse(failure(request.state.request_id, "VALIDATION_FAILED", "请检查输入内容", details), status_code=422)

    @app.exception_handler(HTTPException)
    async def http_error(request: Request, exc: HTTPException):
        if not request.url.path.startswith("/api/v2"):
            return JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)
        messages = {404: "资源不存在", 405: "此操作不支持该请求方式"}
        return JSONResponse(failure(request.state.request_id, f"HTTP_{exc.status_code}", messages.get(exc.status_code, "请求未完成")), status_code=exc.status_code)

    @router.get("/bootstrap")
    def bootstrap(request: Request):
        cookie, csrf = sessions.bootstrap(request.cookies.get(sessions.COOKIE, ""))
        user = sessions.owner_info(request) if context.vault is not None else None
        result = JSONResponse(response(request, {
            "csrf_token": csrf,
            "api_version": 2,
            "external_calls_enabled": context.external_enabled,
            "single_user_local": context.vault is None,
            "multi_user": context.vault is not None,
            "auth_required": context.vault is not None,
            "authenticated": user is not None,
            "user": user,
            "public_profile": public,
            "photo_preview": photo_preview,
            "hosted": bool(context.hosted),
            "studio_tools": True,
        }))
        sessions.set_cookie(result, request, cookie)
        return result

    if context.hosted:
        from src.api.security import require_account

        @router.get("/membership")
        def membership(request: Request):
            return response(request, context.hosted.status(require_account(request)["user_id"]))

    def system(request: Request):
        return response(request, {"name": "FitVision 2.0", "storage": "local", "data_directory": str(context.root),
                                  "settings_file": str(context.settings_path.resolve()), "process_mode": "single_process",
                                  "multi_user": context.vault is not None,
                                  "legacy_ui": "/legacy/", "studio_ui": "/studio/", "external_calls_enabled": context.external_enabled})
    if not public:
        router.get("/system")(system)

    from src.api.wardrobe import wardrobe_router
    from src.api.characters import character_router
    from src.api.companion import companion_router
    from src.api.settings import settings_router
    from src.api.studio import install_studio
    from src.api.trials import trial_router
    from src.api.remote import remote_router
    from src.api.shopping import shopping_router
    from src.api.intake import intake_router
    from src.api.looks import looks_router
    from src.api.weather import weather_router
    from src.api.shares import shares_router
    from src.api.photo_tryon import photo_tryon_router
    if context.vault is not None:
        from src.api.account import account_router
        app.include_router(account_router(context.vault, sessions, context))
    app.include_router(wardrobe_router(context))
    app.include_router(character_router(context))
    app.include_router(companion_router(context))
    app.include_router(settings_router(context))
    app.include_router(trial_router(context))
    app.include_router(remote_router(context))
    app.include_router(shopping_router(context))
    app.include_router(intake_router(context))
    app.include_router(looks_router(context))
    app.include_router(weather_router(context))
    app.include_router(shares_router(context))
    if not public:
        from src.api.assistant_tools import assistant_tools_router
        app.include_router(assistant_tools_router(context))
        app.include_router(photo_tryon_router(context, enabled=photo_preview))
    app.include_router(router)
    install_studio(app)
    return sessions
