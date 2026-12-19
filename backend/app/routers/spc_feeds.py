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

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Query

from ..upstream import WeatherRoute
from ..services import spc

router = APIRouter(route_class=WeatherRoute, prefix="/api", tags=["spc-feeds"])


@router.get("/mesoscale-discussions")
async def mesoscale_discussions(lat: Optional[float] = Query(None), lon: Optional[float] = Query(None)):
    return await spc.get_mesoscale_discussions(lat, lon)
