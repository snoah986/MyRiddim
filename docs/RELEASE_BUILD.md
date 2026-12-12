# Release build

How a riddim desktop installer is produced, what ships in it, and how it is
named. This is the single source of truth for release artefacts.

## Licence

riddim is released under the MIT licence. See `LICENSE.md`. The build also
generates `THIRD_PARTY_NOTICES.md` from the locked dependency trees
(`npm ls`, `pip freeze`, `cargo metadata`); that file is attached to every
GitHub release and is not committed.

## What a release contains

| Artefact | Path | Ships to users |
| --- | --- | --- |
| NSIS installer | `src-tauri/target/release/bundle/nsis/ytm-player_<version>_x64-setup.exe` | yes |
| Portable app bundle | `src-tauri/target/release/bundle/app/ytm-player_<version>_x64.app` (macOS) | yes |
| Sidecar backend | `src-tauri/binaries/ytm-backend-<triple>` | inside the installer only |
| Staged backend | `src-tauri/backend-stage/` | inside the installer only |

Nothing else is published. In particular the build never includes
`backend/cache/` (downloads, loop clips), `*.db`, logs, `build/` or
`src-tauri/binaries/` sources: `scripts/stage_backend.py` copies the backend
without them and `src-tauri/tauri.conf.json` bundles that staged copy.

## Naming scheme

One scheme for every artefact and every platform:

```
ytm-player_<version>_<arch>-setup.exe     (Windows, NSIS)
ytm-player_<version>_<arch>.app           (macOS portable)
ytm-player_<version>_<arch>.dmg           (macOS installer)
ytm-player_<version>_<arch>.AppImage      (Linux portable)
```

`<version>` comes from the single version constant (currently
`package.json:version`, mirrored into `src-tauri/tauri.conf.json`), `<arch>` is
`x64` or `aarch64`. Release assets are named
`ytm-player_<version>_<arch>-setup.exe` in GitHub Releases; there is no second
"myriddim-installer" name.

## Steps

```bash
npm ci
python -m pip install -r backend/requirements.txt pyinstaller
python scripts/build_sidecar.py     # writes src-tauri/binaries/ytm-backend-<triple>
npm run stage:backend               # clean copy without cache or databases
npm run tauri build -- --config src-tauri/tauri.ci.conf.json --bundles nsis
```

The updater is not configured (no signing key is committed), so release builds
use `src-tauri/tauri.ci.conf.json`, which sets `createUpdaterArtifacts: false`.
The Settings panel hides "Check for updates" while no updater endpoint exists.

## Checks before a tag

`.github/workflows/build.yml` runs on every push: dependency install, the
Python and front-end test suites, a front-end build, and a repository guard
that fails when any tracked file is larger than 5 MB or when a tracked `*.exe`
or `*.pyz` appears. `.github/workflows/release.yml` runs alone on a `v*` tag
and publishes the artefacts named above.
