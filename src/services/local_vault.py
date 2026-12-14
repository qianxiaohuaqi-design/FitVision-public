"""Multi-user local account store, Windows DPAPI per-user encrypted preferences, and audit activity."""
from contextlib import closing
import ctypes
from ctypes import wintypes
import hashlib
import hmac
import os
import re
import secrets
import sqlite3
import threading
import time

from src.api.contracts import ApiError


class DataBlob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.POINTER(ctypes.c_ubyte))]


def windows_credential(data: bytes, *, decrypt=False) -> bytes:
    if os.name != "nt":
        raise OSError("This credential store requires Windows")
    source = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    input_blob, output_blob = DataBlob(len(data), source), DataBlob()
    crypt = ctypes.WinDLL("crypt32", use_last_error=True)
    operation = crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    operation.argtypes = (ctypes.POINTER(DataBlob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
                          ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(DataBlob))
    operation.restype = wintypes.BOOL
    if not operation(ctypes.byref(input_blob), None, None, None, None, 1, ctypes.byref(output_blob)):
        raise ctypes.WinError(ctypes.get_last_error())
    free = ctypes.WinDLL("kernel32").LocalFree
    free.argtypes, free.restype = (wintypes.LPVOID,), ctypes.c_void_p
    try:
        return ctypes.string_at(output_blob.data, output_blob.size)
    finally:
        free(output_blob.data)


def _valid_username(raw: str) -> str:
    if not isinstance(raw, str):
        raise ApiError(422, "INVALID_LOCAL_ACCOUNT", "请填写 2–32 位有效用户名")
    username = raw.strip()
    if not 2 <= len(username) <= 32 or any(ord(c) < 32 or ord(c) == 127 for c in username):
        raise ApiError(422, "INVALID_LOCAL_ACCOUNT", "用户名需为 2–32 个可见字符")
    if "/" in username or "\\" in username:
        raise ApiError(422, "INVALID_LOCAL_ACCOUNT", "用户名不能包含斜杠")
    return username


def _valid_password(raw: str) -> str:
    if not isinstance(raw, str) or not 8 <= len(raw) <= 128 or any(c == "\x00" for c in raw):
        raise ApiError(422, "INVALID_LOCAL_ACCOUNT", "密码长度需为 8–128 位字符")
    return raw


class UserVaultView:
    """User-scoped credential and activity view matching single-user vault contract."""

    def __init__(self, vault: "LocalVault", user_id: str):
        self._vault = vault
        self.user_id = user_id

    def values(self) -> dict[str, str]:
        return self._vault.values_for_user(self.user_id)

    def value(self, name: str) -> str:
        return self._vault.value_for_user(self.user_id, name)

    def save(self, changes: dict[str, str]) -> None:
        self._vault.save_for_user(self.user_id, changes)

    def record(self, action: str) -> None:
        self._vault.record_for_user(self.user_id, action)

    def recent(self, limit: int = 25) -> list[dict]:
        return self._vault.recent_for_user(self.user_id, limit=limit)

    def change_password(self, current_password: str, new_password: str) -> None:
        self._vault.change_password(self.user_id, current_password, new_password)


class LocalVault:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.login_failures: dict[str, list[float]] = {}
        with closing(self.connect()) as db, db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS schema_meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    display_name TEXT NOT NULL DEFAULT '',
                    salt BLOB NOT NULL,
                    password_hash BLOB NOT NULL,
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS user_preferences (
                    user_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    protected_value BLOB NOT NULL,
                    PRIMARY KEY (user_id, name)
                );
                CREATE TABLE IF NOT EXISTS user_activity (
                    id INTEGER PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    action TEXT NOT NULL,
                    occurred_at REAL NOT NULL
                );
            """)
            self._migrate_legacy(db)

    def connect(self):
        return sqlite3.connect(self.path, timeout=5)

    def _migrate_legacy(self, db: sqlite3.Connection) -> None:
        """One-time migration from single-user v1 schema (account id=1) to multi-user usr_1."""
        has_legacy = db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='account'"
        ).fetchone()
        if not has_legacy:
            return
        user_count = db.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        if user_count == 0:
            legacy_row = db.execute(
                "SELECT username, salt, password_hash FROM account WHERE id=1"
            ).fetchone()
            if legacy_row is not None:
                uid = "usr_1"
                uname = str(legacy_row[0]).strip() or "Owner"
                db.execute(
                    "INSERT INTO users(id, username, display_name, salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (uid, uname, uname, legacy_row[1], legacy_row[2], time.time()),
                )
                has_prefs = db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='preferences'"
                ).fetchone()
                if has_prefs:
                    for key, blob in db.execute("SELECT name, protected_value FROM preferences").fetchall():
                        db.execute(
                            "INSERT OR REPLACE INTO user_preferences(user_id, name, protected_value) VALUES (?, ?, ?)",
                            (uid, key, blob),
                        )
                has_act = db.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name='activity'"
                ).fetchone()
                if has_act:
                    for action, at in db.execute("SELECT action, occurred_at FROM activity ORDER BY id ASC").fetchall():
                        db.execute(
                            "INSERT INTO user_activity(user_id, action, occurred_at) VALUES (?, ?, ?)",
                            (uid, action, at),
                        )
                db.execute("INSERT OR REPLACE INTO schema_meta VALUES ('legacy_owner_id', ?)", (uid,))
        db.execute("DROP TABLE IF EXISTS account")
        db.execute("DROP TABLE IF EXISTS preferences")
        db.execute("DROP TABLE IF EXISTS activity")

    @staticmethod
    def password_hash(password: str, salt: bytes) -> bytes:
        return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 600_000)

    def meta(self, key: str) -> str:
        with closing(self.connect()) as db:
            row = db.execute("SELECT value FROM schema_meta WHERE key=?", (key,)).fetchone()
        return str(row[0]) if row else ""

    def set_meta(self, key: str, value: str) -> None:
        with closing(self.connect()) as db, db:
            db.execute("INSERT OR REPLACE INTO schema_meta(key, value) VALUES (?, ?)", (key, value))

    def has_users(self) -> bool:
        with closing(self.connect()) as db:
            return bool(db.execute("SELECT 1 FROM users LIMIT 1").fetchone())

    def legacy_owner_id(self) -> str:
        return self.meta("legacy_owner_id")

    def get_user(self, user_id: str) -> dict | None:
        if not isinstance(user_id, str) or not re.fullmatch(r"usr_[a-z0-9_]{1,40}", user_id):
            return None
        with closing(self.connect()) as db:
            row = db.execute(
                "SELECT id, username, display_name, created_at FROM users WHERE id=?",
                (user_id,),
            ).fetchone()
        if not row:
            return None
        return {"user_id": row[0], "username": row[1], "display_name": row[2] or row[1], "created_at": row[3]}

    def user_view(self, user_id: str) -> UserVaultView:
        return UserVaultView(self, user_id)

    def register(self, username: str, password: str, display_name: str = "") -> dict:
        uname = _valid_username(username)
        pwd = _valid_password(password)
        dname = str(display_name or "").strip()[:40] or uname
        user_id = f"usr_{secrets.token_hex(8)}"
        salt = secrets.token_bytes(16)
        pw_hash = self.password_hash(pwd, salt)
        now = time.time()
        try:
            with closing(self.connect()) as db, db:
                db.execute(
                    "INSERT INTO users(id, username, display_name, salt, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
                    (user_id, uname, dname, salt, pw_hash, now),
                )
        except sqlite3.IntegrityError:
            raise ApiError(409, "USERNAME_TAKEN", "该用户名已被注册，请换一个或直接登录") from None
        return {"user_id": user_id, "username": uname, "display_name": dname}

    def authenticate(self, username: str, password: str) -> dict:
        if not isinstance(username, str) or not isinstance(password, str):
            raise ApiError(401, "LOCAL_LOGIN_FAILED", "用户名或密码不正确")
        uname = username.strip()
        rate_key = uname.casefold()
        with self.lock:
            now = time.monotonic()
            recent = [at for at in self.login_failures.get(rate_key, []) if now - at < 60]
            self.login_failures[rate_key] = recent
            if len(recent) >= 5:
                raise ApiError(429, "LOCAL_LOGIN_LIMIT", "登录尝试过于频繁，请 1 分钟后再试")
            with closing(self.connect()) as db:
                row = db.execute(
                    "SELECT id, username, display_name, salt, password_hash FROM users WHERE username=? COLLATE NOCASE",
                    (uname,),
                ).fetchone()
            if row is None or not hmac.compare_digest(self.password_hash(password, row[3]), row[4]):
                recent.append(now)
                self.login_failures[rate_key] = recent
                raise ApiError(401, "LOCAL_LOGIN_FAILED", "用户名或密码不正确")
            self.login_failures.pop(rate_key, None)
            return {"user_id": row[0], "username": row[1], "display_name": row[2] or row[1]}

    def change_password(self, user_id: str, current_password: str, new_password: str) -> None:
        new_pwd = _valid_password(new_password)
        with closing(self.connect()) as db:
            row = db.execute("SELECT salt, password_hash FROM users WHERE id=?", (user_id,)).fetchone()
        if row is None or not hmac.compare_digest(self.password_hash(current_password, row[0]), row[1]):
            raise ApiError(401, "LOCAL_LOGIN_FAILED", "当前密码不正确")
        salt = secrets.token_bytes(16)
        new_hash = self.password_hash(new_pwd, salt)
        with closing(self.connect()) as db, db:
            db.execute("UPDATE users SET salt=?, password_hash=? WHERE id=?", (salt, new_hash, user_id))
            db.execute("INSERT INTO user_activity(user_id, action, occurred_at) VALUES (?, 'password_changed', ?)",
                       (user_id, time.time()))

    def values_for_user(self, user_id: str) -> dict[str, str]:
        with closing(self.connect()) as db:
            rows = db.execute(
                "SELECT name, protected_value FROM user_preferences WHERE user_id=?",
                (user_id,),
            ).fetchall()
        return {key: self.decode_preference(user_id, key, blob) for key, blob in rows}

    def value_for_user(self, user_id: str, name: str) -> str:
        with closing(self.connect()) as db:
            row = db.execute(
                "SELECT protected_value FROM user_preferences WHERE user_id=? AND name=?",
                (user_id, name),
            ).fetchone()
        return self.decode_preference(user_id, name, row[0]) if row else ""

    def encode_preference(self, user_id: str, name: str, value: str) -> bytes:
        return windows_credential(value.encode("utf-8"))

    def decode_preference(self, user_id: str, name: str, blob: bytes) -> str:
        return windows_credential(blob, decrypt=True).decode("utf-8")

    def save_for_user(self, user_id: str, changes: dict[str, str], *, record_activity: bool = True) -> None:
        upserts = [(user_id, key, self.encode_preference(user_id, key, val)) for key, val in changes.items() if val != ""]
        deletes = [(user_id, key) for key, val in changes.items() if val == ""]
        with closing(self.connect()) as db, db:
            if upserts:
                db.executemany("INSERT OR REPLACE INTO user_preferences(user_id, name, protected_value) VALUES (?, ?, ?)", upserts)
            if deletes:
                db.executemany("DELETE FROM user_preferences WHERE user_id=? AND name=?", deletes)
            if record_activity and (upserts or deletes):
                db.execute(
                    "INSERT INTO user_activity(user_id, action, occurred_at) VALUES (?, 'settings_saved', ?)",
                    (user_id, time.time()),
                )

    def record_for_user(self, user_id: str, action: str) -> None:
        with closing(self.connect()) as db, db:
            db.execute(
                "INSERT INTO user_activity(user_id, action, occurred_at) VALUES (?, ?, ?)",
                (user_id, action, time.time()),
            )

    def recent_for_user(self, user_id: str, limit: int = 25) -> list[dict]:
        with closing(self.connect()) as db:
            rows = db.execute(
                "SELECT action, occurred_at FROM user_activity WHERE user_id=? ORDER BY id DESC LIMIT ?",
                (user_id, max(1, min(limit, 100))),
            ).fetchall()
        return [{"action": action, "occurred_at": at} for action, at in rows]
