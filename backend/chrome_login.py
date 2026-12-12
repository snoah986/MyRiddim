"""One-button sign-in: the player drives its own Chrome window and captures the
YouTube session from inside that browser.

Why it works this way:

  * Chrome 127+ seals its cookie database with App-Bound Encryption, so another
    program cannot read cookies out of the Chrome you browse with.
  * Chrome 136+ also refuses to open a DevTools port on that everyday profile.
  * Chrome *will* hand its cookies to a browser that owns them, over the
    DevTools protocol. So this module launches Chrome on a profile that belongs
    to the player, opens YouTube's sign-in page in it, and reads the cookies the
    moment the account is signed in.

The user's part is one click and, only the first time, a normal Google sign-in
in the window that opened. Nothing is copied, pasted or exported, and the
profile keeps the sign-in, so later connects need no typing at all.

Public surface:
    start(profile_dir, activate)          -> status dict (starts the flow)
    status()                              -> status dict (poll while open)
    cancel()                              -> status dict
    switch_account(profile_dir, activate) -> status dict (fresh sign-in)
"""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import threading
import time
import urllib.request
from pathlib import Path

try:
    from .browser_auth import COOKIE_NAMES, SESSION_COOKIE_NAMES, build_headers
except ImportError:  # running as a flat script (backend/app.py)
    from browser_auth import COOKIE_NAMES, SESSION_COOKIE_NAMES, build_headers


CHROMIUM_CANDIDATES = (
    r"%ProgramFiles%\Google\Chrome\Application\chrome.exe",
    r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
    r"%LocalAppData%\Google\Chrome\Application\chrome.exe",
    r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe",
    r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe",
)

SIGN_IN_URL = ("https://accounts.google.com/ServiceLogin?service=youtube"
               "&continue=https%3A%2F%2Fmusic.youtube.com%2F")

POLL_SECONDS = 1.2
DEFAULT_TIMEOUT = 900


class ChromeUnavailable(RuntimeError):
    """No Chromium browser could be launched on this computer."""


_LOCK = threading.RLock()
_STATE = {"state": "idle", "message": "", "account": ""}
_ACTIVE = {"proc": None, "port": None, "stop": None, "thread": None}


def _set(state, message="", account=""):
    with _LOCK:
        _STATE["state"] = state
        _STATE["message"] = message
        _STATE["account"] = account


def status():
    with _LOCK:
        return dict(_STATE)


def find_chromium():
    """Absolute path of Chrome (preferred) or Edge, or None."""
    for pattern in CHROMIUM_CANDIDATES:
        path = os.path.expandvars(pattern)
        if os.path.isfile(path):
            return path
    return None


def _free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def _debugger_url(port, timeout):
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/version", timeout=1.5) as response:
                return (json.load(response) or {}).get("webSocketDebuggerUrl")
        except Exception:
            time.sleep(0.25)
    return None


def _browser_cookies(port):
    """Ask Chrome for its cookies through its own DevTools endpoint."""
    url = _debugger_url(port, 2)
    if not url:
        return None
    try:
        import websocket
    except ImportError as exc:  # pragma: no cover - dependency is installed
        raise RuntimeError("websocket-client is required for one-click sign-in") from exc
    connection = websocket.create_connection(url, timeout=6)
    try:
        connection.send(json.dumps({"id": 1, "method": "Storage.getCookies", "params": {}}))
        deadline = time.time() + 6
        while time.time() < deadline:
            message = json.loads(connection.recv())
            if message.get("id") == 1:
                if message.get("error"):
                    return None
                return message["result"]["cookies"]
    finally:
        connection.close()
    return None


def _cookie_jar(cookies, host=None):
    """Cookie name -> value for the known Google/YouTube session set.

    ``host`` narrows the jar to one site, which matters because Google issues
    its own SAPISID on .google.com long before YouTube receives the matching
    cookies on .youtube.com. Only the YouTube half can serve library data.
    """
    jar = {}
    for cookie in cookies or ():
        name = cookie.get("name")
        if name not in COOKIE_NAMES or not cookie.get("value"):
            continue
        if host and not str(cookie.get("domain") or "").lstrip(".").lower().endswith(host):
            continue
        jar[name] = cookie["value"]
    return jar


def _signed_in(jar):
    return any(name in jar for name in SESSION_COOKIE_NAMES)


def _youtube_ready(jar):
    """The account has reached YouTube itself, not just Google sign-in."""
    return _signed_in(jar) or "LOGIN_INFO" in jar


def _open_youtube(port):
    """Send the window to YouTube so it issues its own session cookies."""
    url = _debugger_url(port, 2)
    if not url:
        return
    try:
        import websocket
        connection = websocket.create_connection(url, timeout=6)
        connection.send(json.dumps({"id": 1, "method": "Target.createTarget",
                                    "params": {"url": "https://music.youtube.com/"}}))
        connection.close()
    except Exception:
        pass


def _short(exc, limit=200):
    text = " ".join(str(exc).split())
    return text[:limit] + ("…" if len(text) > limit else "")


def _close_window(port, proc):
    """Close the window this module opened, leaving the profile intact."""
    url = _debugger_url(port, 1.5)
    if url:
        try:
            import websocket
            connection = websocket.create_connection(url, timeout=4)
            connection.send(json.dumps({"id": 1, "method": "Browser.close"}))
            connection.close()
            time.sleep(0.6)
        except Exception:
            pass
    try:
        if proc is not None and proc.poll() is None:
            proc.terminate()
    except OSError:
        pass


def _worker(port, proc, stop, activate, timeout):
    deadline = time.time() + timeout
    last_nudge = 0.0
    attempts = 0
    try:
        while not stop.is_set():
            if proc.poll() is not None:
                _set("closed", "The Chrome window was closed before sign-in finished.")
                return
            cookies = _browser_cookies(port) or []
            google = _cookie_jar(cookies, "google.com")
            youtube = _cookie_jar(cookies, "youtube.com")
            if _signed_in(google) and not _youtube_ready(youtube):
                # Signed in to Google, but YouTube has not issued its own cookies
                # yet: open it in the same window and let it pick the session up.
                if time.time() - last_nudge > 8:
                    _open_youtube(port)
                    last_nudge = time.time()
                _set("waiting", "Signed in — opening YouTube to finish connecting…")
            elif _youtube_ready(youtube) and _signed_in(google):
                _set("connecting", "Signed in — saving your session…")
                try:
                    account = activate(build_headers(_cookie_jar(cookies))) or {}
                except Exception as exc:  # noqa: BLE001 - reported to the UI
                    attempts += 1
                    if attempts >= 2:
                        _set("error", f"Chrome is signed in but YouTube rejected the session ({_short(exc)}). "
                                      "Sign out and back in inside the Chrome window, then press Connect again.")
                        _close_window(port, proc)
                        return
                    stop.wait(4)
                    continue
                name = ""
                if isinstance(account, dict):
                    name = str(account.get("name") or "")
                _set("connected", "Connected.", name)
                _close_window(port, proc)
                return
            if time.time() >= deadline:
                _set("timeout", "That took a while, so the window was closed. Press Connect to try again.")
                _close_window(port, proc)
                return
            stop.wait(POLL_SECONDS)
        _set("cancelled", "")
    except Exception as exc:  # noqa: BLE001 - the worker must never raise silently
        _set("error", f"Chrome sign-in stopped: {_short(exc)}")
    finally:
        with _LOCK:
            _ACTIVE["stop"] = None


def start(profile_dir, activate, timeout=DEFAULT_TIMEOUT):
    """Open Chrome on the app's profile and capture the session automatically.

    ``activate(headers)`` is called once the browser reports a signed-in
    cookie jar; it should validate and persist the credentials, and may return
    the account payload.
    """
    binary = find_chromium()
    if not binary:
        raise ChromeUnavailable("Chrome or Edge is required for the one-click sign-in, "
                                "and neither was found on this computer.")
    with _LOCK:
        proc = _ACTIVE["proc"]
        stop = _ACTIVE["stop"]
        if proc is not None and proc.poll() is None and stop is not None and not stop.is_set():
            return dict(_STATE)
        profile_dir = Path(profile_dir)
        profile_dir.mkdir(parents=True, exist_ok=True)
        port = _free_port()
        stop = threading.Event()
        proc = subprocess.Popen(
            [binary, f"--user-data-dir={profile_dir}", f"--remote-debugging-port={port}",
             "--no-first-run", "--no-default-browser-check", "--window-size=1120,820",
             SIGN_IN_URL],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        _ACTIVE.update({"proc": proc, "port": port, "stop": stop})
        _set("waiting", "Chrome is open. Sign in to YouTube there and this screen connects by itself.")
        thread = threading.Thread(target=_worker, args=(port, proc, stop, activate, timeout),
                                  name="chrome-login", daemon=True)
        _ACTIVE["thread"] = thread
        thread.start()
        return dict(_STATE)


def _stop_active():
    """Stop the worker and close the window this module opened, if any."""
    with _LOCK:
        stop, port, proc = _ACTIVE["stop"], _ACTIVE["port"], _ACTIVE["proc"]
    if stop is not None:
        stop.set()
    if proc is not None and proc.poll() is None:
        _close_window(port, proc)
        try:
            proc.wait(timeout=5)
        except Exception:
            pass
    with _LOCK:
        _ACTIVE.update({"proc": None, "port": None, "stop": None, "thread": None})


def cancel():
    _stop_active()
    _set("cancelled", "")
    return status()


def reset_profile(profile_dir):
    """Close the app's Chrome window and erase its saved Google sign-in.

    The profile is what remembers the account between connects. Deleting it is
    the only reliable way to sign out of it: the next launch starts from a
    clean Google sign-in page, so another account can be used.
    """
    _stop_active()
    profile = Path(profile_dir)
    if not profile.exists():
        return
    last = None
    for _ in range(12):
        try:
            shutil.rmtree(profile)
            return
        except OSError as exc:
            last = exc
            time.sleep(0.4)
    raise RuntimeError(f"Could not clear the saved Chrome sign-in ({_short(last)}). "
                       "Close any Chrome window using this profile and try again.")


def switch_account(profile_dir, activate, timeout=DEFAULT_TIMEOUT):
    """Forget the profile's account, then reopen the capture flow."""
    reset_profile(profile_dir)
    return start(profile_dir, activate, timeout)
