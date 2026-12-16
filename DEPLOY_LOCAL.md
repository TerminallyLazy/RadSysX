# RadSysX Local Development Guide

## Fast Local Desktop Path

For the shortest no-Docker local run of RadSysX, use the Electron desktop path from the repo root:

```bash
npm run desktop
```

This starts the local clinical FastAPI backend, a production Next.js standalone shell, and OHIF viewer bridge under one localhost origin. Electron opens directly to OHIF's native local DICOM loader at `/viewer/local`; DICOM files load into OHIF through `dicomlocal` without a governed launch token, while non-DICOM-only imports remain available through worklist inspection. The visible app title stays `RadSysX`, and the OHIF right sidebar includes a backend-connected RadSysX AI panel with typed chat, optional voice sessions and `@` ROI/segmentation/measurement context chips. It is the preferred quick path for local login, native local file/folder selection with direct Electron-main upload to the backend, browser drag-and-drop import, local DICOM/DICOMDIR/NIFTI `.nii`/`.nii.gz`/paired `.hdr+.img`/NRRD `.nrrd`/ZIP archive import including extensionless and multi-study DICOMDIR companion files, imported-study asset summaries, backend-mediated axial/coronal/sagittal NIFTI slice previews, common image previews including PNG/JPEG byte previews and TIFF SVG header previews, NRRD header/voxel metrics, deterministic technical analysis, NIFTI header inspection, worklist registration, local DICOM metadata/frame serving, launch/session, workspace, report, AI job, and audit contract work. Full Orthanc-backed DICOMweb retrieval, full NIFTI/NRRD volume rendering, full TIFF pixel decoding, and durable STOW validation still require deeper validation or a configured local imaging backend.

`RADSYSX_DESKTOP_START_PATH` can override the first route for focused validation, but normal local use should keep the default `/viewer/local` so OHIF local mode is the first screen.

The desktop launcher first checks the local bootstrap, runs `npm run desktop:bootstrap` if setup is incomplete, then rebuilds the production shell if its source files, shared client, public assets, build configuration, npm lockfile or public settings change. The default public frontend API/viewer settings are same-origin, so the local app can reuse the same build if it chooses a fallback localhost port. Use `RADSYSX_DESKTOP_REBUILD_FRONTEND=1 npm run desktop` to force a rebuild, or `npm run desktop:dev-frontend` when intentionally developing against the Next.js dev server.

`npm run desktop:bootstrap` is a cross-platform Node bootstrap helper. It uses the selected Python 3.12 virtual environment or creates a repo-local one, installs `backend/requirements-ai.txt` including the clinical dependencies, runs workspace `npm install`, and then runs desktop doctor. Use `npm run desktop -- --check-only` or `npm run desktop:bootstrap -- --check` to verify an existing bootstrap without reinstalling dependencies. Use `npm run desktop:run` only when intentionally bypassing the user-facing setup check after setup is known good.

After upgrading an older checkout, run `npm ci` at the root and verify `npm ls --all`. Keep npm peer resolution enabled for the imaging stack.

Run the app from a regular graphical user session with Chromium sandbox support. The renderer cannot use Node directly. Native file selection and capture go through the sandboxed preload bridge.

A fresh checkout defaults to `.venv`. The desktop launcher preserves an existing incompatible Python installation there and uses or creates `.venv-ai` with Python 3.12. An explicit virtual environment takes priority over both paths.

The desktop runtime, doctor, bootstrap, and smoke helpers use the platform-correct venv Python path (`.venv/bin/python` on Unix-like hosts, `.venv/Scripts/python.exe` on Windows). Set `RADSYSX_DESKTOP_PYTHON=/path/to/venv/bin/python` for an existing Python 3.12 virtual environment. A base interpreter can create a missing `.venv`. The installer only changes a virtual environment.

For local import, the backend enforces `RADSYSX_LOCAL_IMAGING_MAX_FILES` (750), `RADSYSX_LOCAL_IMAGING_MAX_FILE_BYTES` (512 MiB) and `RADSYSX_LOCAL_IMAGING_MAX_TOTAL_BYTES` (1 GiB), including ZIP expansion. The native picker separately limits selections to 500 files and 1 GiB. If raising picker limits, review both sets of limits and available private storage.

For focused validation of the launcher and local imaging path, use:

```bash
npm run desktop -- --check-only
npm run desktop:doctor
npm run desktop:smoke:launch
npm run desktop:smoke
npm run desktop:smoke:local-start
npm run desktop:smoke:local-start-drop
npm run desktop:smoke:local-start-nondicom
npm run desktop:smoke:import
npm run desktop:smoke:ui-import
npm run desktop:smoke:picker-files-import
npm run desktop:smoke:picker-import
npm run desktop:smoke:picker-large-import
npm run desktop:smoke:picker-many-import
npm run desktop:smoke:viewer-launch
```

`npm run desktop:smoke:launch` runs the same user-facing launcher path as `npm run desktop`: bootstrap check first, then service-ready Electron startup with the OHIF-first default retained, using a short cross-platform auto-shutdown timer. `npm run desktop:smoke:local-start` is the UI assertion that samples `/viewer/local`, confirms no RadSysX intermediate card or governed launch is present, and verifies local-DICOM OHIF rendering.

`npm run desktop:smoke:local-start` starts Electron at `/viewer/local`, verifies OHIF's local file/folder controls are visible without a RadSysX bootstrap card, verifies the document title is `RadSysX`, loads a synthetic DICOM through OHIF's local file input, routes to `/viewer/dicomlocal?datasources=dicomlocal`, and asserts that OHIF paints a nonblank canvas with the RadSysX AI sidebar composer available, without a governed launch.

`npm run desktop:smoke:local-start-drop` starts Electron at the same OHIF local screen, drops a synthetic DICOM directly onto it, forwards the drop into OHIF's local file input, routes to `/viewer/dicomlocal?datasources=dicomlocal`, and asserts that OHIF paints a nonblank canvas with the `RadSysX` title and RadSysX AI sidebar composer, without a governed launch.

`npm run desktop:smoke:local-start-nondicom` starts from the same OHIF local screen, then verifies NIFTI/NRRD/image/ZIP fixtures remain usable through `/worklist` local asset inspection, preview loading, NIFTI slice-axis switching, backend technical analysis, and no OHIF viewer action for the non-DICOM row.

`npm run desktop:smoke:import` starts the desktop runtime on high local ports, creates PHI-free synthetic DICOMDIR/DICOM/NIFTI `.nii`/`.nii.gz`/paired `.hdr+.img`, NRRD `.nrrd`, ZIP with supported NIFTI/PNG members, plus PNG/JPEG/TIFF files, imports them through the local bridge, verifies worklist, local DICOMweb, asset-summary, preview, analysis, and launch behavior, and shuts the runtime down.

`npm run desktop:smoke:ui-import` drives the hydrated Electron worklist UI, drops the same class of synthetic local imaging files onto the local import panel, verifies inspection, NIFTI slice preview controls, and backend technical analysis, and shuts the runtime down.

`npm run desktop:smoke:picker-files-import` drives the hydrated Electron worklist `Import files` action through the preload IPC/native picker bridge with smoke-injected individual fixture file paths, uploads selected files from Electron main to the backend import endpoint with the existing session cookie, verifies the same import, inspection, preview, and analysis behavior, and shuts the runtime down. It proves the file picker bridge path without replacing a real native OS-dialog smoke.

`npm run desktop:smoke:picker-import` drives the hydrated Electron worklist `Import folder` action through the preload IPC/native picker bridge with smoke-injected fixture paths, uploads selected files from Electron main to the backend import endpoint with the existing session cookie, verifies the same import, inspection, preview, and analysis behavior, and shuts the runtime down. It proves the folder picker bridge path without replacing a real native OS-dialog smoke.

`npm run desktop:smoke:picker-large-import` repeats that direct native picker path with an additional 8 MiB synthetic NIFTI volume and verifies backend asset summary, preview, and technical analysis for the larger payload.

`npm run desktop:smoke:picker-many-import` repeats that direct native picker path with a nested folder of 32 additional extensionless DICOM instances and verifies recursive collection, import of 44 accepted files after ZIP expansion into 2 local studies, DICOM asset summary, and backend technical analysis.

`npm run desktop:smoke:viewer-launch` imports synthetic local DICOM/DICOMDIR data through the hydrated worklist, opens the governed viewer, verifies opaque launch resolution and launch-token stripping, checks viewer-origin local DICOMweb/workspace access to the imported study, and asserts that OHIF paints a nonblank canvas for the synthetic DICOM. It proves viewer handoff, local DICOMweb binding, and a basic imported-DICOM render path without claiming full diagnostic pixel-rendering parity across real-world archives.

## Linux development servers

[Run the shell and FastAPI together](README.md#start-both-development-servers-on-linux) with `./dev.sh`. Activate the intended virtual environment first. The Linux launcher uses Bash and `setsid` from util-linux, serves only on loopback and stops the pair if either service exits. Use the desktop path above for a viewer.

## Optional research GPU service

[Prepare and test BioMedParse](DEPLOY_GPU.md) on the local host or use the documented SSH tunnel to a private GPU host. Set `RADSYSX_APP_MODE=research` and `NEXT_PUBLIC_RADSYSX_APP_MODE=research` explicitly when developing research components. The default frontend proxy uses port 8000. To select a different research endpoint set `NEXT_PUBLIC_BP_API_BASE` to the trusted base URL ending in `/api/biomedparse/v1` before starting Next.js. The browser needs CORS permission for cross-origin requests.

The Next.js home page shows the current mode and links to the worklist and account chooser. Test inference with the research API smoke requests in the GPU guide. No model or checkpoint is included with the desktop, viewer or clinical Compose stack.

### Security-patched viewer build

Use Node.js 24+ and Git. The viewer now rebuilds pinned OHIF source with audited dependency updates; the npm package prebuilt bundle is not shipped. `viewer/ohif-build/` holds the upstream commit, reviewed patch, and separate frozen pnpm lockfile. `npm run build --workspace viewer` prepares an ignored `viewer/.cache/` checkout on the first run (network access required) and reuses matching builds afterward. Run `npm audit` and `npm run audit:ohif --workspace viewer` to check both dependency trees. See [the build contract](viewer/ohif-build/AGENTS.md).
