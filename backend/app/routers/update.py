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

from fastapi import APIRouter, HTTPException, Request

from ..services import updater

router = APIRouter(prefix="/api/update", tags=["update"])

_LOOPBACK = {"127.0.0.1", "::1", "localhost"}


def _from_this_machine(request: Request) -> bool:
    # Anyone who can reach the server can read the status, but installing
    # software is for whoever is at the machine itself (the Pi's own
    # touchscreen browser). A reverse proxy makes every request look local,
    # so a forwarded request is never treated as being from this machine.
    if request.headers.get("x-forwarded-for") or request.headers.get("forwarded"):
        return False
    return bool(request.client) and request.client.host in _LOOPBACK


@router.get("/status")
async def update_status(request: Request, refresh: bool = False):
    await updater.check(force=refresh)
    return {**await updater.status(), "can_apply": _from_this_machine(request)}


@router.post("/apply")
async def update_apply(request: Request):
    if not _from_this_machine(request):
        raise HTTPException(403, "Updates can only be started from the machine the dashboard runs on.")
    # A custom header can't be sent by a plain cross-site form post, and the
    # CORS policy doesn't allow it from other origins — so a web page you
    # happen to have open can't trigger an update behind your back.
    if request.headers.get("x-weather-dashboard") != "update":
        raise HTTPException(400, "Missing request header.")
    try:
        return await updater.apply()
    except updater.UpdateRefused as exc:
        raise HTTPException(409, str(exc)) from exc
