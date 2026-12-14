"""Per-wardrobe purchase decisions. All changes share the wardrobe journal and lock."""
import re
import time
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation
from urllib.parse import parse_qs, urlsplit

from src.api.contracts import ApiError
from src.services.image_assets import MAX_BYTES, checked_image
from src.services.intake_profile import clean_details, register_tags, MEASUREMENTS
from src.services.local_store import atomic_bytes
from src.services.wardrobe_models import LEGACY, category, check_revision, nonempty

BEIJING = timezone(timedelta(hours=8))
SITES = {"jd": ("jd.com", "3.cn"), "taobao": ("taobao.com", "tmall.com", "tb.cn"),
         "pdd": ("yangkeduo.com", "pinduoduo.com", "pinduoduo.net")}


def today():
    return datetime.now(BEIJING).date().isoformat()


def amount(value, *, required=False, limit=9999999.99):
    if value is None and not required:
        return None
    try:
        d = Decimal(str(value))
        if d.is_finite() and 0 <= d <= Decimal(str(limit)) and d == d.quantize(Decimal("0.01")):
            return float(d)
    except InvalidOperation:
        pass
    raise ApiError(422, "BAD_AMOUNT", "请填写有效金额或尺寸，最多两位小数")


def product_link(url):
    """Identify canonical product URLs locally. Never resolve short links or fetch pasted URLs."""
    if not url:
        return {"url": "", "platform": "", "product_id": ""}
    if not isinstance(url, str) or len(url) > 2048 or re.search(r"[\x00-\x20\\\x7f]", url):
        raise ApiError(422, "BAD_PRODUCT_URL", "商品链接格式无效")
    try:
        uri = urlsplit(url)
        host = uri.hostname or ""
        platform = next((site for site, domains in SITES.items()
                         if any(host == d or host.endswith("." + d) for d in domains)), None)
        if (uri.scheme != "https" or not platform or uri.netloc.lower() != host
                or not re.fullmatch("[a-z0-9.-]+", host)):
            raise ValueError
    except ValueError:
        raise ApiError(422, "BAD_PRODUCT_URL", "只支持淘宝、天猫、京东和拼多多的 HTTPS 商品链接") from None
    query = parse_qs(uri.query)
    key = ""
    if platform == "jd":
        match = re.fullmatch(r"/(?:product/)?(\d{1,26})\.html", uri.path)
        if match:
            key = match[1]
            url = f"https://item.jd.com/{key}.html"
    else:
        key = query.get("id" if platform == "taobao" else "goods_id", [""])[0]
        if not re.fullmatch(r"[0-9]{1,26}", key):
            key = ""
        elif platform == "pdd":
            url = f"https://mobile.yangkeduo.com/goods.html?goods_id={key}"
        elif host.endswith(".tmall.com"):
            url = f"https://detail.tmall.com/item.htm?id={key}"
        else:
            url = f"https://item.taobao.com/item.htm?id={key}"
    return {"url": url, "platform": platform, "product_id": key}


def _book(state):
    return state["meta"].setdefault("shopping", {"revision": 1, "wishes": [], "budgets": {}})


def _wish(book, wish_id):
    for item in book["wishes"]:
        if item["id"] == wish_id:
            return item
    raise ApiError(404, "WISH_NOT_FOUND", "心愿单中找不到这件商品")


def _linked(state, wish):
    if wish.get("item_id"):
        return next((x for x in state["items"] if x["id"] == wish["item_id"]), None)
    return None


def _profile(wish, linked):
    # The wardrobe is authoritative for editable garment details. Keep the original
    # purchase snapshot for history if the garment later leaves the wardrobe.
    if not linked:
        return {}
    return {key: linked.get(key, wish[key]) for key in ("name", "size", "brand", "measurements")}


def _visible(state, wish):
    linked = _linked(state, wish)
    dto = {key: v for key, v in wish.items() if key != "asset"}
    dto.update(_profile(wish, linked))
    if linked and wish["status"] == "bought":
        dto.update(paid=linked.get("price"), purchased_on=linked.get("purchased_on", ""),
                   category=category(linked.get("category")))
    dto["image_url"] = (f"/api/v2/shopping/wishes/{wish['id']}/image?revision={wish['revision']}"
                        if wish.get("asset") else "")
    dto["item_id"] = linked["id"] if linked else None
    dto["item_revision"] = linked.get("revision", 1) if linked else None
    dto["reached"] = bool(wish.get("status") != "bought" and wish.get("price") is not None
                          and wish.get("target") is not None and wish["price"] <= wish["target"])
    return dto


def list_wishes(catalog):
    state = catalog.snapshot()
    return [_visible(state, w) for w in _book(state)["wishes"]]


def _asset(catalog, filename):
    if (catalog.assets.is_symlink() or catalog.assets.resolve() != catalog.assets.absolute()
            or not re.fullmatch("wish_[0-9a-f]{32}\\.png", filename)):
        raise ApiError(503, "BAD_PRODUCT_STORAGE", "商品图存放位置不可用")
    path = catalog.assets / filename
    if path.is_symlink() or not path.resolve().is_relative_to(catalog.assets.resolve()):
        raise ApiError(503, "BAD_PRODUCT_STORAGE", "商品图存放位置不可用")
    return path


def wish_image(catalog, wish_id, revision):
    with catalog.group.lock:
        wish = _wish(_book(catalog.snapshot()), wish_id)
        check_revision(wish, revision)
        if wish.get("asset"):
            path = _asset(catalog, wish["asset"])
            if path.is_file() and path.stat().st_size <= MAX_BYTES:
                return path.read_bytes()
    raise ApiError(404, "MISSING_WISH_IMAGE", "请为商品添加一张试衣图")


def _record(wish, price, source):
    history = wish["history"]
    if price is not None and (not history or history[-1]["price"] != price):
        history.append({"price": price, "source": source, "time": int(time.time())})
        del history[:-60]
    wish["price"] = price


def _change(catalog, revision, action):
    def change(state):
        book = _book(state)
        check_revision(book, revision)
        result = action(state, book)
        book["revision"] += 1
        return result
    return catalog._change(change)


def save_wish(catalog, values, file=None, wish_id=None):
    link = product_link(values.get("url", "").strip())
    fields = {k: values[k].strip() for k in ("name", "category", "color", "size", "brand", "notes")}
    fields["name"] = nonempty(fields["name"])
    if fields["category"] not in LEGACY:
        raise ApiError(422, "INVALID_CATEGORY", "请先选择衣物分类")
    measures = values["measurements"]
    if set(measures) - MEASUREMENTS or any(not amount(v, required=True, limit=500) for v in measures.values()):
        raise ApiError(422, "INVALID_MEASUREMENTS", "尺寸需大于 0 且不超过 500 厘米")
    fields.update(clean_details({"brand": fields["brand"], "size": fields["size"], "measurements": measures}))
    fields.update(link, target=amount(values["target"]))
    price = amount(values["price"])
    path = None
    if file:
        png = checked_image(*file)
        if len(png) > MAX_BYTES:
            raise ApiError(413, "IMAGE_TOO_LARGE", "解码后图片过大，请压缩后再试")
        path = _asset(catalog, f"wish_{uuid.uuid4().hex}.png")
        atomic_bytes(path, png)
    previous = None

    def change(state, book):
        nonlocal previous
        if wish_id:
            wish = _wish(book, wish_id)
            if wish["status"] == "bought":
                raise ApiError(409, "ALREADY_BOUGHT", "已购商品请在衣橱编辑")
            linked = _linked(state, wish)
            current = wish | _profile(wish, linked)
            if linked and (path or any(
                    current[k] != fields[k] for k in ("name", "category", "url", "size", "color", "brand", "measurements"))):
                raise ApiError(409, "WISH_LINKED", "这件商品已加入试衣，请先移除试衣备选再更换图片或规格")
            if any(wish[k] != fields[k] for k in ("url", "size", "color")):
                wish["history"] = []
                wish.pop("last_checked_at", None)
        else:
            if len(book["wishes"]) >= 150:
                raise ApiError(409, "WISH_LIMIT", "心愿单最多可存 150 件，请先整理")
            wish = {"id": "wish_" + uuid.uuid4().hex, "revision": 0, "history": [], "status": "wanted"}
            book["wishes"].insert(0, wish)
        wish.update(fields)
        if path:
            previous = wish.get("asset")
            wish["asset"] = path.name
        wish["revision"] += 1
        _record(wish, price, "manual")
        return _visible(state, wish)

    with catalog.group.lock:
        try:
            result = _change(catalog, values["expected_revision"], change)
        except Exception:
            if path and not catalog.group.journal.exists():
                path.unlink(missing_ok=True)
            raise
        if previous:
            _discard(catalog, previous)
        return result


def _discard(catalog, filename):
    # The metadata commit is final. A locked file can be cleaned up independently.
    try:
        _asset(catalog, filename).unlink(missing_ok=True)
    except (OSError, ApiError):
        return False
    return True


def _month(value):
    if not re.fullmatch(r"(19|20)\d\d-(0[1-9]|1[012])", value):
        raise ApiError(422, "BAD_MONTH", "请选择有效月份")
    return value


def overview(catalog, month):
    month = _month(month or today()[:7])
    state = catalog.snapshot()
    book = _book(state)
    purchases = []
    for item in state["items"]:
        if item.get("shopping_candidate") or category(item.get("category")) == "legacy":
            continue
        if str(item.get("purchased_on", ""))[:7] != month or type(item.get("price")) not in (int, float):
            continue
        purchases.append({"name": item.get("name", ""), "on": item["purchased_on"], "paid": item["price"]})
    spent = round(sum(p["paid"] for p in purchases), 2)
    budget = book["budgets"].get(month)
    return {"revision": book["revision"], "month": month, "budget": budget, "spent": spent,
            "balance": None if budget is None else round(budget - spent, 2),
            "notices": book.get("notices", []),
            "purchases": sorted(purchases, key=lambda p: p["on"], reverse=True),
            "wishes": [_visible(state, w) for w in book["wishes"]]}


def budget(catalog, revision, month, value):
    def change(state, book):
        if value is None:
            book["budgets"].pop(_month(month), None)
        else:
            book["budgets"][_month(month)] = amount(value, required=True)
        return {"saved": True}
    return _change(catalog, revision, change)


def check_quotable(wish):
    if wish["status"] == "bought" or not wish.get("product_id") or wish["platform"] not in {"jd", "taobao"}:
        raise ApiError(422, "QUOTE_UNSUPPORTED", "仅支持带有明确商品编号的京东和淘宝待购链接")


def exact_price(wish, search):
    check_quotable(wish)
    cards = search(wish["url"], wish["platform"])
    prices = {card["price"] for card in cards if card["platform"] == wish["platform"]
              and card["product_id"] == wish["product_id"] and card["price"] is not None}
    if len(prices) != 1:
        raise ApiError(404, "NO_EXACT_PRICE", "未找到编号完全匹配且价格唯一的商品，记录未变更")
    return amount(prices.pop(), required=True)


def quote_product(catalog, wish_id, revision, search):
    book = _book(catalog.snapshot())
    check_revision(book, revision)
    price = exact_price(_wish(book, wish_id), search)

    def change(state, current):
        row = _wish(current, wish_id)
        _record(row, price, row["platform"])
        row["last_checked_at"] = int(time.time())
        row["revision"] += 1
        return _visible(state, row)

    # Perform network I/O outside the wardrobe lock and recheck the revision before saving.
    return _change(catalog, revision, change)


def finish_watch(catalog, previous, price, now, ended):
    """Commit price and inbox atomically. Never replace a newer manually entered price."""
    def change(state, book):
        wish = _wish(book, previous["id"])
        check_revision(wish, previous["revision"])
        message = ""
        stop = ended or price is None
        if price is None:
            message = "未能核实同一商品的价格，已停止订阅。"
        else:
            old = wish.get("price")
            _record(wish, price, wish["platform"])
            wish.update(last_checked_at=now, revision=wish["revision"] + 1)
            if price <= wish["target"]:
                message = f"商品参考价 ¥{price:.2f} 已达目标，已停止订阅。请核对规格和优惠。"
                stop = True
            elif old is not None and old > price:
                message = f"参考价降至 ¥{price:.2f}，比上次低 ¥{old-price:.2f}。"
            if ended and price > wish["target"]:
                message += "本次订阅已结束。"
        if message:
            notices = book.setdefault("notices", [])
            notices.insert(0, {"wish_id": wish["id"], "name": wish["name"], "time": now, "message": message})
            del notices[30:]
        return stop

    with catalog.group.lock:
        return _change(catalog, _book(catalog.snapshot())["revision"], change)


def read_notices(catalog, revision):
    def clear(state, book):
        book["notices"] = []
        return {"read": True}
    return _change(catalog, revision, clear)


def materialize(catalog, wish_id, revision, *, item_revision=None, purchase=None):
    """Prepare a real garment only after a user decision. A purchase promotes the same ID."""
    def change(state, book):
        wish = _wish(book, wish_id)
        if wish["status"] == "bought":
            raise ApiError(409, "ALREADY_BOUGHT", "商品已转入衣橱")
        if not wish.get("asset") or not _asset(catalog, wish["asset"]).is_file():
            raise ApiError(422, "MISSING_WISH_IMAGE", "请为商品添加有权使用的试衣图")
        item = _linked(state, wish)
        if item:
            if (not item.get("shopping_candidate") or category(item.get("category")) != wish["category"]
                    or item["image_url"] != "/wardrobe_assets/" + wish["asset"]):
                raise ApiError(409, "CANDIDATE_CHANGED", "试衣备选的分类或图片发生变化，请先移除备选")
            check_revision(item, item_revision)
        else:
            if item_revision is not None:
                raise ApiError(409, "CANDIDATE_CHANGED", "备选已移除，请刷新核对")
            if catalog.max_items is not None and len(state["items"]) >= catalog.max_items:
                raise ApiError(409, "WARDROBE_LIMIT", "衣橱已满，请先整理")
            tags = register_tags(state["meta"], [{"name": wish["color"][:40], "kind": "color"}]) if wish["color"] else []
            item = {"id": "item_" + uuid.uuid4().hex, "name": wish["name"], "category": LEGACY[wish["category"]],
                    "image_url": "/wardrobe_assets/" + wish["asset"], "tags": tags, "favorite": False,
                    "revision": 1, "created_at": int(time.time()), "shopping_candidate": True,
                    "measurements": wish["measurements"], "size": wish["size"], "brand": wish["brand"]}
            state["items"].append(item)
            wish["item_id"] = item["id"]
            wish["revision"] += 1
        if purchase:
            wish.update(_profile(wish, item))
            on = purchase["on"]
            details = clean_details({"price": amount(purchase["paid"], required=True), "purchased_on": on})
            if not on or on > today():
                raise ApiError(422, "BAD_PURCHASE_DATE", "请填写已发生的购买日期")
            _month(on[:7])
            item.pop("shopping_candidate")
            item.update(details, revision=item["revision"] + 1, updated_at=int(time.time()))
            wish.update(status="bought", revision=wish["revision"] + 1, paid=details["price"], purchased_on=on)
        return {"item": catalog._dto(item, state["meta"]), "wish": _visible(state, wish)}
    return _change(catalog, revision, change)


def remove(catalog, wish_id, revision, *, candidate_only=False):
    unused = None

    def change(state, book):
        nonlocal unused
        wish = _wish(book, wish_id)
        item = _linked(state, wish)
        if item and item.get("shopping_candidate"):
            if catalog.references(state, item["id"]):
                raise ApiError(409, "CANDIDATE_IN_USE", "请先从当前搭配和套装中移除这件试衣备选")
            wish.update(_profile(wish, item))
            state["items"].remove(item)
            wish.pop("item_id")
            wish["revision"] += 1
        if not candidate_only:
            book["wishes"].remove(wish)
            book["notices"] = [n for n in book.get("notices", []) if n["wish_id"] != wish_id]
            asset = wish.get("asset")
            if (asset and wish["status"] != "bought" and
                    not any(i.get("image_url") == "/wardrobe_assets/" + asset for i in state["items"]) and
                    not any(w.get("asset") == asset for w in book["wishes"])):
                unused = asset
        return {"removed": True, "asset_retained": bool(wish.get("asset"))}
    with catalog.group.lock:
        result = _change(catalog, revision, change)
        if unused:
            result["asset_retained"] = not _discard(catalog, unused)
        return result


def advice(catalog, wish_id):
    """Suggestions always name actual owned pieces. A style option is not a prediction of fit."""
    from difflib import SequenceMatcher
    state = catalog.snapshot()
    wish = _visible(state, _wish(_book(state), wish_id))
    owned = [item for item in state["items"] if category(item.get("category")) in LEGACY
             and not item.get("shopping_candidate") and item["id"] != wish.get("item_id")]
    owned.sort(key=lambda x: (bool(x.get("favorite")), x.get("created_at") or 0), reverse=True)
    similar = []
    choices = {}
    for item in owned:
        kind = category(item["category"])
        choices.setdefault(kind, []).append(item)
        if kind != wish["category"]:
            continue
        title = item.get("name") or "未命名"
        reasons = []
        if wish["color"] and wish["color"] in (title + " ".join(item.get("tags", []))):
            reasons.append("颜色相近")
        if wish["brand"] and wish["brand"].casefold() == str(item.get("brand", "")).casefold():
            reasons.append("同品牌")
        if SequenceMatcher(None, wish["name"].lower(), title.lower()).ratio() >= .5:
            reasons.append("名称相近")
        sizes = item.get("measurements") or {}
        diff = {k: round(v - sizes[k], 2) for k, v in wish["measurements"].items()
                if type(sizes.get(k)) in (float, int)}
        similar.append({"id": item["id"], "revision": item.get("revision", 1), "name": title,
                        "reasons": reasons, "delta": diff})
    similar.sort(key=lambda x: (len(x["reasons"]), len(x["delta"])), reverse=True)

    # Lock the candidate's slot. Choose distinct bases instead of multiplying theoretical combinations.
    groups = [["top", "bottom"], ["dress"]] if wish["category"] not in ("top", "bottom") else [["top", "bottom"]]
    if wish["category"] == "dress":
        groups = [[]]
    looks, seen = [], set()
    for index in range(3):
        for base in groups:
            keys = [k for k in base + ["outerwear", "shoes"] if k != wish["category"] and k in choices]
            if base == ["dress"] and "dress" not in choices:
                continue
            selected = {k: choices[k][index % len(choices[k])] for k in keys}
            ids = {k: v["id"] for k, v in selected.items()}
            fingerprint = tuple(ids.values())
            if ids and fingerprint not in seen:
                seen.add(fingerprint)
                looks.append({"slots": ids, "names": [row["name"] for row in selected.values()],
                              "versions": {row["id"]: row.get("revision", 1) for row in selected.values()}})
    return {"similar": similar[:8], "looks": looks[:3]}
