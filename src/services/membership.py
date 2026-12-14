"""Optional hosted pilot. Credits are operator-issued usage limits, never currency."""
import re
import sqlite3
import time
from contextlib import contextmanager
from src.api.contracts import ApiError
from src.services.local_vault import UserVaultView


class Membership:
    @classmethod
    def open_ledger(cls, root):
        if not (root / "memberships.sqlite3").is_file():
            raise ValueError("Not a hosted pilot")
        instance = cls.__new__(cls)
        instance.path = root / "memberships.sqlite3"
        return instance

    def __init__(self, root, keys):
        vidu, model = keys
        if not all(isinstance(s, str) and s.strip() for s in keys):
            raise ValueError("Both hosted keys are required")
        self._services = {"VIDU_API_KEY":vidu.strip(), "LLM_API_KEY":model.strip(),
                          "VIDU_HOST":"api.vidu.cn", "LLM_API_BASE":"https://api.deepseek.com/v1",
                          "LLM_MODEL":"deepseek-flash"}
        self.path = root / "memberships.sqlite3"
        with self._transaction() as db:
            db.execute("""CREATE TABLE IF NOT EXISTS account (
                uid TEXT PRIMARY KEY, points INTEGER NOT NULL CHECK(points>=0), until INTEGER NOT NULL)""")
            db.execute("""CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY, uid TEXT NOT NULL, at INTEGER NOT NULL,
                kind TEXT NOT NULL, points INTEGER NOT NULL, ref TEXT UNIQUE, days INTEGER)""")
            db.execute("CREATE INDEX IF NOT EXISTS member_history ON events(uid,id)")

    @contextmanager
    def _transaction(self):
        db = sqlite3.connect(self.path, timeout=5)
        try:
            db.row_factory = sqlite3.Row
            with db:
                db.execute("BEGIN IMMEDIATE")
                yield db
        except sqlite3.Error:
            raise ApiError(503,"MEMBERSHIP_BUSY","额度服务暂不可用，请稍后核对") from None
        finally:
            db.close()

    def grant(self, uid, points, days, ref):
        if (type(points) is not int or not 1 <= points <= 100000 or type(days) is not int
                or not 1 <= days <= 366 or not re.fullmatch(r"[a-zA-Z0-9_-]{8,80}",ref)):
            raise ValueError("Provide positive points, 1 to 366 days, and a unique grant reference")
        now = int(time.time())
        with self._transaction() as db:
            old = db.execute("SELECT uid,points,days FROM events WHERE ref=?",(ref,)).fetchone()
            if old:
                if tuple(old) != (uid,points,days):
                    raise ValueError("Reference already used for a different grant")
                return
            row = db.execute("SELECT * FROM account WHERE uid=?",(uid,)).fetchone()
            carry = row["points"] if row and row["until"]>now else 0
            until = max(row["until"] if row else 0,now+days*86400)
            db.execute("INSERT OR REPLACE INTO account VALUES(?,?,?)",(uid,carry+points,until))
            db.execute("INSERT INTO events(uid,at,kind,points,ref,days) VALUES(?,?,'grant',?,?,?)",
                       (uid,now,points,ref,days))

    def spend(self, uid, kind, duration=0):
        if kind not in {"model","vidu"} or (kind=="vidu" and not 10<=duration<=300):
            raise ValueError("Unsupported usage")
        cost = 1 if kind=="model" else (duration+29)//30
        now = int(time.time())
        with self._transaction() as db:
            changed = db.execute("UPDATE account SET points=points-? WHERE uid=? AND points>=? AND until>?",
                                 (cost,uid,cost,now))
            if not changed.rowcount:
                raise ApiError(403,"HOSTED_QUOTA","会员已过期或积分不足，未发起服务请求。请查看设置中的平台额度")
            db.execute("INSERT INTO events(uid,at,kind,points) VALUES(?,?,?,?)",(uid,now,kind,-cost))

    def status(self, uid):
        with self._transaction() as db:
            row = db.execute("SELECT * FROM account WHERE uid=?",(uid,)).fetchone()
            recent = db.execute("SELECT at,kind,points FROM events WHERE uid=? ORDER BY id DESC LIMIT 15",
                                (uid,)).fetchall()
        active = bool(row and row["until"]>time.time())
        return {"active":active, "points":row["points"] if active else 0, "until":row["until"] if row else None,
                "recent":[dict(r) for r in recent]}

    def view(self, vault, uid):
        return HostedView(vault, uid, self)


class HostedView(UserVaultView):
    preferences = frozenset({"DEFAULT_MIRRORED","DEFAULT_TRIAL_DURATION"})

    def __init__(self, vault, uid, membership):
        super().__init__(vault, uid)
        self.membership = membership

    def values(self):
        return {k:v for k,v in super().values().items() if k in self.preferences} | self.membership._services

    def value(self, name):
        # Provider keys are not user-saved values and cannot be revealed.
        return super().value(name) if name in self.preferences else ""

    def save(self, changes):
        if not set(changes) <= self.preferences:
            raise ApiError(403,"HOSTED_LOCKED","平台模式由运营方统一配置服务")
        super().save(changes)

    def claim_model(self):
        self.membership.spend(self.user_id, "model")

    def claim_trial(self, duration):
        self.membership.spend(self.user_id,"vidu",duration)
