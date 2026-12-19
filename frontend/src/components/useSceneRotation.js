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

// The scene after (dir = 1) or before (dir = -1) `current` in `rotation`,
// wrapping around. A scene that isn't in the rotation (e.g. Mesoscale
// Discussions just dropped out) is treated as the first entry.
function stepScene(rotation, current, dir) {
  const i = rotation.includes(current) ? rotation.indexOf(current) : 0;
  return rotation[(i + dir + rotation.length) % rotation.length];
}

export function useSceneRotation(scenes, discussions, sceneDurationMs, paused, alertPages = 0) {
  // Only rotate through Mesoscale Discussions when there's actually one to
  // read. If that leaves nothing at all (someone configured ?scenes=mds only)
  // fall back to the full list rather than a blank screen.
  const hasMds = Boolean(discussions.items?.length || discussions.freshness?.stale);
  const visibleScenes = scenes.filter((s) => s !== "mds" || hasMds);
  const rotation = visibleScenes.length ? visibleScenes : scenes;
  const rotationKey = rotation.join(",");

  // Tracked by scene *name*, not position, so the scene on screen doesn't
  // jump when the rotation's length changes under it.
  const [sceneName, setSceneName] = useState(scenes[0]);
  // A local warning may interrupt even a custom map-only rotation.
  const interrupted = sceneName === "alerts" && !rotation.includes("alerts");
  const scene = interrupted || rotation.includes(sceneName) ? sceneName : rotation[0];
  const delay = scene === "alerts" ? Math.max(sceneDurationMs, 8000 * alertPages) : sceneDurationMs;
  // Bumped on a manual swipe so the auto-advance timer restarts — otherwise
  // a swipe just before the timer fires would skip two scenes at once.
  const [navCount, setNavCount] = useState(0);

  // Held still while the city picker is open — a scene changing under
  // someone mid-search is just annoying.
  useEffect(() => {
    if (paused || (rotation.length === 1 && !interrupted)) return undefined;
    const id = setInterval(() => setSceneName(cur => interrupted ? rotation[0] : stepScene(rotation, cur, 1)), delay);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rotationKey, delay, navCount, paused, interrupted]);

  function goToScene(dir) {
    setSceneName(cur => interrupted ? rotation[0] : stepScene(rotation, cur, dir));
    setNavCount((n) => n + 1);
  }

  function selectScene(name) {
    setSceneName(name);
    setNavCount((n) => n + 1);
  }

  return { rotation, scene, goToScene, selectScene };
}
