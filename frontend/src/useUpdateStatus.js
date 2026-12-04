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

import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "./api.js";

const IDLE_POLL_MS = 5 * 60 * 1000;
// While an update is running (and while the server restarts partway through
// it) check often, so the screen reacts the moment the new version is up.
const BUSY_POLL_MS = 3000;

// The app's update status, kept fresh in the background. Also the thing that
// makes updates hands-off on a display nobody is looking at: the page notes
// which version it was loaded with, and when the server later reports a
// different one (it was updated and restarted — by the button or overnight)
// the page reloads itself to pick up the new frontend.
export function useUpdateStatus() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState("");
  const loadedVersion = useRef(null);

  const refresh = useCallback(async (askRemote = false) => {
    try {
      const next = await api.updateStatus(askRemote);
      // `running` is the version the server process actually loaded — not
      // what's checked out, which can be ahead of it until the restart.
      if (next.supported && next.running) {
        if (loadedVersion.current === null) loadedVersion.current = next.running;
        else if (next.running !== loadedVersion.current) {
          window.location.reload();
          return next;
        }
      }
      setStatus(next);
      setError("");
      return next;
    } catch (err) {
      // Expected for a few seconds while the server restarts mid-update.
      setError(err.message || "Couldn't reach the server");
      return null;
    }
  }, []);

  const busy = status?.state === "updating" || status?.state === "restarting";

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, busy ? BUSY_POLL_MS : IDLE_POLL_MS);
    return () => clearInterval(id);
  }, [refresh, busy]);

  const apply = useCallback(async () => {
    setError("");
    try {
      await api.applyUpdate();
      await refresh();
    } catch (err) {
      setError(err.message || "The update couldn't be started");
    }
  }, [refresh]);

  return { status, error, busy, refresh, apply };
}
