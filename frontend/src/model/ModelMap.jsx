// SPDX-License-Identifier: GPL-3.0-or-later
// No warranty. Follow official NWS guidance for safety decisions.
import { useEffect, useMemo, useRef } from "react";
import counties from "../data/us-counties.json";
import states from "../data/us-states.json";
import { project } from "./hrrr.js";

export const scales = {
  echo: [[5,"#456690"],[15,"#269ddd"],[20,"#31ca98"],[30,"#11a851"],[40,"#f6d954"],[50,"#ff8034"],[60,"#ec4054"],[70,"#f09cff"]],
  snow: [[0.1,"#90cce5"],[0.5,"#53a8ee"],[1,"#3685ec"],[2,"#4352d9"],[4,"#9750db"],[6,"#d953cb"],[8,"#fa8aaf"],[12,"#fff4fd"]],
};

function outlines(collection, x, y, labels) {
  const path = new Path2D(), names = [];
  for (const feature of collection.features) {
    const { type, coordinates } = feature.geometry;
    const polygons = type === "Polygon" ? [coordinates] : coordinates;
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const polygon of polygons) {
      for (const ring of polygon) {
        const points = ring.map(([lon, lat]) => {
          const [gx, gy] = project(lon, lat);
          const px = (gx - x + 50.5) * 8, py = (y - gy + 50.5) * 8;
          left = Math.min(left, px); top = Math.min(top, py);
          right = Math.max(right, px); bottom = Math.max(bottom, py);
          return [px, py];
        });
        if (right < 0 || left > 808 || bottom < 0 || top > 808) continue;
        points.forEach(([px, py], i) => i ? path.lineTo(px, py) : path.moveTo(px, py));
        path.closePath();
      }
    }
    const cx = (left + right) / 2, cy = (top + bottom) / 2;
    if (labels && cx > 10 && cx < 798 && cy > 10 && cy < 798 &&
        Math.hypot(cx - 404, cy - 404) > 38 && right - left > 68 && bottom - top > 42) {
      names.push([feature.properties.NAME, cx, cy]);
    }
  }
  return { path, names };
}

export default function ModelMap({ run, frame, field, city }) {
  const canvas = useRef(null);
  const { x, y } = run;
  const borders = useMemo(() => [outlines(counties, x, y, true), outlines(states, x, y, false)], [x, y]);
  useEffect(() => {
    const ctx = canvas.current.getContext("2d");
    ctx.fillStyle = "#10243a";
    ctx.fillRect(0, 0, 808, 808);
    const scale = scales[field];
    frame[field].forEach((v, i) => {
      if (!Number.isFinite(v)) ctx.fillStyle = "#444957";
      else {
        if (v < scale[0][0]) return;
        let k = scale.length - 1;
        while (k > 0 && v < scale[k][0]) k--;
        ctx.fillStyle = scale[k][1];
      }
      ctx.fillRect(i % 101 * 8, Math.floor(i / 101) * 8, 8, 8);
    });
    borders.forEach(({ path }, i) => {
      ctx.strokeStyle = i ? "#e1edf9" : "#99b3c78c";
      ctx.lineWidth = i ? 2.5 : 1.25;
      ctx.stroke(path);
    });
    ctx.textAlign = "center";
    ctx.font = "bold 16px system-ui";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#0b1425";
    ctx.fillStyle = "#edf7ff";
    for (const [name, px, py] of borders[0].names) {
      ctx.strokeText(name, px, py);
      ctx.fillText(name, px, py);
    }
    ctx.beginPath();
    ctx.arc(404, 404, 10, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = "white";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillRect(401, 401, 6, 6);
  }, [borders, frame, field]);
  return <canvas ref={canvas} width="808" height="808" aria-label={`HRRR ${field === "echo" ? "simulated reflectivity" : "accumulated snowfall"} centered on ${city}`} />;
}
