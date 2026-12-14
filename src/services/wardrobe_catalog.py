"""Versioned local wardrobe operations over the existing JSON; no cloud side effects."""
import copy
import hashlib
import json
import time
import uuid
from pathlib import Path
from src.api.contracts import ApiError
from src.services.local_store import JsonGroup, atomic_bytes
from src.services.wardrobe_models import (
    CATEGORIES, LEGACY, TAG_KINDS, category, nonempty, check_revision,
    empty_slots, validate_slots, piece_ids,
)
from src.services.image_assets import MAX_BYTES, checked_image, checked_rgba, png_bytes
from src.services.intake_profile import PROFILE_FIELDS, clean_details, clean_tags, register_tags


class WardrobeCatalog:
    def __init__(self, wardrobe, *, max_items=None):
        self.wardrobe = wardrobe
        self.root = wardrobe.json_path.parent
        self.assets = wardrobe.assets_dir
        self.max_items = max_items
        wardrobe.catalog = self
        self.group = JsonGroup(self.root, {
            "items": (wardrobe.json_path.name, []),
            "meta": ("wardrobe_meta.json", {"revision": 1, "tags": [], "draft": {"revision": 1, "slots": empty_slots()}, "requests": {}}),
        }, ".wardrobe_transaction.json")

    def _prepare(self, state):
        items, meta = state["items"], state["meta"]
        if (not isinstance(items, list) or not all(isinstance(x, dict) and isinstance(x.get("id"), str) for x in items)
                or len({x["id"] for x in items}) != len(items) or not isinstance(meta, dict)):
            raise ApiError(503, "INVALID_LOCAL_DATA", "衣橱数据结构或 ID 无效，未覆盖原资料")
        meta.setdefault("revision", 1)
        meta.setdefault("tags", [])
        meta.setdefault("draft", {"revision": 1, "slots": empty_slots()})
        raw_slots = meta["draft"].get("slots") if isinstance(meta["draft"], dict) else {}
        if isinstance(raw_slots, dict):
            meta["draft"]["slots"] = {key: raw_slots.get(key) if isinstance(raw_slots.get(key), str) else None for key, _ in CATEGORIES}
        meta.setdefault("requests", {})
        # Derived stable tag IDs let old free-text tags appear without rewriting on GET.
        names = {t["name"].casefold(): t for t in meta["tags"]}
        for item in items:
            for name in item.get("tags", []):
                if isinstance(name, str) and name.strip() and name.strip().casefold() not in names:
                    clean = name.strip()
                    tag = {"id": "legacy_" + hashlib.sha256(clean.casefold().encode()).hexdigest()[:24],
                           "name": clean, "kind": "custom", "revision": 1}
                    meta["tags"].append(tag)
                    names[clean.casefold()] = tag
        return state

    def snapshot(self):
        return self._prepare(self.group.snapshot())

    def _item(self, state, item_id):
        item = next((x for x in state["items"] if x.get("id") == item_id), None)
        if item is None:
            raise ApiError(404, "ITEM_NOT_FOUND", "服装不存在")
        return item

    def _dto(self, item, meta):
        result = {k: copy.deepcopy(item[k]) for k in ("id", "name", "description", "favorite", "created_at", "updated_at") if k in item}
        result.update({k: copy.deepcopy(item[k]) for k in PROFILE_FIELDS if k in item})
        if item.get("shopping_candidate") is True:
            result["shopping_candidate"] = True
        result.update(category=category(item.get("category")), legacy_category=item.get("category"),
                      revision=item.get("revision", 1), favorite=bool(item.get("favorite", False)),
                      tag_ids=[t["id"] for t in meta["tags"] if t["name"] in item.get("tags", [])],
                      image_url=f"/api/v2/wardrobe/items/{item['id']}/image",
                      tryon_capability="candidate")
        return result

    def _change(self, callback, *, request_key=None, fingerprint=None):
        if request_key is not None and (not isinstance(request_key, str) or not 8 <= len(request_key) <= 128):
            raise ApiError(422, "INVALID_IDEMPOTENCY_KEY", "幂等标识需为 8–128 字符")
        def change(state):
            self._prepare(state)
            requests = state["meta"]["requests"]
            if request_key in requests:
                saved = requests[request_key]
                if saved["fingerprint"] != fingerprint:
                    raise ApiError(409, "IDEMPOTENCY_CONFLICT", "同一幂等标识不能用于不同内容")
                return saved["result"]
            result = callback(state)
            state["meta"]["revision"] += 1
            if request_key:
                requests[request_key] = {"fingerprint": fingerprint, "result": copy.deepcopy(result)}
                while len(requests) > 256:
                    del requests[next(iter(requests))]
            return result
        result = self.group.transact(change)
        # Keep NiceGUI's instance in step with the same canonical JSON.
        self.wardrobe.items = copy.deepcopy(self.group.snapshot()["items"])
        return result

    def list_items(self, *, category_key=None, favorite=False, tag_id=None, search="", page=1, page_size=30):
        state = self.snapshot()
        rows = [x for x in state["items"] if x.get("category") != "套装"]
        if category_key:
            rows = [x for x in rows if category(x.get("category")) == category_key]
        if favorite:
            rows = [x for x in rows if x.get("favorite")]
        if tag_id:
            tag = next((t for t in state["meta"]["tags"] if t["id"] == tag_id), None)
            rows = [x for x in rows if tag and tag["name"] in x.get("tags", [])]
        if search:
            rows = [x for x in rows if search.casefold() in (str(x.get("name", "")) + " " + " ".join(x.get("tags", []))).casefold()]
        if not isinstance(page, int) or not isinstance(page_size, int) or page < 1 or not 1 <= page_size <= 100:
            raise ApiError(422, "INVALID_PAGE", "分页参数无效")
        return {"items": [self._dto(x, state["meta"]) for x in rows[(page-1)*page_size:page*page_size]],
                "total": len(rows), "page": page, "page_size": page_size, "revision": state["meta"]["revision"]}

    def item(self, item_id):
        state = self.snapshot()
        item = self._item(state, item_id)
        if item.get("category") == "套装":
            raise ApiError(404, "ITEM_NOT_FOUND", "服装不存在")
        return self._dto(item, state["meta"])

    def categories(self):
        state = self.snapshot()
        return [{"id": key, "label": label, "count": sum(category(x.get("category")) == key for x in state["items"]),
                 "tryon_capability": "candidate"} for key, label in CATEGORIES]

    def import_item(self, name, category_key, raw, filename, mime, request_key=None, *, details=None, tags=None):
        name = nonempty(name)
        if category_key not in LEGACY:
            raise ApiError(422, "INVALID_CATEGORY", "请选择五类服装之一")
        profile = clean_details(details if details is not None else {})
        labels = clean_tags(tags if tags is not None else [])
        image = checked_image(raw, filename, mime)
        identity = [name, category_key]
        if profile or labels:
            identity.extend((profile, labels))
        fingerprint = hashlib.sha256(json.dumps(identity, sort_keys=True).encode() + image).hexdigest()
        token = uuid.uuid4().hex
        if self.assets.is_symlink() or self.assets.resolve() != self.assets.absolute():
            raise ApiError(503, "UNSAFE_STORAGE_PATH", "资源目录包含链接，已停止写入")
        self.assets.mkdir(parents=True, exist_ok=True)
        target = self.assets / f"garment_{token}.png"
        if not target.resolve().is_relative_to(self.assets.resolve()):
            raise ApiError(503, "UNSAFE_STORAGE_PATH", "资源目录无效")
        atomic_bytes(target, image)
        try:
            def insert(state):
                if self.max_items is not None and len(state["items"]) >= self.max_items:
                    raise ApiError(409, "WARDROBE_LIMIT", f"此衣橱最多保存 {self.max_items} 件服装")
                item = {**profile, "id": "item_" + token, "name": name, "category": LEGACY[category_key],
                        "image_url": f"/wardrobe_assets/{target.name}", "tags": register_tags(state["meta"], labels), "favorite": False,
                        "revision": 1, "created_at": int(time.time())}
                state["items"].append(item)
                return self._dto(item, state["meta"])
            result = self._change(insert, request_key=request_key, fingerprint=fingerprint)
            if result["id"] != "item_" + token:
                target.unlink(missing_ok=True)
            return result
        except Exception:
            if not self.group.journal.exists():
                target.unlink(missing_ok=True)
            raise

    def update_item(self, item_id, expected_revision, changes):
        if not set(changes) <= PROFILE_FIELDS | {"name", "category", "favorite", "tag_ids", "description"}:
            raise ApiError(422, "UNKNOWN_ITEM_FIELD", "不能修改未知服装字段")
        def update(state):
            item = self._item(state, item_id)
            check_revision(item, expected_revision)
            profile = clean_details({k: changes[k] for k in PROFILE_FIELDS if k in changes})
            if item.get("shopping_candidate"):
                # Old forms echo the selected category and blank profile defaults.
                # Only the wishlist purchase transaction may change these values.
                fixed = {"price": item.get("price"), "purchased_on": item.get("purchased_on") or ""}
                if (any(profile.get(key, previous) != previous for key, previous in fixed.items())
                        or ("category" in changes and changes["category"] != category(item.get("category")))):
                    raise ApiError(409, "CANDIDATE_PURCHASE_REQUIRED",
                                   "待购单品请先从心愿单确认购入，再修改分类、实付价和购入日期")
                for key in fixed:
                    profile.pop(key, None)
            item.update(profile)
            if "name" in changes:
                item["name"] = nonempty(changes["name"])
            if "category" in changes:
                if changes["category"] not in LEGACY:
                    raise ApiError(422, "INVALID_CATEGORY", "分类无效")
                if changes["category"] != category(item.get("category")) and self.references(state, item_id):
                    raise ApiError(409, "ITEM_REFERENCED", "先从套装或草稿移除该服装，再修改分类")
                item["category"] = LEGACY[changes["category"]]
            if "favorite" in changes:
                if not isinstance(changes["favorite"], bool):
                    raise ApiError(422, "INVALID_FAVORITE", "收藏值需为布尔值")
                item["favorite"] = changes["favorite"]
            if "description" in changes:
                if not isinstance(changes["description"], str) or len(changes["description"]) > 4000:
                    raise ApiError(422, "INVALID_DESCRIPTION", "描述过长或无效")
                item["description"] = changes["description"]
            if "tag_ids" in changes:
                ids = changes["tag_ids"]
                available = {t["id"]: t["name"] for t in state["meta"]["tags"]}
                if not isinstance(ids, list) or any(not isinstance(i, str) or i not in available for i in ids):
                    raise ApiError(422, "INVALID_TAG", "标签不存在")
                item["tags"] = list(dict.fromkeys(available[i] for i in ids))
            item["revision"] = item.get("revision", 1) + 1
            item["updated_at"] = int(time.time())
            return self._dto(item, state["meta"])
        return self._change(update)

    def references(self, state, item_id):
        refs = [x["id"] for x in state["items"] if x.get("category") == "套装" and item_id in x.get("pieces", [])]
        draft = state["meta"]["draft"]["slots"]
        if item_id in piece_ids(draft):
            refs.append("draft")
        return refs

    def delete_item(self, item_id, expected_revision, detach=False):
        def remove(state):
            item = self._item(state, item_id)
            check_revision(item, expected_revision)
            refs = self.references(state, item_id)
            if refs and not detach:
                raise ApiError(409, "ITEM_REFERENCED", "该服装仍被套装/草稿引用，请确认移除关联", {"references": refs})
            for suit in state["items"]:
                if suit.get("category") == "套装" and item_id in suit.get("pieces", []):
                    suit["pieces"] = [i for i in suit["pieces"] if i != item_id]
                    suit["revision"] = suit.get("revision", 1) + 1
            draft = state["meta"]["draft"]
            for key, _ in CATEGORIES:
                if draft["slots"].get(key) == item_id:
                    draft["slots"][key] = None
            if "draft" in refs:
                draft["revision"] += 1
            state["items"] = [x for x in state["items"] if x["id"] != item_id]
            return {"id": item_id, "removed": True, "detached_references": refs,
                    "asset_retained": True}
        result = self._change(remove)
        for slot, item in list(self.wardrobe.worn_slots.items()):
            if item and item.get("id") == item_id:
                self.wardrobe.worn_slots[slot] = None
        return result

    def image_path(self, item_id):
        item = self._item(self.snapshot(), item_id)
        url = item.get("image_url", "")
        prefix = "/wardrobe_assets/"
        if not isinstance(url, str) or not url.startswith(prefix):
            raise ApiError(404, "LOCAL_IMAGE_UNAVAILABLE", "该旧条目没有可用本地图片，未请求外部资源")
        relative = url[len(prefix):]
        path = self.assets / relative
        if (self.assets.is_symlink() or self.assets.resolve() != self.assets.absolute()
                or Path(relative).name != relative or not path.resolve().is_relative_to(self.assets.resolve())
                or path.is_symlink() or not path.is_file()):
            raise ApiError(404, "LOCAL_IMAGE_UNAVAILABLE", "本地图片不存在或路径不安全")
        return path

    def tags(self):
        state = self.snapshot()
        return [t | {"count": sum(t["name"] in x.get("tags", []) for x in state["items"])} for t in state["meta"]["tags"]]

    def save_tag(self, name, kind, tag_id=None, expected_revision=None):
        name = nonempty(name, "标签", 40)
        if kind not in TAG_KINDS:
            raise ApiError(422, "INVALID_TAG_KIND", "标签类型无效")
        def save(state):
            tags = state["meta"]["tags"]
            if any(t["name"].casefold() == name.casefold() and t["id"] != tag_id for t in tags):
                raise ApiError(409, "DUPLICATE_TAG", "标签名已存在")
            if tag_id:
                tag = next((t for t in tags if t["id"] == tag_id), None)
                if tag is None:
                    raise ApiError(404, "TAG_NOT_FOUND", "标签不存在")
                check_revision(tag, expected_revision)
                old = tag["name"]
                for item in state["items"]:
                    if old in item.get("tags", []):
                        item["tags"] = [name if v == old else v for v in item["tags"]]
                        item["revision"] = item.get("revision", 1) + 1
                tag.update(name=name, kind=kind, revision=tag["revision"]+1)
            else:
                tag = {"id": "tag_" + uuid.uuid4().hex, "name": name, "kind": kind, "revision": 1}
                tags.append(tag)
            return tag
        return self._change(save)

    def tag_items(self, tag_id):
        state = self.snapshot()
        tag = next((t for t in state["meta"]["tags"] if t["id"] == tag_id), None)
        if tag is None:
            raise ApiError(404, "TAG_NOT_FOUND", "标签不存在")
        return {"tag": tag, "item_ids": [x["id"] for x in state["items"] if tag["name"] in x.get("tags", [])]}

    def assign_tag(self, tag_id, item_ids, expected_revision, expected_item_ids=None):
        if not isinstance(item_ids, list) or any(not isinstance(i, str) for i in item_ids):
            raise ApiError(422, "INVALID_ITEMS", "服装 ID 列表无效")
        def assign(state):
            tag = next((t for t in state["meta"]["tags"] if t["id"] == tag_id), None)
            if tag is None:
                raise ApiError(404, "TAG_NOT_FOUND", "标签不存在")
            check_revision(tag, expected_revision)
            current_ids = {x["id"] for x in state["items"] if tag["name"] in x.get("tags", [])}
            if expected_item_ids is not None and set(expected_item_ids) != current_ids:
                raise ApiError(409, "REVISION_CONFLICT", "标签关联已在其他入口修改，请重读核对")
            for item_id in item_ids:
                self._item(state, item_id)
            for item in state["items"]:
                old = item.get("tags", [])
                wanted = [v for v in old if v != tag["name"]]
                if item["id"] in item_ids:
                    wanted.append(tag["name"])
                if wanted != old:
                    item["tags"] = wanted
                    item["revision"] = item.get("revision", 1) + 1
            tag["revision"] += 1
            return tag
        return self._change(assign)

    def delete_tag(self, tag_id, expected_revision):
        def remove(state):
            tag = next((t for t in state["meta"]["tags"] if t["id"] == tag_id), None)
            if tag is None:
                raise ApiError(404, "TAG_NOT_FOUND", "标签不存在")
            check_revision(tag, expected_revision)
            for item in state["items"]:
                if tag["name"] in item.get("tags", []):
                    item["tags"].remove(tag["name"])
                    item["revision"] = item.get("revision", 1) + 1
            state["meta"]["tags"] = [t for t in state["meta"]["tags"] if t["id"] != tag_id]
            return {"id": tag_id, "removed": True}
        return self._change(remove)

    def _outfit(self, item, state):
        slots = empty_slots()
        unresolved = []
        for pid in item.get("pieces", []):
            piece = next((x for x in state["items"] if x["id"] == pid), None)
            key = category(piece.get("category")) if piece else "legacy"
            if key in slots and slots[key] is None:
                slots[key] = pid
            else:
                unresolved.append(pid)
        return {"id": item["id"], "name": item.get("name", ""), "description": item.get("description", ""),
                "revision": item.get("revision", 1), "slots": slots, "legacy_unresolved": unresolved}

    def outfits(self):
        state = self.snapshot()
        return [self._outfit(x, state) for x in state["items"] if x.get("category") == "套装"]

    def outfit(self, outfit_id):
        state = self.snapshot()
        item = self._item(state, outfit_id)
        if item.get("category") != "套装":
            raise ApiError(404, "OUTFIT_NOT_FOUND", "套装不存在")
        return self._outfit(item, state)

    def update_outfit_details(self, outfit_id, name, description, expected_revision):
        name = nonempty(name, "套装名称")
        if not isinstance(description, str) or len(description) > 4000:
            raise ApiError(422, "INVALID_DESCRIPTION", "描述无效")
        def update(state):
            item = self._item(state, outfit_id)
            if item.get("category") != "套装":
                raise ApiError(404, "OUTFIT_NOT_FOUND", "套装不存在")
            check_revision(item, expected_revision)
            item.update(name=name, description=description, revision=item.get("revision", 1) + 1)
            return self._outfit(item, state)
        return self._change(update)

    def save_outfit(self, name, description, slots, outfit_id=None, expected_revision=None):
        name = nonempty(name, "套装名称")
        if not isinstance(description, str) or len(description) > 4000:
            raise ApiError(422, "INVALID_DESCRIPTION", "描述无效")
        def save(state):
            validated = validate_slots(slots, state["items"])
            if not piece_ids(validated):
                raise ApiError(422, "EMPTY_OUTFIT", "套装至少选择一件服装")
            if outfit_id:
                item = self._item(state, outfit_id)
                if item.get("category") != "套装":
                    raise ApiError(404, "OUTFIT_NOT_FOUND", "套装不存在")
                check_revision(item, expected_revision)
                item["revision"] = item.get("revision", 1) + 1
            else:
                item = {"id": "outfit_" + uuid.uuid4().hex, "category": "套装", "tags": [], "revision": 1}
                state["items"].append(item)
            item.update(name=name, description=description, pieces=piece_ids(validated))
            return self._outfit(item, state)
        return self._change(save)

    def draft(self):
        return self.snapshot()["meta"]["draft"]

    @staticmethod
    def _write_draft(state, slots, expected_revision):
        draft = state["meta"]["draft"]
        check_revision(draft, expected_revision)
        draft.update(slots=validate_slots(slots, state["items"]), revision=draft["revision"]+1)
        return draft

    def save_draft(self, slots, expected_revision):
        return self._change(lambda state: self._write_draft(state, slots, expected_revision))

    def apply_outfit(self, outfit_id, expected_draft_revision, expected_outfit_revision=None):
        def apply(state):
            item = self._item(state, outfit_id)
            if item.get("category") != "套装":
                raise ApiError(404, "OUTFIT_NOT_FOUND", "套装不存在")
            if expected_outfit_revision is not None:
                check_revision(item, expected_outfit_revision)
            outfit = self._outfit(item, state)
            if outfit["legacy_unresolved"]:
                raise ApiError(422, "LEGACY_OUTFIT_UNRESOLVED", "旧套装含未知或重复分类，先编辑确认")
            return self._write_draft(state, outfit["slots"], expected_draft_revision)
        return self._change(apply)

    def legacy_add(self, item):
        """Old callbacks share the same transaction and cannot overwrite newer v2 data."""
        def insert(state):
            if not isinstance(item, dict) or not isinstance(item.get("id"), str):
                raise ApiError(422, "INVALID_ITEM", "旧版新增服装缺少有效 ID")
            if any(x["id"] == item["id"] for x in state["items"]):
                raise ApiError(409, "DUPLICATE_ITEM", "服装 ID 已存在")
            state["items"].append(copy.deepcopy(item))
            return item
        return self._change(insert)

    def image_rgba(self, item_id):
        path = self.image_path(item_id)
        if path.stat().st_size > MAX_BYTES:
            raise ApiError(413, "IMAGE_TOO_LARGE", "旧图片超过本地读取限制")
        return checked_rgba(path.read_bytes(), path.name)

    def image_bytes(self, item_id):
        with self.image_rgba(item_id) as image:
            return png_bytes(image)

    def outfit_canvas(self, slots):
        """Compose exactly the supplied top and bottom, independent of later draft edits."""
        from PIL import Image
        if not slots.get("top") or not slots.get("bottom"):
            raise ApiError(422, "COMPOSER_NEEDS_TOP_BOTTOM", "整套参考图至少需要上装与下装")
        canvas = Image.new("RGB", (768, 1024), "white")
        for item_id, box in [(slots["top"], (24, 24, 744, 500)), (slots["bottom"], (24, 524, 744, 1000))]:
            with self.image_rgba(item_id) as image:
                image.thumbnail((box[2]-box[0], box[3]-box[1]))
                x = box[0] + (box[2]-box[0]-image.width)//2
                y = box[1] + (box[3]-box[1]-image.height)//2
                canvas.paste(image, (x, y), image)
        return canvas

    def preview(self):
        """Offline top+bottom reference composition; never a generated try-on result."""
        with self.outfit_canvas(self.draft()["slots"]) as canvas:
            return png_bytes(canvas)
