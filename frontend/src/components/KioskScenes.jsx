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
import { api } from "../api.js";
import { alertClass, fetchOutlookBreakdown, fmt, minutesSince, NICE_DAY_COLORS, topAlert } from "../utils.js";

// Everything about "right now": conditions, forecast, the single
// most-urgent alert + today's outlook category at a glance, and the full
// watches/warnings list — one consolidated scene instead of several thin
// ones. (There's no separate "SPC Watches" list here: SPC-issued
// Tornado/Severe Thunderstorm Watches are distributed through the normal
// NWS alert feed too, so they already show up in Watches & Warnings below —
// a second list of the same watches added nothing but confusion.)
export function KioskConditionsScene({ feed, location, refreshTick }) {
  const [conditions, setConditions] = useState(null);
  const [error, setError] = useState(null);
  const { alerts, data, error: alertError } = feed;
  const stateAbbr = data?.state;
  const notice = alertError ? "Alerts unavailable" : data?.degraded ? "Local matching incomplete" : "";
  const topAlertItem = alerts ? topAlert(alerts) : undefined;
  const [outlook, setOutlook] = useState(undefined);
  const [niceDay, setNiceDay] = useState(undefined); // undefined = loading, null = unavailable

  useEffect(() => {
    let cancelled = false;

    api
      .conditions(location.lat, location.lon)
      .then((d) => { if (!cancelled) { setConditions(d); setError(null); } })
      .catch((err) => !cancelled && setError(err.message));

    fetchOutlookBreakdown("1", location.lat, location.lon).then((d) => !cancelled && setOutlook(d));

    api
      .niceDayForecast(location.lat, location.lon)
      .then((d) => !cancelled && setNiceDay(d.days?.[0] || null))
      .catch(() => !cancelled && setNiceDay(null));

    return () => {
      cancelled = true;
    };
  }, [location.lat, location.lon, refreshTick]);

  return (
    <div className="kioskScene kioskConditionsScene">
      <h2 className="kioskSceneTitle">Current Conditions &amp; Alerts</h2>
      {error && <div className="errorText">{error}</div>}

      <div className="kioskConditionsLayout">
        <div className="kioskConditionsLeft">
          {!error && !conditions && <div className="kioskLoading">Loading…</div>}
          {conditions && (
            <div className="kioskConditionsMain">
              {conditions.icon && <img className="kioskCondIcon" src={conditions.icon} alt="" />}
              <div className="kioskTempBlock">
                <div className="kioskTempBig">{fmt(conditions.temperature_f)}°F</div>
                <div className="kioskCondText">{conditions.text_description}</div>
                <div className="kioskStationText">{conditions.station_name}</div>
                {(() => {
                  const minutesAgo = minutesSince(conditions.observed_at);
                  if (minutesAgo === null) return null;
                  const label =
                    minutesAgo < 1 ? "just now" : minutesAgo < 60 ? `${minutesAgo} min ago` : `${Math.round(minutesAgo / 60)} hr ago`;
                  return (
                    <div className="kioskObsText">
                      Observed {label}
                      {minutesAgo > 90 && <span className="staleBadge"> — may be delayed</span>}
                    </div>
                  );
                })()}
              </div>
              <div className="kioskConditionsStats">
                <div>
                  <span>Feels like</span>
                  <strong>{fmt(conditions.feels_like_f)}°F</strong>
                </div>
                <div>
                  <span>Humidity</span>
                  <strong>{fmt(conditions.humidity_pct)}%</strong>
                </div>
                <div>
                  <span>Wind</span>
                  <strong>
                    {conditions.wind_direction ? `${conditions.wind_direction} ` : ""}
                    {fmt(conditions.wind_mph)} mph
                  </strong>
                </div>
                <div>
                  <span>Pressure</span>
                  <strong>{conditions.pressure_inhg != null ? `${fmt(conditions.pressure_inhg, 2)} inHg` : "—"}</strong>
                </div>
              </div>
            </div>
          )}

          <div className="kioskGlanceRow">
            <div className={`kioskGlanceAlert${topAlertItem ? ` ${alertClass(topAlertItem.event)}` : ""}`}>
              {!notice && topAlertItem === undefined && <div className="kioskLoading">Loading…</div>}
              {!topAlertItem && (notice || alerts) && <div className="kioskEmpty">{notice || "No active alerts"}</div>}
              {topAlertItem && (
                <>
                  <div className="kioskGlanceAlertLabel">{topAlertItem.is_local ? "ACTIVE NOW" : "UPSTREAM"}</div>
                  <div className="kioskGlanceAlertEvent">{topAlertItem.event}</div>
                  <div className="kioskAlertArea">{topAlertItem.area_desc}</div>
                </>
              )}
            </div>
            <div className="kioskGlanceOutlook">
              <div className="kioskGlanceOutlookLabel">Today's Severe Weather Outlook</div>
              {outlook === undefined && <div className="kioskLoading">Loading…</div>}
              {outlook && (
                <>
                  <span className="kioskOutlookChip" style={{ background: outlook.category?.color || "#888" }}>
                    {outlook.category?.label || "None"}
                  </span>
                  {outlook.category && (
                    <div className="kioskHazardRow">
                      <span className="kioskHazardChip" style={outlook.torn ? { background: outlook.torn.color } : undefined}>
                        {outlook.torn ? outlook.torn.label : "No Tor Risk"}
                      </span>
                      <span className="kioskHazardChip" style={outlook.hail ? { background: outlook.hail.color } : undefined}>
                        {outlook.hail ? outlook.hail.label : "No Hail Risk"}
                      </span>
                      <span className="kioskHazardChip" style={outlook.wind ? { background: outlook.wind.color } : undefined}>
                        {outlook.wind ? outlook.wind.label : "No Wind Risk"}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="kioskGlanceNiceDay">
              <div className="kioskGlanceOutlookLabel">Nice Day Forecast</div>
              {niceDay === undefined && <div className="kioskLoading">Loading…</div>}
              {niceDay === null && <div className="kioskEmpty">Unavailable</div>}
              {niceDay && (
                <>
                  <span className="kioskOutlookChip" style={{ background: NICE_DAY_COLORS[niceDay.label] || "#888" }}>
                    {niceDay.label}
                  </span>
                  <div className="kioskNiceDayNote">
                    {niceDay.reasons.length ? niceDay.reasons.join(", ") : "Comfortable conditions expected"}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="kioskConditionsRight">
          <div className="kioskCompactListBlock">
            <h3>Watches &amp; Warnings{stateAbbr ? ` — ${stateAbbr}` : ""}</h3>
            {notice && <div className="errorText">{notice}</div>}
            {!notice && !alerts && <div className="kioskLoading">Loading…</div>}
            {!notice && alerts?.length === 0 && <div className="kioskEmpty">No active alerts for your county.</div>}
            {alerts &&
              alerts.map((a) => (
                <div className={`kioskCompactCard ${alertClass(a.event)}`} key={a.id}>
                  <div className="kioskCompactHeader">
                    <span>{a.event}</span>
                  </div>
                  <div className="kioskCompactSub">{a.area_desc}</div>
                </div>
              ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// A week-ahead glance: one card per daytime forecast period, paired by date
// with that same day's Nice Day Forecast score — the home page keeps those
// as two separate cards, but kiosk mode has no scrolling, so combining them
// here is the only way to show both without adding yet another scene.
export function KioskDaysScene({ location, refreshTick }) {
  const [periods, setPeriods] = useState(null);
  const [niceDayByDate, setNiceDayByDate] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api
      .forecast(location.lat, location.lon)
      .then((d) => !cancelled && setPeriods(d.periods))
      .catch((err) => !cancelled && setError(err.message));

    api
      .niceDayForecast(location.lat, location.lon)
      .then((d) => {
        if (cancelled) return;
        setNiceDayByDate(Object.fromEntries((d.days || []).map((day) => [day.date, day])));
      })
      .catch(() => !cancelled && setNiceDayByDate({}));

    return () => {
      cancelled = true;
    };
  }, [location.lat, location.lon, refreshTick]);

  // Keep the first period verbatim (Today, or Tonight if it's already
  // evening) plus whichever immediately follows it — that's the only way
  // "Tonight" survives, since Nice Day Forecast (and every period past this
  // pair) is a daily, daytime-only figure. Everything after that is
  // daytime-only so a whole week fits without one card per night too.
  const dayCards = [...(periods || []).slice(0, 2), ...(periods || []).slice(2).filter((p) => p.is_daytime)].slice(0, 8);

  return (
    <div className="kioskScene kioskDaysScene">
      <h2 className="kioskSceneTitle">Coming Days</h2>
      {error && <div className="errorText">{error}</div>}
      {!error && !periods && <div className="kioskLoading">Loading…</div>}
      {periods && (
        <div className="kioskDaysGrid">
          {dayCards.map((p) => {
            // Nice Day Forecast is scored per calendar date, not per
            // day/night period — Tonight and Today share a date, so Tonight
            // gets the same chip rather than conspicuously having none.
            const date = p.start_time ? p.start_time.slice(0, 10) : null;
            const niceDay = date ? niceDayByDate?.[date] : null;
            return (
              <div className="kioskDayCard" key={p.name}>
                <div className="kioskDayName">{p.name}</div>
                {p.icon && <img className="kioskDayIcon" src={p.icon} alt="" />}
                <div className="kioskDayTemp">
                  {p.temperature}°{p.temperature_unit}
                </div>
                <div className="kioskDayText">{p.short_forecast}</div>
                {niceDay && (
                  <>
                    <span className="kioskDayNiceDayChip" style={{ background: NICE_DAY_COLORS[niceDay.label] || "#888" }}>
                      {niceDay.label}
                    </span>
                    {/* Why it got that label — the forecast text beside it
                        ("Partly Sunny") often doesn't explain a "Meh". */}
                    <div className="kioskDayWhy">{niceDay.reasons?.length ? niceDay.reasons.join(", ") : "comfortable"}</div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function KioskMdScene({ items: mds, stateName, error, freshness }) {
  return (
    <div className="kioskScene kioskMdScene">
      <h2 className="kioskSceneTitle">Mesoscale Discussions{stateName ? ` — ${stateName}` : ""}</h2>
      {!error && !mds && <div className="kioskLoading">Loading…</div>}
      {error && <div className="kioskEmpty">Discussions unavailable · Retrying</div>}
      {freshness?.stale && <div className="errorText">Cached feed · {freshness.age_seconds}s old at retrieval · Retrying</div>}
      {!error && !freshness?.stale && mds && mds.length === 0 && (
        <div className="kioskEmpty">No active mesoscale discussions{stateName ? ` for ${stateName}` : ""}.</div>
      )}
      <div className="kioskMdGrid">
        {mds &&
          mds.map((it) => (
            <div className="kioskMdCard" key={it.link}>
              <div className="kioskMdTitle">{it.title}</div>
              {it.image_url && <img src={it.image_url} alt={it.title} />}
              <div className="kioskMdText">{it.text}</div>
            </div>
          ))}
      </div>
    </div>
  );
}

export function KioskAfdScene({ location, refreshTick }) {
  const [afd, setAfd] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    api
      .afd(location.lat, location.lon)
      .then((d) => { if (!cancelled) { setAfd(d); setError(null); } })
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [location.lat, location.lon, refreshTick]);

  // AFD text wraps each bullet across several physical lines at ~70-80
  // chars — only a blank line actually starts a new bullet. Splitting on
  // every "\n" (the old bug) fragmented single sentences into several fake
  // bullets; split on blank lines instead, then rejoin each bullet's
  // wrapped lines into one sentence.
  const bullets = afd?.key_messages
    ? afd.key_messages
        .split(/\n\s*\n/)
        .map((para) =>
          para
            .replace(/^-\s*/, "")
            .replace(/\s*\n\s*/g, " ")
            .trim()
        )
        .filter(Boolean)
    : null;

  return (
    <div className="kioskScene kioskAfdScene">
      <div className="kioskAfdHeader">
        <h2 className="kioskSceneTitle">Forecast Discussion</h2>
        {afd && (
          <div className="kioskAfdMeta">
            <span className="kioskAfdOffice">{afd.office_id}</span>
            {afd.issuance_time && (
              <span className="kioskAfdIssued">
                Issued {new Date(afd.issuance_time).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}
              </span>
            )}
          </div>
        )}
      </div>
      {error && <div className="errorText">{error}</div>}
      {!error && !afd && <div className="kioskLoading">Loading…</div>}
      {afd && bullets && (
        <div className="kioskAfdBullets">
          {bullets.map((b, i) => (
            <div className="kioskAfdBulletCard" key={i}>
              <div className="kioskAfdBulletNum">{i + 1}</div>
              <div className="kioskAfdBulletText">{b}</div>
            </div>
          ))}
        </div>
      )}
      {afd && !bullets && <div className="kioskAfdFallback">{afd.text.split("\n\n").slice(1, 4).join("\n\n")}</div>}
    </div>
  );
}
