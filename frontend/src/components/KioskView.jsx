// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Weather Dashboard contributors
//
// This program is free software: you can redistribute it and/or modify it
// under the terms of the GNU General Public License as published by the
// Free Software Foundation, either version 3 of the License, or (at your
// option) any later version. See the LICENSE file for the full text.
//
// This program is distributed WITHOUT ANY WARRANTY and is not a certified
// life-safety system — during severe weather, always follow official
// guidance from the National Weather Service and local emergency
// management, not this app.

import { useEffect, useRef, useState } from "react";

import { useDiscussions } from "../useFeeds.js";
import { KioskConditionsScene, KioskDaysScene, KioskMdScene, KioskAfdScene } from "./KioskScenes.jsx";
import { useSceneRotation } from "./useSceneRotation.js";
import { PiNow, PiWeek } from "./PiWeather.jsx";
import { PiAlerts, PiSettings, labels, urgent, localList, alertId, pageSize } from "./PiControls.jsx";
import MapView from "./DeferredMap.jsx";
import QuickLocation from "./QuickLocation.jsx";
import UpdateChip from "./UpdateChip.jsx";

const ALL_SCENES = ["map", "conditions", "days", "mds", "afd"];
const DEFAULT_SCENE_DURATION_MS = 25 * 1000;
const DATA_REFRESH_MS = 5 * 60 * 1000;
const CLOCK_TICK_MS = 1000;

// ?scenes=map,conditions and ?duration=15 (seconds) let a specific wall
// display be tuned without touching code. The browser home shares the Pi
// scenes and navigation, while only ?compact=1 enables the virtual keyboard.
function readKioskConfig(browserHome) {
  const params = new URLSearchParams(window.location.search);
  const compact = browserHome || params.get("compact") === "1";
  const defaults = compact ? ["conditions", "days", "map", "alerts", "mds", "afd"] : ALL_SCENES;
  const requested = (params.get("scenes") || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => defaults.includes(s));
  const scenes = requested.length ? [...new Set(requested)] : defaults;

  const durationSec = parseInt(params.get("duration") || (compact && localStorage.getItem("pi.seconds")), 10);
  const sceneDurationMs = Number.isFinite(durationSec) && durationSec > 0 ? durationSec * 1000 : DEFAULT_SCENE_DURATION_MS;

  return { scenes, sceneDurationMs, compact };
}

// A horizontal drag at least this far (px), and clearly more horizontal than
// vertical, counts as a swipe between scenes. Vertical drags are left alone
// so a scene that overflows can still be scrolled by touch.
const SWIPE_MIN_PX = 50;

export default function KioskView({ feed, location, onLocationChange, browserHome = false }) {
  const [{ scenes, sceneDurationMs, compact }] = useState(() => readKioskConfig(browserHome));
  const [pickingLocation, setPickingLocation] = useState(false);
  const [now, setNow] = useState(new Date());
  const [refreshTick, setRefreshTick] = useState(0);
  const discussions = useDiscussions(location, refreshTick);

  const [duration, setDuration] = useState(sceneDurationMs);
  const [night, setNight] = useState(() => compact ? localStorage.getItem("pi.night") || "Off" : "Off");
  const [settings, setSettings] = useState(false);
  const [paused, setPaused] = useState(browserHome);
  const [full, setFull] = useState(false);
  const [reading, setReading] = useState(false);
  const [focusId, setFocusId] = useState(null);
  const seen = useRef(new Set());
  const alerts = compact ? localList(feed.alerts, now) : [];
  const dim = night === "On" || (night === "Auto" && (now.getHours() >= 20 || now.getHours() < 7));
  const held = pickingLocation || settings || paused || full || reading;
  const active = scenes.filter(name => name !== "alerts" || alerts.length || scenes.length === 1);
  const { rotation, scene, goToScene, selectScene } = useSceneRotation(
    active, discussions, duration, held, Math.ceil(alerts.length / pageSize)
  );

  function navigate(target) {
    setFull(false);
    setReading(false);
    setFocusId(null);
    if (typeof target === "number") goToScene(target);
    else selectScene(target);
  }

  // Deduplicate repeated snapshots and temporary outages. Defer interruptions
  // while the operator is entering a city or changing settings.
  useEffect(() => {
    if (!compact || pickingLocation || settings || !feed.alerts) return;
    const warnings = localList(feed.alerts, Date.now()).filter(urgent);
    const incoming = warnings.find(a => !seen.current.has(alertId(a)));
    seen.current = new Set(warnings.map(alertId));
    if (incoming) {
      navigate("alerts");
      setFocusId(alertId(incoming));
    }
  }, [compact, feed.alerts, pickingLocation, settings]);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), CLOCK_TICK_MS);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    const id = setInterval(() => setRefreshTick((t) => t + 1), DATA_REFRESH_MS);
    return () => clearInterval(id);
  }, []);

  // Swipe detection. Deliberately belt-and-braces, since touchscreens differ
  // in what the browser reports (real touch events, pointer events, or just
  // emulated mouse input) and one that fails silently leaves swiping dead:
  //  - listens to pointer events AND touch events, on window in the capture
  //    phase so nothing inside a scene (the Leaflet map swallows plenty) can
  //    hide the gesture;
  //  - fires as soon as the finger has travelled far enough sideways, rather
  //    than waiting for it to lift — a gesture the browser cancels partway
  //    (pointercancel) still counts.
  // A gesture started on the keyboard or the city picker is not a swipe.
  const goToSceneRef = useRef(goToScene);
  goToSceneRef.current = navigate;
  useEffect(() => {
    if (!compact) return undefined;
    let start = null;
    let fired = false;

    function begin(target, x, y) {
      fired = false;
      start = target.closest && target.closest(".osk, [data-noswipe], .kioskDots, .modalOverlay, .piSettings") ? null : { x, y };
    }
    function move(x, y) {
      if (!start || fired) return;
      const dx = x - start.x;
      const dy = y - start.y;
      if (Math.abs(dx) >= SWIPE_MIN_PX && Math.abs(dx) > Math.abs(dy) * 1.5) {
        fired = true;
        // Swiping left (finger moving left) reveals the next scene.
        goToSceneRef.current(dx < 0 ? 1 : -1);
      }
    }
    const end = () => {
      start = null;
    };

    const onPointerDown = (e) => begin(e.target, e.clientX, e.clientY);
    const onPointerMove = (e) => move(e.clientX, e.clientY);
    const onTouchStart = (e) => e.touches[0] && begin(e.target, e.touches[0].clientX, e.touches[0].clientY);
    const onTouchMove = (e) => e.touches[0] && move(e.touches[0].clientX, e.touches[0].clientY);

    const opts = { capture: true, passive: true };
    const handlers = [
      ["pointerdown", onPointerDown],
      ["pointermove", onPointerMove],
      ["pointerup", end],
      ["pointercancel", end],
      ["touchstart", onTouchStart],
      ["touchmove", onTouchMove],
      ["touchend", end],
      ["touchcancel", end],
    ];
    handlers.forEach(([name, fn]) => window.addEventListener(name, fn, opts));
    return () => handlers.forEach(([name, fn]) => window.removeEventListener(name, fn, opts));
  }, [compact]);

  return (
    <div className={`kiosk${browserHome ? " browserHome" : ""}${compact ? " kioskSmallScreen pi" : ""}${dim ? " piDim" : ""}${full ? " piFull" : ""}`}>
      <header className="kioskHeader">
        {compact && onLocationChange ? (
          <button type="button" className="kioskLocation kioskLocationButton" onClick={() => setPickingLocation(true)}>
            {location.label} <span className="kioskLocationCaret">▾</span>
          </button>
        ) : (
          <div className="kioskLocation">{location.label}</div>
        )}
        <div className="kioskClock">
          {now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} &middot;{" "}
          {now.toLocaleDateString([], { weekday: compact ? "short" : "long", month: compact ? "short" : "long", day: "numeric" })}
        </div>
        {/* Mounted on every kiosk so the page reloads itself after an update;
            only drawn (and only when there's news) on the touch display. */}
        {browserHome && <a className="modelLink" href="?view=lab">Model Lab</a>}
        <UpdateChip quiet showChip={compact} />
        {compact
          ? <button className="piConfig" onClick={() => setSettings(true)}>Display</button>
          : <a className="kioskExit" href="?">Exit Kiosk</a>}
      </header>

      <div className="kioskBody">
        {/* Mounted only while this is the active scene. This used to stay
            permanently mounted (just hidden) so radar tiles would stay warm
            across scene cycles, but keeping a Leaflet instance alive
            indefinitely turned out to cause worse problems — intermittent
            stale/corrupted rendering bleeding into other scenes — than the
            brief re-warmup a fresh mount costs every time this scene comes
            back around. The readiness gate in MapView (see radarReady)
            still keeps that re-warmup from looking janky. */}
        {scene === "map" && (
          <MapView
            feed={feed}
            location={location}
            onMapClick={() => {}}
            outlookDay="1"
            outlookHazard="cat"
            refreshTick={refreshTick}
            autoPlayRadar
            lockView={compact}
            full={full}
            onFull={compact ? setFull : undefined}
          />
        )}
        {scene === "conditions" && (compact
          ? <PiNow {...{ location, refreshTick, feed, now, alerts }} openAlerts={() => navigate("alerts")} />
          : <KioskConditionsScene feed={feed} location={location} refreshTick={refreshTick} />)}
        {scene === "days" && (compact
          ? <PiWeek location={location} refreshTick={refreshTick} />
          : <KioskDaysScene location={location} refreshTick={refreshTick} />)}
        {scene === "alerts" && <PiAlerts key={focusId || "list"} {...{ feed, alerts, focusId }}
          paused={held} onHold={setReading} />}
        {scene === "mds" && <KioskMdScene {...discussions} />}
        {scene === "afd" && <KioskAfdScene location={location} refreshTick={refreshTick} />}
      </div>

      <div className="kioskDots">
        {compact ? <>
          <button aria-label="Previous scene" onClick={() => navigate(-1)}>‹</button>
          {(rotation.includes("alerts") ? rotation : [...rotation, "alerts"]).map(name =>
            <button key={name} aria-pressed={scene === name} data-warning={name === "alerts" && alerts.some(urgent)}
              onClick={() => navigate(name)}>
              {labels[name]}{name === "alerts" && alerts.length ? " " + alerts.length : ""}
            </button>)}
          <button onClick={() => setPaused(!paused)}>{paused ? "Rotate" : "Pause"}</button>
          <button aria-label="Next scene" onClick={() => navigate(1)}>›</button>
        </> : rotation.map(name => <span key={name} className={scene === name ? "kioskDot active" : "kioskDot"} />)}
      </div>

      {settings && <PiSettings browserHome={browserHome} duration={duration} night={night} close={() => setSettings(false)}
        setDuration={value => { setDuration(value); localStorage.setItem("pi.seconds", String(value / 1000)); }}
        setNight={value => { setNight(value); localStorage.setItem("pi.night", value); }} />}

      {pickingLocation && (
        <QuickLocation
          current={location}
          onClose={() => setPickingLocation(false)}
          onSelect={(loc) => {
            setPickingLocation(false);
            onLocationChange(loc);
          }}
        />
      )}
    </div>
  );
}
