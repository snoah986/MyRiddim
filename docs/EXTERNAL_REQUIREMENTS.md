# External requirements

`backend/requirements.txt` pins the Python packages. This page lists the tools
that pip cannot install, and the versions the app expects.

## Node.js

- Required: **Node.js 20.19 or newer**, or **22.12 or newer**.
- Reason: Vite 8 and `@sveltejs/vite-plugin-svelte` 7 refuse older runtimes.
- Used by: the frontend build (`npm run build`), the dev server (`npm run dev`)
  and the Tauri CLI (`npm run tauri`).
- Check: `node --version`.

## ffmpeg and ffprobe

- Required for: cutting the short video loops that Theatre Mode plays in the
  background (`backend/media_engine.py`), and muxing separate audio and video
  streams when yt-dlp has to merge them.
- `ffprobe` is used to reject files that are not plain audio (`backend/app.py`).
  When it is missing the backend keeps only obvious audio containers.
- Any recent release works. The build has been used with ffmpeg 6.x and 7.x.
- Both programs must be on `PATH`, or next to each other so one `PATH` entry
  finds both.
- Check: `ffmpeg -version` and `ffprobe -version`.
- Install: `winget install Gyan.FFmpeg` (Windows), `brew install ffmpeg`
  (macOS), `sudo apt install ffmpeg` (Debian/Ubuntu).
- The app still starts and plays audio without ffmpeg. Loop backdrops and
  merged streams are the parts that degrade.

## Rust and the Tauri toolchain (desktop builds only)

- Rust stable via [rustup](https://rustup.rs).
- Windows: MSVC Build Tools ("Desktop development with C++").
- macOS: Xcode command-line tools.
- Linux: the WebKitGTK packages listed in `.github/workflows/build.yml`.

## PyInstaller (sidecar builds only)

- `python -m pip install pyinstaller`, then `python scripts/build_sidecar.py`.
- The sidecar embeds the pinned Python packages, so the installed app does not
  need a system Python.

## Python

- **Python 3.10 or newer**; CI and the checked pins use **3.12**.
- Install the pins with `python -m pip install -r backend/requirements.txt`.
