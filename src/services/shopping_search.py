"""Server-side shopping gateways. No browser scraping, ambient cookies or client-supplied endpoints."""
import base64
import hashlib
import hmac
import io
import json
import math
import os
import re
import secrets
import time
import urllib.request
from datetime import datetime
from urllib.parse import urlencode, urlsplit

from PIL import Image
from src.api.contracts import ApiError
from src.services.external_call_gate import ExternalCallGate
from src.services.image_assets import checked_image, MAX_BYTES
from src.services.shopping import BEIJING, amount, product_link, SITES

GATEWAYS = {"taobao": "https://eco.taobao.com/router/rest", "jd": "https://api.jd.com/routerjson",
            "pdd": "https://gw-api.pinduoduo.com/api/router"}
CDN = {"taobao": ("alicdn.com",), "jd": ("360buyimg.com",), "pdd": ("pddpic.com", "yangkeduo.com")}
_GATE = ExternalCallGate(max_concurrent=3, max_requests=40)
_SIGNING_SECRET = secrets.token_bytes(32)


def _value(site, key):
    return os.getenv("FITVISION_" + site.upper() + "_" + key, "").strip()


def integrations():
    return {k: bool(_value(k, "KEY") and _value(k, "SECRET")
                    and (k != "taobao" or _value(k, "ADZONE").isdigit())) for k in GATEWAYS}


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _fetch(url, data=None, limit=1_500_000):
    try:
        lease = _GATE.acquire()
    except ApiError:
        raise ApiError(429, "SHOP_RATE_LIMIT", "购物查询较多，请稍后重试") from None
    with lease:
        try:
            req = urllib.request.Request(url, data=data, headers={"User-Agent": "FitVision/2"})
            opener = urllib.request.build_opener(_NoRedirect(), urllib.request.ProxyHandler({}))
            with opener.open(req, timeout=8) as r:
                body = r.read(limit + 1)
            if len(body) <= limit:
                return body
        except (OSError, ValueError):
            pass
        raise ApiError(502, "SHOP_UNREACHABLE", "平台请求未完成，未自动重试。请检查接入权限或稍后再试")


def _gateway(platform, params):
    secret = _value(platform, "SECRET")
    payload = secret + "".join(k + str(params[k]) for k in sorted(params)) + secret
    # The alliance gateways require this digest for their own API protocol.
    params["sign"] = hashlib.md5(payload.encode(), usedforsecurity=False).hexdigest().upper()
    result = json.loads(_fetch(GATEWAYS[platform], urlencode(params).encode()))
    if any(k in result for k in ("error_response", "errorResponse", "error")):
        raise ApiError(502, "SHOP_NOT_ACCEPTED", "平台未接受本次查询，请检查应用、推广位和接口授权")
    return result


def _taobao(query, limit):
    params = {"method": "taobao.tbk.dg.material.optional.upgrade", "app_key": _value("taobao", "KEY"),
              "v": "2.0", "format": "json", "sign_method": "md5", "page_size": "12", "npx_level": "2",
              "timestamp": datetime.now(BEIJING).strftime("%Y-%m-%d %H:%M:%S"),
              "adzone_id": _value("taobao", "ADZONE"), "q": query}
    if limit is not None:
        params["end_price"] = math.ceil(limit)
    result = _gateway("taobao", params)["tbk_dg_material_optional_upgrade_response"]
    for item in (result.get("result_list") or {}).get("map_data", []):
        base = item.get("item_basic_info") or {}
        cost = item.get("price_promotion_info") or {}
        url = (item.get("publish_info") or {}).get("click_url") or base.get("item_url")
        yield (base.get("title"), cost.get("final_promotion_price") or cost.get("zk_final_price"),
               url, base.get("white_image") or base.get("pict_url"))


def _jd(query, limit):
    goods = {"pageSize": 12, "pageIndex": 1}
    link = product_link(query) if query.startswith("https://") else None
    if link and link["platform"] == "jd" and link["product_id"]:
        goods["skuIds"] = [int(link["product_id"])]
    else:
        goods["keyword"] = query
    params = {"method": "jd.union.open.goods.query", "app_key": _value("jd", "KEY"), "v": "1.0",
              "format": "json", "sign_method": "md5", "timestamp": datetime.now(BEIJING).strftime("%Y-%m-%d %H:%M:%S")}
    field = "360buy_param_json" if _value("jd", "PARAM") == "360buy_param_json" else "param_json"
    params[field] = json.dumps({"goodsReqDTO": goods}, ensure_ascii=False, separators=(",", ":"))
    data = _gateway("jd", params)
    envelope = data.get("jd_union_open_goods_query_responce") or data.get("jd_union_open_goods_query_response")
    result = envelope["result"] if "result" in envelope else envelope["queryResult"]
    if isinstance(result, str):
        result = json.loads(result)
    if str(result.get("code")) != "200":
        raise ApiError(502, "SHOP_NOT_ACCEPTED", "京东联盟未接受本次查询，请核对商品查询权限")
    for item in result.get("data") or []:
        urls = (item.get("imageInfo") or {}).get("imageList") or []
        yield (item.get("skuName"), (item.get("priceInfo") or {}).get("price"),
               f"https://item.jd.com/{item['skuId']}.html", urls[0].get("url") if urls else "")


def _pdd(query, limit):
    params = {"type": "pdd.ddk.goods.search", "client_id": _value("pdd", "KEY"), "timestamp": int(time.time()),
              "data_type": "JSON", "keyword": query, "page_size": 12}
    if _value("pdd", "PID"):
        params["pid"] = _value("pdd", "PID")
    data = _gateway("pdd", params)["goods_search_response"]
    for row in data.get("goods_list") or []:
        gid = row.get("goods_id")
        url = f"https://mobile.yangkeduo.com/goods.html?goods_id={gid}" if gid and str(gid).isdigit() else None
        cents = row.get("min_group_price")
        yield (row.get("goods_name"), int(cents) / 100 if cents is not None else None, url, row.get("goods_image_url"))


def _https(url):
    if not isinstance(url, str) or len(url) > 2048:
        return ""
    return "https:" + url if url.startswith("//") else url


def _cdn(site, url):
    uri = urlsplit(url)
    return (uri.scheme == "https" and uri.netloc == uri.hostname and uri.hostname
            and re.fullmatch("[a-z0-9.-]+", uri.hostname) and not re.search(r"[\x00-\x20\\\x7f]", url)
            and any(uri.hostname.endswith("." + d) for d in CDN[site]))


def _sign(payload, owner):
    return hmac.digest(_SIGNING_SECRET, owner.encode() + b"\0" + payload, "sha256")


def image_token(site, url, owner):
    if not (_value(site, "IMAGES") == "1" and owner and _cdn(site, url)):
        return None
    payload = json.dumps([site, url, int(time.time()) + 600], separators=(",", ":")).encode()
    return base64.urlsafe_b64encode(_sign(payload, owner) + payload).decode()


def product_image(token, owner):
    try:
        raw = base64.urlsafe_b64decode(token)
        if not owner or not hmac.compare_digest(raw[:32], _sign(raw[32:], owner)):
            raise ValueError
        platform, url, until = json.loads(raw[32:])
        if _value(platform, "IMAGES") != "1" or until <= time.time() or not _cdn(platform, url):
            raise ValueError
    except (KeyError, ValueError, TypeError):
        raise ApiError(403, "INVALID_SHOP_IMAGE", "图片授权已失效，请重新搜索") from None
    data = _fetch(url, limit=MAX_BYTES)
    try:
        with Image.open(io.BytesIO(data)) as image:
            filename = {"PNG": "image.png", "WEBP": "image.webp", "JPEG": "image.jpg"}[image.format]
    except (KeyError, ValueError, OSError, Image.DecompressionBombError):
        raise ApiError(422, "INVALID_SHOP_IMAGE", "商品图格式不支持，请手动选择图片") from None
    png = checked_image(data, filename)
    if len(png) > MAX_BYTES:
        raise ApiError(413, "IMAGE_TOO_LARGE", "商品图较大，请手动选择图片")
    return png


def search_products(query: str, platform: str = "taobao", max_price: float | None = None, *, owner=""):
    if platform not in SITES or not integrations()[platform]:
        raise ApiError(409, "SHOP_UNCONFIGURED", "平台尚未配置，仍可手动保存链接和商品图")
    query = query.strip()
    if not 1 <= len(query) <= 180:
        raise ApiError(422, "INVALID_SEARCH", "搜索词长度需在 1 到 180 个字符之间")
    limit = amount(max_price)
    cards = []
    try:
        search = {"taobao": _taobao, "jd": _jd, "pdd": _pdd}[platform]
        for title, price, url, image in search(query, limit):
            if not title:
                continue
            try:
                price = amount(price)
                link = product_link(_https(url))
            except ApiError:
                continue
            if limit is not None and (price is None or price > limit):
                continue
            if link["platform"] and link["platform"] != platform:
                continue
            cards.append({**link, "name": str(title)[:120], "price": price, "platform": platform,
                          "image_token": image_token(platform, _https(image), owner)})
            if len(cards) == 12:
                break
    except (ValueError, KeyError, TypeError, AttributeError, IndexError):
        raise ApiError(502, "SHOP_BAD_RESPONSE", "平台响应格式不匹配，未更新记录") from None
    return cards
