// SPDX-License-Identifier: GPL-3.0-or-later
// No warranty. Follow official NWS guidance for safety decisions.
import Blosc from "numcodecs/blosc";

const rad = Math.PI / 180;
const phi = 38.5 * rad;
const n = Math.sin(phi);
const rho0 = 6371229 * Math.cos(phi) / n;
const t = lat => Math.tan(Math.PI / 4 + lat / 2);

// HRRR CONUS spherical Lambert conformal grid, lower left origin.
export function project(lon, lat) {
  const rho = rho0 * (t(phi) / t(lat * rad)) ** n;
  const theta = n * (lon + 97.5) * rad;
  return [(rho * Math.sin(theta) + 2697520.1425) / 3000,
          (rho0 - rho * Math.cos(theta) + 1587306.1526) / 3000];
}

const codec = Blosc.fromConfig({ cname: "lz4", shuffle: 1, clevel: 9, blocksize: 0 });
const unpack = encoded => codec.decode(Uint8Array.from(atob(encoded), c => c.charCodeAt(0)));
const width = 101;

async function crop(parts, cells, x, y, scale) {
  const axis = await unpack(parts[0]);
  const view = new DataView(axis.buffer, axis.byteOffset, axis.byteLength);
  const hours = Array.from({ length: axis.length / 8 }, (_, i) => Number(view.getBigInt64(i * 8, true)));
  const grids = new Map();
  for (const h of hours) {
    if (h >= 1 && h <= 18) grids.set(h, new Float32Array(width * width).fill(NaN));
  }
  for (let k = 0; k < cells.length; k++) {
    const [row, col] = cells[k];
    const bytes = await unpack(parts[k + 1]);
    if (bytes.length !== hours.length * 90000) throw Error("Incomplete model data.");
    const src = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
    for (const [hour, grid] of grids) {
      const offset = hours.indexOf(hour) * 22500;
      for (let j = 0; j < width; j++) {
        const gy = y + 50 - j;
        if (gy >= 1059 || Math.floor(gy / 150) !== row) continue;
        for (let i = 0; i < width; i++) {
          const gx = x - 50 + i;
          if (gx >= 1799 || Math.floor(gx / 150) !== col) continue;
          const value = src[offset + (gy % 150) * 150 + gx % 150];
          if (Number.isFinite(value) && value !== -9999) grid[j * width + i] = value * scale;
        }
      }
    }
  }
  return grids;
}

export async function decodeRun(data, x, y) {
  const echo = await crop(data.echo, data.cells, x, y, 1);
  const snow = await crop(data.snow, data.cells, x, y, 1 / 0.0254);
  const start = Date.parse(data.run);
  const frames = [];
  for (const [hour, grid] of echo) {
    if (!snow.has(hour)) continue;
    frames.push({ hour, time: start + hour * 3600000, echo: grid, snow: snow.get(hour) });
  }
  if (!frames.length) throw Error("No overlapping HRRR hours available.");
  return { start, frames, x, y };
}

export function analyze(frames, now) {
  const future = frames.filter(f => f.time >= now);
  const values = future.filter(f => Number.isFinite(f.echo[5100]));
  const peak = values.reduce((p, f) => !p || f.echo[5100] > p.echo[5100] ? f : p, null);
  const last = future[future.length - 1];
  const snow = last?.snow[5100];
  return { peak, first: values.find(f => f.echo[5100] >= 20), last, snow,
           incomplete: values.length !== future.length };
}
