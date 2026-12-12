"""Copy the backend into a clean staging folder for the Tauri bundle.

The installer must never carry the user's downloads, loop clips or SQLite
databases, so `backend/cache`, databases, logs and bytecode are skipped.
Run by `npm run stage:backend` (the Tauri beforeBuildCommand).
"""
from __future__ import annotations

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "backend"
TARGET = ROOT / "src-tauri" / "backend-stage"

SKIP_DIRS = {"cache", "__pycache__", ".pytest_cache", "node_modules", "loops", ".venv"}
SKIP_SUFFIXES = {".pyc", ".pyo", ".db", ".sqlite", ".sqlite3", ".log", ".part", ".tmp"}


def keep(path: Path) -> bool:
    if any(part in SKIP_DIRS for part in path.parts):
        return False
    if path.suffix.lower() in SKIP_SUFFIXES:
        return False
    return not path.name.startswith(".env")


def main() -> int:
    if not SOURCE.is_dir():
        print(f"[stage-backend] missing source: {SOURCE}", file=sys.stderr)
        return 1
    if TARGET.exists():
        shutil.rmtree(TARGET)
    TARGET.mkdir(parents=True)
    copied = 0
    for item in SOURCE.rglob("*"):
        if not item.is_file():
            continue
        relative = item.relative_to(SOURCE)
        if not keep(relative):
            continue
        destination = TARGET / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, destination)
        copied += 1
    print(f"[stage-backend] copied {copied} files to {TARGET}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
