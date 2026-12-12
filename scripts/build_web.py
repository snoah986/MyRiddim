"""Assemble the published phone app from the backend's mobile sources.

The phone UI exists once, in backend/static. The published site needs the same
files with `/` serving the app (the desktop serves it at /mobile), so this
copies them into web/public before a Sites deployment. Run it after editing
mobile.html:

    python scripts/build_web.py
"""
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "backend" / "static"
TARGET = ROOT / "web" / "public"

COPIES = {
    "mobile.html": "index.html",
    "mobile-sw.js": "mobile-sw.js",
    "mobile-manifest.webmanifest": "mobile-manifest.webmanifest",
    "mobile-icon.svg": "mobile-icon.svg",
    "jsQR.js": "jsQR.js",
}


def build() -> list[str]:
    TARGET.mkdir(parents=True, exist_ok=True)
    written = []
    for source_name, target_name in COPIES.items():
        source = SOURCE / source_name
        if not source.exists():
            raise SystemExit(f"Missing source asset: {source}")
        shutil.copyfile(source, TARGET / target_name)
        written.append(f"web/public/{target_name}")
    # The desktop serves the app at /mobile; the published site serves it at /.
    # Patch the manifest so an installed icon opens the right address.
    import json
    manifest_path = TARGET / "mobile-manifest.webmanifest"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest["id"] = "/"
    manifest["start_url"] = "/"
    manifest["scope"] = "/"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    written.append("web/public/mobile-manifest.webmanifest (site scope)")
    return written


if __name__ == "__main__":
    for item in build():
        print(f"wrote {item}")
