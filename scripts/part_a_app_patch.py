"""One-off Part A patch for backend/app.py (A5, A6, A8, A9).

Each replacement asserts that its target exists, so a drift in the file fails
loudly instead of silently skipping a security fix.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

PATH = Path("backend/app.py")
text = PATH.read_bytes().decode("utf-8")  # keep CRLF as-is


def replace(old: str, new: str, label: str, count: int = 1) -> None:
    global text
    if old not in text:
        print(f"MISSING: {label}", file=sys.stderr)
        raise SystemExit(1)
    text = text.replace(old, new, count)
    print(f"ok: {label}")


# --- A5: authenticated search and lyrics only ---------------------------------
replace(
    "    '/api/party/', '/api/search', '/api/lyrics',\r\n",
    "    '/api/party/',\r\n",
    "A5 public prefixes",
)
replace(
    "REMOTE_TOKEN_PATHS = {'/api/remote/state', '/api/remote/command', '/api/remote/commands/ack',\r\n"
    "                      '/api/remote/wait', '/api/debug/sync'}",
    "REMOTE_TOKEN_PATHS = {'/api/remote/state', '/api/remote/command', '/api/remote/commands/ack',\r\n"
    "                      '/api/remote/wait'}",
    "A9 token paths",
)

# --- A9: delete the sync trace helper, its call sites and the debug route -----
trace_start = text.index("SYNC_LOG_LOCK = threading.Lock()")
trace_end = text.index("def prune_remote_commands(")
text = text[:trace_start] + text[trace_end:]
print("ok: A9 _sync_trace helper")

debug_route = (
    '@app.post("/api/debug/sync")\r\n'
    "def debug_sync():\r\n"
    '    """Temporary: collect one sync trace line from the player or the phone."""\r\n'
    "    data = request.get_json(silent=True)\r\n"
    '    line = clean((data or {}).get("line"))[:300]\r\n'
    "    if not line:\r\n"
    '        return jsonify({"ok": False}), 400\r\n'
    "    _sync_trace(line)\r\n"
    '    return jsonify({"ok": True})\r\n'
    "\r\n"
    "\r\n"
)
replace(debug_route, "", "A9 debug sync route")

text, n = re.subn(r"[ \t]*_sync_trace\([^\n]*\)\r?\n", "", text)
if n != 2:
    print(f"MISSING: expected 2 _sync_trace calls, removed {n}", file=sys.stderr)
    raise SystemExit(1)
print("ok: A9 _sync_trace call sites")

# --- A6: one connection per request, closed in teardown -----------------------
old_db = (
    "def db_connection():\r\n"
    "    connection = sqlite3.connect(STATS_PATH, timeout=15.0)\r\n"
    "    connection.row_factory = sqlite3.Row\r\n"
    '    connection.execute("PRAGMA journal_mode = WAL")\r\n'
    '    connection.execute("PRAGMA synchronous = NORMAL")\r\n'
    '    connection.execute("PRAGMA foreign_keys = ON")\r\n'
    "    return connection\r\n"
)
new_db = (
    "_DB_THREAD_STATE = threading.local()\r\n"
    "\r\n"
    "\r\n"
    "def _open_db_connection():\r\n"
    "    connection = sqlite3.connect(STATS_PATH, timeout=15.0)\r\n"
    "    connection.row_factory = sqlite3.Row\r\n"
    '    connection.execute("PRAGMA journal_mode = WAL")\r\n'
    '    connection.execute("PRAGMA synchronous = NORMAL")\r\n'
    '    connection.execute("PRAGMA foreign_keys = ON")\r\n'
    "    return connection\r\n"
    "\r\n"
    "\r\n"
    "def db_connection():\r\n"
    '    """One SQLite connection per request (or per worker thread).\r\n'
    "\r\n"
    "    A request-scoped connection is closed by close_db_connection() from the\r\n"
    "    Flask teardown hook. Worker threads have no app context; they get one\r\n"
    "    connection of their own, reused by that thread, and closed by\r\n"
    "    close_thread_db_connection() at thread exit where the worker can.\r\n"
    '    """\r\n'
    "    if has_app_context():\r\n"
    '        connection = getattr(g, "_db_connection", None)\r\n'
    "        if connection is None:\r\n"
    "            connection = _open_db_connection()\r\n"
    '            g._db_connection = connection\r\n'
    "        return connection\r\n"
    '    connection = getattr(_DB_THREAD_STATE, "connection", None)\r\n'
    "    if connection is None:\r\n"
    "        connection = _open_db_connection()\r\n"
    "        _DB_THREAD_STATE.connection = connection\r\n"
    "    return connection\r\n"
    "\r\n"
    "\r\n"
    "def close_db_connection(error=None):\r\n"
    '    """Flask teardown: always close the request connection."""\r\n'
    '    connection = g.pop("_db_connection", None)\r\n'
    "    if connection is not None:\r\n"
    "        try:\r\n"
    "            connection.close()\r\n"
    "        except sqlite3.Error:\r\n"
    "            pass\r\n"
    "    return None\r\n"
    "\r\n"
    "\r\n"
    "def close_thread_db_connection():\r\n"
    '    """Close the calling thread\'s cached connection, if it has one."""\r\n'
    '    connection = getattr(_DB_THREAD_STATE, "connection", None)\r\n'
    "    if connection is not None:\r\n"
    "        _DB_THREAD_STATE.connection = None\r\n"
    "        try:\r\n"
    "            connection.close()\r\n"
    "        except sqlite3.Error:\r\n"
    "            pass\r\n"
)
replace(old_db, new_db, "A6 db_connection")

# Register the teardown next to the flask app creation.
app_line = text.index("\napp = Flask(")
teardown_hook = (
    "\napp.teardown_appcontext(close_db_connection)\n"
)
text = text[:app_line] + teardown_hook + text[app_line:]
print("ok: A6 teardown registration")

# --- A8: system update is local only and needs a UI nonce --------------------
old_update = '@app.post("/api/system/update")\r\ndef trigger_system_update():'
new_update = (
    "UPDATE_NONCE_TTL = 120\r\n"
    "UPDATE_NONCES = {}\r\n"
    "UPDATE_NONCE_LOCK = threading.Lock()\r\n"
    "\r\n"
    "\r\n"
    "def _issue_update_nonce():\r\n"
    '    """Mint a single-use nonce the UI sends back with the update request."""\r\n'
    "    nonce = secrets.token_urlsafe(24)\r\n"
    "    now = time.time()\r\n"
    "    with UPDATE_NONCE_LOCK:\r\n"
    "        for key in [key for key, expiry in UPDATE_NONCES.items() if expiry < now]:\r\n"
    "            UPDATE_NONCES.pop(key, None)\r\n"
    "        UPDATE_NONCES[nonce] = now + UPDATE_NONCE_TTL\r\n"
    "    return nonce\r\n"
    "\r\n"
    "\r\n"
    "def _consume_update_nonce(nonce):\r\n"
    '    """True when the nonce exists, matches and is still fresh."""\r\n'
    "    nonce = str(nonce or '')\r\n"
    "    if not nonce:\r\n"
    "        return False\r\n"
    "    now = time.time()\r\n"
    "    with UPDATE_NONCE_LOCK:\r\n"
    "        expiry = UPDATE_NONCES.pop(nonce, None)\r\n"
    "    return bool(expiry and expiry >= now)\r\n"
    "\r\n"
    "\r\n"
    '@app.post("/api/system/update/nonce")\r\n'
    "@local_only\r\n"
    "def system_update_nonce():\r\n"
    '    """Issue one update nonce to the local shell."""\r\n'
    '    return jsonify({"nonce": _issue_update_nonce(), "expires_in": UPDATE_NONCE_TTL})\r\n'
    "\r\n"
    "\r\n"
    '@app.post("/api/system/update")\r\n'
    "@local_only\r\n"
    "def trigger_system_update():\r\n"
    '    """Local shell only, and only with a nonce the UI just asked for."""\r\n'
    "    if not _consume_update_nonce(request.headers.get(\"X-Update-Nonce\")):\r\n"
    "        return jsonify({\"success\": False, \"code\": \"bad_nonce\",\r\n"
    '                        "message": "Refresh the app and try the update again."}), 403\r\n'
)
replace(old_update, new_update, "A8 update nonce")

PATH.write_bytes(text.encode("utf-8"))
print("done")
