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

import { useEffect, useState } from "react";
import { api } from "./api.js";
import { localAlerts } from "./utils.js";

// Match state to the location during render, before an old effect is cleaned up.
export function useAlerts(location) {
  const [result, setResult] = useState(null);
  const lat = location?.lat;
  const lon = location?.lon;
  const key = lat + "," + lon;
  useEffect(() => {
    if (lat == null || lon == null) return;
    let cancelled = false;
    async function poll() {
      try {
        const data = await api.alerts(lat, lon);
        if (!Array.isArray(data.alerts)) throw new Error("Invalid alert feed");
        if (!cancelled) setResult({ key, data, alerts: localAlerts(data.alerts) });
      } catch (err) {
        if (!cancelled) setResult({ key, error: err.message });
      }
    }
    poll();
    const timer = setInterval(poll, 60000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [lat, lon, key]);
  return result?.key === key ? result : {};
}

export function useDiscussions(location, refreshTick) {
  const [result, setResult] = useState({});
  const { lat, lon } = location;
  useEffect(() => {
    let cancelled = false;
    let retry;
    async function load() {
      try {
        const data = await api.mesoscaleDiscussions(lat, lon);
        if (cancelled) return;
        setResult({ items: data.items, stateName: data.filtered_to_state, freshness: data.freshness });
        if (data.freshness?.stale) retry = setTimeout(load, 30000);
      } catch (err) {
        if (cancelled) return;
        setResult({ error: err.message });
        retry = setTimeout(load, 30000);
      }
    }
    load();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [lat, lon, refreshTick]);
  return result;
}
