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

from fastapi import APIRouter, Query

from ..upstream import WeatherRoute
from ..services import nws

router = APIRouter(route_class=WeatherRoute, prefix="/api", tags=["nws"])


@router.get("/conditions")
async def conditions(lat: float = Query(...), lon: float = Query(...)):
    return await nws.get_current_conditions(lat, lon)


@router.get("/forecast")
async def forecast(lat: float = Query(...), lon: float = Query(...)):
    return await nws.get_forecast(lat, lon)


@router.get("/forecast/hourly")
async def forecast_hourly(lat: float = Query(...), lon: float = Query(...)):
    return await nws.get_hourly_forecast(lat, lon)


@router.get("/afd")
async def afd(lat: float = Query(...), lon: float = Query(...)):
    return await nws.get_afd(lat, lon)
