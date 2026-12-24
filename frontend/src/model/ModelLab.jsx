// SPDX-License-Identifier: GPL-3.0-or-later
// No warranty. Follow official NWS guidance for safety decisions.
import { useEffect, useState } from "react";
import { API_BASE } from "../api.js";
import ModelMap, { scales } from "./ModelMap.jsx";
import { project, analyze, decodeRun } from "./hrrr.js";


const when = ms => new Date(ms).toLocaleString([], {
  weekday: "short", hour: "numeric", minute: "2-digit", timeZoneName: "short",
});
const amount = n => !Number.isFinite(n) ? "Unavailable" : n > 0 && n < .05 ? "<0.1 in" : n.toFixed(1) + " in";
const echo = n => !Number.isFinite(n) ? "Unavailable" : n < 5 ? "<5 dBZ" : Math.round(n) + " dBZ";

function Viewer({ run, city, now }) {
  const [field, setField] = useState("echo");
  const [index, setIndex] = useState(() => Math.max(0, run.frames.findIndex(f => f.time >= now)));
  const [playing, play] = useState(false);
  const { frames, start } = run;
  const frame = frames[index];
  const { peak, first, last, snow, incomplete } = analyze(frames, now);
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => setIndex(i => (i + 1) % frames.length), 850);
    return () => clearInterval(id);
  }, [playing, frames.length]);

  return <div className="labGrid">
    <section className="labChart">
      <div className="labRow">
        <button aria-pressed={field === "echo"} onClick={() => setField("echo")}>Simulated reflectivity</button>
        <button aria-pressed={field === "snow"} onClick={() => setField("snow")}>Snowfall</button>
      </div>
      <ModelMap run={run} frame={frame} field={field} city={city} />
      <div className="labLegend">
        {scales[field].map(([min, color]) => <span key={min} style={{ borderColor: color }}>{min}</span>)}
        <strong>{field === "echo" ? "dBZ" : "in"}</strong>
      </div>
      <div className="labRow">
        <button onClick={() => play(!playing)}>{playing ? "Pause" : "Play"}</button>
        <input aria-label="Forecast hour" type="range" min="0" max={frames.length - 1}
          value={index} aria-valuetext={when(frame.time)} onChange={e => { play(false); setIndex(+e.target.value); }} />
        <strong>F{String(frame.hour).padStart(2, "0")}</strong>
      </div>
      <small>303 km across · Ring marks nearest 3 km grid cell · Gray indicates missing data</small>
    </section>
    <aside>
      <section>
        <small>Valid {when(frame.time)}{frame.time < now ? " · Past" : ""}</small>
        <h2>{city}</h2>
        <div className="labValues">
          <div>Simulated echo<strong>{echo(frame.echo[5100])}</strong></div>
          <div>Snow since run start<strong>{amount(frame.snow[5100])}</strong></div>
        </div>
      </section>
      <section>
        <h2>Local analysis</h2>
        {last ? <>
          <small>Upcoming hourly samples through {when(last.time)}</small>
          <p>{!peak ? "No reflectivity data at this point." : first
            ? `The first modeled echo of at least 20 dBZ occurs at ${when(first.time)}. The strongest sample is ${echo(peak.echo[5100])} at ${when(peak.time)}.`
            : "No modeled echoes reach 20 dBZ here in the available samples."}</p>
          {incomplete && <p>Some local reflectivity values are missing.</p>}
          <p>{Number.isFinite(snow)
            ? `Modeled snowfall totals ${amount(snow)} from ${when(start)} through ${when(last.time)}. This includes any snow modeled before now.`
            : "The final snowfall estimate is unavailable."}</p>
        </> : <p>This run has no remaining forecast hours. Refresh for newer guidance.</p>}
      </section>
      <section>
        <h2>Reading the map</h2>
        <p>Higher dBZ means stronger simulated radar returns. Echoes aloft can occur without precipitation reaching the ground.</p>
        <p>Snowfall accumulates from model initialization. Snow depth on the ground can differ.</p>
        <small>NOAA HRRR · University of Utah Zarr archive · Device time zone · Single-run guidance, not live radar or an official warning.</small>
      </section>
    </aside>
  </div>;
}

export default function ModelLab({ location, compact }) {
  const [run, setRun] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [attempt, retry] = useState(0);
  const [now, setNow] = useState(Date.now);
  const { lat, lon, label } = location;
  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 60000);
    const refresh = setInterval(() => retry(v => v + 1), 15 * 60000);
    return () => { clearInterval(clock); clearInterval(refresh); };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 35000);
    let active = true;
    async function load() {
      setBusy(true);
      setError("");
      const [x, y] = project(Number(lon), Number(lat)).map(Math.round);
      if (!(x >= 0 && x < 1799 && y >= 0 && y < 1059)) {
        throw Error("This location is outside the HRRR continental US grid.");
      }
      const response = await fetch(`${API_BASE}/api/model-lab?x=${x}&y=${y}`, { signal: controller.signal });
      const payload = await response.json();
      if (!response.ok) throw Error(payload.detail || "HRRR is unavailable.");
      if (!active) return;
      const result = await decodeRun(payload, x, y);
      if (active) setRun(result);
    }
    load().catch(e => {
      if (active) setError(controller.signal.aborted ? "Model download timed out." : e.message);
    }).finally(() => {
      clearTimeout(timeout);
      if (active) setBusy(false);
    });
    return () => { active = false; controller.abort(); clearTimeout(timeout); };
  }, [lat, lon, attempt]);

  return <main className="modelLab">
    <div className="labHeading">
      <div><h1>Model Lab</h1><small>HRRR {run && "· Run " + when(run.start)}</small></div>
      <a href={compact ? "?compact=1" : "?view=dashboard"}>Full dashboard</a>
      <button disabled={busy} onClick={() => retry(v => v + 1)}>{busy ? "Loading…" : "Refresh"}</button>
    </div>
    {error && <p role="alert">{error} {run && "Showing the previous run."}</p>}
    {busy && !run && <p role="status">Finding the latest available forecast for {label}…</p>}
    {run && <Viewer key={run.start} run={run} now={now} city={label || `${lat}, ${lon}`} />}
  </main>;
}
