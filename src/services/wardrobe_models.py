"""Five display categories with lossless legacy aliases and deterministic outfit validation."""
from src.api.contracts import ApiError

CATEGORIES = [("dress", "连衣裙"), ("outerwear", "外套"), ("top", "上装"),
              ("bottom", "下装"), ("shoes", "鞋")]
ALIASES = {key: key for key, _ in CATEGORIES} | {label: key for key, label in CATEGORIES} | {"上衣": "top", "鞋履": "shoes"}
LEGACY = {"dress": "连衣裙", "outerwear": "外套", "top": "上衣", "bottom": "下装", "shoes": "鞋履"}
TAG_KINDS = {"season", "style", "occasion", "color", "material", "custom"}


def category(value):
    return ALIASES.get(value, "legacy") if isinstance(value, str) else "legacy"


def nonempty(value, field="名称", limit=120):
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > limit:
        raise ApiError(422, "INVALID_TEXT", f"{field}不能为空且不得超过 {limit} 字")
    return value.strip()


def check_revision(entity: dict, expected):
    if not isinstance(expected, int) or isinstance(expected, bool) or expected != entity.get("revision", 1):
        raise ApiError(409, "REVISION_CONFLICT", "内容已被其他操作修改，请刷新后重试", {"revision": entity.get("revision", 1)})


def empty_slots():
    return {key: None for key, _ in CATEGORIES}


def validate_slots(slots, items):
    if not isinstance(slots, dict) or set(slots) - set(empty_slots()):
        raise ApiError(422, "INVALID_SLOTS", "搭配包含未知槽位")
    result = empty_slots() | slots
    if result["dress"] and (result["top"] or result["bottom"]):
        raise ApiError(422, "OUTFIT_CONFLICT", "连衣裙与上装/下装不能同时选择")
    seen = set()
    for key, _ in CATEGORIES:
        val = result[key]
        if val is not None and not isinstance(val, str):
            raise ApiError(422, "INVALID_SLOTS", "单品槽位只能使用服装 ID 或空值")
        if val == "":
            raise ApiError(422, "INVALID_SLOTS", "空槽位请使用 null，不使用空 ID")
        if val:
            if val in seen:
                raise ApiError(422, "DUPLICATE_OUTFIT_ITEM", "同一件服装不能重复出现在搭配中")
            item = next((row for row in items if row.get("id") == val), None)
            if item is None or category(item.get("category")) != key:
                raise ApiError(422, "INVALID_OUTFIT_ITEM", "服装不存在或与槽位分类不符")
            seen.add(val)
    return result


def piece_ids(slots):
    return [slots[key] for key, _ in CATEGORIES if slots.get(key)]
