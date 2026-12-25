# Security baseline — Part A record

This file records each item of the security review (`riddim-fix-prompt.md`, Part A) and
the code that enforces it. Update the state when the code changes. Part B (debt) is not
tracked here.

Last updated: 2026-12-12.

| Item | State | Enforced by |
| --- | --- | --- |
| A1 — no public song store in the Cloudflare Worker | Changed 2026-12-19 | `web/worker.js` stores no songs and accepts no caller-supplied media address. The Worker serves the phone page, `/api/registry/*`, metadata search (`/api/yt/search`, `/api/sc/search`, the cloud Home feed `/api/home/feed`, `/api/home/recommendations`, `/api/mix/compile`) and an audio relay for standalone phone playback (`/api/yt/audio/<id>`, `/api/yt/file/<id>`, `/api/sc/info/<id>`, `/api/sc/audio/<id>`, `/api/sc/part?u=`). Ids are checked; SoundCloud part addresses must be on SoundCloud hosts. A YouTube bot check is retried by redirecting the same host on another standard HTTPS port. Every other `/api/yt/*` and `/api/sc/*` path returns JSON 404. |
| A2 — locked Tauri webview | Done | `src-tauri/tauri.conf.json` (`app.security.csp` replaces `null`); `src-tauri/capabilities/default.json` no longer grants `shell:allow-execute` or `shell:allow-spawn`; `python_script()` in `src-tauri/src/lib.rs` reads the resource directory first and the working directory only in a debug build. |
| A3 — authenticated party routes | Done | `backend/party.py` (`PartyRoom.host_token_ok`, `PartyStore.guest_token_ok`, `PartyStore.create_room` minting a host token, `MAX_ROOMS`, `hmac.compare_digest` room lookup, 8-byte room codes) and `_party_host()` in `backend/app.py`, called by `party_close`, `party_kick`, `party_set_role`, `party_settings`, `party_approve`, `party_reject`, `party_mark_played`. `/api/party/create` is `@local_only` and capped at `MAX_ROOMS` live rooms. Guest routes (`/api/party/queue`, `vote`, `request`, `skip`) require the token minted at join; `mobile.html` stores and sends it, and `backend/tests/test_party_guest_tokens.py` proves a missing or forged token gets 403 and that the phone page and `web/public/index.html` are byte-identical. |
| A4 — pairing hygiene | Done | `backend/remote_access.py`: `PAIR_CODE_TTL = 600`, `MAX_CODE_ATTEMPTS = 5` (the fifth wrong guess burns the code), only SHA-256 hashes of the code and device seed are stored, `open()` rotates a code, resume secrets derive from a 24-hour HMAC window, and `registry_status()` keeps the code out of the registry payload. Tests: `backend/tests/test_remote_access.py`. |
| A5 — no authenticated search/lyrics on the public surface | Done | `REMOTE_PUBLIC_PREFIXES` in `backend/app.py` no longer lists `/api/search` or `/api/lyrics`; both now need the paired device token. |
| A6 — SQLite connections are closed | Done | `db_connection()` / `close_db_connection()` in `backend/app.py`: one connection per request in `flask.g`, closed by `app.teardown_appcontext(close_db_connection)`; worker threads get one cached connection per thread. |
| A7 — pinned Python dependencies | Done | `backend/requirements.txt` (exact pins, plus `websocket-client`), `docs/EXTERNAL_REQUIREMENTS.md`, and `.github/workflows/requirements-check.yml` (clean-runner install and import check). |
| A8 — local-only system update with a nonce | Done | `trigger_system_update()` in `backend/app.py` is `@local_only` and consumes a single-use nonce from `/api/system/update/nonce` (`_issue_update_nonce`, `_consume_update_nonce`, 120 s TTL). The UI asks for the nonce immediately before the call. |
| A9 — debug surface removed | Done | `/api/debug/sync`, `debug_sync()` and `_sync_trace()` are deleted from `backend/app.py`; `party-relay/` is deleted (it accepted a client-supplied `role=host`). `/remote` and `/mobile` share one handler (`mobile_remote`) — no duplicate route remains, and the Worker serves `/` and `/mobile` from one page route. No `serve_frontend()` fallback exists in the tree. |
| A10 — build and repository hygiene | Done | `build/` and `src-tauri/binaries` are untracked and ignored; `.gitignore` covers generated artefacts, `backend/cache`, `*.part` and `src-tauri/backend-stage/`; `LICENSE.md` is MIT and `package.json` matches; one version constant flows from `package.json` through `scripts/sync_version.py` into `tauri.conf.json` and `src/lib/version.js`; `scripts/third_party_notices.py` generates `THIRD_PARTY_NOTICES.md` and `release.yml` regenerates and verifies it; `.github/workflows/build.yml` has a 5 MB / `*.exe` / `*.pyz` guard; `release.yml` is the single tagged workflow; the auto-updater is removed and its Settings button hides in packaged builds; the installer stages a cache-free backend; loose assets live in `docs/archive/`. |
| A11 — scrobbling off by default | Done | `src/App.svelte` (`recordListen` requires `$settings.scrobble === true`), `src/components/SettingsModal.svelte` (unchecked by default, explains the data sent), and `docs/SECURITY_AND_PRIVACY.md`. |
| A12 — first tests | Done | `backend/tests/` (pairing TTL/attempt cap/hash-only storage/resume rotation, party host and guest token rules, search normalisation with a fake client, stream resolution with a fake provider, 200-request SQLite connection loop) — 30 passed. `src/lib/queue.test.js` (shuffle restore, repeat-all history, next/previous wrap) — 5 passed with `npm test`. `tests/smoke.spec.js` Playwright smoke (load, search, play, pause, next, Theatre Mode) — 1 passed against `http://127.0.0.1:5194`. |

## Invariants to keep

1. No route stores songs or plays a caller-supplied media address. Audio routes accept only a checked YouTube video id, a SoundCloud track id, or a SoundCloud-hosted part address.
2. The Tauri webview keeps a CSP and never regains shell permissions.
3. Host party actions always require the host token.
4. A pairing code dies after 10 minutes or 5 wrong attempts.
5. `/api/system/update` stays local-only and nonce-gated.
6. The installer never contains `backend/cache` (downloads, loops, databases).
