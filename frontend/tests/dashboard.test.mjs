// SPDX-License-Identifier: GPL-3.0-or-later
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

// Exercise the actual production bundles without contacting weather providers.
async function dashboard(t, overrides = {}, query = "") {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const requests = [];
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on("pageerror", err => errors.push(err.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, []);
  });
  await page.clock.install();
  await page.addInitScript(() => {
    localStorage.setItem("wx_dashboard_location", JSON.stringify({ lat: 42, lon: -84, label: "Test" }));
  });
  const data = {
    "/api/conditions": { temperature_f: 61, station_name: "Test station" },
    "/api/alerts": { alerts: [], state: "MI" },
    "/api/outlook": { type: "FeatureCollection", features: [] },
    "/api/forecast": { periods: [] },
    "/api/mesoscale-discussions": { items: [] },
    "/api/experimental/nice-day": { days: [] },
    "/api/radar/frames": { radar: { past: [] } },
    "/api/afd": { text: "Test discussion" },
  };
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.hostname !== "wx.test") return route.abort();
    const path = url.pathname;
    requests.push(path + url.search);
    if (path === "/") return route.fulfill({ path: resolve("dist/index.html") });
    if (path.startsWith("/assets/")) return route.fulfill({ path: resolve("dist", path.slice(1)) });
    if (overrides[path]) return overrides[path](route, url);
    return route.fulfill({ json: data[path] || {} });
  });
  await page.goto("http://wx.test/" + query);
  return { page, count: fragment => requests.filter(url => url.includes(fragment)).length };
}

const unavailable = route => route.fulfill({ status: 503, json: { detail: "Feed down" } });

test("failed feeds never give an all-clear, and retries recover", async t => {
  let failed = true;
  const { page } = await dashboard(t, {
    "/api/alerts": r => failed ? unavailable(r) : r.fulfill({ json: { alerts: [] } }),
    "/api/outlook": unavailable,
  });
  await page.locator(".feedError").waitFor();
  await page.getByText("Tor unavailable").waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /No active alerts|No active watches/);
  failed = false;
  await page.clock.fastForward(60000);
  await page.getByText(/No active watches/).waitFor();
});

test("shared polling, refresh, responsive cards and deferred map", async t => {
  const { page, count } = await dashboard(t);
  await page.getByText(/No active watches/).waitFor();
  await page.locator(".outlookBreakdownChips").waitFor();
  assert.equal(count("/api/alerts"), 1);
  assert.equal(count("hazard=cat"), 1);
  assert.equal(count("/assets/MapView"), 0);
  for (const width of [390, 900, 1366, 3440]) {
    await page.setViewportSize({ width, height: 850 });
    assert.ok(await page.evaluate(() =>
      document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll(".card")].every(card => card.scrollWidth <= card.clientWidth)
    ));
  }
  await page.locator(".mapToggle").click();
  await page.locator(".leaflet-container").waitFor();
  assert.equal(count("/api/alerts"), 1);
  await page.locator(".mapToggle").click();
  const before = count("hazard=cat");
  const refreshed = page.waitForRequest("**/api/outlook?day=1&hazard=cat");
  await page.clock.fastForward(300000);
  await refreshed;
  assert.equal(count("hazard=cat"), before + 1);
});

test("late responses cannot populate a newly selected location", async t => {
  let release;
  const wait = new Promise(resolve => { release = resolve; });
  const { page } = await dashboard(t, {
    "/api/alerts": async (r, url) => {
      if (url.searchParams.get("lat") === "42") {
        await wait;
        return r.fulfill({ json: { alerts: [{ id: "old", event: "Old alert", is_local: true }] } });
      }
      return r.fulfill({ json: { alerts: [], state: "OH" } });
    },
  });
  await page.locator(".locationForm input").fill("41,-82");
  await page.locator(".locationForm input").press("Enter");
  await page.getByText(/No active watches/).waitFor();
  const late = page.waitForResponse("**/api/alerts?lat=42&lon=-84");
  release();
  await late;
  await page.clock.runFor(100);
  assert.doesNotMatch(await page.locator("body").innerText(), /Old alert/i);
});

test("partial matching and stale discussion results are labelled", async t => {
  const { page } = await dashboard(t, {
    "/api/alerts": r => r.fulfill({ json: { alerts: [], degraded: true } }),
    "/api/mesoscale-discussions": r => r.fulfill({
      json: { items: [], freshness: { stale: true, age_seconds: 120 } },
    }),
  });
  await page.getByText(/Local alert matching incomplete/).waitFor();
  await page.getByText(/120s old/).waitFor();
  assert.doesNotMatch(await page.locator("body").innerText(), /No active/);
});

test("kiosk outage, timed rotation, manual navigation and swipe", async t => {
  const { page } = await dashboard(t, { "/api/alerts": unavailable, "/api/outlook": unavailable },
    "?kiosk=1&compact=1&scenes=conditions,days,mds&duration=10");
  await page.locator(".kioskGlanceAlert").getByText("Alerts unavailable").waitFor();
  await page.locator(".kioskGlanceOutlook").getByText("Unavailable", { exact: true }).waitFor();
  await page.clock.fastForward(10000);
  await page.locator(".kioskDaysScene").waitFor();
  await page.getByRole("button", { name: "Next scene" }).click();
  await page.locator(".kioskConditionsScene").waitFor();
  await page.mouse.move(500, 300);
  await page.mouse.down();
  await page.mouse.move(320, 300);
  await page.mouse.up();
  await page.locator(".kioskDaysScene").waitFor();
});

test("compact map reports failed overlays and loads only one alert feed", async t => {
  const { page, count } = await dashboard(t, { "/api/outlook": unavailable, "/api/alerts": unavailable },
    "?kiosk=1&compact=1&scenes=map");
  await page.locator(".leaflet-container").waitFor();
  await page.getByText("Outlook overlay unavailable").waitFor();
  await page.getByText("Alert overlay unavailable").waitFor();
  assert.equal(count("/api/alerts"), 1);
});
