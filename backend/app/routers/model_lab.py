# SPDX-License-Identifier: GPL-3.0-or-later
# No warranty. Use official NWS guidance for safety decisions.
"""Serve a small window of HRRR Zarr chunks without native Pi dependencies."""

import asyncio
import base64
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
import logging
import struct

import httpx
from fastapi import APIRouter, HTTPException, Query

from ..cache import cached

router = APIRouter()
ROOT = "https://hrrrzarr.s3.amazonaws.com/sfc"
FIELDS = {
    "echo": "entire_atmosphere/REFC",
    "snow": "surface/ASNOW_acc_fcst",
}
# Compressed chunks only. Keep the model cache separate from alerts.
_tiles = OrderedDict()
_gate = asyncio.Semaphore(2)
log = logging.getLogger(__name__)


def window(x, y):
    # A 303 km square can intersect at most four chunks.
    return [(j, i)
            for j in range(max(y - 50, 0) // 150, min(y + 50, 1058) // 150 + 1)
            for i in range(max(x - 50, 0) // 150, min(x + 50, 1798) // 150 + 1)]


async def binary(client, url, size):
    if url in _tiles:
        _tiles.move_to_end(url)
        return _tiles[url]
    async with client.stream("GET", url) as response:
        response.raise_for_status()
        buf = bytearray()
        async for part in response.aiter_bytes():
            if len(buf) + len(part) > size + 16:
                raise ValueError("Oversize Blosc chunk")
            buf.extend(part)
    if len(buf) < 16 or struct.unpack_from("<I", buf, 4)[0] != size or struct.unpack_from("<I", buf, 12)[0] != len(buf):
        raise ValueError("Incomplete Blosc chunk")
    _tiles[url] = bytes(buf)
    while len(_tiles) > 32 or sum(map(len, _tiles.values())) > 16 * 1024**2:
        _tiles.popitem(last=False)
    return _tiles[url]


async def field(client, base, name, cells):
    path = FIELDS[name]
    group = f"{base}/{path}"
    array = f"{group}/{path}"

    async def metadata():
        response = await client.get(array + "/.zarray")
        response.raise_for_status()
        data = response.json()
        count = data["shape"][0]
        if not (isinstance(count, int) and 12 <= count <= 48 and
                data["shape"] == [count, 1059, 1799] and
                data["chunks"] == [count, 150, 150] and data["order"] == "C" and
                data["compressor"]["id"] == "blosc" and data["dtype"] == "<f4" and
                not data.get("filters")):
            raise ValueError("Unexpected HRRR schema")
        attrs = await client.get(array + "/.zattrs")
        attrs.raise_for_status()
        period = next(c for c in attrs.json()["coordinates"].split()
                      if c.startswith("forecast_period") and c.replace("_", "").isalnum())
        axis = await client.get(f"{group}/{period}/.zarray")
        axis.raise_for_status()
        if axis.json()["dtype"] != "<i8" or axis.json()["shape"] != [count]:
            raise ValueError("Unexpected HRRR time coordinates")
        return count, period

    count, period = await cached("hrrr:" + array, 3600, metadata)
    # Snow and reflectivity do not have identical lead times. Send the
    # archive's actual coordinate array with each field, never zip by index.
    requests = [binary(client, f"{group}/{period}/0", 8 * count)]
    requests.extend(binary(client, f"{array}/0.{j}.{i}", count * 90000) for j, i in cells)
    parts = await asyncio.gather(*requests, return_exceptions=True)
    for part in parts:
        if isinstance(part, Exception):
            raise part
    return [base64.b64encode(part).decode("ascii") for part in parts]


async def latest(x, y):
    cells = window(x, y)
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    async with _gate, httpx.AsyncClient(timeout=4) as client:
        for age in range(1, 7):
            run = now - timedelta(hours=age)
            base = f"{ROOT}/{run:%Y%m%d}/{run:%Y%m%d_%H}z_fcst.zarr"
            values = await asyncio.gather(*(field(client, base, name, cells) for name in FIELDS),
                                          return_exceptions=True)
            errors = [v for v in values if isinstance(v, Exception)]
            if not errors:
                return dict(run=run.isoformat(), cells=cells, **dict(zip(FIELDS, values)))
            log.info("HRRR cycle %s unavailable: %s", run, errors[0])
    raise HTTPException(503, "No complete HRRR run in the past six hours. Please retry later.")


@router.get("/api/model-lab")
async def model_lab(x: int = Query(..., ge=0, le=1798), y: int = Query(..., ge=0, le=1058)):
    try:
        return await asyncio.wait_for(latest(x, y), timeout=28)
    except asyncio.TimeoutError:
        raise HTTPException(504, "The HRRR archive took too long to respond.") from None
