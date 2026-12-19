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

import { Component, lazy, Suspense } from "react";

const MapView = lazy(() => import("./MapView.jsx"));

export default class DeferredMap extends Component {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return <p role="alert">Map unavailable. Reload to try again.</p>;
    return (
      <Suspense fallback={<p role="status">Loading map…</p>}>
        <MapView {...this.props} />
      </Suspense>
    );
  }
}
