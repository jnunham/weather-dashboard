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

function formatAlert(a) {
  const until = a.expires ? new Date(a.expires).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : null;
  const icon = a.is_local ? "⚠" : "↑";
  const scope = a.is_local ? "" : " (upstream)";
  return `${icon} ${a.event.toUpperCase()}${scope} — ${a.area_desc}${until ? ` — until ${until}` : ""}`;
}

export default function Ticker({ feed }) {
  const { alerts, data, error } = feed;
  if (error || (data?.degraded && !alerts.length)) {
    return <div className="ticker feedError" role="status">
      {error ? "Alerts unavailable" : "Local alert matching incomplete"} · Retrying in one minute
    </div>;
  }

  if (!alerts) {
    return <div className="ticker noAlerts" />;
  }

  if (alerts.length === 0) {
    return (
      <div className="ticker noAlerts">
        <div className="ticker__item" style={{ paddingLeft: 16 }}>
          No active watches or warnings for your county.
        </div>
      </div>
    );
  }

  const items = alerts.map((a) => ({ text: formatAlert(a), isLocal: a.is_local }));

  return (
    <div className="ticker">
      <div className="ticker__track">
        {[0, 1].map((copy) => (
          <div className="ticker__group" key={copy} aria-hidden={copy === 1}>
            {items.map((item, i) => (
              <span className={`ticker__item${item.isLocal ? "" : " ticker__item--upstream"}`} key={`${copy}-${i}`}>
                {item.text}
              </span>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
