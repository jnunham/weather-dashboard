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

import usCounties from "./data/us-counties.json";
import usStates from "./data/us-states.json";

import { api } from "./api.js";

export function parseLatLon(str) {
  const m = str.trim().match(/^(-?\d+(\.\d+)?)\s*,\s*(-?\d+(\.\d+)?)$/);
  if (!m) return null;
  return { lat: parseFloat(m[1]), lon: parseFloat(m[3]) };
}

export function fmt(n, digits = 0) {
  return n === null || n === undefined || Number.isNaN(n) ? "—" : n.toFixed(digits);
}

// Shared between the home-page card, its current-conditions glance, and the
// kiosk conditions scene, so a "Good" day means the same color everywhere.
export const NICE_DAY_COLORS = {
  Great: "#34c759",
  Good: "#4fa3ff",
  Fair: "#f5c542",
  Meh: "#ff9f43",
  "Not Great": "#ff6b6b",
};

// Minutes between now and an ISO timestamp — lets the UI show "how old is
// this observation" instead of a bare number with no way to tell a live
// reading from one the source station stopped updating hours ago.
export function minutesSince(isoString) {
  if (!isoString) return null;
  return Math.round((Date.now() - new Date(isoString).getTime()) / 60000);
}

export function alertClass(event) {
  if (/warning/i.test(event)) return "severe";
  if (/watch/i.test(event)) return "watch";
  return "advisory";
}

// Rough bounding box of a GeoJSON geometry — good enough for "is this alert
// anywhere near this viewport" checks, not for precise geometry work.
export function computeGeometryBbox(geometry) {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  const visit = (coords) => {
    if (typeof coords[0] === "number") {
      const [lon, lat] = coords;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    } else {
      coords.forEach(visit);
    }
  };
  visit(geometry.coordinates);
  return { minLon, minLat, maxLon, maxLat };
}

export function bboxesIntersect(a, b) {
  return !(a.maxLon < b.minLon || a.minLon > b.maxLon || a.maxLat < b.minLat || a.minLat > b.maxLat);
}

const SEVERITY_RANK = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1, Unknown: 0 };

// Pick the single most attention-worthy alert: local beats upstream, then
// higher NWS-reported severity wins.
export function topAlert(alerts) {
  if (!alerts || alerts.length === 0) return null;
  return [...alerts].sort((a, b) => {
    if (a.is_local !== b.is_local) return a.is_local ? -1 : 1;
    return (SEVERITY_RANK[b.severity] || 0) - (SEVERITY_RANK[a.severity] || 0);
  })[0];
}

// Standard ray-casting point-in-polygon test (handles holes: an even number
// of hole-ring crossings means still inside the outer ring).
function pointInRing(lon, lat, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const crosses = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

function pointInPolygon(lon, lat, coordinates) {
  if (!pointInRing(lon, lat, coordinates[0])) return false;
  for (let k = 1; k < coordinates.length; k++) {
    if (pointInRing(lon, lat, coordinates[k])) return false; // inside a hole
  }
  return true;
}

function pointInGeometry(lon, lat, geometry) {
  if (geometry.type === "Polygon") return pointInPolygon(lon, lat, geometry.coordinates);
  if (geometry.type === "MultiPolygon") return geometry.coordinates.some((poly) => pointInPolygon(lon, lat, poly));
  return false;
}

// Bounding box of whichever US state contains this point — used to declutter
// the SPC outlook legend to categories actually near the user, wherever they
// are, rather than hardcoding Michigan. A bbox (not the exact state outline)
// is deliberately loose: it may occasionally keep a category from a
// neighboring state, but it will never hide one that's genuinely relevant.
// Returns null outside the 50 states (nothing to filter against).
export function findStateBbox(lat, lon) {
  const state = usStates.features.find((f) => pointInGeometry(lon, lat, f.geometry));
  return state ? computeGeometryBbox(state.geometry) : null;
}

// Margin (degrees) added around the user's own county bbox to approximate
// "bordering counties" — not real adjacency topology (no county-adjacency
// graph on hand), just a bbox loose enough to reliably catch actual
// neighbors without reaching clear across a state. ~0.6° is roughly 30-40
// miles at US latitudes.
const ADJACENT_COUNTY_DEGREES = 0.6;

// Narrows a statewide NWS alert feed down to "your county, plus counties
// close enough to actually be upstream of you" — a warning clear across the
// state technically shares a UGC state code but isn't upstream of anyone
// near here. Alerts already flagged local (exact county UGC match, done
// server-side) always pass through; others are kept only if their own
// coverage polygon reaches into the buffered zone around the user's county.
// Alerts with no polygon (some advisory types omit one) can't be tested
// geometrically, so they're dropped unless already local — erring toward
// less noise rather than guessing.
export function filterNearbyAlerts(alerts, lat, lon) {
  if (lat == null || lon == null) return alerts;
  const county = usCounties.features.find((f) => pointInGeometry(lon, lat, f.geometry));
  if (!county) return alerts;
  const countyBbox = computeGeometryBbox(county.geometry);
  const nearbyBbox = {
    minLon: countyBbox.minLon - ADJACENT_COUNTY_DEGREES,
    minLat: countyBbox.minLat - ADJACENT_COUNTY_DEGREES,
    maxLon: countyBbox.maxLon + ADJACENT_COUNTY_DEGREES,
    maxLat: countyBbox.maxLat + ADJACENT_COUNTY_DEGREES,
  };
  return alerts.filter((a) => {
    if (a.is_local) return true;
    if (a.geometry) return bboxesIntersect(computeGeometryBbox(a.geometry), nearbyBbox);
    // No polygon (winter weather and most other advisories are issued by
    // zone, not drawn shape) — place it by the counties it lists instead.
    const counties = alertCounties(a);
    return counties.some((c) => bboxesIntersect(computeGeometryBbox(c.geometry), nearbyBbox));
  });
}

// County features by FIPS ("26" + "037"), for placing alerts that come with a
// list of counties (NWS "SAME" codes, "026037") but no polygon.
const COUNTY_BY_FIPS = new Map(usCounties.features.map((f) => [f.properties.STATE + f.properties.COUNTY, f]));

export function alertCounties(alert) {
  return (alert.same || []).map((code) => COUNTY_BY_FIPS.get(String(code).slice(-5))).filter(Boolean);
}

// A drawable shape for an alert: its own polygon if NWS sent one, otherwise
// the outlines of the counties it covers. null if neither is available.
export function alertGeometry(alert) {
  if (alert.geometry) return alert.geometry;
  const geometries = alertCounties(alert).map((c) => c.geometry);
  return geometries.length ? { type: "GeometryCollection", geometries } : null;
}

// SPC's "nolyr" outlook GeoJSON draws each risk band as its own non-
// overlapping polygon (not cumulative), so at most one feature should
// contain a given point — but if that assumption is ever wrong, prefer the
// highest-severity (DN) match rather than whichever came first.
export function findOutlookCategory(lat, lon, outlookGeoJson) {
  let best = null;
  for (const f of outlookGeoJson.features || []) {
    if (!pointInGeometry(lon, lat, f.geometry)) continue;
    if (!best || (f.properties.DN || 0) > (best.properties.DN || 0)) best = f;
  }
  if (!best) return null;
  return { label: best.properties.LABEL2 || best.properties.LABEL, color: best.properties.fill || "#888" };
}

// Short labels for the "No ___ Risk" fallback chips — "torn" capitalized
// verbatim reads as the broken word "Torn", and "Tornado" made those chips
// visibly wider than their "Hail"/"Wind" neighbors, so this is used instead.
export const HAZARD_SHORT_LABELS = { torn: "Tor", hail: "Hail", wind: "Wind" };

// Day 3 only publishes a combined probabilistic-severe layer, not separate
// tornado/hail/wind — SPC doesn't break those out that far ahead.
const HAZARDS_BY_DAY = { "1": ["torn", "hail", "wind"], "2": ["torn", "hail", "wind"], "3": ["prob"] };

// The categorical risk (Marginal/Slight/Enhanced/...) plus, for day 1/2,
// each individual hazard's probability at this point — same point-in-
// polygon technique as findOutlookCategory, just run once per hazard layer.
// A null value means the point fell outside every published band for that
// hazard (i.e. below the lowest threshold SPC maps, not "no data").
export async function fetchOutlookBreakdown(day, lat, lon) {
  const hazards = HAZARDS_BY_DAY[day] || [];
  const [category, ...hazardResults] = await Promise.all([
    api
      .outlook(day, "cat")
      .then((data) => findOutlookCategory(lat, lon, data))
      .catch(() => null),
    ...hazards.map((hazard) =>
      api
        .outlook(day, hazard)
        .then((data) => findOutlookCategory(lat, lon, data))
        .catch(() => null)
    ),
  ]);
  const byHazard = Object.fromEntries(hazards.map((h, i) => [h, hazardResults[i]]));
  return { category, ...byHazard };
}
