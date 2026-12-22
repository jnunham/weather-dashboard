// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Weather Dashboard contributors

import { useEffect, useRef, useState } from "react";

export const labels = { conditions: "Now", days: "Week", map: "Radar", alerts: "Alerts", afd: "Briefing", mds: "Storms" };
const severity = { Extreme: 4, Severe: 3, Moderate: 2, Minor: 1 };
export const urgent = a => severity[a.severity] >= 3 || /\bwarning\b/i.test(a.event);
export const alertId = a => a.id || [a.event, a.area_desc, a.effective, a.expires].join("|");
export const pageSize = 4;

export function localList(alerts, now) {
  return (alerts || []).filter(a => a.is_local && !(Date.parse(a.expires) <= now))
    .sort((a, b) => Number(urgent(b)) - Number(urgent(a)) ||
      (severity[b.severity] || 0) - (severity[a.severity] || 0));
}

export function PiAlerts({ feed, alerts, paused, onHold, focusId }) {
  const [index, setIndex] = useState(0);
  const [detail, setDetail] = useState(null);
  const pages = Math.max(1, Math.ceil(alerts.length / pageSize));
  const page = Math.min(index, pages - 1);
  const selected = detail && alerts.find(a => alertId(a) === detail);
  const notice = feed.error ? "Alerts unavailable" : feed.data?.degraded ? "Local matching incomplete" : "";

  useEffect(() => {
    if (paused || pages === 1 || detail) return;
    const timer = setTimeout(() => setIndex((page + 1) % pages), 8000);
    return () => clearTimeout(timer);
  }, [page, pages, paused, detail]);

  useEffect(() => {
    if (detail && !selected) {
      setDetail(null);
      onHold(false);
    }
  }, [detail, selected, onHold]);

  function inspect(id) {
    setDetail(id);
    onHold(Boolean(id));
  }

  if (selected) return <article className="piDetails">
    <div className="piLine"><b>{selected.event}</b><button onClick={() => inspect(null)}>Back to alerts</button></div>
    <p>{selected.headline}</p><p>{selected.area_desc}</p>
    {selected.expires && <p>Until {new Date(selected.expires).toLocaleString()}</p>}
  </article>;

  const first = alerts.find(a => alertId(a) === focusId);
  const ordered = first ? [first, ...alerts.filter(a => a !== first)] : alerts;
  return <article className="piAlerts">
    <div className="piLine" role="status">
      <b className={alerts.some(urgent) ? "piDanger" : ""}>Local alerts · {alerts.length}</b>
      {notice && <span className="piWarn">{notice}</span>}
      {pages > 1 && <span>Page {page + 1} of {pages}</span>}
    </div>
    {!alerts.length && !notice && <p>{feed.alerts ? "No active local alerts" : "Checking alerts…"}</p>}
    {ordered.slice(page * pageSize, page * pageSize + pageSize).map(a =>
      <button className="piAlertRow" data-urgent={urgent(a)} key={alertId(a)} onClick={() => inspect(alertId(a))}>
        <span><b>{a.event}</b><small>{a.area_desc || a.headline}</small></span>
        {a.expires && <span>Until {new Date(a.expires).toLocaleTimeString([], {hour:"numeric", minute:"2-digit"})}</span>}
        <span>›</span>
      </button>)}
    {pages > 1 && <div className="piLine">
      <button onClick={() => setIndex((page + pages - 1) % pages)}>‹ Previous</button>
      <span>{paused ? "Paused" : "Every 8 seconds"}</span>
      <button onClick={() => setIndex((page + 1) % pages)}>Next ›</button>
    </div>}
  </article>;
}

export function PiSettings({ browserHome, duration, setDuration, night, setNight, close }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog data-noswipe ref={ref} className="piSettings" aria-label="Display settings" onCancel={close}>
    <div className="piLine"><h2>Display settings</h2><button onClick={close}>Done</button></div>
    <p>Time per screen · {duration / 1000} seconds</p>
    <div className="piOptions">{[10, 15, 25, 45, 60].map(s =>
      <button key={s} aria-pressed={duration === s * 1000} onClick={() => setDuration(s * 1000)}>{s}s</button>)}</div>
    <p>Night mode · Auto dims from 8 PM to 7 AM</p>
    <div className="piOptions">{["Off", "Auto", "On"].map(mode =>
      <button key={mode} aria-pressed={night === mode} onClick={() => setNight(mode)}>{mode}</button>)}</div>
    {browserHome ? <div className="piOptions">
      <a className="piLeave" href="?view=dashboard">Full dashboard</a>
      <a className="piLeave" href="?kiosk=1">Kiosk mode</a>
    </div> : <a className="piLeave" href="?compact=1">Exit kiosk</a>}
  </dialog>;
}
