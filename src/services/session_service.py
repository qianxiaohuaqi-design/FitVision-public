"""Durable local observations. Browser acknowledgements never prove cloud billing stopped."""
import sqlite3
import time
import uuid
import json
import math
from contextlib import contextmanager, closing
from pathlib import Path


class SessionService:
    # Allow clock skew and provider cleanup after the latest possible authenticated dial.
    DURATION_RECOVERY_GRACE_SECONDS = 60
    def __init__(self, path: Path):
        self.path = path
        path.parent.mkdir(parents=True, exist_ok=True)
        with self._connect() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS sessions (
                id TEXT PRIMARY KEY, provider TEXT NOT NULL, status TEXT NOT NULL,
                created_at REAL NOT NULL, updated_at REAL NOT NULL,
                token_attempted INTEGER NOT NULL DEFAULT 0)""")
            columns = {row[1] for row in db.execute("PRAGMA table_info(sessions)")}
            additions = (("permission_json", "TEXT"), ("token_released", "INTEGER"),
                         ("credential_fingerprint", "TEXT"), ("token_expires_at", "REAL"),
                         ("recovery_json", "TEXT"), ("remote_checked_at", "REAL"))
            if any(name not in columns for name, _ in additions):
                # SQLite's backup API includes committed WAL contents as well.
                if db.execute("SELECT 1 FROM sessions LIMIT 1").fetchone():
                    backup_path = path.with_name(path.name + f".before-recovery-{time.time_ns()}.sqlite3")
                    with closing(sqlite3.connect(backup_path)) as backup:
                        db.backup(backup)
            db.execute("BEGIN IMMEDIATE")
            columns = {row[1] for row in db.execute("PRAGMA table_info(sessions)")}
            for name, kind in additions:
                if name not in columns:
                    db.execute(f"ALTER TABLE sessions ADD COLUMN {name} {kind}")
            db.execute("""UPDATE sessions SET status=CASE WHEN token_released=0
                AND NOT (provider='vidu_stream' AND credential_fingerprint IS NOT NULL)
                THEN 'not_started' ELSE 'uncertain' END, updated_at=?
                WHERE status NOT IN ('stopped', 'not_started')""", (time.time(),))

    @contextmanager
    def _connect(self):
        db = sqlite3.connect(self.path, timeout=5)
        try:
            with db:
                yield db
        finally:
            db.close()

    def create(self, provider: str, permission: dict | None = None) -> dict:
        if not isinstance(provider, str) or provider not in {"decart_lucy", "vidu_stream", "mock_realtime"}:
            raise ValueError("provider unavailable")
        sid, now = uuid.uuid4().hex, time.time()
        with self._connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if provider != "mock_realtime" and db.execute(
                "SELECT 1 FROM sessions WHERE provider != 'mock_realtime' AND status NOT IN ('stopped', 'not_started') LIMIT 1"
            ).fetchone():
                raise ValueError("previous cloud session unresolved")
            db.execute("""INSERT INTO sessions
                (id,provider,status,created_at,updated_at,token_attempted,permission_json,token_released)
                VALUES (?, ?, 'connecting', ?, ?, 0, ?, ?)""",
                (sid, provider, now, now, json.dumps(permission) if permission else None, 0 if permission else None))
        return self.get(sid)

    def get(self, sid: str) -> dict:
        with self._connect() as db:
            row = db.execute("""SELECT id, provider, status, created_at, updated_at,
                token_expires_at, remote_checked_at, recovery_json FROM sessions WHERE id=?""", (sid,)).fetchone()
        if row is None:
            raise KeyError(sid)
        recovery = json.loads(row[7]) if row[7] else {}
        next_check = (row[4] + 2) if row[1] == "vidu_stream" else (row[5] + 10 if row[5] else None)
        return dict(zip(("id", "provider", "status", "created_at", "updated_at"), row[:5])) | {
            "remote_confirmed": row[6] is not None,
            "remote_checked_at": row[6], "next_check_at": next_check,
            "recovery_reason": recovery.get("reason"), "last_check": recovery or None,
            "billing_status": "not_applicable" if row[1] == "mock_realtime" else "not_started" if row[2] == "not_started" else "unknown",
        }

    def permission(self, sid):
        with self._connect() as db:
            row = db.execute("SELECT permission_json,token_attempted FROM sessions WHERE id=?", (sid,)).fetchone()
        if not row or not row[0]:
            return None
        return json.loads(row[0]) | {"used": bool(row[1])}

    def save_permission(self, sid, permission):
        with self._connect() as db:
            db.execute("UPDATE sessions SET permission_json=? WHERE id=?", (json.dumps(permission), sid))

    def unresolved(self):
        with self._connect() as db:
            ids = [row[0] for row in db.execute("""SELECT id FROM sessions
                WHERE provider!='mock_realtime' AND status NOT IN ('stopped','not_started') ORDER BY created_at""")]
        return [self.get(sid) for sid in ids]

    def delivery(self, sid):
        with self._connect() as db:
            row = db.execute("SELECT token_released,credential_fingerprint,token_expires_at FROM sessions WHERE id=?", (sid,)).fetchone()
        if not row:
            raise KeyError(sid)
        return {"released": row[0], "fingerprint": row[1], "expires_at": row[2]}

    def record_delivery(self, sid, fingerprint, expires_at, *, max_ttl=330):
        if (not isinstance(fingerprint, str) or len(fingerprint) != 64
                or not isinstance(expires_at, (int, float)) or not math.isfinite(expires_at)
                or not time.time() < expires_at <= time.time() + max_ttl):
            raise ValueError("invalid issuance evidence")
        with self._connect() as db:
            changed = db.execute("""UPDATE sessions SET token_released=1,credential_fingerprint=?,
                token_expires_at=?,updated_at=? WHERE id=? AND status='connecting'
                AND token_attempted=1 AND (token_released IS NULL OR token_released=0)""",
                (fingerprint, expires_at, time.time(), sid)).rowcount
            if changed != 1:
                raise ValueError("session cancelled or token delivered")

    def record_vidu_room(self, sid, permission, fingerprint, expires_at):
        """Remember a successfully created room even when cancellation prevented RTC delivery."""
        if (not isinstance(fingerprint, str) or len(fingerprint) != 64
                or not time.time() < expires_at <= time.time() + 172800):
            raise ValueError("invalid Vidu room evidence")
        with self._connect() as db:
            changed = db.execute("""UPDATE sessions SET
                token_released=CASE WHEN status='connecting' THEN 1 ELSE 0 END,
                status=CASE WHEN status='connecting' THEN status ELSE 'not_started' END,
                permission_json=?,credential_fingerprint=?,token_expires_at=?,updated_at=?
                WHERE id=? AND provider='vidu_stream' AND token_attempted=1
                AND status IN ('connecting','uncertain') AND credential_fingerprint IS NULL""",
                (json.dumps(permission), fingerprint, expires_at, time.time(), sid)).rowcount
            if changed != 1:
                raise ValueError("Vidu room evidence cannot be recorded")
            return bool(db.execute("SELECT token_released FROM sessions WHERE id=?", (sid,)).fetchone()[0])

    def record_check(self, sid, reason, active=None, *, fingerprint=None):
        now = time.time()
        evidence = json.dumps({"reason": reason, "active": active, "checked_at": now})
        expiry_guard = 10
        if reason == "provider_duration_elapsed":
            duration = (self.permission(sid) or {}).get("max_session_duration")
            if type(duration) is not int or not 10 <= duration <= 300:
                raise ValueError("missing verified duration")
            expiry_guard = duration + self.DURATION_RECOVERY_GRACE_SECONDS
        with self._connect() as db:
            if reason == "vidu_ended":
                changed = db.execute("""UPDATE sessions SET status='stopped',remote_checked_at=?,
                    recovery_json=?,updated_at=? WHERE id=? AND provider='vidu_stream'
                    AND credential_fingerprint=?
                    AND status NOT IN ('stopped','not_started')""",
                    (now, evidence, now, sid, fingerprint)).rowcount
                if changed != 1:
                    raise ValueError("recovery evidence no longer matches")
            elif reason in {"provider_zero", "provider_duration_elapsed"}:
                changed = db.execute("""UPDATE sessions SET status='stopped',remote_checked_at=?,
                    recovery_json=?,updated_at=? WHERE id=? AND token_released=1
                    AND credential_fingerprint=? AND token_expires_at+?<=?
                    AND status NOT IN ('stopped','not_started')""",
                    (now if reason == "provider_zero" else None, evidence, now, sid, fingerprint, expiry_guard, now)).rowcount
                if changed != 1:
                    raise ValueError("recovery evidence no longer matches")
            else:
                db.execute("UPDATE sessions SET recovery_json=? WHERE id=?", (evidence, sid))
        return self.get(sid)

    def token_failed(self, sid: str) -> dict:
        # No credential was delivered to a browser; this record never authorised a dial.
        with self._connect() as db:
            db.execute("""UPDATE sessions SET status='not_started', updated_at=? WHERE id=?
                AND ((token_released=0 AND credential_fingerprint IS NULL AND status NOT IN ('stopped','not_started'))
                OR (token_released IS NULL AND status='connecting'))""", (time.time(), sid))
        return self.get(sid)

    def claim_token(self, sid: str, provider: str) -> None:
        self.get(sid)
        with self._connect() as db:
            changed = db.execute("""UPDATE sessions SET token_attempted=1, updated_at=?
                WHERE id=? AND provider=? AND status='connecting' AND token_attempted=0""", (time.time(), sid, provider)).rowcount
            if changed != 1:
                raise ValueError("token already attempted or session inactive")

    def observe(self, sid: str, status: str) -> dict:
        if not isinstance(status, str) or status not in {"awaiting_frame", "running"}:
            raise ValueError("invalid observation")
        current = self.get(sid)
        if status == "awaiting_frame" and current["status"] == "running":
            return current
        with self._connect() as db:
            changed = db.execute("""UPDATE sessions SET status=?, updated_at=? WHERE id=?
                AND status IN ('connecting', 'awaiting_frame', 'running')
                AND (? != 'awaiting_frame' OR status != 'running')""", (status, time.time(), sid, status)).rowcount
            if changed != 1:
                if status == "awaiting_frame" and self.get(sid)["status"] == "running":
                    return self.get(sid)
                raise ValueError("session already stopping or uncertain")
        return self.get(sid)

    def stop(self, sid: str, local_disconnected: bool = False) -> dict:
        session = self.get(sid)
        if session["status"] in {"not_started", "stopped"}:
            return session
        status = "stopped" if session["provider"] == "mock_realtime" and local_disconnected else "uncertain"
        with self._connect() as db:
            db.execute("UPDATE sessions SET status=?, updated_at=? WHERE id=? AND status NOT IN ('stopped', 'not_started')", (status, time.time(), sid))
        return self.get(sid)
