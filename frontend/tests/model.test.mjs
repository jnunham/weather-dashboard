// SPDX-License-Identifier: GPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";
import Blosc from "numcodecs/blosc";
import { project, decodeRun, analyze } from "../src/model/hrrr.js";

test("the HRRR first grid point and projection center", () => {
  const [x, y] = project(-122.719528, 21.138123);
  assert.ok(Math.abs(x) < 0.5 && Math.abs(y) < 0.5);
  assert.deepEqual(project(-97.5, 38.5).map(Math.round), [899, 529]);
});

test("align different forecast axes, convert meters and exclude past echoes", async () => {
  const codec = Blosc.fromConfig({ cname: "lz4", shuffle: 1, clevel: 5, blocksize: 0 });
  const encode = async a => Buffer.from(await codec.encode(new Uint8Array(a.buffer))).toString("base64");
  const values = (samples) => {
    const a = new Float32Array(samples.length * 22500).fill(-9999);
    samples.forEach((v, i) => a[i * 22500 + 75 * 150 + 75] = v);
    return a;
  };
  const { frames, start } = await decodeRun({
    run: "2026-01-01T00:00:00Z", cells: [[0, 0]],
    echo: [await encode(new BigInt64Array([1n, 2n, 3n])), await encode(values([5, 50, 25]))],
    snow: [await encode(new BigInt64Array([2n, 3n])), await encode(values([0, .0254]))],
  }, 75, 75);
  assert.deepEqual(frames.map(f => f.hour), [2, 3]);
  assert.ok(Number.isNaN(frames[0].echo[0]));
  const result = analyze(frames, start + 2.5 * 3600000);
  assert.equal(result.first.hour, 3);
  assert.equal(result.peak.echo[5100], 25);
  assert.ok(Math.abs(result.snow - 1) < .001);
});
