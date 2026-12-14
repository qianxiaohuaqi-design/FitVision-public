"""One-time invitation to one rasterized lookbook, kept in memory for ten minutes."""
import base64
import binascii
from collections import deque
from dataclasses import dataclass, field
import hashlib
import io
import math
import secrets
import threading
import time

from fastapi import APIRouter, Request, Response
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field

from src.api.contracts import ApiError, response
from src.api.security import require_account

SECONDS = 10 * 60
MAX_IMAGE = 8 * 1024 * 1024
MAX_TOTAL = 32 * 1024 * 1024
ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"


class Fields(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Publish(Fields):
    image: str = Field(max_length=4 * ((MAX_IMAGE + 2) // 3) + 22)
    count: int = Field(strict=True, ge=2, le=3)
    approved: bool = Field(strict=True, default=False)


class Claim(Fields):
    code: str = Field(pattern=r"^[2-9A-HJ-NP-Z]{16}$")
    approved: bool = Field(strict=True, default=False)


class Vote(Fields):
    choice: int = Field(strict=True, ge=1, le=3)


def _render(uri):
    try:
        if not uri.startswith("data:image/png;base64,"):
            raise ValueError
        raw = base64.b64decode(uri.split(",", 1)[1], validate=True)
        if len(raw) > MAX_IMAGE:
            raise ValueError
        with Image.open(io.BytesIO(raw), formats=["PNG"]) as image:
            if image.width > 1620 or image.height > 1200 or getattr(image, "n_frames", 1) != 1:
                raise ValueError
            # Flatten onto a new opaque image. Never forward uploaded files, text chunks or EXIF.
            rgb = Image.new("RGB", image.size, "white")
            rgba = image.convert("RGBA")
            rgb.paste(rgba, mask=rgba.getchannel("A"))
            output = io.BytesIO()
            rgb.save(output, format="PNG", compress_level=3)
            return output.getvalue()
    except (ValueError, OSError, SyntaxError, binascii.Error, UnidentifiedImageError, Image.DecompressionBombError):
        raise ApiError(422, "INVALID_POSTER", "请重新预览不超过 8 MB 的单张 PNG 画报") from None


@dataclass(repr=False)
class Share:
    id: str
    owner: str
    digest: bytes
    image: bytes
    count: int
    expires: float
    timer: threading.Timer = field(repr=False)
    reader: str = ""
    vote: int | None = None

    def view(self, user):
        return {"id": self.id, "count": self.count, "role": "owner" if self.owner == user else "reader",
                "claimed": bool(self.reader), "vote": self.vote,
                "expires_in": max(0, math.ceil(self.expires - time.monotonic()))}


def _user(request):
    owner = require_account(request)
    if not owner or not owner["user_id"] or request.headers.get("x-fitvision-owner") != owner["user_id"]:
        raise ApiError(409, "ACCOUNT_CHANGED", "账号已变化，请刷新后再操作")
    return owner["user_id"]


def shares_router(context):
    router = APIRouter(prefix="/api/v2/shares")
    if context.vault is None:
        return router
    lock = threading.RLock()
    entries: dict[str, Share] = {}
    attempts = deque()

    def limit(user):
        now = time.monotonic()
        while attempts and attempts[0][0] <= now - 60:
            attempts.popleft()
        if len(attempts) >= 180 or sum(key == user for _, key in attempts) >= 12:
            raise ApiError(429, "SHARE_RATE", "操作过于频繁，请稍后重试")
        attempts.append((now, user))

    def remove(key):
        with lock:
            item = entries.pop(key, None)
            if item:
                item.timer.cancel()
                item.image = b""

    def purge():
        for key in list(entries):
            if entries[key].expires <= time.monotonic():
                remove(key)

    def visible(key, user):
        purge()
        item = entries.get(key)
        if not item or user not in (item.owner, item.reader):
            raise ApiError(404, "SHARE_UNAVAILABLE", "画报不存在、已过期或已被撤销")
        return item

    @router.get("")
    def overview(request: Request):
        with lock:
            user = _user(request)
            purge()
            return response(request, {"shares": [s.view(user) for s in entries.values() if user in (s.owner, s.reader)]})

    @router.post("")
    def create(request: Request, fields: Publish):
        with lock:
            user = _user(request)
            if not fields.approved:
                raise ApiError(403, "SHARE_PERMISSION", "请预览后再确认分享画报")
            limit(user)
            purge()
            if sum(s.owner == user for s in entries.values()) >= 3:
                raise ApiError(409, "SHARE_LIMIT", "每人最多同时分享三张画报，请先撤销一张")
            if len(entries) >= 16:
                raise ApiError(429, "SHARE_CAPACITY", "分享空间不足，请稍后重试")
            image = _render(fields.image)
            if sum(len(s.image) for s in entries.values()) + len(image) > MAX_TOTAL:
                raise ApiError(429, "SHARE_CAPACITY", "分享空间不足，请稍后重试")
            code = "".join(secrets.choice(ALPHABET) for _ in range(16))
            key = secrets.token_hex(12)
            timer = threading.Timer(SECONDS, remove, args=(key,))
            timer.daemon = True
            item = Share(key, user, hashlib.sha256(code.encode()).digest(), image, fields.count,
                         time.monotonic() + SECONDS, timer)
            entries[key] = item
            timer.start()
            return response(request, {**item.view(user), "code": code})

    @router.post("/claim")
    def claim(request: Request, fields: Claim):
        with lock:
            user = _user(request)
            if not fields.approved:
                raise ApiError(403, "CLAIM_PERMISSION", "请确认接受邀请")
            limit(user)
            purge()
            digest = hashlib.sha256(fields.code.encode()).digest()
            item = next((s for s in entries.values() if secrets.compare_digest(s.digest, digest)), None)
            if not item or item.reader:
                raise ApiError(404, "INVITE_INVALID", "邀请码错误、已使用或已过期")
            if item.owner == user:
                raise ApiError(409, "SELF_INVITE", "请让朋友用自己的账号接受邀请")
            item.reader, item.digest = user, b""
            return response(request, item.view(user))

    @router.get("/{key}/image")
    def image(request: Request, key: str):
        with lock:
            item = visible(key, _user(request))
            return Response(item.image, media_type="image/png")

    @router.post("/{key}/vote")
    def vote(request: Request, key: str, fields: Vote):
        with lock:
            user = _user(request)
            item = visible(key, user)
            if item.reader != user:
                raise ApiError(403, "NO_SELF_VOTE", "只有受邀的朋友可以投票")
            if fields.choice > item.count:
                raise ApiError(422, "INVALID_CHOICE", "请选择画报内的编号")
            if item.vote is not None:
                raise ApiError(409, "VOTED", "这张画报已经投过票")
            item.vote = fields.choice
            return response(request, item.view(user))

    @router.delete("/{key}")
    def revoke(request: Request, key: str):
        with lock:
            user = _user(request)
            if visible(key, user).owner != user:
                raise ApiError(403, "OWNER_ONLY", "只有分享者可以撤销")
            remove(key)
            return response(request, {"revoked": True})

    return router
