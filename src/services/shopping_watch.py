"""Opt-in price watches for the lifetime of one FitVision process.

A grant is not a login session. It authorizes only the captured item until the stated
deadline. Restarting loses all grants. Committed price changes and notices survive.
"""
import asyncio
import os
import threading
import time
from contextlib import asynccontextmanager
from dataclasses import dataclass

from src.api.contracts import ApiError
from src.services import shopping as shop
from src.services.shopping_search import integrations, search_products
from src.services.wardrobe_models import check_revision


@dataclass
class _Job:
    scope: tuple
    next_at: int
    expires: int
    remaining: int = 12
    running: bool = False


def _scope(wish):
    return tuple(wish[k] for k in ("platform", "product_id", "url", "status", "size", "color", "target"))


class ShoppingWatch:
    interval = 6 * 3600

    def __init__(self):
        self.clock = time.time
        self.search = search_products
        self._lock = threading.RLock()
        self._jobs = {}
        self._recent = {}
        self._online = False

    @staticmethod
    def _enabled():
        return os.getenv("FITVISION_SHOPPING_WATCH") == "1"

    def available(self, ws):
        return self._online and ws.external_enabled and self._enabled()

    @asynccontextmanager
    async def lifespan(self, app):
        self._online = self._enabled() and app.state.fitvision.external_enabled
        stop = asyncio.Event()

        async def worker():
            while not stop.is_set():
                try:
                    await asyncio.wait_for(stop.wait(), timeout=60)
                except asyncio.TimeoutError:
                    await asyncio.to_thread(self.tick)

        task = asyncio.create_task(worker()) if self._online else None
        try:
            yield
        finally:
            with self._lock:
                self._online = False
                self._jobs.clear()
                self._recent.clear()
            stop.set()
            if task:
                await task

    def _prune(self, now):
        for key, job in list(self._jobs.items()):
            if now >= job.expires:
                self._jobs.pop(key)
        for key, stamp in list(self._recent.items()):
            if now >= stamp + self.interval:
                self._recent.pop(key)

    def subscribe(self, ws, wish_id, revision):
        with self._lock:
            if not self.available(ws):
                raise ApiError(403, "WATCH_DISABLED", "当前服务未开启后台查价")
            now = int(self.clock())
            self._prune(now)
            book = shop._book(ws.catalog.snapshot())
            check_revision(book, revision)
            wish = shop._wish(book, wish_id)
            shop.check_quotable(wish)
            if not integrations()[wish["platform"]]:
                raise ApiError(409, "SHOP_UNCONFIGURED", "尚未接入此平台")
            if wish["target"] is None or (wish.get("price") is not None and wish["price"] <= wish["target"]):
                raise ApiError(422, "WATCH_TARGET", "请先填写尚未达到的目标价")
            if (ws, wish_id) in self._jobs or sum(key[0] is ws for key in self._jobs) >= 3:
                raise ApiError(409, "WATCH_LIMIT", "已有该订阅或已达上限，每人最多同时订阅三件商品")
            recent = self._recent.get((ws, wish["platform"], wish["product_id"]), -self.interval)
            self._jobs[ws, wish_id] = _Job(_scope(wish), max(now + 1800, recent + self.interval), now + 72 * 3600)
            return {"subscribed": True}

    def cancel(self, ws, wish_id):
        # Do not require a fresh book revision to withdraw a grant.
        with self._lock:
            return {"cancelled": self._jobs.pop((ws, wish_id), None) is not None}

    def changed(self, ws, wish):
        with self._lock:
            job = self._jobs.get((ws, wish["id"]))
            if job and (job.scope != _scope(wish) or wish["reached"]):
                self.cancel(ws, wish["id"])

    def describe(self, ws, data):
        with self._lock:
            self._prune(int(self.clock()))
            data["watch_enabled"] = self.available(ws)
            for wish in data["wishes"]:
                job = self._jobs.get((ws, wish["id"]))
                if job:
                    wish["watch"] = {"next_at": job.next_at, "expires": job.expires,
                                     "remaining": job.remaining, "checking": job.running}
            return data

    def tick(self):
        """One scheduled pass. Never retry a failure or backfill missed calls."""
        now = int(self.clock())
        with self._lock:
            self._prune(now)
            due = [(job.next_at, key, job) for key, job in self._jobs.items()
                   if not job.running and job.next_at <= now]
        for _, key, job in sorted(due, key=lambda item: item[0])[:3]:
            try:
                self._check(key, job)
            except Exception:
                # A damaged or unavailable workspace must not stop another user's scheduler.
                # Never log the request, account, URL or raw provider response.
                with self._lock:
                    if self._jobs.get(key) is job:
                        self._jobs.pop(key)

    def _check(self, key, job):
        ws, wish_id = key
        with self._lock:
            now = int(self.clock())
            if self._jobs.get(key) is not job or job.running or now < job.next_at:
                return
            row = shop._wish(shop._book(ws.catalog.snapshot()), wish_id)
            if not self.available(ws) or job.scope != _scope(row) or now >= job.expires:
                self.cancel(ws, wish_id)
                return
            reference = (ws, row["platform"], row["product_id"])
            if reference in self._recent:
                job.next_at = self._recent[reference] + self.interval
                return
            self._recent[reference] = now
            job.running = True
            job.remaining -= 1
            job.next_at = now + self.interval

        # The UI may revoke the grant while the request is in flight.
        try:
            price = shop.exact_price(row, self.search)
        except ApiError:
            price = None

        with self._lock:
            if self._jobs.get(key) is not job:
                return
            now = int(self.clock())
            if not self.available(ws) or now >= job.expires:
                self.cancel(ws, wish_id)
                return
            ended = not job.remaining or job.next_at >= job.expires
            stop = shop.finish_watch(ws.catalog, row, price, now, ended)
            if stop:
                self.cancel(ws, wish_id)
            else:
                job.running = False
