"""Reviewed fitting queues and wear history belong to a single wardrobe."""
import base64
import binascii
import io
import re
import sqlite3
import time
import uuid
from pathlib import Path

from PIL import Image, ImageOps, UnidentifiedImageError

from src.api.contracts import ApiError
from src.services.local_store import JsonGroup
from src.services.wardrobe_models import (category, check_revision, nonempty, piece_ids, validate_slots)


def validate_look(state, slots, versions):
    slots = validate_slots(slots, state["items"])
    ids = piece_ids(slots)
    if not ids:
        raise ApiError(422, "EMPTY_LOOK", "请至少选一件服装")
    by_id = {row["id"]: row for row in state["items"]}
    rows = [by_id[key] for key in ids]
    if {x["id"]: x.get("revision", 1) for x in rows} != versions:
        raise ApiError(409, "GARMENTS_CHANGED", "衣物信息已变化，请刷新并重新选择")
    return slots, rows


def owned(rows):
    return [row for row in rows if category(row.get("category")) != "legacy" and not row.get("shopping_candidate")]


class Looks:
    def __init__(self, ws):
        self.catalog = ws.catalog
        self.group = JsonGroup(ws.root, {"book": ("looks.json", {"revision": 1, "queue": [], "calendar": []})},
                               ".looks_transaction.json")

    def get(self):
        with self.catalog.group.lock:
            book = self.group.snapshot()["book"]
            state = self.catalog.snapshot()
            for look in book["queue"]:
                try:
                    validate_look(state, look["slots"], look["versions"])
                    look["stale"] = False
                except ApiError:
                    look["stale"] = True
            return book

    @staticmethod
    def _review(state, spec, calendar):
        slots, rows = validate_look(state, spec.slots, spec.versions)
        if calendar and any(row.get("shopping_candidate") for row in rows):
            raise ApiError(422, "NOT_OWNED", "待购衣物可以试搭，确认购入后再记入穿搭日历")
        return {"name": nonempty(spec.name), "versions": spec.versions, "slots": slots,
                "names": [row["name"] for row in rows]}

    def plan(self, spec):
        days = {d.day.isoformat() for d in spec.days}
        if len(days) != len(spec.days):
            raise ApiError(422, "DUPLICATE_DAY", "批量安排时每个日期只能选一套")
        with self.catalog.group.lock:
            state = self.catalog.snapshot()

            def update(data):
                book = data["book"]
                check_revision(book, spec.expected_revision)
                entries = book["calendar"]
                if len(entries) + len(days) > 3000:
                    raise ApiError(409, "CALENDAR_LIMIT", "日历记录已达上限，请先整理")
                if days.intersection(row["day"] for row in entries):
                    raise ApiError(409, "DAY_BOOKED", "有日期已经安排，请重新查看行程")
                for day in spec.days:
                    row = self._review(state, day, True)
                    row.update(id="d_"+uuid.uuid4().hex, day=day.day.isoformat(), worn=False,
                               rating=0, note=day.note.strip())
                    entries.append(row)
                entries.sort(key=lambda entry: entry["day"], reverse=True)
                book["revision"] += 1

            self.group.transact(update)
            return self.get()

    def save(self, spec, calendar=False):
        with self.catalog.group.lock:
            record = self._review(self.catalog.snapshot(), spec, calendar)
            slots = record["slots"]

            def update(data):
                book = data["book"]
                check_revision(book, spec.expected_revision)
                if calendar:
                    entries = book["calendar"]
                    record.update(day=spec.day.isoformat(), worn=spec.worn, note=spec.note.strip(),
                                  rating=spec.rating, id=spec.id or "d_"+uuid.uuid4().hex)
                    if spec.id:
                        old = self._entry(entries, spec.id)
                        entries.remove(old)
                    if len(entries) >= 3000:
                        raise ApiError(409, "CALENDAR_LIMIT", "日历记录已达上限，请先整理")
                    entries.append(record)
                    entries.sort(key=lambda entry: entry["day"], reverse=True)
                else:
                    if any(row["slots"] == slots and row["versions"] == spec.versions for row in book["queue"]):
                        raise ApiError(409, "ALREADY_QUEUED", "这套搭配已在清单中")
                    if len(book["queue"]) >= 20:
                        raise ApiError(409, "QUEUE_LIMIT", "试衣清单最多 20 套，请先移除不需要的搭配")
                    book["queue"].append(dict(record, id="q_"+uuid.uuid4().hex))
                book["revision"] += 1

            self.group.transact(update)
            return self.get()

    @staticmethod
    def _entry(entries, key):
        row = next((x for x in entries if x["id"] == key), None)
        if not row:
            raise ApiError(404, "LOOK_MISSING", "搭配已移除，请刷新")
        return row

    def remove(self, spec):
        def change(data):
            book = data["book"]
            check_revision(book, spec.expected_revision)
            entries = book[spec.kind]
            entries.remove(self._entry(entries, spec.id))
            book["revision"] += 1

        self.group.transact(change)
        return self.get()

    def apply(self, key, spec):
        # Catalog and looks transactions share the same per-workspace RLock.
        with self.catalog.group.lock:
            book = self.group.snapshot()["book"]
            check_revision(book, spec.expected_revision)
            look = self._entry(book["queue"], key)
            slots, _ = validate_look(self.catalog.snapshot(), look["slots"], look["versions"])
            return self.catalog.save_draft(slots, spec.draft_revision)


def clean_frame(uri, side=1280):
    if len(uri) > 3_200_000:
        raise ApiError(413, "FRAME_TOO_LARGE", "图片过大，请缩小后再试")
    try:
        prefix, payload = uri.split(",", 1)
        expected = {"data:image/jpeg;base64": "JPEG", "data:image/png;base64": "PNG",
                    "data:image/webp;base64": "WEBP"}.get(prefix)
        if not expected:
            raise ValueError
        raw = base64.b64decode(payload, validate=True)
        with Image.open(io.BytesIO(raw)) as image:
            if (image.format != expected or max(image.size) > 4096 or image.width * image.height > 6_000_000
                    or getattr(image, "n_frames", 1) != 1):
                raise ValueError
            image.thumbnail((side, side))
            image = ImageOps.exif_transpose(image).convert("RGB")
            out = io.BytesIO()
            image.save(out, "JPEG", quality=87)
            return out.getvalue()
    except (OSError, ValueError, SyntaxError, binascii.Error, UnidentifiedImageError, Image.DecompressionBombError):
        raise ApiError(422, "INVALID_FRAME", "图片无法读取，请换一张清晰的单帧图片") from None


class Gallery:
    """Explicit opt-in snapshots. Metadata listings never include private pixels."""
    def __init__(self, root: Path):
        self.root = root
        self.path = root / "look_photos.sqlite3"

    def run(self, action, key=None, spec=None):
        if self.path.is_symlink() or not self.path.resolve().is_relative_to(self.root):
            raise ApiError(503, "INVALID_STORAGE", "图片存储目录无效")
        if action == "save":
            if not spec.approved:
                raise ApiError(403, "PHOTO_CONSENT", "请先确认保存至账号")
            raw = clean_frame(spec.image)
            name = nonempty(spec.name)
        if not self.path.exists() and action == "list":
            return []
        if key is not None and not re.fullmatch("p_[a-f0-9]{32}", key):
            raise ApiError(404, "PHOTO_MISSING", "照片不存在")
        db = sqlite3.connect(self.path, timeout=4)
        try:
            db.row_factory = sqlite3.Row
            db.execute("CREATE TABLE IF NOT EXISTS photos(id TEXT PRIMARY KEY, name TEXT, source TEXT, created_at INTEGER, data BLOB)")
            with db:
                if action == "list":
                    return [dict(row) for row in db.execute("SELECT id,name,source,created_at FROM photos ORDER BY rowid DESC")]
                if action == "save":
                    db.execute("BEGIN IMMEDIATE")
                    if db.execute("SELECT COUNT(*) FROM photos").fetchone()[0] >= 30:
                        raise ApiError(409, "PHOTO_LIMIT", "最多保存 30 张照片，请先导出并整理")
                    item = dict(id="p_"+uuid.uuid4().hex, name=name, source=spec.source, created_at=int(time.time()))
                    db.execute("INSERT INTO photos VALUES (?,?,?,?,?)", (*item.values(), raw))
                    return item
                if action == "delete":
                    if db.execute("DELETE FROM photos WHERE id=?", (key,)).rowcount:
                        return {"removed": True}
                else:
                    row = db.execute("SELECT data FROM photos WHERE id=?", (key,)).fetchone()
                    if row:
                        return row[0]
                raise ApiError(404, "PHOTO_MISSING", "照片已删除或不存在")
        finally:
            db.close()
