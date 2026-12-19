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
import MapView from "./DeferredMap.jsx";
import QuickLocation from "./QuickLocation.jsx";
import UpdateChip from "./UpdateChip.jsx";

const ALL_SCENES = ["map", "conditions", "days", "mds", "afd"];
const DEFAULT_SCENE_DURATION_MS = 25 * 1000;
const DATA_REFRESH_MS = 5 * 60 * 1000;
const CLOCK_TICK_MS = 1000;

// ?scenes=map,conditions and ?duration=15 (seconds) let a specific wall
// display be tuned without touching code. ?compact=1 switches to the layout
// sized for a small dedicated screen (e.g. a 7" Raspberry Pi display) — an
// explicit flag rather than a screen-size guess, so it only ever applies to
// a display that was set up for it (setup.py --pi-display launches with it).
function readKioskConfig() {
  const params = new URLSearchParams(window.location.search);
  const requested = (params.get("scenes") || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => ALL_SCENES.includes(s));
  const scenes = requested.length ? requested : ALL_SCENES;

  const durationSec = parseInt(params.get("duration"), 10);
  const sceneDurationMs = Number.isFinite(durationSec) && durationSec > 0 ? durationSec * 1000 : DEFAULT_SCENE_DURATION_MS;

  return { scenes, sceneDurationMs, compact: params.get("compact") === "1" };
}

// A horizontal drag at least this far (px), and clearly more horizontal than
// vertical, counts as a swipe between scenes. Vertical drags are left alone
// so a scene that overflows can still be scrolled by touch.
const SWIPE_MIN_PX = 50;

export default function KioskView({ feed, location, onLocationChange }) {
  const [{ scenes, sceneDurationMs, compact }] = useState(readKioskConfig);
  const [pickingLocation, setPickingLocation] = useState(false);
  const [now, setNow] = useState(new Date());
  const [refreshTick, setRefreshTick] = useState(0);
  const discussions = useDiscussions(location, refreshTick);

  const { rotation, scene, goToScene, selectScene } = useSceneRotation(
    scenes, discussions, sceneDurationMs, pickingLocation
  );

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
  goToSceneRef.current = goToScene;
  useEffect(() => {
    if (!compact) return undefined;
    let start = null;
    let fired = false;

    function begin(target, x, y) {
      fired = false;
      start = target.closest && target.closest(".osk, [data-noswipe], .kioskDots") ? null : { x, y };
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
    <div className={`kiosk${compact ? " kioskSmallScreen" : ""}`}>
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
          {now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}
        </div>
        {/* Mounted on every kiosk so the page reloads itself after an update;
            only drawn (and only when there's news) on the touch display. */}
        <UpdateChip quiet showChip={compact} />
        {/* Keep the small-screen flag on exit, so the regular dashboard it
            lands on still gets the on-screen keyboard. */}
        <a className="kioskExit" href={compact ? "?compact=1" : "?"}>
          Exit Kiosk
        </a>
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
          />
        )}
        {scene === "conditions" && <KioskConditionsScene feed={feed} location={location} refreshTick={refreshTick} />}
        {scene === "days" && <KioskDaysScene location={location} refreshTick={refreshTick} />}
        {scene === "mds" && <KioskMdScene {...discussions} />}
        {scene === "afd" && <KioskAfdScene location={location} refreshTick={refreshTick} />}
      </div>

      <div className="kioskDots">
        {/* On a touchscreen these double as the buttons for moving between
            scenes — the sure-fire alternative to swiping. */}
        {compact && (
          <button type="button" className="kioskNavArrow" aria-label="Previous scene" onClick={() => goToScene(-1)}>
            ‹
          </button>
        )}
        {rotation.map((s) =>
          compact ? (
            <button
              type="button"
              key={s}
              className="kioskDotButton"
              aria-label={`Show ${s}`}
              onClick={() => {
                selectScene(s);
              }}
            >
              <span className={`kioskDot${s === scene ? " active" : ""}`} />
            </button>
          ) : (
            <span key={s} className={`kioskDot${s === scene ? " active" : ""}`} />
          )
        )}
        {compact && (
          <button type="button" className="kioskNavArrow" aria-label="Next scene" onClick={() => goToScene(1)}>
            ›
          </button>
        )}
      </div>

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
