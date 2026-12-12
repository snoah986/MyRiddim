"""Keep the published phone app pointed at this desktop.

The phone opens one stable web address. That page does not know where the
desktop is today (the tunnel address changes every session), so while phone
control is on the desktop publishes its current address to the published app's
tiny registry: device id + secret + current tunnel URL + the pairing code. The
phone looks the desktop up with the credentials it was given when it paired, or
with the six-digit code the first time, then talks to the tunnel directly.

Nothing here is required for a direct tunnel URL to work; if the registry is
unreachable, phone control still functions at the tunnel address.
"""
from __future__ import annotations

import threading
import time

import requests

PUSH_INTERVAL = 25          # seconds between address refreshes
PUSH_TIMEOUT = 8


class DeviceRegistry:
    def __init__(self, base_url: str | None = None) -> None:
        self.base_url = (base_url or "").strip().rstrip("/")
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self._describe = None
        self._device_id = ""
        self._secret = ""
        self._error: str | None = None

    @property
    def available(self) -> bool:
        return bool(self.base_url)

    @property
    def active(self) -> bool:
        with self._lock:
            return bool(self._thread and self._thread.is_alive())

    @property
    def error(self) -> str | None:
        with self._lock:
            return self._error

    def start(self, device_id: str, secret: str, describe) -> bool:
        """Begin (or restart) publishing this desktop's live address."""
        if not self.base_url:
            return False
        self.stop(unregister=False)
        with self._lock:
            self._device_id = device_id
            self._secret = secret
            self._describe = describe
            self._error = None
            self._stop.clear()
            self._thread = threading.Thread(target=self._run, name="phone-registry", daemon=True)
            self._thread.start()
        return True

    def touch(self) -> None:
        """Push the current address immediately (e.g. as soon as the tunnel is up)."""
        self._wake.set()

    def forget_address(self) -> None:
        """Remove the stored address once the tunnel is gone.

        A dead address left in the registry makes every phone open a link that
        cannot answer. Removing it makes the phone retry until a new address is
        published instead.
        """
        with self._lock:
            device_id, secret = self._device_id, self._secret
        if not (self.base_url and device_id and secret):
            return
        try:
            requests.post(f"{self.base_url}/api/registry/unregister",
                          json={"device_id": device_id, "secret": secret}, timeout=PUSH_TIMEOUT)
        except requests.RequestException:
            pass

    def stop(self, unregister: bool = True) -> None:
        with self._lock:
            thread = self._thread
            device_id, secret = self._device_id, self._secret
        self._stop.set()
        self._wake.set()
        if thread and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=3)
        with self._lock:
            self._thread = None
            self._describe = None
        if unregister and self.base_url and device_id and secret:
            try:
                requests.post(f"{self.base_url}/api/registry/unregister",
                              json={"device_id": device_id, "secret": secret}, timeout=PUSH_TIMEOUT)
            except requests.RequestException:
                pass

    def _payload(self) -> dict | None:
        describe = self._describe
        if describe is None:
            return None
        try:
            live = describe() or {}
        except Exception as exc:  # never let a describe error kill the loop
            with self._lock:
                self._error = f"Registry describe failed: {exc}"
            return None
        url = (live.get("url") or "").strip()
        if not url:
            return None
        code = live.get("code") or None
        return {"device_id": self._device_id, "secret": self._secret,
                "url": url, "code": code, "ttl": live.get("ttl") or 600}

    def _push(self) -> bool:
        payload = self._payload()
        if not payload:
            return False
        try:
            response = requests.post(f"{self.base_url}/api/registry/register", json=payload,
                                     timeout=PUSH_TIMEOUT)
        except requests.RequestException as exc:
            with self._lock:
                self._error = f"Registry unreachable: {exc.__class__.__name__}"
            return False
        if response.status_code >= 400:
            with self._lock:
                self._error = f"Registry rejected the address ({response.status_code})"
            return False
        with self._lock:
            self._error = None
        return True

    def _run(self) -> None:
        while not self._stop.is_set():
            pushed = self._push()
            # Until the tunnel has an address there is nothing to publish, so
            # poll quickly instead of making the phone wait a full interval.
            self._wake.wait(PUSH_INTERVAL if pushed else 2)
            self._wake.clear()
            if self._stop.is_set():
                break
