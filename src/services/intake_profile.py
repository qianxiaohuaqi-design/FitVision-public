"""Small typed garment profiles. Prices are paid amounts in CNY, measurements in cm."""
import datetime
import json
import math
import uuid
from decimal import Decimal

from src.api.contracts import ApiError
from src.services.wardrobe_models import TAG_KINDS, nonempty

PROFILE_FIELDS = {"brand", "size", "location", "purchased_on", "price", "measurements"}
MEASUREMENTS = {"length", "shoulder", "chest", "waist", "hip", "sleeve", "inseam", "foot"}


def parse_form_json(value, kind):
    if value is None:
        return kind()
    try:
        if len(value) <= 4096:
            result = json.loads(value)
            if isinstance(result, kind):
                return result
    except (ValueError, RecursionError):
        pass
    raise ApiError(422, "INVALID_ITEM_DATA", "衣物档案或标签格式无效")


def clean_details(details):
    if not isinstance(details, dict) or details.keys() - PROFILE_FIELDS:
        raise ApiError(422, "INVALID_ITEM_PROFILE", "衣物档案字段无效")
    result = {}
    for field, value in details.items():
        if field == "price":
            if value is not None and (
                type(value) not in (int, float) or not 0 <= value <= 9999999.99
                or not math.isfinite(value) or Decimal(str(value)).as_tuple().exponent < -2
            ):
                raise ApiError(422, "INVALID_PRICE", "实付价格应为非负金额，最多保留两位小数")
        elif field == "measurements":
            if (not isinstance(value, dict) or value.keys() - MEASUREMENTS or
                    any(type(v) not in (int, float) or not 0 < v <= 500 for v in value.values())):
                raise ApiError(422, "INVALID_MEASUREMENTS", "成衣尺寸应大于 0 且不超过 500 厘米")
        else:
            if not isinstance(value, str) or len(value) > 80 or any(not c.isprintable() for c in value):
                raise ApiError(422, "INVALID_ITEM_TEXT", "品牌、尺码、日期和存放位置限 80 个可见字符")
            value = value.strip()
            if field == "purchased_on" and value:
                try:
                    if datetime.date.fromisoformat(value).isoformat() != value:
                        raise ValueError()
                except ValueError:
                    raise ApiError(422, "INVALID_PURCHASE_DATE", "购买日期应为有效的年、月、日") from None
        result[field] = value
    return result


def clean_tags(tags):
    if not isinstance(tags, list) or len(tags) > 16:
        raise ApiError(422, "INVALID_TAGS", "每件衣服最多添加 16 个标签")
    names = {}
    for tag in tags:
        if (not isinstance(tag, dict) or set(tag) != {"name", "kind"}
                or not isinstance(tag["kind"], str) or tag["kind"] not in TAG_KINDS):
            raise ApiError(422, "INVALID_TAG", "标签或分类无效")
        name = nonempty(tag["name"], "标签", 40)
        names.setdefault(name.casefold(), {"name": name, "kind": tag["kind"]})
    return list(names.values())


def register_tags(meta, tags):
    """Apply approved labels in the same transaction as the new item."""
    existing = {t["name"].casefold(): t["name"] for t in meta["tags"]}
    assigned = []
    for tag in tags:
        key = tag["name"].casefold()
        if key not in existing:
            meta["tags"].append({**tag, "id": "tag_" + uuid.uuid4().hex, "revision": 1})
            existing[key] = tag["name"]
        assigned.append(existing[key])
    return assigned
