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

"""Bounded process-local cache. Active requests are independent of LRU eviction."""
from __future__ import annotations

import asyncio
from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timezone
from time import monotonic
from typing import Awaitable, Callable, Generic, TypeVar

T = TypeVar("T")
MAX_ENTRIES = 512


@dataclass(frozen=True)
class Reading(Generic[T]):
    value: T
    stored: float
    retrieved_at: str
    expires: float
    discard_at: float

    def metadata(self, issued_at=None) -> dict:
        now = monotonic()
        return {
            "retrieved_at": self.retrieved_at,
            "issued_at": issued_at,
            "age_seconds": int(now - self.stored),
            "stale": now >= self.expires,
        }


@dataclass
class Flight:
    task: asyncio.Task
    users: int = 0


_store: OrderedDict[str, Reading] = OrderedDict()
_flights: dict[str, Flight] = {}


async def _load(key, ttl, max_age, fetch_fn):
    value = await fetch_fn()
    now = monotonic()
    # A bounded sweep on a miss also releases cold keys no one requests again.
    for expired in [k for k, item in _store.items() if item.discard_at <= now]:
        del _store[expired]
    reading = Reading(value, now, datetime.now(timezone.utc).isoformat(),
                      now + ttl, now + max(ttl, max_age))
    _store[key] = reading
    _store.move_to_end(key)
    while len(_store) > MAX_ENTRIES:
        _store.popitem(last=False)
    return reading


async def read(key: str, ttl_seconds: float, fetch_fn: Callable[[], Awaitable[T]],
               *, max_age: float = 0) -> Reading[T]:
    """max_age is the absolute age limit for fallback after a failed refresh."""
    entry = _store.get(key)
    if entry and monotonic() < entry.expires:
        _store.move_to_end(key)
        return entry

    # No await between lookup and registration. Cancellation by one request
    # must not cancel another caller's work, or leave an abandoned fetch.
    flight = _flights.get(key)
    if flight is None:
        flight = Flight(asyncio.create_task(_load(key, ttl_seconds, max_age, fetch_fn)))
        _flights[key] = flight
    flight.users += 1
    try:
        return await asyncio.shield(flight.task)
    except Exception:
        if entry and max_age and monotonic() - entry.stored < max_age:
            return entry
        raise
    finally:
        flight.users -= 1
        if not flight.users:
            del _flights[key]
            if not flight.task.done():
                flight.task.cancel()
                await asyncio.gather(flight.task, return_exceptions=True)


async def cached(key: str, ttl_seconds: float, fetch_fn: Callable[[], Awaitable[T]]) -> T:
    return (await read(key, ttl_seconds, fetch_fn)).value
