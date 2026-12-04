# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 Weather Dashboard contributors
#
# This program is free software: you can redistribute it and/or modify it
# under the terms of the GNU General Public License as published by the
# Free Software Foundation, either version 3 of the License, or (at your
# option) any later version. See the LICENSE file for the full text.
#
# This program is distributed WITHOUT ANY WARRANTY and is not a certified
# life-safety system — during severe weather, always follow official
# guidance from the National Weather Service and local emergency
# management, not this app.

"""In-app updates for a git checkout.

The app asks git whether the branch it was cloned from has moved on, shows
that in the UI, and — when told to (a button, or overnight if AUTO_UPDATE is
on) — runs `setup.py --update`, which pulls, rebuilds what changed, and rolls
back on any failure. When that succeeds the server restarts itself, but only
if something is there to start it again (systemd, as set up by
`setup.py --pi-display`); otherwise it says a restart is needed.

Update state lives in a small file next to the backend, because the process
that starts an update is not the process that finishes it: the restart in
the middle replaces it.
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import signal
import subprocess
import sys
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

from ..config import AUTO_UPDATE

REPO_ROOT = Path(__file__).resolve().parents[3]
STATE_FILE = REPO_ROOT / "backend" / ".update-state.json"
LOG_FILE = REPO_ROOT / "backend" / ".update.log"

# How long a "no news" answer is trusted before asking the remote again, and
# the window (local time) in which unattended updates are allowed to run — a
# restart is a minute of dark screen, so not at noon.
CHECK_TTL_S = 6 * 3600
AUTO_WINDOW_HOURS = range(2, 5)
LOOP_EVERY_S = 30 * 60
UPDATE_TIMEOUT_S = 30 * 60

_check_lock = threading.Lock()  # a thread lock, not an asyncio one: checks run in worker threads
_info: dict = {"checked_at": None, "check_error": None}


def _git(*args: str, timeout: int = 30) -> subprocess.CompletedProcess:
    return subprocess.run(
        ["git", *args], cwd=REPO_ROOT, capture_output=True, text=True, timeout=timeout, check=False
    )


def managed() -> bool:
    """True when a supervisor will bring the server back after it exits."""
    return sys.platform != "win32" and bool(os.environ.get("INVOCATION_ID") or os.environ.get("WEATHER_DASHBOARD_MANAGED"))


def unsupported_reason() -> Optional[str]:
    if not (REPO_ROOT / ".git").exists():
        return "This isn't a git checkout, so it can't update itself."
    if not shutil.which("git"):
        return "git isn't installed."
    if _git("rev-parse", "--abbrev-ref", "@{u}").returncode != 0:
        return "This branch isn't tracking a remote branch."
    return None


def _read_state() -> dict:
    try:
        return json.loads(STATE_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def _write_state(**fields) -> dict:
    state = {**fields, "at": datetime.now().isoformat(timespec="seconds")}
    try:
        STATE_FILE.write_text(json.dumps(state), encoding="utf-8")
    except OSError:
        pass
    return state


def settle_after_restart() -> None:
    """Called once at startup. A state of "restarting" means the update
    finished and this process is the one it asked for; "updating" means the
    process that was running the update died before finishing it."""
    # The version this process loaded. git's HEAD can move on underneath a
    # running server (an update that's waiting for a restart), so "what's
    # running" has to be remembered, not asked of git later.
    if not unsupported_reason():
        _info["running"] = _git("rev-parse", "--short", "HEAD").stdout.strip() or None
    state = _read_state()
    if state.get("state") == "restarting":
        _write_state(state="updated", previous=state.get("previous"), target=state.get("target"))
    elif state.get("state") == "updating":
        _write_state(state="failed", previous=state.get("previous"), target=state.get("target"),
                     error="The update was interrupted before it finished.")


def _check_blocking() -> None:
    """Ask the remote what's new and record it. Blocking — run in a thread."""
    with _check_lock:
        try:
            fetched = _git("fetch", "--quiet", timeout=90)
            error = None if fetched.returncode == 0 else "Couldn't reach the update server."
        except subprocess.TimeoutExpired:
            error = "Couldn't reach the update server."
        _info["checked_at"] = datetime.now().isoformat(timespec="seconds")
        _info["checked_ts"] = time.time()
        _info["check_error"] = error


async def check(force: bool = False) -> None:
    if unsupported_reason():
        return
    if not force and _info.get("checked_ts") and time.time() - _info["checked_ts"] < CHECK_TTL_S:
        return
    await asyncio.to_thread(_check_blocking)


def _snapshot() -> dict:
    """Everything the UI shows, from git's local view (cheap, no network)."""
    reason = unsupported_reason()
    if reason:
        return {"supported": False, "unsupported_reason": reason}

    def out(*args: str) -> str:
        return _git(*args).stdout.strip()

    behind_raw = out("rev-list", "--count", "HEAD..@{u}")
    behind = int(behind_raw) if behind_raw.isdigit() else 0
    # package-lock.json is rewritten by npm itself and ignored by the updater.
    dirty = bool(out("status", "--porcelain", "--untracked-files=no", "--", ".", ":(exclude)frontend/package-lock.json"))
    return {
        "supported": True,
        "current": out("rev-parse", "--short", "HEAD"),
        "current_date": out("log", "-1", "--format=%cs"),
        "branch": out("rev-parse", "--abbrev-ref", "HEAD"),
        "latest": out("rev-parse", "--short", "@{u}"),
        "behind": behind,
        "changes": out("log", "--format=%s", "-n", "6", "HEAD..@{u}").splitlines() if behind else [],
        "local_edits": dirty,
    }


async def status() -> dict:
    snapshot = await asyncio.to_thread(_snapshot)
    state = _read_state()
    return {
        **snapshot,
        "running": _info.get("running") or snapshot.get("current"),
        "checked_at": _info["checked_at"],
        "check_error": _info["check_error"],
        "state": state.get("state", "idle"),
        "error": state.get("error"),
        "state_target": state.get("target"),
        "previous": state.get("previous"),
        "auto": AUTO_UPDATE,
        "managed": managed(),
    }


class UpdateRefused(Exception):
    """The update can't start; the message is safe to show the user."""


async def apply(restart_server: bool = True) -> dict:
    current = await status()
    if not current["supported"]:
        raise UpdateRefused(current["unsupported_reason"])
    if current["state"] in ("updating", "restarting"):
        raise UpdateRefused("An update is already in progress.")
    if current["local_edits"]:
        raise UpdateRefused("Local source edits were found, so the update was stopped. Commit or discard them first.")
    if current["behind"] < 1:
        raise UpdateRefused("Already up to date.")

    _write_state(state="updating", previous=current["current"], target=current["latest"])
    asyncio.get_running_loop().create_task(_run_update(current["current"], current["latest"], restart_server))
    return {"state": "updating"}


def _run_script_blocking() -> tuple[int, str]:
    with open(LOG_FILE, "w", encoding="utf-8") as log:
        proc = subprocess.run(
            [sys.executable, str(REPO_ROOT / "setup.py"), "--update"],
            cwd=REPO_ROOT, stdout=log, stderr=subprocess.STDOUT, timeout=UPDATE_TIMEOUT_S, check=False,
        )
    try:
        lines = LOG_FILE.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        lines = []
    errors = [line[len("ERROR:"):].strip() for line in lines if line.startswith("ERROR:")]
    return proc.returncode, errors[0] if errors else ""


async def _run_update(previous: str, target: str, restart_server: bool) -> None:
    try:
        code, error = await asyncio.to_thread(_run_script_blocking)
    except Exception as exc:  # timeout, can't spawn, ...
        code, error = 1, f"The update couldn't run: {exc}"

    if code != 0:
        # setup.py --update has already put everything back as it was.
        _write_state(state="rolled_back", previous=previous, target=target,
                     error=error or "The update failed and was undone. See backend/.update.log.")
        return

    if restart_server and managed():
        _write_state(state="restarting", previous=previous, target=target)
        # Give the UI's poll a moment to see "restarting" before the lights go out.
        await asyncio.sleep(2)
        os.kill(os.getpid(), signal.SIGTERM)  # the supervisor starts the new version
    else:
        _write_state(state="restart_needed", previous=previous, target=target)


def _in_auto_window(now: Optional[datetime] = None) -> bool:
    return (now or datetime.now()).hour in AUTO_WINDOW_HOURS


async def background_loop() -> None:
    """Keep the "update available" answer fresh and, if AUTO_UPDATE is on,
    install updates overnight."""
    await asyncio.sleep(30)  # let startup settle first
    while True:
        try:
            await check(force=False)
            if AUTO_UPDATE and _in_auto_window():
                await check(force=True)  # fresh answer right before acting on it
                current = await status()
                state = current["state"]
                # Don't retry a release that already failed here (that would
                # restart-loop the display every night); wait for a newer one.
                already_failed = state in ("failed", "rolled_back") and current["state_target"] == current.get("latest")
                if current["supported"] and current["behind"] > 0 and not current["local_edits"] \
                        and state not in ("updating", "restarting") and not already_failed:
                    await apply()
        except Exception:
            pass  # a bad tick must never kill the loop
        await asyncio.sleep(LOOP_EVERY_S)
