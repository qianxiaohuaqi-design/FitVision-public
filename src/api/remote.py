"""Pair two signed-in screens without exposing cookies, media or command URLs."""
import asyncio
import base64
from collections import deque
from dataclasses import dataclass, field
import hmac
import io
import json
import secrets
import threading
import time

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
import qrcode
from starlette.concurrency import run_in_threadpool

INVITE_SECONDS = 120
CONTROL_SECONDS = 3600


def _qr(url):
    output = io.BytesIO()
    qrcode.make(url, box_size=5, border=4).save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode("ascii")


def _same_site(ws, sessions):
    if sessions.public_origin:
        return sessions.public_site_allowed(ws, websocket=True)
    return (ws.client and ws.client.host in {"127.0.0.1", "::1"}
            and ws.url.hostname in {"127.0.0.1", "localhost", "::1"}
            and ws.headers.get("origin") == f"http://{ws.url.netloc}")


@dataclass
class Peer:
    cookie: str = field(repr=False)
    owner: dict = field(repr=False)
    loop: asyncio.AbstractEventLoop = field(default_factory=asyncio.get_running_loop)
    ready: asyncio.Event = field(default_factory=asyncio.Event)
    pending: deque = field(default_factory=deque)
    approved: bool = False

    def enqueue(self, data):
        if len(self.pending) >= 16:
            raise ValueError("control peer unavailable")
        self.pending.append(data)
        self.wake()

    def wake(self):
        if not self.loop.is_closed():
            self.loop.call_soon_threadsafe(self.ready.set)


@dataclass
class Pair:
    screen: Peer
    expires: float
    phone: Peer | None = None
    paired: bool = False
    version: int = 0
    last_seq: int = 0
    size: int = 0
    changed: bool = False

    def relay(self, sender, data):
        if not self.phone:
            raise ValueError("no controller")
        action = data.get("action")
        if not self.paired:
            if data != {"action": "approve"} or sender.approved:
                raise ValueError("approval required")
            sender.approved = True
            if self.screen.approved and self.phone.approved:
                self.paired = True
                self.expires = time.monotonic() + CONTROL_SECONDS
                for side in (self.screen, self.phone):
                    side.enqueue({"event": "paired"})
            return
        seq = data.get("seq")
        version = data.get("version")
        if sender is self.screen and action == "state":
            if (set(data) != {"action", "titles", "index", "active", "changed", "version"}
                    or type(version) is not int or version != self.version + 1
                    or type(data["active"]) is not bool or type(data["changed"]) is not bool
                    or not isinstance(data["titles"], list) or len(data["titles"]) > 20
                    or any(not isinstance(t, str) or len(t) > 120 for t in data["titles"])
                    or type(data["index"]) is not int or not -1 <= data["index"] < len(data["titles"])):
                raise ValueError("invalid view")
            self.version, self.size = version, len(data["titles"])
            self.changed |= data["changed"]
            self.phone.enqueue(data)
            return
        if type(seq) is not int or not 0 < seq <= 1_000_000:
            raise ValueError("invalid sequence")
        if sender is self.screen:
            if (set(data) != {"action", "seq", "result"} or action != "result"
                    or data["result"] not in ("ok", "changed", "failed", "busy") or seq > self.last_seq):
                raise ValueError("invalid result")
            self.phone.enqueue(data)
            return
        if (action not in ("next", "prev", "select", "shot", "stop")
                or set(data) != {"action", "index", "seq", "version"} or type(version) is not int
                or type(data["index"]) is not int or (action == "select" and not 0 <= data["index"] < self.size)
                or (action != "select" and data["index"] != -1)):
            raise ValueError("invalid control")
        if seq <= self.last_seq:
            return
        self.last_seq = seq
        if action != "stop" and (not self.version or self.changed or version != self.version):
            self.phone.enqueue({"action": "result", "seq": seq, "result": "changed"})
            return
        self.screen.enqueue(data)


class RemoteHub:
    """Per-process, memory-only pairs. Each socket is bound to its login instance."""

    def __init__(self):
        self.pairs = {}
        self.lock = threading.Lock()

    def remove(self, invite):
        pair = self.pairs.pop(invite, None)
        if pair:
            pair.screen.wake()
            if pair.phone:
                pair.phone.wake()

    def alive(self, invite, sessions):
        pair = self.pairs.get(invite)
        if pair is None:
            return False
        # Local logins can reuse cookies. Logging out then signing back into the
        # same account still replaces the login record and revokes this pair.
        if time.monotonic() >= pair.expires or any(
                p and sessions.login_ref(p.cookie) is not p.owner for p in (pair.screen, pair.phone)):
            self.remove(invite)
            return False
        return True

    def offer(self, peer):
        with self.lock:
            if len(self.pairs) >= 128 or sum(
                    p.screen.owner["user_id"] == peer.owner["user_id"] for p in self.pairs.values()) >= 2:
                raise ValueError("pair limit")
            invite = secrets.token_urlsafe(32)
            self.pairs[invite] = Pair(peer, time.monotonic() + INVITE_SECONDS)
            return invite

    def join(self, peer, invite, sessions):
        with self.lock:
            if not self.alive(invite, sessions):
                raise ValueError("invitation unavailable")
            pair = self.pairs[invite]
            if pair.phone is not None or pair.screen.owner["user_id"] != peer.owner["user_id"]:
                raise ValueError("invitation unavailable")
            pair.phone = peer
            pin = f"{secrets.randbelow(1_000_000):06d}"
            pair.screen.enqueue({"event": "verify", "pin": pin})
            peer.enqueue({"event": "verify", "pin": pin})
            return invite

    async def serve(self, ws, peer, invite, sessions):
        receive = asyncio.create_task(ws.receive())
        wake = None
        try:
            while True:
                with self.lock:
                    if not self.alive(invite, sessions):
                        return
                    peer.ready.clear()
                    packets = list(peer.pending)
                    peer.pending.clear()
                for packet in packets:
                    await asyncio.wait_for(ws.send_json(packet), 4)
                wake = asyncio.create_task(peer.ready.wait())
                await asyncio.wait((receive, wake), timeout=1, return_when=asyncio.FIRST_COMPLETED)
                wake.cancel()
                if receive.done():
                    message = _packet(receive.result())
                    with self.lock:
                        if not self.alive(invite, sessions):
                            return
                        self.pairs[invite].relay(peer, message)
                    receive = asyncio.create_task(ws.receive())
        finally:
            receive.cancel()
            if wake is not None:
                wake.cancel()


def _packet(frame):
    if frame["type"] == "websocket.disconnect":
        raise WebSocketDisconnect(frame.get("code", 1000))
    raw = frame.get("text")
    if not raw or len(raw) > 8192:
        raise ValueError("invalid message")
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("invalid message")
    return data


def remote_router(context):
    router = APIRouter(prefix="/api/v2/remote")
    hub = RemoteHub()

    @router.websocket("/ws")
    async def controls(ws: WebSocket):
        sessions = ws.app.state.local_sessions
        cookie = ws.cookies.get(sessions.COOKIE, "")
        info = sessions.login_ref(cookie)
        if not _same_site(ws, sessions) or not info or not info["user_id"]:
            await ws.close(code=1008)
            return
        await ws.accept()
        invite = None
        try:
            data = _packet(await asyncio.wait_for(ws.receive(), 8))
            token = data.pop("csrf", "")
            if (not isinstance(token, str) or not token.isascii()
                    or not hmac.compare_digest(token, sessions.bootstrap(cookie)[1])
                    or sessions.login_ref(cookie) is not info):
                raise ValueError("expired login")
            peer = Peer(cookie, info)
            if data == {"role": "screen"}:
                invite = hub.offer(peer)
                url = f"{sessions.public_origin}/studio/remote.html#{invite}"
                qr = await run_in_threadpool(_qr, url) if sessions.public_origin else None
                await ws.send_json({"event": "offer", "invite": invite, "qr": qr, "seconds": INVITE_SECONDS})
            elif (set(data) == {"role", "invite"} and data["role"] == "phone"
                  and isinstance(data["invite"], str) and len(data["invite"]) == 43):
                invite = hub.join(peer, data["invite"], sessions)
            else:
                raise ValueError("invalid handshake")
            await hub.serve(ws, peer, invite, sessions)
        except WebSocketDisconnect:
            return
        except (ValueError, TimeoutError, RecursionError):
            await ws.close(code=1008)
        else:
            await ws.close(code=1000)
        finally:
            if invite:
                with hub.lock:
                    hub.remove(invite)

    return router
