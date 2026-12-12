"""Numeric-code pairing for the phone remote.

The phone is never given the desktop API. It exchanges a six-digit code, which
the player shows only while phone control is switched on, for a bearer token
that unlocks the playback snapshot, commands and playlists. Closing the public
link (pause or lock) makes the app unreachable again within seconds.

Hardening rules for this module:

* A pairing code lives for ``PAIR_CODE_TTL`` seconds (10 minutes) and is burned
  after ``MAX_CODE_ATTEMPTS`` wrong guesses. The host issues a new one.
* Only hashes are written to disk: the code hash, the token hashes and a random
  device seed. The plaintext code exists only in memory while it is displayed.
* The resume secret is derived from the stored seed with HMAC and a 24 hour
  window index, so it rotates by itself. The previous window stays acceptable,
  which gives a paired phone 48 hours to reconnect before it must pair again.
* ``lock()`` rotates the seed and the device id, so every old phone is dropped
  and no saved secret can undo the lock.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from pathlib import Path

PAIR_CODE_TTL = 600              # seconds a displayed code stays valid
TOKEN_TTL = 30 * 24 * 60 * 60    # a paired phone keeps working until locked
MAX_CODE_ATTEMPTS = 5            # the fifth wrong guess burns the code
RESUME_SECRET_TTL = 24 * 60 * 60  # resume secret rotates every 24 hours
RESUME_GRACE_WINDOWS = 1         # the previous window is still accepted
MAX_DEVICES = 4
STORE_VERSION = 2


def _digest(value: str) -> str:
    return hashlib.sha256(str(value).encode("utf-8")).hexdigest()


def _b64(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").strip("=")


class RemoteAccess:
    def __init__(self, path: Path | str | None = None) -> None:
        self._lock = threading.RLock()
        self._path = Path(path) if path else None
        self._code: str | None = None
        self._code_hash: str | None = None
        self._code_expires = 0.0
        self._attempts = 0
        self._tokens: dict[str, float] = {}
        self._seed = secrets.token_bytes(32)
        self._secret_window = 0
        self._secret = ""
        self.enabled = False
        self.device_id = ""
        self._load()

    # -- persistence -------------------------------------------------------
    def _load(self) -> None:
        data: dict = {}
        if self._path is not None:
            try:
                data = json.loads(self._path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                data = {}
        self.device_id = str(data.get("device_id") or secrets.token_hex(8))
        raw_seed = str(data.get("device_seed") or "")
        if raw_seed and self._path is not None:
            try:
                padded = raw_seed + "=" * (-len(raw_seed) % 4)
                self._seed = base64.urlsafe_b64decode(padded.encode("ascii"))
            except (ValueError, TypeError):
                self._seed = secrets.token_bytes(32)
        elif self._path is not None:
            # Version 1 stored the device secret in plain text. It is dropped
            # here: the seed below mints a new secret, so an old phone pairs
            # once more instead of a plaintext credential staying on disk.
            self._seed = secrets.token_bytes(32)
        self._refresh_secret()
        now = time.time()
        raw_tokens = data.get("tokens") if isinstance(data.get("tokens"), dict) else {}
        tokens: dict[str, float] = {}
        for token_hash, expiry in raw_tokens.items():
            try:
                expiry = float(expiry)
            except (TypeError, ValueError):
                continue
            if expiry > now and len(str(token_hash)) == 64:
                tokens[str(token_hash)] = expiry
        self._tokens = tokens
        self.enabled = bool(data.get("enabled"))
        self._code = str(data.get("code") or "") or None
        self._code_hash = str(data.get("code_hash") or "") or None
        try:
            self._code_expires = float(data.get("code_expires") or 0.0)
        except (TypeError, ValueError):
            self._code_expires = 0.0
        try:
            self._attempts = int(data.get("attempts") or 0)
        except (TypeError, ValueError):
            self._attempts = 0
        if self._code_hash and self._code_expires <= now:
            self._clear_code()
        if (not data.get("device_id") or not data.get("device_seed")
                or data.get("version") != STORE_VERSION or len(tokens) != len(raw_tokens)):
            self._save()

    def _save(self) -> None:
        if self._path is None:
            return
        payload = {
            "version": STORE_VERSION,
            "device_id": self.device_id,
            "device_seed": _b64(self._seed),
            "tokens": self._tokens,
            "enabled": self.enabled,
            "code_hash": self._code_hash,
            "code_expires": self._code_expires,
            "attempts": self._attempts,
        }
        try:
            self._path.parent.mkdir(parents=True, exist_ok=True)
            temp = self._path.with_suffix(".tmp")
            temp.write_text(json.dumps(payload), encoding="utf-8")
            os.replace(temp, self._path)
        except OSError as exc:
            print(f"Could not save phone pairing state: {exc}", flush=True)

    # -- resume secret -----------------------------------------------------
    @staticmethod
    def _window(now: float) -> int:
        return int(now // RESUME_SECRET_TTL)

    def _derive_secret(self, window: int) -> str:
        message = f"resume:{self.device_id}:{window}".encode("utf-8")
        return _b64(hmac.new(self._seed, message, hashlib.sha256).digest())

    def _refresh_secret(self) -> None:
        window = self._window(time.time())
        if window != self._secret_window or not self._secret:
            self._secret_window = window
            self._secret = self._derive_secret(window)

    @property
    def secret(self) -> str:
        """The secret a phone receives at pairing time (current window)."""
        with self._lock:
            self._refresh_secret()
            return self._secret

    def _secret_candidates(self) -> list[str]:
        current = self._window(time.time())
        return [self._derive_secret(current - offset)
                for offset in range(0, RESUME_GRACE_WINDOWS + 1)]

    # -- pairing code ------------------------------------------------------
    def _code_digest(self, code: str) -> str:
        return _digest(f"{self.device_id}:{code}")

    def _clear_code(self) -> None:
        self._code = None
        self._code_hash = None
        self._code_expires = 0.0
        self._attempts = 0

    def _issue_code(self) -> str:
        self._clear_code()
        code = f"{secrets.randbelow(1_000_000):06d}"
        self._code = code
        self._code_hash = self._code_digest(code)
        self._code_expires = time.time() + PAIR_CODE_TTL
        self._save()
        return code

    def code_remaining(self) -> int:
        with self._lock:
            if not self._code_hash:
                return 0
            return max(0, int(self._code_expires - time.time()))

    def code_valid(self) -> bool:
        with self._lock:
            return bool(self._code_hash) and self.code_remaining() > 0

    # -- lifecycle ---------------------------------------------------------
    def open(self) -> str:
        """Turn remote control on and always mint a fresh pairing code."""
        with self._lock:
            self.enabled = True
            return self._issue_code()

    def new_code(self) -> str | None:
        with self._lock:
            if not self.enabled:
                return None
            return self._issue_code()

    def pause(self) -> None:
        """Close the public surface, drop the code, keep phones paired."""
        with self._lock:
            self.enabled = False
            self._clear_code()
            self._save()

    def lock(self) -> None:
        """Close the public surface and unpair every phone.

        The seed and device id rotate too: otherwise a phone could resume with
        its saved secret and undo the lock without a code.
        """
        with self._lock:
            self.enabled = False
            self._clear_code()
            self._tokens.clear()
            self.device_id = secrets.token_hex(8)
            self._seed = secrets.token_bytes(32)
            self._secret_window = 0
            self._refresh_secret()
            self._save()

    def status(self) -> dict:
        with self._lock:
            now = time.time()
            before = len(self._tokens)
            self._tokens = {token: expiry for token, expiry in self._tokens.items() if expiry > now}
            if len(self._tokens) != before:
                self._save()
            if self._code_hash and self._code_expires <= now:
                self._clear_code()
                self._save()
            remaining = self.code_remaining()
            # The desktop UI shows the code; nothing else may read it from here.
            code = self._code if remaining else None
            return {
                "enabled": self.enabled,
                "code": code,
                "expires_in": remaining,
                "expires": True,
                "attempts_remaining": max(0, MAX_CODE_ATTEMPTS - self._attempts),
                "devices": len(self._tokens),
                "device_id": self.device_id,
            }

    def registry_status(self) -> dict:
        """Status with no pairing code, for publishing to the registry."""
        status = self.status()
        status.pop("code", None)
        return status

    # -- pairing -----------------------------------------------------------
    def pair(self, code) -> str | None:
        """Return a device token for the right code, or None.

        A wrong guess counts against the code; the fifth one burns it, so a
        six-digit code cannot be brute-forced by a patient caller.
        """
        supplied = str(code or "").strip()
        with self._lock:
            self._refresh_secret()
            if not self.enabled or not self._code_hash:
                return None
            if self._code_expires <= time.time():
                self._clear_code()
                self._save()
                return None
            if not hmac.compare_digest(self._code_digest(supplied), self._code_hash):
                self._attempts += 1
                if self._attempts >= MAX_CODE_ATTEMPTS:
                    self._clear_code()
                self._save()
                return None
            self._clear_code()
            token = self._issue_token()
            self._save()
            return token

    def _issue_token(self) -> str:
        token = secrets.token_urlsafe(32)
        now = time.time()
        self._tokens = {key: expiry for key, expiry in self._tokens.items() if expiry > now}
        while len(self._tokens) >= MAX_DEVICES:
            self._tokens.pop(next(iter(self._tokens)))
        self._tokens[_digest(token)] = now + TOKEN_TTL
        self._save()
        return token

    def resume(self, device_id, secret) -> str | None:
        """Return a fresh token for a phone that paired before, with no code.

        The secret rotates every 24 hours; the previous window is still
        accepted, and the route hands the phone the current secret so it stays
        paired. A lock rotates the seed and ends every old phone.
        """
        supplied_id = str(device_id or "")
        supplied_secret = str(secret or "")
        if not supplied_id or not supplied_secret:
            return None
        with self._lock:
            if not self.enabled:
                return None
            if not hmac.compare_digest(supplied_id, self.device_id):
                return None
            matched = any(
                hmac.compare_digest(supplied_secret, candidate)
                for candidate in self._secret_candidates()
            )
            if not matched:
                return None
            self._refresh_secret()
            return self._issue_token()

    def authorized(self, token) -> bool:
        supplied = str(token or "")
        if not supplied:
            return False
        with self._lock:
            key = _digest(supplied)
            expiry = self._tokens.get(key)
            if expiry is None:
                return False
            if expiry <= time.time():
                self._tokens.pop(key, None)
                self._save()
                return False
            return True
