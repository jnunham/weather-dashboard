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

import { lazy, Suspense, useEffect, useState } from "react";

import { useAlerts } from "./useFeeds.js";
import AfdCard from "./components/AfdCard.jsx";
import AlertsCard from "./components/AlertsCard.jsx";
import CurrentConditionsCard from "./components/CurrentConditionsCard.jsx";
import ForecastCard from "./components/ForecastCard.jsx";
import KioskView from "./components/KioskView.jsx";
import LocationPrompt from "./components/LocationPrompt.jsx";
import LocationRiskCard from "./components/LocationRiskCard.jsx";
import MapView from "./components/DeferredMap.jsx";
import MesoscaleDiscussionsCard from "./components/MesoscaleDiscussionsCard.jsx";
import OnScreenKeyboard from "./components/OnScreenKeyboard.jsx";
import OutlookCard from "./components/OutlookCard.jsx";
import Ticker from "./components/Ticker.jsx";
import TopBar from "./components/TopBar.jsx";
import { rememberLocation } from "./recentLocations.js";

import "./model/lab.css";

const ModelLab = lazy(() => import("./model/ModelLab.jsx"));
const urlParams = new URLSearchParams(window.location.search);
const isKiosk = urlParams.get("kiosk") === "1";
const isCompact = urlParams.get("compact") === "1";

// The Pi's exit URL (?compact=1) still opens the detailed dashboard.
const isLab = !isKiosk && urlParams.get("view") === "lab";
const browserHome = !isLab && !isKiosk && !isCompact && urlParams.get("view") !== "dashboard";
const showScenes = browserHome || isKiosk;

const STORAGE_KEY = "wx_dashboard_location";
const REFRESH_INTERVAL_MS = 5 * 60 * 1000;

function AppContent() {
  const [location, setLocation] = useState(null);
  const feed = useAlerts(location);
  const [showPrompt, setShowPrompt] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [outlookDay, setOutlookDay] = useState("1");
  const [outlookHazard, setOutlookHazard] = useState("cat");
  // Collapsed by default: MapView isn't mounted until this is true, so
  // Leaflet init, the radar frame fetch, and every radar tile request are
  // skipped entirely on load — not just visually hidden, actually not
  // requested — until someone asks to see the map.
  const [showMap, setShowMap] = useState(false);

  useEffect(() => {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      try {
        setLocation(JSON.parse(saved));
      } catch {
        setShowPrompt(true);
      }
    } else {
      setShowPrompt(true);
    }
  }, []);

  useEffect(() => {
    if (!location || showScenes) return undefined;
    const id = setInterval(() => {
      setRefreshTick((t) => t + 1);
      setLastUpdated(new Date());
    }, REFRESH_INTERVAL_MS);
    return () => clearInterval(id);
  }, [location]);

  useEffect(() => {
    if (location && !showScenes) setLastUpdated(new Date());
  }, [location]);

  function handleLocationChange(loc) {
    setLocation(loc);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(loc));
    rememberLocation(loc);
    setShowPrompt(false);
  }

  if (showPrompt || !location) {
    return <LocationPrompt onConfirm={handleLocationChange} />;
  }

  const locationKey = `${location.lat},${location.lon}`;
  if (isLab) {
    return <div className="app">
      <TopBar location={location} onLocationChange={handleLocationChange} lastUpdated={lastUpdated} />
      <Ticker feed={feed} />
      <Suspense fallback={<p role="status">Opening Model Lab…</p>}>
        <ModelLab key={locationKey} location={location} compact={isCompact} />
      </Suspense>
    </div>;
  }
  if (showScenes) {
    return <KioskView browserHome={browserHome} key={locationKey} feed={feed} location={location} onLocationChange={handleLocationChange} />;
  }

  return (
    <div className="app">
      <TopBar location={location} onLocationChange={handleLocationChange} lastUpdated={lastUpdated} />
      <Ticker feed={feed} />
      <main className={showMap ? "layout" : "layout overview"}>
        <div className="mapSection">
          <button type="button" className="mapToggle" aria-expanded={showMap} onClick={() => setShowMap((v) => !v)}>
            {showMap ? "▾ Hide Map & Radar" : "▸ Show Map & Radar"}
          </button>
          {showMap && (
            <MapView
              feed={feed}
              location={location}
              onMapClick={(lat, lon) => handleLocationChange({ lat, lon, label: `${lat.toFixed(3)}, ${lon.toFixed(3)}` })}
              outlookDay={outlookDay}
              outlookHazard={outlookHazard}
              refreshTick={refreshTick}
            />
          )}
        </div>
        <aside className="panel" key={locationKey}>
          <div>
            <CurrentConditionsCard location={location} refreshTick={refreshTick} />
            <LocationRiskCard location={location} day={outlookDay} refreshTick={refreshTick} />
            <AlertsCard feed={feed} />
          </div>
          <ForecastCard location={location} refreshTick={refreshTick} />
          <div className="reports">
            <OutlookCard
              refreshTick={refreshTick}
              location={location}
              day={outlookDay}
              hazard={outlookHazard}
              onDayChange={setOutlookDay}
              onHazardChange={setOutlookHazard}
            />
            <MesoscaleDiscussionsCard location={location} refreshTick={refreshTick} />
            <AfdCard location={location} refreshTick={refreshTick} />
          </div>
        </aside>
      </main>
    </div>
  );
}

// ?compact=1 marks a small dedicated touchscreen (the Raspberry Pi kiosk,
// see setup.py --pi-display), which has no physical keyboard — so it gets the
// on-screen one, on whichever screen it's showing (first-run location prompt,
// kiosk, or the regular dashboard).
export default function App() {
  // A class on <html> (not on an element inside one screen) so CSS can tell
  // "small touch display" apart from "narrow phone window" on every screen.
  useEffect(() => {
    if (isCompact) document.documentElement.classList.add("compactDisplay");
  }, []);

  return (
    <>
      <AppContent />
      {isCompact && <OnScreenKeyboard />}
    </>
  );
}
