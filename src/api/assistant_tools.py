"""Short-lived, local-only delegations to a separate guest stdio process."""
from dataclasses import dataclass
import secrets
import threading
import time
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field

from src.api.contracts import ApiError, response
from src.api.looks import Fields, Key, QueueEntry, Revision
from src.services.looks import Looks, owned
from src.services.wardrobe_models import category, piece_ids

CHALLENGE_SECONDS = 120
GRANT_SECONDS = 900
PAGE_SIZE = 25


class Approval(Fields):
    code: str = Field(pattern=r"^[0-9]{8}$")
    approved: bool = Field(default=False, strict=True)
    can_add: bool = Field(default=False, strict=True)
    scope: dict[Key, Revision] = Field(min_length=1, max_length=500)


class Invocation(Fields):
    tool: Literal["list_wardrobe", "list_outfits", "list_try_on_queue", "add_to_try_on_queue"]
    page: Revision = Field(default=1, le=10_000)
    query: str = Field(default="", max_length=64)
    category: str = Field(default="", max_length=20)
    items: list[Key] = Field(default_factory=list, max_length=5)
    revision: Revision | None = None


@dataclass(repr=False)
class Grant:
    id: str
    owner_cookie: str
    owner: dict
    expires: float
    scope: dict
    aliases: dict
    can_add: bool
    reviewed_revision: int | None = None

    def describe(self):
        return {"id": self.id, "count": len(self.scope), "can_add": self.can_add,
                "expires_in": max(0, int(self.expires - time.monotonic()))}


def _available(ws, scope):
    return {row["id"]: row for row in owned(ws.catalog.snapshot()["items"])
            if scope.get(row["id"]) == row.get("revision", 1)}


def _page(rows, page):
    return {"items": rows[(page - 1) * PAGE_SIZE:page * PAGE_SIZE], "page": page, "total": len(rows)}


def _project(looks, aliases):
    result = []
    for look in looks:
        ids = piece_ids(look["slots"])
        if (ids and not look.get("stale") and not look.get("legacy_unresolved")
                and all(key in aliases for key in ids)):
            result.append({"name": look["name"][:120], "items": [aliases[key] for key in ids]})
    return result


def _run(ws, grant, call):
    with ws.catalog.group.lock:
        rows = _available(ws, grant.scope)
        aliases = {key: grant.aliases[key] for key in rows}
        query = call.query.strip().casefold()
        if call.tool == "list_wardrobe":
            result = []
            for key, row in rows.items():
                tags = [s[:40] for s in row.get("tags", []) if isinstance(s, str)][:24]
                name = row.get("name", "")[:120]
                kind = category(row["category"])
                if call.category and kind != category(call.category):
                    continue
                if query in " ".join([name, *tags]).casefold():
                    result.append({"id": aliases[key], "category": kind, "name": name, "tags": tags})
            return _page(result, call.page)
        if call.tool == "list_outfits":
            outfits = _project(ws.catalog.outfits(), aliases)
            return _page([x for x in outfits if query in x["name"].casefold()], call.page)
        looks = Looks(ws)
        if call.tool == "list_try_on_queue":
            book = looks.get()
            grant.reviewed_revision = book["revision"]
        else:
            if not grant.can_add:
                raise ApiError(403, "ASSISTANT_READ_ONLY", "本次授权仅供查询")
            if not call.revision or grant.reviewed_revision != call.revision:
                raise ApiError(409, "QUEUE_NOT_REVIEWED", "请先查询最新的试衣清单")
            reverse = {v: k for k, v in aliases.items()}
            if not call.items or not all(i in reverse for i in call.items):
                raise ApiError(403, "NOT_GRANTED", "单品未授权或已变更，请重新选择")
            keys = [reverse[i] for i in call.items]
            slots = {category(rows[k]["category"]): k for k in keys}
            if len(slots) != len(keys):
                raise ApiError(422, "DUPLICATE_SLOT", "每个类别只能选择一件")
            entry = QueueEntry(name=" / ".join(rows[k]["name"] for k in keys)[:120], slots=slots,
                               versions={k: grant.scope[k] for k in keys}, expected_revision=call.revision)
            book = looks.save(entry)
            grant.reviewed_revision = None
        return {"revision": book["revision"], "queue": _project(book["queue"], aliases)}


def assistant_tools_router(context):
    router = APIRouter(prefix="/api/v2/assistant")
    if context.public_origin or context.vault is None:
        return router
    lock = threading.Lock()
    pending: dict[str, tuple[str, float]] = {}
    grants: dict[str, Grant] = {}

    def principal(request, *, guest=False):
        sessions = request.app.state.local_sessions
        cookie = request.cookies[sessions.COOKIE]
        owner = sessions.login_ref(cookie)
        for client, (_, expires) in list(pending.items()):
            if expires <= time.monotonic() or sessions.login_ref(client) or not sessions.valid(client):
                del pending[client]
        for client, grant in list(grants.items()):
            if (grant.expires <= time.monotonic() or not sessions.valid(client) or sessions.login_ref(client)
                    or sessions.login_ref(grant.owner_cookie) is not grant.owner):
                del grants[client]
        if guest:
            if owner is not None:
                raise ApiError(403, "GUEST_REQUIRED", "请从独立的本机助手发起配对")
        elif owner is None:
            raise ApiError(401, "LOGIN_REQUIRED", "请先登录本机账号")
        elif request.headers.get("x-fitvision-owner") != owner["user_id"]:
            raise ApiError(409, "ACCOUNT_CHANGED", "账号已切换，请刷新后再授权")
        return cookie, owner

    @router.post("/invoke")
    def invoke(request: Request, fields: Invocation):
        with lock:
            client, _ = principal(request, guest=True)
            grant = grants.get(client)
            if grant is not None:
                ws = context.workspace_for(grant.owner["user_id"])
                return response(request, {"status": "ok", **_run(ws, grant, fields)})
            if client not in pending:
                if len(pending) + len(grants) >= 64:
                    raise ApiError(429, "TOO_MANY_CLIENTS", "配对请求过多，请稍后重试")
                used = {value[0] for value in pending.values()}
                code = f"{secrets.randbelow(10**8):08d}"
                while code in used:
                    code = f"{secrets.randbelow(10**8):08d}"
                pending[client] = (code, time.monotonic() + CHALLENGE_SECONDS)
            code, expires = pending[client]
            return response(request, {
                "status": "approval_required", "code": code, "expires_in": max(0, int(expires - time.monotonic())),
                "message": "请本人在本机 FitVision 的「穿搭工具 → 外部助手」输入配对码，选择单品并授权。授权后重新查询。",
            })

    @router.post("/grants")
    def allow(request: Request, fields: Approval):
        with lock:
            cookie, owner = principal(request)
            if not fields.approved:
                raise ApiError(403, "CONSENT_REQUIRED", "请先确认本次授权")
            client = next((c for c, (code, _) in pending.items() if secrets.compare_digest(code, fields.code)), None)
            if not client:
                raise ApiError(409, "CODE_INVALID", "配对码错误或已失效，请让助手重新查询")
            if sum(g.owner["user_id"] == owner["user_id"] for g in grants.values()) >= 3:
                raise ApiError(409, "GRANT_LIMIT", "最多同时授权 3 个助手，请先撤销一个")
            ws = context.workspace_for(owner["user_id"])
            if len(_available(ws, fields.scope)) != len(fields.scope):
                raise ApiError(409, "SCOPE_CHANGED", "单品已变更或不可用，请刷新后重新选择")
            grant = Grant(secrets.token_hex(12), cookie, owner, time.monotonic() + GRANT_SECONDS,
                          fields.scope, {k: secrets.token_hex(10) for k in fields.scope}, fields.can_add)
            del pending[client]
            grants[client] = grant
            return response(request, grant.describe())

    @router.get("/grants")
    def active(request: Request):
        with lock:
            _, owner = principal(request)
            return response(request, {"grants": [g.describe() for g in grants.values()
                                                  if g.owner["user_id"] == owner["user_id"]]})

    @router.delete("/grants/{grant_id}")
    def revoke(request: Request, grant_id: str):
        with lock:
            _, owner = principal(request)
            for client, grant in list(grants.items()):
                if grant.id == grant_id and grant.owner["user_id"] == owner["user_id"]:
                    del grants[client]
                    break
            return response(request, {"revoked": True})

    return router
