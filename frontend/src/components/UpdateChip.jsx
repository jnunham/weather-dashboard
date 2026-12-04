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

import { useState } from "react";
import { createPortal } from "react-dom";

import { useUpdateStatus } from "../useUpdateStatus.js";

// "Update available" chip + dialog (see backend/app/services/updater.py).
// Also what keeps the page in step with the server: mounting this is what
// makes the page reload itself once an update has installed — so it's mounted
// on the kiosk even when `showChip` is off and nothing is drawn.
//
// `quiet`: draw nothing unless there's something to say (an update, one
// running, or one that failed) — for the kiosk header, where a permanent
// version label would just be clutter.
export default function UpdateChip({ quiet = false, showChip = true }) {
  const { status, error, busy, refresh, apply } = useUpdateStatus();
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);

  if (!status || !status.supported) return null;

  const failed = (status.state === "failed" || status.state === "rolled_back") && status.state_target === status.latest;
  const available = status.behind > 0;
  const needsRestart = status.state === "restart_needed";

  let chip = null;
  if (busy) chip = { cls: "updateChip--busy", text: "Updating…" };
  else if (needsRestart) chip = { cls: "updateChip--available", text: "Restart to finish update" };
  else if (failed) chip = { cls: "updateChip--failed", text: "Update failed" };
  else if (available) chip = { cls: "updateChip--available", text: "⬆ Update available" };
  else if (!quiet) chip = { cls: "updateChip--idle", text: `#${status.running || status.current}` };

  async function checkNow() {
    setChecking(true);
    await refresh(true);
    setChecking(false);
  }

  return (
    <>
      {showChip && chip && (
        <button type="button" className={`updateChip ${chip.cls}`} onClick={() => setOpen(true)}>
          {chip.text}
        </button>
      )}
      {open &&
        createPortal(
          <div
            className="modalOverlay"
            data-noswipe
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) setOpen(false);
            }}
          >
            <div className="modal updateModal">
              {busy ? (
                <>
                  <h2>Updating…</h2>
                  <p>
                    Installing the new version. The dashboard restarts by itself when it's ready (about a minute) and
                    this screen reloads.
                  </p>
                </>
              ) : needsRestart ? (
                <>
                  <h2>Updated — restart needed</h2>
                  <p>
                    The new version is installed. Restart the server to start using it (on a Raspberry Pi set up with
                    <code> --pi-display</code>: <code>sudo systemctl restart weather-dashboard</code>).
                  </p>
                </>
              ) : failed ? (
                <>
                  <h2>Update didn't work</h2>
                  <p>Nothing was changed — {status.running} is still running.</p>
                  {status.error && <p className="errorText">{status.error}</p>}
                </>
              ) : available ? (
                <>
                  <h2>Update available</h2>
                  <p>
                    {status.behind} new change{status.behind > 1 ? "s" : ""} since the version you're running (
                    {status.running}, {status.current_date}).
                  </p>
                  <ul className="updateChanges">
                    {status.changes.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                    {status.behind > status.changes.length && <li>…and {status.behind - status.changes.length} more</li>}
                  </ul>
                  {status.local_edits ? (
                    <p className="errorText">Local source edits were found, so it can't update by itself.</p>
                  ) : !status.can_apply ? (
                    <p>To install it, tap this button on the display itself.</p>
                  ) : null}
                </>
              ) : (
                <>
                  <h2>Up to date</h2>
                  <p>
                    You're running {status.running} ({status.current_date}).
                    {status.check_error ? ` ${status.check_error}` : ""}
                  </p>
                </>
              )}
              {error && <p className="errorText">{error}</p>}

              {!busy && (
                <div className="updateActions">
                  {available && status.can_apply && !status.local_edits && !needsRestart && (
                    <button type="button" className="primaryButton" onClick={apply}>
                      {failed ? "Try again" : "Update now"}
                    </button>
                  )}
                  <button type="button" className="secondaryButton" onClick={checkNow} disabled={checking}>
                    {checking ? "Checking…" : "Check now"}
                  </button>
                  <button type="button" className="secondaryButton" onClick={() => setOpen(false)}>
                    Close
                  </button>
                </div>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
