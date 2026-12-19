# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Weather Dashboard contributors
#
# This program is free software: you can redistribute it and/or modify it
# under the terms of the GNU General Public License as published by the
# Free Software Foundation, either version 3 of the License, or (at your
# option) any later version. See the LICENSE file for the full text.
#
# This program is distributed WITHOUT ANY WARRANTY and is not a certified
# life-safety system — during severe weather, always follow official
# guidance from the National Weather Service and local emergency
# management, not this app.

"""Wrappers around api.weather.gov (National Weather Service API).

No API key required; NWS just asks for a descriptive User-Agent. Docs:
https://www.weather.gov/documentation/services-web-api
"""

from __future__ import annotations

import asyncio
import re
from typing import Optional

import httpx
from fastapi import HTTPException

from ..cache import cached, read
from ..upstream import client_for

NWS_BASE = "https://api.weather.gov"


async def _get_json(url: str, params: Optional[dict] = None) -> dict:
    """GET JSON from NWS, converting any failure into a clean HTTPException
    instead of letting httpx exceptions escape as raw 500s."""

    client = client_for("nws")
    try:
        resp = await client.get(url, params=params)
        resp.raise_for_status()
    except httpx.HTTPStatusError as exc:
        # NWS returns 404 for an unknown point and 400 for a point outside
        # its coverage area (varies by endpoint) — both mean "can't serve
        # this location" as far as callers are concerned.
        raise HTTPException(exc.response.status_code, f"api.weather.gov returned {exc.response.status_code}") from exc
    except httpx.HTTPError as exc:
        raise HTTPException(502, "Could not reach api.weather.gov") from exc
    return resp.json()


def _point_key(lat: float, lon: float) -> str:
    return f"{lat:.4f},{lon:.4f}"


async def get_state_abbr(lat: float, lon: float) -> Optional[str]:
    """Two-letter state/territory abbreviation for a point, e.g. "MI"."""
    point = await get_point_meta(lat, lon)
    return (point.get("relativeLocation") or {}).get("properties", {}).get("state")


async def get_point_meta(lat: float, lon: float) -> dict:
    """Resolve a lat/lon to forecast office, forecast URLs, and observation stations URL."""

    async def fetch():
        try:
            data = await _get_json(f"{NWS_BASE}/points/{_point_key(lat, lon)}")
        except HTTPException as exc:
            if exc.status_code == 404:
                raise HTTPException(
                    404,
                    "This location is outside NWS coverage (the National Weather Service only covers the "
                    "US and its territories).",
                ) from exc
            raise
        return data["properties"]

    return await cached(f"point:{_point_key(lat, lon)}", 3600, fetch)


def c_to_f(c):
    return None if c is None else round(c * 9 / 5 + 32, 1)


def kmh_to_mph(kmh):
    return None if kmh is None else round(kmh * 0.621371, 1)


def pa_to_inhg(pa):
    return None if pa is None else round(pa / 3386.39, 2)


def m_to_mi(m):
    return None if m is None else round(m / 1609.34, 1)


def deg_to_compass(deg):
    if deg is None:
        return None
    dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
    return dirs[round(deg / 22.5) % 16]


async def get_current_conditions(lat: float, lon: float) -> dict:
    point = await get_point_meta(lat, lon)

    async def fetch_stations():
        return await _get_json(point["observationStations"])

    stations = await cached(f"stations:{point['observationStations']}", 3600, fetch_stations)
    features = stations.get("features", [])
    if not features:
        raise HTTPException(404, "No observation stations found near this location")
    station = features[0]
    station_id_url = station["id"]
    station_name = station["properties"]["name"]

    async def fetch_obs():
        return await _get_json(f"{station_id_url}/observations/latest")

    # Short TTL: this is the most time-sensitive endpoint.
    reading = await read(f"obs:{station_id_url}", 60, fetch_obs)
    obs = reading.value
    p = obs["properties"]

    temp_f = c_to_f(p["temperature"]["value"])
    wind_chill_f = c_to_f((p.get("windChill") or {}).get("value"))
    heat_index_f = c_to_f((p.get("heatIndex") or {}).get("value"))

    return {
        "freshness": reading.metadata(p.get("timestamp")),
        "station_name": station_name,
        "observed_at": p.get("timestamp"),
        "text_description": p.get("textDescription"),
        "icon": p.get("icon"),
        "temperature_f": temp_f,
        "feels_like_f": wind_chill_f or heat_index_f or temp_f,
        "humidity_pct": round(p["relativeHumidity"]["value"], 0) if p.get("relativeHumidity", {}).get("value") is not None else None,
        "wind_mph": kmh_to_mph(p["windSpeed"]["value"]),
        "wind_gust_mph": kmh_to_mph(p["windGust"]["value"]),
        "wind_direction": deg_to_compass(p["windDirection"]["value"]),
        "pressure_inhg": pa_to_inhg(p["barometricPressure"]["value"]),
        "visibility_mi": m_to_mi(p["visibility"]["value"]),
    }


async def get_forecast(lat: float, lon: float) -> dict:
    point = await get_point_meta(lat, lon)

    async def fetch():
        return await _get_json(point["forecast"])

    reading = await read(f"forecast:{point['forecast']}", 900, fetch)
    data = reading.value
    # A full week of day/night periods — the home page only shows the first
    # few, but kiosk mode's "Coming Days" scene wants a whole week to pair
    # against the Nice Day Forecast's own 7-day range.
    periods = data["properties"]["periods"][:14]
    return {
        "freshness": reading.metadata(data["properties"].get("generatedAt") or data["properties"].get("updateTime")),
        "periods": [
            {
                "name": p["name"],
                "precip_probability_pct": (p.get("probabilityOfPrecipitation") or {}).get("value"),
                "start_time": p.get("startTime"),
                "is_daytime": p.get("isDaytime"),
                "temperature": p["temperature"],
                "temperature_unit": p["temperatureUnit"],
                "short_forecast": p["shortForecast"],
                "icon": p.get("icon"),
                "wind_speed": p.get("windSpeed"),
                "wind_direction": p.get("windDirection"),
            }
            for p in periods
        ]
    }


async def get_hourly_forecast(lat: float, lon: float) -> dict:
    point = await get_point_meta(lat, lon)

    async def fetch():
        return await _get_json(point["forecastHourly"])

    reading = await read(f"forecast-hourly:{point['forecastHourly']}", 900, fetch)
    data = reading.value
    # NWS's hourly product only actually spans ~6.5 days (156 hourly
    # periods) to begin with — take the whole thing so every day in the
    # 7-day forecast card can expand its own hours (the last day may end up
    # with a partial or empty set; that's a real limit of the data, not
    # something to work around here).
    periods = data["properties"]["periods"]
    return {
        "freshness": reading.metadata(data["properties"].get("generatedAt") or data["properties"].get("updateTime")),
        "periods": [
            {
                "start_time": p.get("startTime"),
                "is_daytime": p.get("isDaytime"),
                "temperature": p["temperature"],
                "temperature_unit": p["temperatureUnit"],
                "short_forecast": p["shortForecast"],
                "icon": p.get("icon"),
                "precip_probability_pct": (p.get("probabilityOfPrecipitation") or {}).get("value"),
                "wind_speed": p.get("windSpeed"),
                "wind_direction": p.get("windDirection"),
            }
            for p in periods
        ]
    }


async def get_afd(lat: float, lon: float) -> dict:
    point = await get_point_meta(lat, lon)
    office_id = point["forecastOffice"].rstrip("/").split("/")[-1]

    async def fetch_list():
        return await _get_json(f"{NWS_BASE}/products/types/AFD/locations/{office_id}")

    listing = await cached(f"afd-list:{office_id}", 900, fetch_list)
    graph = listing.get("@graph", [])
    if not graph:
        raise HTTPException(404, f"No Area Forecast Discussion found for office {office_id}")
    latest_id = graph[0]["id"]

    async def fetch_product():
        return await _get_json(f"{NWS_BASE}/products/{latest_id}")

    reading = await read(f"afd-product:{latest_id}", 900, fetch_product)
    product = reading.value
    text = product.get("productText") or ""
    return {
        "freshness": reading.metadata(product.get("issuanceTime")),
        "office_id": office_id,
        "issuance_time": product.get("issuanceTime"),
        "text": text,
        "key_messages": _extract_key_messages(text),
    }


def _extract_key_messages(text: str) -> Optional[str]:
    """Pull the .KEY MESSAGES... section AFD text usually leads with — not
    every office's template includes one, hence the Optional return."""
    match = re.search(r"\.KEY MESSAGES\.\.\.\s*\n(.*?)\n&&", text, re.IGNORECASE | re.DOTALL)
    return match.group(1).strip() if match else None


async def get_alerts(lat: float, lon: float) -> dict:
    """Active alerts for the point's entire state, not just its exact zone.

    A point-only query misses a storm bearing down from a neighboring county
    — statewide gives situational awareness of what's coming, with each
    alert flagged `is_local` (true UGC match against the point's own county,
    via NWS's own zone codes — not a guess) so the UI can prioritize what's
    actually overhead vs. what's still upstream.
    """
    point = await get_point_meta(lat, lon)
    state = (point.get("relativeLocation") or {}).get("properties", {}).get("state")
    # An alert lists the areas it covers as UGC codes, and which kind depends
    # on the product: warnings like tornado/severe-thunderstorm cover counties
    # (MIC065), but winter weather, wind, frost and most advisories are issued
    # per forecast *zone* (MIZ067), and fire weather per fire zone. Matching
    # only the county code silently missed every zone-based alert — including
    # the winter weather advisory you're sitting under.
    local_ugcs = {
        url.rstrip("/").split("/")[-1]
        for url in (point.get("county"), point.get("forecastZone"), point.get("fireWeatherZone"))
        if url
    }

    point_key = _point_key(lat, lon)

    async def fetch(params):
        # A rejected location or malformed response is not an empty feed.
        data = await _get_json(f"{NWS_BASE}/alerts/active", params=params)
        if not isinstance(data.get("features"), list):
            raise HTTPException(502, "Invalid NWS alerts response")
        return data

    async def point_alerts():
        return await read(f"alerts-point:{point_key}", 60, lambda: fetch({"point": point_key}))

    async def optional_point():
        try:
            return await point_alerts()
        except HTTPException:
            return None

    if state:
        statewide, local = await asyncio.gather(
            read(f"alerts:{state}", 60, lambda: fetch({"area": state})), optional_point()
        )
    else:
        statewide = local = await point_alerts()

    data = statewide.value
    point_ids = {
        f["properties"]["id"] for f in local.value["features"] if f["properties"].get("id")
    } if local else set()
    alerts = []
    for f in data.get("features", []):
        p = f["properties"]
        ugc_list = (p.get("geocode") or {}).get("UGC", [])
        alerts.append({
            "id": p.get("id"),
            "event": p.get("event"),
            "headline": p.get("headline"),
            "severity": p.get("severity"),
            "urgency": p.get("urgency"),
            "area_desc": p.get("areaDesc"),
            "effective": p.get("effective"),
            "expires": p.get("expires"),
            "geometry": f.get("geometry"),
            # County FIPS codes ("026037" = state 26, county 037) the alert
            # covers — lets the UI place alerts that come with no polygon.
            "same": (p.get("geocode") or {}).get("SAME", []),
            "is_local": not state or p.get("id") in point_ids or bool(local_ugcs & set(ugc_list)),
        })
    # Local alerts first; NWS's own ordering (roughly severity/recency) is
    # otherwise preserved within each group since sort() is stable.
    alerts.sort(key=lambda a: not a["is_local"])
    return {
        "alerts": alerts, "state": state, "degraded": local is None,
        "freshness": statewide.metadata(data.get("updated")),
    }
