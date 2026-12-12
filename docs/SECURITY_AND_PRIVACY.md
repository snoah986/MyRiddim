# Security and privacy

riddim is a local-first player. The Flask backend runs on `127.0.0.1:5178` on your
machine, keeps your session and cache there, and talks to the internet only for the
reasons listed below. There is no analytics, no crash reporting and no telemetry.

## What leaves the machine

| Destination | When | What is sent | Can you turn it off |
| --- | --- | --- | --- |
| YouTube Music (`music.youtube.com`, `*.googleusercontent.com`) | Playing, searching, browsing, library sync | Your signed-in request, the search text or track id | No — it is the music source |
| YouTube watch history (scrobbling) | Only when you turn on **Report plays to YouTube Music** | The track id, through your own YouTube session | Yes — off by default |
| LRCLIB, NetEase, SponsorBlock | When lyrics or sponsor segments are fetched | Track title, artist, duration | Lyrics can be left to the built-in timed text |
| SoundCloud | Only if you configure it and search the SoundCloud source | Your search text | Yes — unconfigured by default; the app shows "not set up" |
| Your own phone, through the pairing code | Only while phone control is on | Playback state, queue, commands | Yes — turn phone control off, or lock it in Settings |
| GitHub Releases | Only in a source checkout, when you press **Check for updates** | No data; runs `git fetch`/`git pull --ff-only` | Yes — do not press it |

Nothing else is sent. Images, audio and covers are fetched from the provider and
cached locally; they are not proxied through any server we run.

## Scrobbling is opt-in

Writes to your YouTube Music history are **off by default**. Settings → Playback →
**Report plays to YouTube Music** turns them on, and the help text says that the
track id is sent to Google through your session. Turning it off stops the request
immediately; nothing is queued.

Local listening statistics (`/api/track/listen`, `/api/stats/event`) stay in
`stats.db` on this machine and are never uploaded.

## Cache and local data

- Windows: `%APPDATA%\ytm-player\`; macOS/Linux: `~/.config/ytm-player/`.
- `browser.json` / `oauth.json`: your YouTube session. Never commit them.
- `stats.db`: listening events and features. Local only.
- `backend/cache/`: downloaded audio, video and backdrop loops. Bounded by the cache
  settings. This folder is **never** part of an installer (the build stages a clean
  copy with `scripts/stage_backend.py`).
- `remote_device.json`: device id, a hashed device seed and hashed paired tokens. No
  plaintext secret and no plaintext pairing code are stored.

Deleting the data directory removes every credential, statistic and cached file.

## Pairing and the phone

Pairing is deliberate and short-lived:

- The desktop shows a pairing code only while phone control is on.
- The code expires after **10 minutes** and is burned after **5 wrong attempts**.
  Only a hash of the code is stored, and `Settings → Phone` mints a new one on
  request.
- A paired phone receives a token; only a hash of it is stored on the desktop.
- The resume secret rotates every 24 hours (the previous 24-hour window still works,
  so a paired phone reconnects without a new code).
- **Lock phone access** in Settings drops every paired phone and rotates the secret.
- `/api/search` and `/api/lyrics` require the paired device token; they are not part
  of the public surface any more.

## Party rooms

- A room code is 12 characters (`RIDD` plus 8 hex characters) and lives on the host
  machine only. Rooms end with the host session, after 6 hours, or when the host ends
  them.
- Host actions (close, kick, role, settings, approve, reject, mark played) need the
  host token that `/api/party/create` returns once. Without it the request is refused
  with 403.
- `/api/party/create` is local-only and limited to 24 live rooms.

## The desktop shell

- The Tauri window runs with a Content-Security-Policy: scripts only from the app
  itself, media and API calls only to `127.0.0.1:5178` / `localhost:5178`, images also
  from YouTube image hosts.
- The shell has no permission to run or spawn programs; it starts the bundled
  backend itself and reads the backend script from the resource directory (the
  working directory is used only in a debug build).
- The auto-updater is removed. Packaged builds install updates by running a newer
  installer, so there is no unsignable update channel. The Settings check button
  hides itself in a packaged build.

## Reporting a problem

Open an issue at <https://github.com/snoah986/MyRiddim/issues> without credentials,
tokens or personal library data. For anything that looks exploitable, write to the
repository owner privately instead of filing a public issue.
