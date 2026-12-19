# SPDX-License-Identifier: GPL-3.0-or-later
import asyncio
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from fastapi import HTTPException

from app import cache, upstream
from app.main import app, lifespan
from app.services import nws, spc, updater


class WeatherTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        cache._store.clear()
        self.addCleanup(cache._store.clear)

    async def test_shared_fetch_survives_cancellation_and_eviction(self):
        release = asyncio.Event()
        with patch.object(cache, "MAX_ENTRIES", 1):
            await cache.cached("a", 0, AsyncMock(return_value="old"))
            load = AsyncMock(side_effect=release.wait)
            first = asyncio.create_task(cache.cached("a", 60, load))
            second = asyncio.create_task(cache.cached("a", 60, load))
            await asyncio.sleep(0)
            await cache.cached("b", 60, AsyncMock(return_value="b"))
            first.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await first
            release.set()
            self.assertTrue(await second)
            self.assertTrue(await cache.cached("a", 60, load))
            self.assertEqual(load.await_count, 1)
            self.assertEqual(list(cache._store), ["a"])
            self.assertFalse(cache._flights)

    async def test_cold_keys_are_released_on_next_write(self):
        with patch.object(cache, "monotonic", return_value=0) as clock:
            await cache.cached("short", 5, AsyncMock(return_value="first"))
            clock.return_value = 7
            await cache.cached("recent", 5, AsyncMock(return_value="second"))
            self.assertEqual(list(cache._store), ["recent"])

    async def test_many_keys_remain_bounded(self):
        async def fetch():
            return 7
        with patch.object(cache, "MAX_ENTRIES", 16):
            for key in range(100):
                await cache.cached(str(key), 60, fetch)
            self.assertEqual(len(cache._store), 16)
            self.assertFalse(cache._flights)

    async def test_stale_feed_has_original_timestamp_and_hard_cutoff(self):
        with patch.object(cache, "monotonic", return_value=0) as clock, patch.object(
            spc, "_fetch_rss_items", return_value=[]
        ) as rss:
            first = await spc.get_mesoscale_discussions()
            rss.side_effect = HTTPException(502)
            clock.return_value = 90
            stale = await spc.get_mesoscale_discussions()
            self.assertTrue(stale["freshness"]["stale"])
            self.assertEqual(stale["freshness"]["age_seconds"], 90)
            self.assertEqual(stale["freshness"]["retrieved_at"], first["freshness"]["retrieved_at"])
            clock.return_value = 600
            with self.assertRaises(HTTPException):
                await spc.get_mesoscale_discussions()
            self.assertFalse(cache._flights)

    async def test_failed_refresh_can_recover(self):
        load = AsyncMock(side_effect=[ValueError(), "ok"])
        with self.assertRaises(ValueError):
            await cache.cached("x", 60, load)
        self.assertEqual(await cache.cached("x", 60, load), "ok")

    async def test_degraded_point_keeps_zone_matches(self):
        point = {"relativeLocation": {"properties": {"state": "MI"}}, "county": "/MIC065"}

        async def get(url, params):
            if "point" in params:
                raise HTTPException(502)
            return {"features": [{"properties": {"id": "a", "geocode": {"UGC": ["MIC065"]}}}]}

        with patch.object(nws, "get_point_meta", return_value=point), patch.object(nws, "_get_json", get):
            result = await nws.get_alerts(42, -84)
        self.assertTrue(result["degraded"])
        self.assertTrue(result["alerts"][0]["is_local"])

    async def test_point_only_is_one_request(self):
        data = {"features": [{"properties": {"id": "a"}}]}
        with patch.object(nws, "get_point_meta", return_value={}), patch.object(
            nws, "_get_json", return_value=data
        ) as get:
            result = await nws.get_alerts(42, -84)
        self.assertEqual(get.await_count, 1)
        self.assertFalse(result["degraded"])
        self.assertTrue(result["alerts"][0]["is_local"])

    async def test_coverage_error_is_not_empty(self):
        with patch.object(nws, "get_point_meta", return_value={}), patch.object(
            nws, "_get_json", side_effect=HTTPException(404)
        ):
            with self.assertRaises(HTTPException) as error:
                await nws.get_alerts(42, -84)
            self.assertEqual(error.exception.status_code, 404)

    async def test_empty_vs_malformed(self):
        with patch.object(nws, "get_point_meta", return_value={}), patch.object(
            nws, "_get_json", side_effect=[{}, {"features": []}]
        ):
            with self.assertRaises(HTTPException):
                await nws.get_alerts(42, -84)
            result = await nws.get_alerts(42, -84)
            self.assertEqual(result["alerts"], [])

    async def test_route_deadline_cancels_unclaimed_work(self):
        async def slow(*args, **kwargs):
            await asyncio.sleep(30)

        with patch.object(upstream, "ROUTE_SECONDS", 0.05), patch.object(nws, "_get_json", slow):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                response = await client.get("/api/conditions?lat=42&lon=-84")
                self.assertEqual(response.status_code, 504)
                self.assertEqual((await client.get("/api/health")).status_code, 200)
        self.assertFalse(cache._flights)

    async def test_reuse_and_shutdown(self):
        with patch.object(updater, "settle_after_restart"), patch.object(updater, "background_loop"):
            async with lifespan(app):
                radar = upstream.client_for("radar")
                self.assertIs(radar, upstream.client_for("radar"))
                self.assertNotEqual(radar.headers["accept"], upstream.client_for("nws").headers["accept"])
                with patch.object(radar, "get", return_value=httpx.Response(
                    200, content=b"tile", request=httpx.Request("GET", "https://test")
                )) as get:
                    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
                        for frame in range(2):
                            response = await client.get(f"/api/radar/tile/{frame}.png")
                            self.assertEqual(response.content, b"tile")
                    self.assertEqual(get.await_count, 2)
            self.assertTrue(radar.is_closed)

    async def test_forecast_issue_and_retrieval_times(self):
        data = {"properties": {"periods": [], "generatedAt": "2026-12-18T00:00:00Z"}}
        with patch.object(nws, "get_point_meta", return_value={"forecast": "f"}), patch.object(
            nws, "_get_json", return_value=data
        ):
            forecast = await nws.get_forecast(42, -84)
        self.assertEqual(forecast["freshness"]["issued_at"], data["properties"]["generatedAt"])
        self.assertTrue(forecast["freshness"]["retrieved_at"])

    async def test_daily_precipitation_preserves_zero_and_missing(self):
        day = {"name": "Today", "temperature": 60, "temperatureUnit": "F", "shortForecast": "Sunny"}
        data = {"properties": {"periods": [
            {**day, "probabilityOfPrecipitation": {"value": 0}},
            {**day, "probabilityOfPrecipitation": {"value": 45}},
            {**day, "probabilityOfPrecipitation": None},
        ]}}
        with patch.object(nws, "get_point_meta", return_value={"forecast": "f"}), patch.object(
            nws, "_get_json", return_value=data
        ):
            forecast = await nws.get_forecast(42, -84)
        self.assertEqual([p["precip_probability_pct"] for p in forecast["periods"]], [0, 45, None])
