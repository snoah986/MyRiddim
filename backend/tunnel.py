"""On-demand public tunnel for the phone remote.

The tunnel is only started when phone control is switched on and is torn down
the moment it is locked, so no part of the API is reachable from the internet
outside an active remote session. Three providers are tried in order, whichever
is present on the machine:

  cloudflared   best experience, no interstitial, no account needed
  ssh           Windows OpenSSH / macOS / Linux -> localhost.run, no install
  npx           localtunnel (asks the visitor for a one-time password page)

Every provider points at the local Flask server, never at the dev server, so the
public link serves the same locked-down surface as the LAN.
"""
from __future__ import annotations

import atexit
import os
import re
import shutil
import subprocess
import threading
import time
from typing import Optional

_PUBLIC_URL_RE = re.compile(
    r"https://[a-z0-9][a-z0-9.-]*\.(?:trycloudflare\.com|loca\.lt|lhr\.life)(?:/[^\s]*)?",
    re.IGNORECASE,
)

TARGET_PORT = int(os.environ.get("YTM_TUNNEL_TARGET_PORT") or os.environ.get("YTM_BACKEND_PORT", "5178"))


class TunnelManager:
    """Own one optional public tunnel process and its discovered URL."""

    def __init__(self, port: int = TARGET_PORT) -> None:
        self.port = int(port)
        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._process: Optional[subprocess.Popen] = None
        self._public_url: Optional[str] = None
        self._provider: Optional[str] = None
        self._error: Optional[str] = None
        self._on_change = None

    def set_on_change(self, callback) -> None:
        """Call `callback()` when the public address appears, changes or dies."""
        with self._lock:
            self._on_change = callback

    def _notify(self) -> None:
        with self._lock:
            callback = self._on_change
        if callback is None:
            return
        # Never block the tunnel reader on a slow registry request.
        threading.Thread(target=self._safe_notify, args=(callback,), daemon=True).start()

    @staticmethod
    def _safe_notify(callback) -> None:
        try:
            callback()
        except Exception as exc:  # a listener bug must not kill the tunnel
            print(f"Phone tunnel listener failed: {exc}", flush=True)

    @property
    def public_url(self) -> Optional[str]:
        with self._lock:
            return self._public_url

    @property
    def provider(self) -> Optional[str]:
        with self._lock:
            return self._provider

    @property
    def error(self) -> Optional[str]:
        with self._lock:
            return self._error

    def _set_url(self, url: str, provider: str) -> None:
        with self._lock:
            self._public_url = url.rstrip("/")
            self._provider = provider
            self._error = None
        print(f"Phone remote link ready: {self._public_url}", flush=True)
        self._notify()

    def _clear_url(self) -> None:
        """Forget a dead address before a restart, so nobody keeps using it."""
        with self._lock:
            had_url = self._public_url is not None
            self._public_url = None
            self._provider = None
        if had_url:
            self._notify()

    def _commands(self):
        mode = os.environ.get("YTM_TUNNEL", "auto").strip().lower()
        if mode in {"off", "none", "disabled", "0"}:
            return []
        target = f"http://127.0.0.1:{self.port}"
        commands = []
        cloudflared = shutil.which("cloudflared") or shutil.which("cloudflared.exe")
        if cloudflared and mode in {"auto", "cloudflared"}:
            commands.append(("cloudflared", [cloudflared, "tunnel", "--url", target, "--no-autoupdate"]))
        ssh = shutil.which("ssh")
        if ssh and mode in {"auto", "ssh", "localhost.run"}:
            commands.append(("localhost.run", [
                ssh, "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new",
                "-o", "ServerAliveInterval=20", "-o", "ExitOnForwardFailure=yes",
                "-R", f"80:127.0.0.1:{self.port}", "nokey@localhost.run",
            ]))
        npx = shutil.which("npx") or shutil.which("npx.cmd")
        if npx and mode in {"auto", "localtunnel", "loca.lt"}:
            commands.append(("localtunnel", [npx, "--yes", "localtunnel", "--port", str(self.port)]))
        return commands

    def start(self) -> bool:
        """Start the tunnel if needed. True when a provider process is running."""
        with self._lock:
            if self._thread and self._thread.is_alive():
                return True
            commands = self._commands()
            if not commands:
                self._error = ("No tunnel tool is available. Install cloudflared, or enable "
                               "OpenSSH (`ssh`) to use the built-in provider.")
                return False
            self._error = None
            self._stop_event.clear()
            self._thread = threading.Thread(target=self._supervise, args=(commands,), name="phone-tunnel", daemon=True)
            self._thread.start()
            return True

    def _supervise(self, commands) -> None:
        """Keep a tunnel alive: a dropped provider is restarted and republished."""
        delay = 3
        while not self._stop_event.is_set():
            had_url = self.public_url is not None
            self._run(commands)
            if self._stop_event.is_set():
                return
            # The provider exited. Its old address is dead, so retire it first.
            self._clear_url()
            if had_url:
                print("Phone remote link dropped. Restarting the tunnel.", flush=True)
                delay = 3
            self._stop_event.wait(delay)
            delay = min(delay * 2, 60)

    def _run(self, commands) -> None:
        for provider, command in commands:
            if self._stop_event.is_set():
                return
            process = None
            try:
                process = subprocess.Popen(
                    command,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    bufsize=1,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
                with self._lock:
                    self._process = process
                while not self._stop_event.is_set():
                    line = process.stdout.readline() if process.stdout else ""
                    if line:
                        match = _PUBLIC_URL_RE.search(line)
                        if match and not self.public_url:
                            self._set_url(match.group(0), provider)
                    elif process.poll() is not None:
                        break
                    else:
                        time.sleep(0.1)
            except (OSError, ValueError) as exc:
                with self._lock:
                    self._error = f"{provider} could not start: {exc}"
                print(f"Phone {provider} tunnel failed: {exc}", flush=True)
            finally:
                if process is not None:
                    self._terminate_process(process)
                with self._lock:
                    if self._process is process:
                        self._process = None
            if self.public_url or self._stop_event.is_set():
                return
        with self._lock:
            if not self._public_url and not self._error:
                self._error = ("Could not reach a tunnel provider. Check the network, or install "
                               "cloudflared for a more reliable link.")
            elif not self._public_url:
                self._error = self._error or "The tunnel is restarting."

    @staticmethod
    def _terminate_process(process) -> None:
        if process.poll() is not None:
            return
        try:
            process.terminate()
            process.wait(timeout=3)
        except (OSError, subprocess.TimeoutExpired):
            try:
                process.kill()
                process.wait(timeout=2)
            except (OSError, subprocess.TimeoutExpired):
                pass

    def stop(self) -> None:
        self._stop_event.set()
        with self._lock:
            process = self._process
        if process is not None:
            self._terminate_process(process)
        thread = self._thread
        if thread and thread.is_alive() and thread is not threading.current_thread():
            thread.join(timeout=4)
        with self._lock:
            self._process = None
            self._thread = None
            self._public_url = None
            self._provider = None
            self._error = None


TUNNEL_MANAGER = TunnelManager()
atexit.register(TUNNEL_MANAGER.stop)
