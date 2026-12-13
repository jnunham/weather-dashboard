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

"""Experimental, model-guidance-derived products — heuristic scores computed
from raw forecast-model fields, in the spirit of the enthusiast "Nice Day
Forecast" / "Tornado Forecast" style products independent weather chasers
publish. These are NOT official NWS/SPC products: they're this app's own
weighted formula over ordinary forecast-model output, and every response
should be labeled as such in the UI.

Data source: Open-Meteo's forecast API (free, keyless, the same provider
already used for geocoding), which exposes daily-aggregated model fields
(temperature, precipitation, wind, sunshine, humidity) that NWS's own API
doesn't surface directly. Docs: https://open-meteo.com/en/docs
"""

from __future__ import annotations

import asyncio
import math
import re
from datetime import date as _date
from typing import Optional

import httpx
from fastapi import HTTPException

from ..cache import cached
from ..config import USER_AGENT
from . import nws

FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
HEADERS = {"User-Agent": USER_AGENT}

DAILY_FIELDS = ",".join(
    [
        "temperature_2m_max",
        "apparent_temperature_max",
        "precipitation_sum",
        "precipitation_probability_max",
        "windspeed_10m_max",
        "windgusts_10m_max",
        "sunshine_duration",
        "daylight_duration",
        "relative_humidity_2m_mean",
    ]
)

# Each factor is scored 0-100 independently, then combined by weight. Comfort
# (temperature) and rain matter most for whether a day is "nice"; sunshine
# matters next; wind and humidity are smaller modifiers. Temperature, sunshine
# and humidity are judged against the season (see _winter_factor). Purely a
# judgment call, not a validated model — tune freely.
WEIGHTS = {"temp": 0.30, "precip": 0.25, "sun": 0.20, "wind": 0.15, "humidity": 0.10}


# What counts as a nice day depends on the season: a 58°F afternoon in a
# Michigan December is a gift, the same number in July is a cold front. Rather
# than one fixed comfort band, the ideal range slides with the time of year.
# `winter` below is 0 at the height of summer and 1 at the depths of winter
# (temperatures lag the sun by about a month, so the coldest point is late
# January), scaled down toward the equator where the seasons barely differ.
_COLDEST_DAY_OF_YEAR = 20


def _winter_factor(lat: float, day_iso: str) -> float:
    try:
        doy = _date.fromisoformat(day_iso[:10]).timetuple().tm_yday
    except ValueError:
        return 0.0
    coldest = _COLDEST_DAY_OF_YEAR + (182 if lat < 0 else 0)
    seasonal = (1 + math.cos(2 * math.pi * (doy - coldest) / 365)) / 2
    return seasonal * min(1.0, abs(lat) / 40)


def _comfort_band(winter: float) -> tuple[float, float]:
    """(low, high) °F "feels like" range that scores perfectly. Summer keeps
    the classic 68-80; by midwinter it has slid down to roughly 44-70 — a
    ~45°F day in a Michigan January is the kind people go outside for."""
    return 68 - 24 * winter, 80 - 10 * winter


def _temp_score(apparent_f: float, winter: float = 0.0) -> float:
    # Perfect inside the comfort band, falling off outside it. Below the band
    # it falls a gentle 2.5 points per degree (so a plain cold-but-dry winter
    # day lands mid-scale rather than at the floor — it's just winter), and
    # the bad end is handled by the label caps in _label.
    low, high = _comfort_band(winter)
    if low <= apparent_f <= high:
        return 100.0
    if apparent_f < low:
        return max(0.0, 100 - (low - apparent_f) * 2.5)
    return max(0.0, 100 - (apparent_f - high) * 4.0)


def _precip_score(prob_pct: float, sum_in: float) -> float:
    # Probability dominates; a nonzero total amount adds an extra penalty on
    # top, since even a low-probability downpour ruins the day if it hits.
    score = 100 - prob_pct
    if sum_in > 0.1:
        score -= min(30.0, sum_in * 40)
    return max(0.0, score)


def _wind_score(speed_mph: float, gust_mph: float) -> float:
    # Comfortable up to a light breeze; sustained wind past ~5 mph costs
    # steadily, and gusts past 25 mph dock extra on top of that.
    score = 100 - max(0.0, speed_mph - 5) * 4
    if gust_mph > 25:
        score -= min(30.0, (gust_mph - 25) * 2)
    return max(0.0, min(100.0, score))


def _sun_score(sunshine_s: float, daylight_s: float, winter: float = 0.0) -> float:
    if not daylight_s:
        return 50.0
    # Winter skies are cloudier almost everywhere, so full marks come at a
    # lower share of the daylight (60% in midwinter) instead of grading every
    # December day against a July sky.
    expected = 100 - 40 * winter
    return max(0.0, min(100.0, sunshine_s / daylight_s * 100 / expected * 100))


def _humidity_score(rh_pct: float, winter: float = 0.0) -> float:
    # Humidity is about stickiness; in cold air the same percentage is
    # unremarkable, so the threshold rises with winter.
    threshold = 60 + 20 * winter
    if rh_pct <= threshold:
        return 100.0
    return max(0.0, 100 - (rh_pct - threshold) * 2.5)


# NWS's own forecaster-written text uses a standardized probability-of-
# precipitation vocabulary: "Slight Chance" (~20%), "Chance" (~30-50%),
# "Likely" (~60-70%), no qualifier at all (~80-100%). Open-Meteo's own
# precipitation_probability_max is a *different model's* number for the same
# day and can legitimately disagree — a day can read "28%" from Open-Meteo
# while NWS's own forecaster writes "Chance Showers And Thunderstorms".
# Checking both catches cases the raw probability number alone misses.
_LIKELY_RE = re.compile(r"\blikely\b", re.IGNORECASE)
# Captures whatever qualifier word(s) sit right before "thunderstorm(s)" —
# NWS always states it immediately beforehand ("Slight Chance ... Thunder-
# storms", "Chance ... Thunderstorms", "Thunderstorms Likely") — so this is
# what tells a routine summer pop-up storm mention apart from a real one.
_THUNDER_CONTEXT_RE = re.compile(r"([a-z ]{0,30})thunderstorms?", re.IGNORECASE)

_LABEL_ORDER = ["Not Great", "Meh", "Fair", "Good", "Great"]


# Highest score each label can show (the next label's threshold minus one).
_BAND_TOP = {"Not Great": 39, "Meh": 54, "Fair": 69, "Good": 84, "Great": 100}


def _cap_label(label: str, ceiling: str) -> str:
    return ceiling if _LABEL_ORDER.index(label) > _LABEL_ORDER.index(ceiling) else label


def _thunder_confidence(text: str) -> Optional[str]:
    """None if thunderstorms aren't mentioned at all. "low" if every mention
    is hedged as "slight chance" (NWS's lowest, ~20%, tier — common on an
    otherwise ordinary summer day and not worth tanking the label over).
    "high" for anything more confident than that — "Chance", "Likely", or
    unqualified."""
    matches = _THUNDER_CONTEXT_RE.findall(text)
    if not matches:
        return None
    if all("slight chance" in m for m in matches):
        return "low"
    return "high"


def _rain_severity(precip_prob: float, precip_sum_in: float, nws_text: str) -> Optional[str]:
    """How much a day's rain chances should hold back its label, independent
    of the plain weighted score — a low *probability* can still mean a real
    rain event (28% chance of 1.5") that a percentage-only rule would miss
    entirely, and anything beyond a "slight chance" of thunderstorms carries
    lightning/gust/hail risk a same-probability drizzle doesn't. Two tiers,
    worse wins:
      "severe"   — thunderstorms mentioned as more than a slight chance, a
                   substantial rain total (>1"), or a high probability
                   (>=70%). Caps at "Meh": a day with real storm potential
                   shouldn't read as good news even if temperature/wind/sun
                   happened to average out pleasant.
      "moderate" — a slight-chance thunderstorm mention, NWS says "likely",
                   a meaningful rain total (>0.5"), or a coin-flip-or-worse
                   probability (>=40%). Caps at "Fair".
    """
    text = (nws_text or "").lower()
    thunder = _thunder_confidence(text)
    has_likely = bool(_LIKELY_RE.search(text))

    if thunder == "high" or precip_sum_in > 1.0 or precip_prob >= 70:
        return "severe"
    if thunder == "low" or has_likely or precip_sum_in > 0.5 or precip_prob >= 40:
        return "moderate"
    return None


def _label(score: float, severity: Optional[str], temp_component: float = 100.0, wind_component: float = 100.0) -> str:
    if score >= 85:
        label = "Great"
    elif score >= 70:
        label = "Good"
    elif score >= 55:
        label = "Fair"
    elif score >= 40:
        label = "Meh"
    else:
        label = "Not Great"

    if severity == "severe":
        label = _cap_label(label, "Meh")
    elif severity == "moderate":
        label = _cap_label(label, "Fair")
    # Temperature is only 30% of the score, so a calm, dry, sunny day at a
    # truly miserable temperature would otherwise still average out to "Good".
    # Like rain, a bad enough temperature holds the label back on its own — and
    # "Great" needs the temperature to be genuinely comfortable.
    if temp_component < 15:
        label = _cap_label(label, "Not Great")
    elif temp_component < 40:
        label = _cap_label(label, "Meh")
    elif temp_component < 65:
        label = _cap_label(label, "Fair")
    elif temp_component < 90:
        label = _cap_label(label, "Good")
    # Same for wind: it's 15% of the score, so a 48 mph gust day could still
    # average out to "Good". Dangerous gusts or a steady gale hold it back.
    if wind_component < 10:
        label = _cap_label(label, "Meh")
    elif wind_component < 30:
        label = _cap_label(label, "Fair")
    return label


_SNOW_RE = re.compile(r"snow|flurr|blizzard", re.IGNORECASE)
_MIX_RE = re.compile(r"sleet|freezing|wintry|ice\b|icy", re.IGNORECASE)


def _wet_noun(nws_text: str, high_f: float) -> str:
    """What's falling, for wording the reasons: "rain", "snow" or "wintry
    mix". NWS's own text is the authority; without it, a freezing high means
    it's not rain."""
    if _MIX_RE.search(nws_text):
        return "wintry mix"
    if _SNOW_RE.search(nws_text):
        return "snow"
    if not nws_text and high_f <= 34:
        return "snow"
    return "rain"


def _mild_reason(apparent_f: float, components: dict, comfort_low: float, wet: str = "rain") -> Optional[str]:
    """The single factor that cost the most weighted points, in a mild word.
    For days that aren't great but where no one factor was bad enough to trip
    _reasons' thresholds (a bit warm + a bit humid + a bit breezy adds up to
    "Fair", with nothing individually flagged) — without this such a day
    shows a label and no explanation at all."""
    deficits = {k: WEIGHTS[k] * (100 - components[k]) for k in WEIGHTS}
    worst = max(deficits, key=deficits.get)
    if deficits[worst] < 3:  # effectively perfect on every factor
        return None
    return {
        "temp": "cool" if apparent_f < comfort_low else "warm",
        "precip": f"some {wet} chance",
        "sun": "some clouds",
        "wind": "breezy",
        "humidity": "a bit humid",
    }[worst]


def _reasons(
    apparent_f: float,
    components: dict,
    severity: Optional[str],
    has_thunder: bool,
    needs_reason: bool,
    comfort_low: float,
    wet: str = "rain",
) -> list[str]:
    """Short plain-language notes for whichever factors dragged the score
    down, worst first — so the card can say *why*, not just show a number."""
    candidates = []
    if components["temp"] < 60:
        candidates.append((components["temp"], "cold" if apparent_f < comfort_low else "hot"))
    if components["precip"] < 60:
        candidates.append((components["precip"], f"{wet} likely"))
    if components["sun"] < 45:
        candidates.append((components["sun"], "cloudy"))
    if components["wind"] < 60:
        candidates.append((components["wind"], "windy"))
    if components["humidity"] < 60:
        candidates.append((components["humidity"], "humid"))
    candidates.sort(key=lambda c: c[0])
    reasons = [note for _, note in candidates[:2]]
    # If rain severity is what capped the label (see _label), make sure
    # that's actually visible instead of only ever showing whichever two
    # factors happened to score lowest — and say "thunderstorms" specifically
    # when that's the actual reason, not just generic rain.
    top_reason = "thunderstorms possible" if has_thunder else f"{wet} likely"
    if severity and top_reason not in reasons:
        reasons = [top_reason, *[r for r in reasons if r != f"{wet} likely"][:1]]
    if not reasons and needs_reason:
        mild = _mild_reason(apparent_f, components, comfort_low, wet)
        if mild:
            reasons = [mild]
    return reasons


def _score_day(i: int, daily: dict, nws_text_for_date: Optional[str] = None, lat: float = 40.0) -> Optional[dict]:
    try:
        apparent_f = daily["apparent_temperature_max"][i]
        high_f = daily["temperature_2m_max"][i]
        precip_prob = daily["precipitation_probability_max"][i]
        precip_sum = daily["precipitation_sum"][i]
        wind_mph = daily["windspeed_10m_max"][i]
        gust_mph = daily["windgusts_10m_max"][i]
        sunshine_s = daily["sunshine_duration"][i]
        daylight_s = daily["daylight_duration"][i]
        humidity_pct = daily["relative_humidity_2m_mean"][i]
    except (KeyError, IndexError):
        return None
    if apparent_f is None or high_f is None:
        return None

    winter = _winter_factor(lat, daily["time"][i])
    comfort_low, _ = _comfort_band(winter)
    components = {
        "temp": _temp_score(apparent_f, winter),
        "precip": _precip_score(precip_prob or 0, precip_sum or 0),
        "sun": _sun_score(sunshine_s or 0, daylight_s or 0, winter),
        "wind": _wind_score(wind_mph or 0, gust_mph or 0),
        "humidity": _humidity_score(humidity_pct if humidity_pct is not None else 50, winter),
    }
    score = round(sum(WEIGHTS[k] * v for k, v in components.items()))
    precip_prob_val = precip_prob or 0
    precip_sum_val = precip_sum or 0
    severity = _rain_severity(precip_prob_val, precip_sum_val, nws_text_for_date or "")
    has_thunder = _thunder_confidence((nws_text_for_date or "").lower()) is not None

    label = _label(score, severity, components["temp"], components["wind"])
    # When a cap lowered the label, bring the number down with it — a card
    # reading "80 · Fair" looks like a bug. The score never exceeds the top of
    # its label's band.
    score = min(score, _BAND_TOP[label])
    wet =_wet_noun(nws_text_for_date or "", high_f)

    return {
        "date": daily["time"][i],
        "score": score,
        "label": label,
        "reasons": _reasons(apparent_f, components, severity, has_thunder, label != "Great", comfort_low, wet),
        "high_f": round(high_f),
        "precip_probability_pct": round(precip_prob) if precip_prob is not None else None,
        "wind_mph": round(wind_mph) if wind_mph is not None else None,
        "sunshine_pct": round(components["sun"]),
    }


async def get_nice_day_forecast(lat: float, lon: float) -> dict:
    async def fetch():
        async with httpx.AsyncClient(headers=HEADERS, timeout=10) as client:
            try:
                resp = await client.get(
                    FORECAST_URL,
                    params={
                        "latitude": lat,
                        "longitude": lon,
                        "daily": DAILY_FIELDS,
                        "temperature_unit": "fahrenheit",
                        "windspeed_unit": "mph",
                        "precipitation_unit": "inch",
                        "timezone": "auto",
                        # NWS's forecast periods run "Today" through roughly a
                        # week out counted in *day/night periods*, not
                        # calendar days — late in the day, "Today" has
                        # already passed and the visible period list shifts
                        # to cover one extra calendar date beyond a flat
                        # 7-day window (e.g. it can include next Sunday when
                        # today is already Sunday evening). 10 days leaves
                        # comfortable headroom so every date a forecast card
                        # might show always has a matching score.
                        "forecast_days": 10,
                    },
                )
                resp.raise_for_status()
            except httpx.HTTPStatusError as exc:
                raise HTTPException(exc.response.status_code, "Model guidance request failed") from exc
            except httpx.HTTPError as exc:
                raise HTTPException(502, "Could not reach the model guidance service") from exc
            return resp.json()

    async def fetch_nws_text_by_date() -> dict:
        # Best-effort: NWS coverage-area failures, non-US locations, or a
        # transient upstream error should degrade to "no cross-check"
        # rather than take the whole Nice Day Forecast down over a feature
        # that's meant to be a second opinion, not a dependency.
        try:
            forecast = await nws.get_forecast(lat, lon)
        except Exception:
            return {}
        # Combine both the daytime and nighttime period's text for each
        # date — NWS's confidence can jump between the two (e.g. "Chance"
        # during the day, "Likely" overnight for the same calendar date),
        # and a day isn't fully described by only half of it.
        by_date: dict[str, list[str]] = {}
        for p in forecast.get("periods", []):
            date = (p.get("start_time") or "")[:10]
            if date and p.get("short_forecast"):
                by_date.setdefault(date, []).append(p["short_forecast"])
        return {date: " ".join(texts) for date, texts in by_date.items()}

    # 30 min TTL: model runs update every few hours, so this just avoids
    # refetching on every dashboard refresh tick. The NWS text lookup has
    # its own cache (nws.get_forecast), so it's fetched fresh here each
    # time but rarely actually hits the network.
    data, nws_text_by_date = await asyncio.gather(
        cached(f"nice-day:{lat:.4f},{lon:.4f}", 1800, fetch),
        fetch_nws_text_by_date(),
    )
    daily = data.get("daily") or {}
    days = [_score_day(i, daily, nws_text_by_date.get(daily["time"][i]), lat) for i in range(len(daily.get("time", [])))]
    return {"days": [d for d in days if d is not None]}
