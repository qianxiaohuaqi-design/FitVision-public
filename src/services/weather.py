"""City-level, non-commercial local weather. No device or wardrobe data."""
import asyncio
from datetime import date, timedelta
import json

import aiohttp

from src.api.contracts import ApiError

SEARCH = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST = "https://api.open-meteo.com/v1/forecast"
DAILY = ("temperature_2m_min", "temperature_2m_max", "precipitation_probability_max", "weather_code")
LIMIT = 64 * 1024
WMO = {
    0: "晴", 1: "晴间多云", 2: "多云", 3: "阴", 45: "雾", 48: "雾凇",
    51: "毛毛雨", 53: "毛毛雨", 55: "毛毛雨", 56: "冻毛毛雨", 57: "冻毛毛雨",
    61: "小雨", 63: "中雨", 65: "大雨", 66: "冻雨", 67: "冻雨",
    71: "小雪", 73: "中雪", 75: "大雪", 77: "雪粒", 80: "小阵雨", 81: "阵雨",
    82: "强阵雨", 85: "阵雪", 86: "强阵雪", 95: "雷雨", 96: "雷雨伴冰雹", 99: "雷雨伴冰雹",
}


async def _fetch(client, endpoint, params):
    async with client.get(endpoint, params=params, allow_redirects=False) as result:
        if (result.status != 200 or result.content_type != "application/json"
                or (result.content_length or 0) > LIMIT):
            raise ValueError
        data = bytearray()
        async for chunk in result.content.iter_chunked(4096):
            data.extend(chunk)
            if len(data) > LIMIT:
                raise ValueError
        doc = json.loads(data)
        if not isinstance(doc, dict) or doc.get("error"):
            raise ValueError
        return doc


def _number(n, low, high):
    if type(n) not in (int, float) or not low <= n <= high:
        raise ValueError
    return n


def _days(daily):
    columns = [daily[k] for k in ("time", *DAILY)]
    if any(not isinstance(column, list) or len(column) != 7 for column in columns):
        raise ValueError
    days = []
    start = date.fromisoformat(daily["time"][0])
    for index, (day, low, high, rain, code) in enumerate(zip(*columns)):
        if (day != (start + timedelta(days=index)).isoformat() or _number(low, -105, 75) > _number(high, -105, 75)
                or type(code) is not int or code not in WMO):
            raise ValueError
        days.append({"day": day, "low": round(low), "high": round(high),
                     "rain": round(_number(rain, 0, 100)), "condition": WMO[code]})
    return days


async def forecast(city):
    try:
        async with asyncio.timeout(9), aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=5, connect=3), trust_env=False,
            headers={"Accept-Encoding": "identity"}, auto_decompress=False, cookie_jar=aiohttp.DummyCookieJar()
        ) as client:
            geo = await _fetch(client, SEARCH, {"name": city, "language": "zh", "count": 1, "format": "json"})
            if not geo.get("results"):
                raise ApiError(404, "CITY_MISSING", "未找到这座城市，请检查名称或手填天气")
            place = geo["results"][0]
            if not isinstance(place, dict) or not place.get("name"):
                raise ValueError
            parts = [place[k] for k in ("name", "admin1", "country") if place.get(k)]
            if not all(isinstance(s, str) and s.isprintable() and len(s) <= 64 for s in parts):
                raise ValueError
            # These are public city centroids from the geocoder, rounded to city scale.
            data = await _fetch(client, FORECAST, {
                "latitude": round(_number(place["latitude"], -90, 90), 2),
                "longitude": round(_number(place["longitude"], -180, 180), 2),
                "timezone": "auto", "forecast_days": 7, "daily": ",".join(DAILY),
            })
            return {"place": " · ".join(dict.fromkeys(parts)), "days": _days(data["daily"])}
    except (aiohttp.ClientError, OSError, ValueError, TypeError, KeyError, IndexError, RecursionError, OverflowError):
        raise ApiError(502, "WEATHER_UNAVAILABLE", "暂时无法获得完整的七天预报，请稍后重试或手填天气") from None
