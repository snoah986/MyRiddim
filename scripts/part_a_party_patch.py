"""Part A3: party host tokens, guest tokens, longer codes, room cap."""
from __future__ import annotations

import sys
from pathlib import Path

PARTY = Path("backend/party.py")
APP = Path("backend/app.py")


def patch(path: Path, pairs: list[tuple[str, str, str]]) -> str:
    text = path.read_bytes().decode("utf-8")
    for old, new, label in pairs:
        if old not in text:
            print(f"MISSING {path.name}: {label}", file=sys.stderr)
            raise SystemExit(1)
        text = text.replace(old, new, 1)
        print(f"ok {path.name}: {label}")
    path.write_bytes(text.encode("utf-8"))
    return text


# --- party.py -----------------------------------------------------------------
patch(PARTY, [
    (
        "import secrets\r\nimport threading\r\nimport time\r\n",
        "import hashlib\r\nimport hmac\r\nimport secrets\r\nimport threading\r\nimport time\r\n",
        "imports",
    ),
    (
        'ROOM_LIFETIME_SECONDS = 6 * 60 * 60  # rooms die with the host session anyway\r\n',
        'ROOM_LIFETIME_SECONDS = 6 * 60 * 60  # rooms die with the host session anyway\r\n'
        'MAX_ROOMS = 24                       # a host never needs more, and it caps memory\r\n'
        '\r\n'
        '\r\n'
        'def _digest(value: str) -> str:\r\n'
        '    return hashlib.sha256(str(value or "").encode("utf-8")).hexdigest()\r\n',
        "room cap + digest helper",
    ),
    (
        'class PartyGuest:\r\n    __slots__ = ("id", "name", "role", "joined_at", "last_seen", "last_request_at")\r\n\r\n    def __init__(self, guest_id: str, name: str) -> None:\r\n        self.id = guest_id\r\n        self.name = name\r\n',
        'class PartyGuest:\r\n    __slots__ = ("id", "name", "role", "joined_at", "last_seen", "last_request_at", "token_hash")\r\n\r\n    def __init__(self, guest_id: str, name: str, token_hash: str = "") -> None:\r\n        self.id = guest_id\r\n        self.name = name\r\n        self.token_hash = token_hash\r\n',
        "guest token hash",
    ),
    (
        '    def __init__(self, code: str, host_name: str) -> None:\r\n        self.code = code\r\n        self.host_name = host_name\r\n',
        '    def __init__(self, code: str, host_name: str, host_hash: str = "") -> None:\r\n        self.code = code\r\n        self.host_name = host_name\r\n        self.host_hash = host_hash\r\n',
        "room host hash",
    ),
    (
        "    # -- rule helpers -----------------------------------------------------\r\n",
        "    # -- auth -------------------------------------------------------------\r\n"
        "    def host_token_ok(self, token: str) -> bool:\r\n"
        '        """Host actions need the token minted at create_room()."""\r\n'
        "        if not self.host_hash or not token:\r\n"
        "            return False\r\n"
        '        return hmac.compare_digest(self.host_hash, _digest(token))\r\n'
        "\r\n"
        "    # -- rule helpers -----------------------------------------------------\r\n",
        "host_token_ok",
    ),
    (
        "    def create_room(self, host_name: str) -> PartyRoom:\r\n"
        "        with self._lock:\r\n"
        '            code = "RIDD" + secrets.token_hex(3).upper()  # e.g. RIDD1A2B3C, 6 hex chars\r\n'
        "            room = PartyRoom(code, host_name or \"Host\")\r\n"
        "            self._prune()\r\n"
        "            self._rooms[code] = room\r\n"
        "            return room\r\n",
        "    def create_room(self, host_name: str) -> tuple[PartyRoom, str]:\r\n"
        '        """Mint a room and its host token. The token is returned once and\r\n'
        '        only its hash is kept, so a guest can never read host state."""\r\n'
        "        with self._lock:\r\n"
        "            self._prune()\r\n"
        "            if len(self._rooms) >= MAX_ROOMS:\r\n"
        '                raise RuntimeError("Too many live party rooms on this player")\r\n'
        '            code = "RIDD" + secrets.token_hex(4).upper()  # 12 chars, 4 bytes of entropy\r\n'
        "            token = secrets.token_urlsafe(32)\r\n"
        '            room = PartyRoom(code, host_name or "Host", _digest(token))\r\n'
        "            self._rooms[code] = room\r\n"
        "            return room, token\r\n",
        "create_room token",
    ),
    (
        "    def get_room(self, code: str) -> PartyRoom | None:\r\n"
        "        with self._lock:\r\n"
        '            normalized = (code or "").upper()\r\n'
        "            room = self._rooms.get(normalized)\r\n",
        "    def get_room(self, code: str) -> PartyRoom | None:\r\n"
        "        with self._lock:\r\n"
        '            normalized = (code or "").upper()\r\n'
        "            if not normalized.startswith(\"RIDD\"):\r\n"
        "                return None\r\n"
        "            room = None\r\n"
        "            for known, candidate in self._rooms.items():\r\n"
        "                if hmac.compare_digest(known, normalized):\r\n"
        "                    room = candidate\r\n"
        "                    break\r\n",
        "constant-time room lookup",
    ),
    (
        "    def close_room(self, code: str) -> bool:\r\n"
        "        with self._lock:\r\n"
        '            return self._rooms.pop((code or "").upper(), None) is not None\r\n',
        "    def close_room(self, code: str) -> bool:\r\n"
        "        with self._lock:\r\n"
        '            normalized = (code or "").upper()\r\n'
        "            for known in list(self._rooms):\r\n"
        "                if hmac.compare_digest(known, normalized):\r\n"
        "                    self._rooms.pop(known, None)\r\n"
        "                    return True\r\n"
        "            return False\r\n",
        "constant-time close",
    ),
    (
        "    @staticmethod\r\n"
        "    def join(room: PartyRoom, name: str) -> PartyGuest:\r\n"
        "        with room.lock:\r\n"
        '            name = (name or "").strip()[:24] or "Guest"\r\n'
        "            guest = PartyGuest(secrets.token_hex(8), name)\r\n"
        '            room.guests[guest.id] = guest\r\n'
        "            return guest\r\n",
        "    @staticmethod\r\n"
        "    def join(room: PartyRoom, name: str) -> tuple[PartyGuest, str]:\r\n"
        '        """Mint a guest and its token; only the token hash is kept."""\r\n'
        "        with room.lock:\r\n"
        '            name = (name or "").strip()[:24] or "Guest"\r\n'
        "            token = secrets.token_urlsafe(24)\r\n"
        "            guest = PartyGuest(secrets.token_hex(8), name, _digest(token))\r\n"
        '            room.guests[guest.id] = guest\r\n'
        "            return guest, token\r\n",
        "join token",
    ),
    (
        "    @staticmethod\r\n"
        "    def touch(room: PartyRoom, guest_id: str) -> PartyGuest | None:\r\n",
        "    @staticmethod\r\n"
        "    def guest_token_ok(room: PartyRoom, guest_id: str, token: str) -> bool:\r\n"
        '        """True when the guest token matches the minted guest."""\r\n'
        "        guest = room.guests.get(guest_id or \"\")\r\n"
        "        if guest is None or not guest.token_hash or not token:\r\n"
        "            return False\r\n"
        "        return hmac.compare_digest(guest.token_hash, _digest(token))\r\n"
        "\r\n"
        "    @staticmethod\r\n"
        "    def touch(room: PartyRoom, guest_id: str) -> PartyGuest | None:\r\n",
        "guest_token_ok",
    ),
])

# --- app.py: host guards on the host-only party routes ------------------------
host_guard = (
    "\r\n"
    "\r\n"
    "def _party_host(room, data):\r\n"
    '    """Return None when the caller proves it is this room\'s host."""\r\n'
    '    token = clean(request.headers.get("X-Party-Host") or (data or {}).get("host_token"))\r\n'
    "    if room.host_token_ok(token):\r\n"
    "        return None\r\n"
    '    return jsonify({"error": "Host action denied"}), 403\r\n'
    "\r\n"
    "\r\n"
)

APP_TEXT = APP.read_bytes().decode("utf-8")
if "_party_host(room, data)" not in APP_TEXT:
    anchor = '\r\n\r\n@app.post("/api/party/close")\r\n'
    if anchor not in APP_TEXT:
        print("MISSING app.py: party close anchor", file=sys.stderr)
        raise SystemExit(1)
    APP_TEXT = APP_TEXT.replace(anchor, host_guard + '@app.post("/api/party/close")\r\n', 1)
    print("ok app.py: host guard helper")

patch(APP, [
    (
        '@app.post("/api/party/create")\r\ndef party_create():\r\n'
        '    data = request.get_json(silent=True) or {}\r\n'
        '    room = PARTY_STORE.create_room(clean(data.get("host_name")) or "Host")\r\n'
        '    settings = data.get("settings")\r\n'
        "    if isinstance(settings, dict):\r\n"
        "        PartyStore.update_settings(room, settings)\r\n"
        '    return jsonify({"code": room.code, "room_code": room.code, "invite_url": party_invite_url(room.code), **room.public_state()}), 201\r\n',
        '@app.post("/api/party/create")\r\n@local_only\r\ndef party_create():\r\n'
        '    data = request.get_json(silent=True) or {}\r\n'
        "    try:\r\n"
        '        room, host_token = PARTY_STORE.create_room(clean(data.get("host_name")) or "Host")\r\n'
        "    except RuntimeError as error:\r\n"
        "        return jsonify({\"error\": str(error)}), 429\r\n"
        '    settings = data.get("settings")\r\n'
        "    if isinstance(settings, dict):\r\n"
        "        PartyStore.update_settings(room, settings)\r\n"
        '    return jsonify({"code": room.code, "room_code": room.code,\r\n'
        '                    "host_token": host_token,\r\n'
        '                    "invite_url": party_invite_url(room.code), **room.public_state()}), 201\r\n',
        "create: local only + token",
    ),
    (
        '    data = request.get_json(silent=True) or {}\r\n'
        '    closed = PARTY_STORE.close_room(clean(data.get("code")))\r\n',
        '    data = request.get_json(silent=True) or {}\r\n'
        '    room = PARTY_STORE.get_room(clean(data.get("code")))\r\n'
        "    if not room:\r\n"
        '        return jsonify({"error": "Room not found"}), 404\r\n'
        "    denied = _party_host(room, data)\r\n"
        "    if denied:\r\n"
        "        return denied\r\n"
        '    closed = PARTY_STORE.close_room(clean(data.get("code")))\r\n',
        "close guard",
    ),
    (
        "    guest = PartyStore.join(room, clean(data.get(\"name\")))\r\n"
        '    return jsonify({"success": True, "guest_id": guest.id, "name": guest.name, **room.public_state()}), 201\r\n',
        "    guest, guest_token = PartyStore.join(room, clean(data.get(\"name\")))\r\n"
        '    return jsonify({"success": True, "guest_id": guest.id, "guest_token": guest_token,\r\n'
        '                    "name": guest.name, **room.public_state()}), 201\r\n',
        "join returns guest token",
    ),
    (
        '    entry = PartyStore.approve(room, clean(data.get("video_id")))\r\n',
        '    denied = _party_host(room, data)\r\n'
        "    if denied:\r\n"
        "        return denied\r\n"
        '    entry = PartyStore.approve(room, clean(data.get("video_id")))\r\n',
        "approve guard",
    ),
    (
        '    if not PartyStore.reject(room, clean(data.get("video_id"))):\r\n',
        '    denied = _party_host(room, data)\r\n'
        "    if denied:\r\n"
        "        return denied\r\n"
        '    if not PartyStore.reject(room, clean(data.get("video_id"))):\r\n',
        "reject guard",
    ),
    (
        '    if not PartyStore.set_role(room, clean(data.get("guest_id")), clean(data.get("role"))):\r\n',
        '    denied = _party_host(room, data)\r\n'
        "    if denied:\r\n"
        "        return denied\r\n"
        '    if not PartyStore.set_role(room, clean(data.get("guest_id")), clean(data.get("role"))):\r\n',
        "role guard",
    ),
    (
        '    if not PartyStore.kick(room, clean(data.get("guest_id"))):\r\n',
        '    denied = _party_host(room, data)\r\n'
        "    if denied:\r\n"
        "        return denied\r\n"
        '    if not PartyStore.kick(room, clean(data.get("guest_id"))):\r\n',
        "kick guard",
    ),
    (
        '    updates = data.get("settings")\r\n'
        '    if not isinstance(updates, dict):\r\n'
        '        return jsonify({"error": "settings must be an object"}), 400\r\n',
        '    denied = _party_host(room, data)\r\n'
        "    if denied:\r\n"
        "        return denied\r\n"
        '    updates = data.get("settings")\r\n'
        '    if not isinstance(updates, dict):\r\n'
        '        return jsonify({"error": "settings must be an object"}), 400\r\n',
        "settings guard",
    ),
    (
        '    PartyStore.mark_played(room, clean(data.get("video_id")))\r\n',
        '    denied = _party_host(room, data)\r\n'
        "    if denied:\r\n"
        "        return denied\r\n"
        '    PartyStore.mark_played(room, clean(data.get("video_id")))\r\n',
        "played guard",
    ),
])
print("done")
