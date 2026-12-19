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

"""One pool per provider and a deadline across all calls in a weather route."""
import asyncio
from contextlib import AsyncExitStack, asynccontextmanager

import httpx
from fastapi import HTTPException, Request
from fastapi.routing import APIRoute

from .config import USER_AGENT

ROUTE_SECONDS = 14  # browser aborts at 16s
_clients: dict[str, httpx.AsyncClient] = {}


class WeatherRoute(APIRoute):
    def get_route_handler(self):
        handle = super().get_route_handler()

        async def bounded(request: Request):
            try:
                return await asyncio.wait_for(handle(request), timeout=ROUTE_SECONDS)
            except asyncio.TimeoutError as exc:
                raise HTTPException(504, "Weather provider deadline exceeded") from exc

        return bounded


@asynccontextmanager
async def pools():
    async with AsyncExitStack() as stack:
        try:
            for name in ("nws", "spc", "radar", "model", "geocode"):
                headers = {"User-Agent": USER_AGENT}
                if name == "nws":
                    headers["Accept"] = "application/geo+json"
                _clients[name] = await stack.enter_async_context(httpx.AsyncClient(
                    headers=headers,
                    limits=httpx.Limits(max_connections=16, max_keepalive_connections=8),
                    timeout=httpx.Timeout(10, connect=4, pool=2),
                ))
            yield
        finally:
            _clients.clear()


def client_for(provider: str) -> httpx.AsyncClient:
    return _clients[provider]
