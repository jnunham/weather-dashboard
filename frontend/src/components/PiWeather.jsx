// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Weather Dashboard contributors

import { useEffect, useState } from "react";
import { api } from "../api.js";
import { fetchOutlookBreakdown, fmt, minutesSince, NICE_DAY_COLORS } from "../utils.js";

function useProduct(load, location, refreshTick) {
  const { lat, lon } = location;
  const [result, setResult] = useState();
  useEffect(() => {
    let active = true;
    load(lat, lon).then(data => {
      if (active) setResult(data);
    }).catch(() => { if (active) setResult(null); });
    return () => { active = false; };
  }, [lat, lon, refreshTick, load]);
  return result;
}

const outlook = (lat, lon) => fetchOutlookBreakdown("1", lat, lon);
const percent = n => n == null ? "—" : Math.round(n) + "%";
const degrees = n => n == null ? "—" : Math.round(n) + "°";
const shortTime = value => new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

function Hourly({ forecast, now }) {
  const hours = (forecast?.periods || []).filter(p => Date.parse(p.start_time) + 3600000 > now).slice(0, 6);
  const values = hours.map(h => h.temperature).filter(Number.isFinite);
  if (!values.length) return <div className="piEmpty">{forecast === undefined ? "Loading hourly forecast…" : "Hourly forecast unavailable"}</div>;
  const high = Math.max(...values);
  const range = Math.max(4, high - Math.min(...values));
  const points = hours.map((h, i) => ({
    x: (i + 0.5) * 400 / hours.length,
    y: 32 + 53 * (high - h.temperature) / range,
    valid: Number.isFinite(h.temperature),
  }));
  return <>
    <div className="piLine"><b className="piLabel">Next {hours.length} hours</b><span>Precipitation</span></div>
    <svg className="piChart" viewBox="0 0 400 120" preserveAspectRatio="none" role="img" aria-label="Hourly temperatures and precipitation chances">
      {points.map(({x, y, valid}, i) => {
        const prev = points[i - 1];
        const rain = hours[i].precip_probability_pct;
        const height = rain == null ? 0 : Math.min(100, Math.max(0, rain)) * .42;
        return <g key={hours[i].start_time}>
          <rect x={x - 19} y={118 - height} width="38" height={height} rx="4" fill="#326e9b" />
          {valid && prev?.valid && <line x1={prev.x} y1={prev.y} x2={x} y2={y} stroke="#77dcff" strokeWidth="3" />}
          {valid && <circle cx={x} cy={y} r="4" fill="white" />}
          <text x={x} y={valid ? y - 11 : 45} textAnchor="middle" fill="white" fontSize="18" fontWeight="600">
            {degrees(hours[i].temperature)}
          </text>
        </g>;
      })}
    </svg>
    <div className="piHours">{hours.map(h => <div key={h.start_time}>
      {new Date(h.start_time).toLocaleTimeString([], { hour: "numeric" })}
      <b>{percent(h.precip_probability_pct)}</b>
    </div>)}</div>
  </>;
}

export function PiNow({ location, refreshTick, feed, now, alerts, openAlerts }) {
  const c = useProduct(api.conditions, location, refreshTick);
  const hourly = useProduct(api.hourlyForecast, location, refreshTick);
  const daily = useProduct(api.forecast, location, refreshTick);
  const risk = useProduct(outlook, location, refreshTick);
  const next = daily?.periods?.[0];
  const age = minutesSince(c?.observed_at);
  const status = feed.error ? "Alerts unavailable" : feed.data?.degraded ? "Local matching incomplete"
    : !feed.alerts ? "Checking alerts…" : alerts.length ? alerts.length + (alerts.length === 1 ? " local alert" : " local alerts") : "No local alerts";
  return <div className="piNow">
    <article className="piCurrent">
      <div className="piLine"><b className="piLabel">Conditions</b>
        {age != null && <span className={age > 90 ? "piWarn" : "piOk"}>{age < 1 ? "Just now" : age + " min ago"}</span>}
      </div>
      {c ? <>
        <div className="piLine"><strong>{degrees(c.temperature_f)}F</strong>
          {c.icon && <img alt="" src={c.icon} onError={e => { e.currentTarget.hidden = true; }} />}
        </div>
        <div><h2>{c.text_description}</h2>Feels like {degrees(c.feels_like_f)}F</div>
        <div className="piStats">
          <div>Wind<b>{c.wind_direction} {fmt(c.wind_mph)} mph</b></div>
          <div>Humidity<b>{percent(c.humidity_pct)}</b></div>
          <div>Pressure<b>{fmt(c.pressure_inhg, 2)} inHg</b></div>
          <div>Visibility<b>{fmt(c.visibility_mi, 1)} mi</b></div>
        </div>
      </> : <p>{c === null ? "Conditions unavailable" : "Loading…"}</p>}
      <div className="piLine piOutlook"><span>Storm outlook</span>
        <b>{risk === undefined ? "…" : risk.category?.label || "None"}</b>
      </div>
    </article>
    <article className="piHourly">
      <Hourly forecast={hourly} now={now} />
      <div className="piPeriod">
        {next ? <><div className="piLine"><b>{next.name}</b><b>{next.is_daytime ? "High" : "Low"} {degrees(next.temperature)}</b></div>
          <div>{next.short_forecast}</div></> : "Forecast " + (daily === undefined ? "loading…" : "unavailable")}
      </div>
      <button className="piLine piStatus" onClick={openAlerts}>
        <b className={alerts.length || feed.error || feed.data?.degraded ? "piWarn" : "piOk"}>{status}</b>
        {feed.data?.freshness && <span>Checked {shortTime(feed.data.freshness.retrieved_at)}</span>} ›
      </button>
    </article>
  </div>;
}

export function PiWeek({ location, refreshTick }) {
  const forecast = useProduct(api.forecast, location, refreshTick);
  const nice = useProduct(api.niceDayForecast, location, refreshTick);
  const periods = forecast?.periods || [];
  const days = periods.filter(p => p.is_daytime).slice(0, 7);
  return <article className="piWeek">
    <div className="piDay piLabel"><span>Day</span><span>Forecast</span><span>High / Low</span><span>Precip.</span><span>Nice day</span></div>
    {!days.length && <p>{forecast === undefined ? "Loading…" : "Daily forecast unavailable"}</p>}
    {days.map(day => {
      const night = periods[periods.indexOf(day) + 1];
      const score = nice?.days?.find(d => d.date === day.start_time?.slice(0, 10));
      return <div key={day.start_time} className="piDay">
        <b>{day.name}</b><span>{day.short_forecast}</span>
        <b>{degrees(day.temperature)} / {degrees(night?.is_daytime ? null : night?.temperature)}</b>
        <b className="piBlue">{percent(day.precip_probability_pct)}</b>
        <span style={{ color: NICE_DAY_COLORS[score?.label] }}>{score?.label || "—"}</span>
      </div>;
    })}
  </article>;
}
