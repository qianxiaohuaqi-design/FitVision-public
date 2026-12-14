"""One application-wide model-call allowance shared by chat, memory and diary services.

These are request/concurrency limits, not a promise about provider charges. Failed
attempts consume the rolling allowance; release is idempotent and never retries.
"""
from collections import deque
import math
import sqlite3
import threading
import time
from src.api.contracts import ApiError


class CallLease:
    def __init__(self, gate, parent=None):
        self.gate, self.released = gate, False
        self.parent = parent

    def release(self):
        with self.gate.lock:
            if not self.released:
                self.gate.active -= 1
                self.released = True
                if self.parent is not None:
                    self.parent.release()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.release()


class ExternalCallGate:
    def __init__(self, max_concurrent=1, max_requests=6, window_seconds=60, clock=time.monotonic, on_attempt=None,
                 parent=None):
        if any(type(value) is not int or value < 1 for value in (max_concurrent, max_requests, window_seconds)):
            raise ValueError("Model request limits must be positive integers")
        self.max_concurrent, self.max_requests = max_concurrent, max_requests
        self.window_seconds, self.clock = window_seconds, clock
        self.active, self.attempts = 0, deque()
        self.lock = threading.RLock()
        self.on_attempt = on_attempt
        self.parent = parent

    def policy(self):
        return {"max_concurrent": self.max_concurrent, "max_requests": self.max_requests,
                "window_seconds": self.window_seconds, "scope": "chat_memory_diary_shared",
                "persists_across_restart": False, "billing_budget": False}

    def acquire(self):
        with self.lock:
            now = self.clock()
            while self.attempts and now - self.attempts[0] >= self.window_seconds:
                self.attempts.popleft()
            if self.active >= self.max_concurrent:
                raise ApiError(429, "MODEL_CALL_BUSY", "另一个文字模型请求尚未结束，请等待或停止；不会自动排队重试")
            if len(self.attempts) >= self.max_requests:
                retry = max(1, math.ceil(self.window_seconds - (now - self.attempts[0])))
                raise ApiError(429, "MODEL_RATE_LIMIT", f"文字模型请求过于频繁，请至少等待 {retry} 秒后再确认发送",
                               {"retry_after_seconds": retry})
            parent = self.parent.acquire() if self.parent is not None else None
            if self.on_attempt:
                try:
                    self.on_attempt("model_attempt")
                except sqlite3.Error:
                    if parent is not None:
                        parent.release()
                    raise ApiError(503, "ACTIVITY_WRITE_FAILED", "本机活动记录无法写入，未请求模型") from None
                except BaseException:
                    if parent is not None:
                        parent.release()
                    raise
            self.attempts.append(now)
            self.active += 1
            return CallLease(self, parent)
