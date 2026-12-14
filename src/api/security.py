"""Session cookies, multi-user authentication state, CSRF protection, and workspace access guards."""
import hashlib
import hmac
import ipaddress
import secrets
import threading
import time
from fastapi import Request
from src.api.contracts import ApiError


class LocalSession:
    COOKIE = "fitvision_local"
    TTL = 8 * 3600

    def __init__(self, public_origin=""):
        self.secret = secrets.token_bytes(32)
        self.authenticated: dict[str, dict] = {}
        self.owner_lock = threading.Lock()
        self.public_origin = public_origin
        if public_origin:
            self.COOKIE = "__Host-fitvision"

    def login(self, request: Request, user, cookie=None) -> dict:
        if isinstance(user, str):
            info = {"user_id": "", "username": user, "display_name": user}
        else:
            info = {
                "user_id": user["user_id"],
                "username": user["username"],
                "display_name": user.get("display_name") or user["username"],
            }
        with self.owner_lock:
            self.authenticated = {cookie: owner for cookie, owner in self.authenticated.items() if self.valid(cookie)}
            self.authenticated[cookie or request.cookies[self.COOKIE]] = info
        return info

    def logout(self, request: Request) -> None:
        with self.owner_lock:
            self.authenticated.pop(request.cookies.get(self.COOKIE, ""), None)

    def revoke_other_sessions(self, request: Request, user_id: str) -> None:
        current = request.cookies.get(self.COOKIE, "")
        with self.owner_lock:
            self.authenticated = {cookie: info for cookie, info in self.authenticated.items()
                                  if cookie == current or info["user_id"] != user_id}

    def login_ref(self, cookie: str) -> dict | None:
        """Identity for revocable grants. Never mutate or expose this reference."""
        with self.owner_lock:
            return self.authenticated.get(cookie) if self.valid(cookie) else None

    def owner_info(self, request_or_cookie) -> dict | None:
        cookie = request_or_cookie if isinstance(request_or_cookie, str) else request_or_cookie.cookies.get(self.COOKIE, "")
        info = self.login_ref(cookie)
        return dict(info) if info else None

    def owner(self, request: Request) -> str | None:
        info = self.owner_info(request)
        return info["username"] if info else None

    def _sign(self, value: str) -> str:
        return hmac.new(self.secret, value.encode(), hashlib.sha256).hexdigest()

    def check_origin(self, request: Request) -> None:
        if self.public_origin:
            if self.public_site_allowed(request):
                return
            raise ApiError(403, "PUBLIC_ORIGIN_REQUIRED", "请从 FitVision 官方 HTTPS 入口访问")
        try:
            local = request.client and ipaddress.ip_address(request.client.host).is_loopback
        except ValueError:
            local = False
        origin = request.headers.get("origin")
        if (not local or request.url.hostname not in {"127.0.0.1", "localhost", "::1"}
                or (origin and origin != str(request.base_url).rstrip("/"))
                or request.headers.get("sec-fetch-site") == "cross-site"):
            raise ApiError(403, "LOCAL_ORIGIN_REQUIRED", "只允许本机同源访问")

    def public_site_allowed(self, connection, *, websocket=False) -> bool:
        scheme = "wss" if websocket else "https"
        origin = connection.headers.get("origin")
        return (connection.url.scheme == scheme
                and f"https://{connection.url.netloc.lower()}" == self.public_origin
                and (origin == self.public_origin if websocket or origin else True)
                and (connection.headers.get("sec-fetch-site") != "cross-site"
                     or (not websocket and self._studio_link_navigation(connection))))

    @staticmethod
    def _studio_link_navigation(request: Request) -> bool:
        # Only the public HTML shell and its two redirects are external link targets.
        return (request.method == "GET"
                and request.url.path in {"/", "/studio", "/studio/", "/studio/index.html", "/studio/remote.html"}
                and request.headers.get("sec-fetch-mode") == "navigate"
                and request.headers.get("sec-fetch-dest") == "document"
                and request.headers.get("sec-fetch-user") == "?1")

    def set_cookie(self, response, request, cookie):
        response.set_cookie(self.COOKIE, cookie, httponly=True, samesite="strict",
                            secure=bool(self.public_origin) or request.url.scheme == "https", max_age=self.TTL)

    def valid(self, cookie: str) -> bool:
        try:
            value, signature = cookie.rsplit(".", 1)
            issued = int(value.split(".", 1)[0])
            return (0 <= time.time() - issued < self.TTL
                    and hmac.compare_digest(self._sign(value), signature))
        except (ValueError, AttributeError):
            return False

    def bootstrap(self, cookie: str) -> tuple[str, str]:
        if not self.valid(cookie):
            value = f"{int(time.time())}.{secrets.token_urlsafe(24)}"
            cookie = f"{value}.{self._sign(value)}"
        return cookie, self._sign("csrf:" + cookie)

    def require(self, request: Request) -> None:
        self.check_origin(request)
        cookie = request.cookies.get(self.COOKIE, "")
        if not self.valid(cookie):
            raise ApiError(401, "LOCAL_SESSION_REQUIRED", "本机会话已失效，请刷新页面")
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            if not hmac.compare_digest(self._sign("csrf:" + cookie), request.headers.get("x-fitvision-csrf", "")):
                raise ApiError(403, "CSRF_REJECTED", "请求授权已失效，请刷新后重试")


def current_user(request: Request) -> dict | None:
    context = request.app.state.fitvision
    if context.vault is None:
        return None
    return request.app.state.local_sessions.owner_info(request)


def has_account_access(request: Request) -> bool:
    context = request.app.state.fitvision
    return context.vault is None or bool(current_user(request))


def require_account(request: Request) -> dict | None:
    context = request.app.state.fitvision
    if context.vault is None:
        return None
    info = current_user(request)
    if not info:
        raise ApiError(401, "LOCAL_ACCOUNT_REQUIRED", "请先登录账号")
    expected = request.headers.get("x-fitvision-owner")
    if expected is not None and expected != info["user_id"]:
        raise ApiError(409, "OWNER_CHANGED", "账号已切换，请刷新并重新核对")
    return info


def request_workspace(request: Request):
    context = request.app.state.fitvision
    if context.vault is None:
        return context.default_workspace
    info = require_account(request)
    return context.workspace_for(info["user_id"])


def workspace_owner_key(request: Request) -> str:
    cookie = request.cookies.get(request.app.state.local_sessions.COOKIE, "")
    info = current_user(request)
    return f"{info['user_id']}:{cookie}" if info else cookie
