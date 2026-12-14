"""Deployment-key encryption and persistent authentication rate limits."""
from contextlib import closing
import hmac
import ipaddress
import os
import threading
import time

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from src.api.contracts import ApiError
from src.services.local_vault import LocalVault


class PublicVault(LocalVault):
    def __init__(self, path, master_key: bytes):
        if len(master_key) != 32:
            raise ValueError("Public credential key must be exactly 32 bytes")
        self.cipher = AESGCM(master_key)
        self.rate_key = hmac.digest(master_key, b"fitvision:public:rate-limit", "sha256")
        self.identity_locks = tuple(threading.Lock() for _ in range(32))
        super().__init__(path)
        signature = hmac.digest(master_key, b"fitvision:public:vault", "sha256").hex()
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("INSERT OR IGNORE INTO schema_meta VALUES ('public_key_check_v1', ?)", (signature,))
            stored = db.execute("SELECT value FROM schema_meta WHERE key='public_key_check_v1'").fetchone()[0]
            if not hmac.compare_digest(stored, signature):
                raise ValueError("Public credential key does not match the existing data directory")
            db.execute("""CREATE TABLE IF NOT EXISTS auth_limits (
                bucket TEXT NOT NULL, window INTEGER NOT NULL, attempts INTEGER NOT NULL,
                PRIMARY KEY (bucket, window)
            )""")

    @staticmethod
    def preference_scope(user_id: str, name: str) -> bytes:
        return f"fitvision:public:preference:v1:{user_id}:{name}".encode()

    def encode_preference(self, user_id, name, value):
        nonce = os.urandom(12)
        return nonce + self.cipher.encrypt(nonce, value.encode("utf-8"), self.preference_scope(user_id, name))

    def decode_preference(self, user_id, name, blob):
        return self.cipher.decrypt(blob[:12], blob[12:], self.preference_scope(user_id, name)).decode("utf-8")

    def check_auth_attempt(self, action: str, address: str):
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            raise ApiError(403, "CLIENT_ADDRESS_REQUIRED", "无法验证请求来源") from None
        network = str(ipaddress.ip_network((ip, 64), strict=False)) if ip.version == 6 else str(ip)
        owner = hmac.digest(self.rate_key, network.encode(), "sha256").hex()
        period, per_address, total = (3600, 5, 80) if action == "register" else (300, 20, 300)
        now = int(time.time())
        window = now - now % period
        buckets = [(f"{action}:{owner}", per_address), (f"{action}:total", total)]
        with closing(self.connect()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("DELETE FROM auth_limits WHERE window < ?", (now - 3600,))
            for bucket, limit in buckets:
                row = db.execute("SELECT attempts FROM auth_limits WHERE bucket=? AND window=?", (bucket, window)).fetchone()
                if row and row[0] >= limit:
                    raise ApiError(429, "PUBLIC_AUTH_LIMIT", "账号操作过于频繁，请稍后重试",
                                   {"retry_after_seconds": window + period - now})
                db.execute("""INSERT INTO auth_limits VALUES (?, ?, 1) ON CONFLICT (bucket, window)
                           DO UPDATE SET attempts=attempts+1""", (bucket, window))

    def identity_lock(self, username: str):
        return self.identity_locks[hash(username.strip().casefold()) % len(self.identity_locks)]
