// SPDX-License-Identifier: GPL-3.0-or-later
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "playwright-core";

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

// Exercise the actual production bundles without contacting weather providers.
async function dashboard(t, overrides = {}, query = "?view=dashboard") {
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
  await page.locator(".piStatus").getByText("Alerts unavailable").waitFor();
  await page.locator(".piOutlook").getByText("Unavailable", { exact: true }).waitFor();
  await page.clock.fastForward(10000);
  await page.locator(".piWeek").waitFor();
  await page.getByRole("button", { name: "Next scene" }).click();
  await page.locator(".piNow").waitFor();
  await page.mouse.move(500, 300);
  await page.mouse.down();
  await page.mouse.move(320, 300);
  await page.mouse.up();
  await page.locator(".piWeek").waitFor();
});

test("compact map reports failed overlays and loads only one alert feed", async t => {
  const { page, count } = await dashboard(t, { "/api/outlook": unavailable, "/api/alerts": unavailable },
    "?kiosk=1&compact=1&scenes=map");
  await page.locator(".leaflet-container").waitFor();
  await page.getByText("Outlook overlay unavailable").waitFor();
  await page.getByText("Alert overlay unavailable").waitFor();
  assert.equal(count("/api/alerts"), 1);
});

const compact = "?kiosk=1&compact=1";
const tap = (p, name) => p.getByRole("button", { name, exact: true }).click();
const examples = Array.from({length: 9}, (_, i) => ({
  id: "demo-" + i, is_local: true, severity: "Minor", event: "Advisory " + (i + 1),
  area_desc: "Several communities in the greater Lansing area including surrounding counties",
}));

test("Pi Now, Week and paged alerts fit landscape screens", async t => {
  const periods = Array.from({length: 14}, (_, i) => ({
    start_time: new Date(Date.now() + i * 3600000).toISOString(),
    is_daytime: i % 2 === 0, temperature: 62 - i,
    name: ["Today", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][i >> 1],
    short_forecast: "Chance Rain Showers then Partly Sunny", precip_probability_pct: i === 0 ? 0 : 45,
  }));
  const forecast = r => r.fulfill({json: { periods }});
  const { page } = await dashboard(t, {
    "/api/forecast": forecast, "/api/forecast/hourly": forecast,
    "/api/alerts": r => r.fulfill({json: {alerts: examples, freshness: {retrieved_at: new Date().toISOString()}}}),
    "/api/conditions": r => r.fulfill({json: {
      temperature_f: 101, text_description: "Partly cloudy", observed_at: new Date().toISOString(),
      humidity_pct: 36, wind_direction: "NNW", wind_mph: 18, pressure_inhg: 29.97, visibility_mi: 10,
    }}),
  }, compact);
  await tap(page, "Pause");
  for (const [width,height] of [[800,480], [1024,600], [1280,720]]) {
    await page.setViewportSize({width,height});
    for (const [tab, selector] of [["Now",".piChart"],["Week",".piDay + .piDay"],["Alerts 9",".piAlertRow"]]) {
      await tap(page, tab);
      await page.locator(selector).first().waitFor();
      const overflow = await page.evaluate(() =>
        [...document.querySelectorAll(".pi, .pi article, .kioskDots, .kioskBody")].filter(e =>
          e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1
        ).map(e => [e.className, e.scrollHeight - e.clientHeight]));
      assert.deepEqual(overflow, [], width + " " + tab + " " + JSON.stringify(overflow));
      if (tab === "Now") {
        assert.equal(await page.locator(".piChart circle").count(), 6);
        assert.match(await page.locator(".piHours").innerText(), /0%/);
      }
      if (tab === "Week") assert.equal(await page.locator(".piDay + .piDay").count(), 7);
    }
  }
  await tap(page, "Rotate");
  await page.clock.fastForward(8000);
  await page.getByText("Page 2 of 3").waitFor();
  await page.getByText("Advisory 5", {exact: true}).click();
  await page.clock.fastForward(30000);
  await tap(page, "Back to alerts");
  await tap(page, "Next ›");
  await page.getByText("Advisory 9", {exact:true}).waitFor();
  await tap(page, "Next ›");
  await page.getByText("Page 1 of 3").waitFor();
});

test("Pi display settings persist, change timing and pause rotation", async t => {
  const {page} = await dashboard(t, {}, compact);
  await page.setViewportSize({width:800,height:480});
  await tap(page, "Display");
  await tap(page, "10s");
  await tap(page, "On");
  await tap(page, "Done");
  await page.reload();
  await page.locator(".piDim .piNow").waitFor();
  await page.clock.fastForward(10000);
  await page.locator(".piWeek").waitFor();
  await tap(page, "Pause");
  await page.clock.fastForward(30000);
  await page.locator(".piWeek").waitFor();
  await tap(page, "Display");
  await tap(page, "Off");
  await tap(page, "Done");
  await page.locator(".piDim").waitFor({ state: "detached" });
});

test("new severe local alert interrupts full radar once, upstream and expired alerts do not", async t => {
  const warning = {id:"wx1", event:"Test warning", severity:"Severe", is_local:true};
  let alerts = [{...warning, is_local:false}, {...warning, expires:"2001-01-01T00:00:00Z"}];
  const {page, count} = await dashboard(t, {
    "/api/alerts": r => r.fulfill({json: {alerts}}),
    "/api/radar/frames": r => r.fulfill({json: {radar: {past: [
      { time: 1760000000, path: "/test/1" }, { time: 1760000600, path: "/test/2" },
    ]}}}),
  }, compact + "&scenes=map");
  await page.setViewportSize({width:800,height:480});
  await tap(page, "Full screen");
  await page.locator(".piFull").waitFor();
  await page.locator(".piRadar button").first().click();
  await page.locator(".piRadar").getByText("Play").waitFor();
  await page.getByRole("slider").press("Home");
  assert.equal(await page.getByRole("slider").inputValue(), "0");
  await tap(page, "Layers");
  await tap(page, "Counties");
  await tap(page, "Layers");
  await page.clock.fastForward(60000);
  await page.locator(".piFull").waitFor();
  alerts = [warning];
  await page.clock.fastForward(60000);
  await page.getByText("Test warning", {exact:true}).waitFor();
  await tap(page, "Radar");
  await tap(page, "Full screen");
  const next = page.waitForResponse("**/api/alerts?*");
  await page.clock.fastForward(60000);
  await next;
  await page.clock.runFor(100);
  assert.ok(count("/api/alerts") >= 4);
  await tap(page, "Back");
  alerts = [{...warning, id:"wx2", event:"New warning"}];
  await page.clock.fastForward(60000);
  await page.getByText("New warning", {exact:true}).waitFor();
});

test("Pi auto night mode follows local hours and leaves the standard kiosk unchanged", async t => {
  const { page } = await dashboard(t, {}, compact);
  await tap(page, "Display");
  await tap(page, "Auto");
  await tap(page, "Done");
  const evening = await page.evaluate(() => new Date().setHours(20, 0, 0, 0));
  await page.clock.setSystemTime(evening);
  await page.clock.runFor(1100);
  await page.locator(".piDim").waitFor();
  await page.clock.setSystemTime(evening + 12 * 3600000);
  await page.clock.runFor(1100);
  await page.locator(".piDim").waitFor({ state: "detached" });
  await page.goto("http://wx.test/?kiosk=1&scenes=conditions");
  await page.locator(".kioskConditionsScene").waitFor();
  assert.equal(await page.locator(".pi").count(), 0);
});

test("browser home shares the Pi view, stays on Now and supports normal keyboard entry", async t => {
  const {page, count} = await dashboard(t, {}, "");
  await page.locator(".piNow").waitFor();
  await page.clock.fastForward(60000);
  await page.locator(".piNow").waitFor();
  assert.equal(count("/assets/MapView"), 0);
  await page.locator(".kioskLocationButton").click();
  const input = page.locator(".quickLocForm input");
  await input.fill("41,-82");
  assert.equal(await page.locator(".osk").count(), 0);
  await input.press("Enter");
  await page.locator(".kioskLocationButton").filter({hasText:"41,-82"}).waitFor();
  await tap(page, "Week");
  await page.locator(".piWeek").waitFor();
  await tap(page, "Display");
  await page.getByRole("link", {name: "Full dashboard"}).click();
  await page.locator(".mapToggle").waitFor();
  await page.locator(".homeLink").click();
  await page.locator(".piNow").waitFor();
});

test("browser caps desktop sizing, keeps Pi scaling independent and stacks phone panels", async t => {
  const { page } = await dashboard(t, {}, "");
  const panels = async () => {
    await page.locator(".piCurrent strong").waitFor();
    return page.locator(".piNow article").evaluateAll(items => items.map(item => {
      const { x, y, width, height } = item.getBoundingClientRect();
      return { x, y, width, height };
    }));
  };
  for (const [width, height] of [[800, 480], [1024, 600], [1366, 768], [1902, 934], [3440, 1440]]) {
    await page.setViewportSize({ width, height });
    const [current, hourly] = await panels();
    assert.equal(current.y, hourly.y);
    assert.ok(current.x >= 0 && hourly.x + hourly.width <= width);
    const size = await page.locator(".browserHome").evaluate(el => parseFloat(getComputedStyle(el).fontSize));
    assert.ok(size >= 16 && size <= 19);
    assert.ok(await page.locator(".kioskDots").evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 1));
  }
  await page.addStyleTag({ content: "html { font-size: 20px; }" });
  assert.ok(await page.locator(".browserHome").evaluate(el => parseFloat(getComputedStyle(el).fontSize) > 19));
  await page.reload();
  await page.setViewportSize({ width: 800, height: 480 });
  const browserPanels = await panels();
  await page.goto("http://wx.test/" + compact);
  const kioskPanels = await panels();
  assert.equal(kioskPanels.length, browserPanels.length);
  kioskPanels.forEach((panel, index) => {
    for (const key of Object.keys(panel)) {
      assert.ok(Math.abs(panel[key] - browserPanels[index][key]) < 1, key);
    }
  });
  await page.goto("http://wx.test/");
  await page.setViewportSize({ width: 390, height: 844 });
  const [current, hourly] = await panels();
  assert.ok(hourly.y >= current.y + current.height);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await tap(page, "Rotate");
  await page.clock.fastForward(25000);
  await page.locator(".piWeek").waitFor();
});
