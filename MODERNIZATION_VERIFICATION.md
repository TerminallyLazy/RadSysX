# December 2026 upgrade and verification

This update starts from `725cee8`. The checks below used synthetic data on Linux on 16 December 2026. They describe integration behavior and resource use. Clinical suitability needs separate validation.

## Upgrading an existing checkout

1. **Install from the root lockfile.** Use Node.js 24 and Git. Run `npm ci` with default peer resolution, then `npm ls --all`. OHIF has its own pinned source build and frozen pnpm lock. Allow space for both dependency trees and the first viewer build.
2. **Choose the Python environment.** Desktop uses Python 3.12. Run `npm run desktop:bootstrap`, then `npm run desktop -- --check-only`. Desktop preserves an incompatible clinical `.venv` and uses `.venv-ai`. Keep the [legacy research environment](README.md#install-the-legacy-research-environment) separate. Run Electron as a regular user with Chromium sandbox support.
3. **Protect existing storage.** Before upgrading Orthanc, back up its index and object storage together. The [Compose stack](README.md#run-the-local-one-origin-stack) uses separate `clinical-storage` and `orthanc-storage` volumes. It does not import a host SQLite database. Keep the existing project name when reusing volumes. Set `RADSYSX_CLINICAL_API_SECRET`, `RADSYSX_ORTHANC_USERNAME` and `RADSYSX_ORTHANC_PASSWORD` through the deployment environment.
4. **Sign in again** to pick up updated permissions. QA access is read-only. Report edits should send `expectedUpdatedAt` from the last read. A conflict preserves the draft for review. A finalized report stays immutable. SR and SEG storage now requires an archive receipt.
5. **Check local imports.** The default total per import is 1 GiB including expanded ZIP members. The [local guide](DEPLOY_LOCAL.md) lists the controls. Only registered batches contribute instances. Reimport originals from previously unlinked folders if needed. Inspect index-only and non-DICOM studies through the worklist.
6. **Review external integrations.** A configured `RADSYSX_FHIR_SERVER_URL` pins the [SMART issuer](README.md#fhir-viewer). Use HTTPS outside loopback and serve attachments inline or directly on that origin. Start a new EHR launch after upgrading. [Research uploads](README.md#research-imaging-routes) use private storage and opaque links. Remote image analysis needs explicit synthetic or deidentified confirmation. BioMedParse outputs are separate downloads.

## Imaging measurements

The following comparisons used the same synthetic inputs immediately before and after each change. Timings are medians of five warm runs. Peak allocations were measured separately with Python `tracemalloc` and exclude native allocations, browser memory and OS caches.

| Operation | Earlier median | Updated median | Earlier peak | Updated peak |
| --- | ---: | ---: | ---: | ---: |
| 64 MiB NIFTI axial preview | 30.05 ms | 2.19 ms | 65.83 MiB | 0.52 MiB |
| Same volume, gzip compressed | 76.19 ms | 23.07 ms | 128.08 MiB | 0.79 MiB |
| 64 MiB NRRD header | 24.28 ms | 0.05 ms | 64.07 MiB | 0.07 MiB |
| ZIP import, eight 8 MiB volumes | 122.81 ms | 119.94 ms | 77.66 MiB | 0.64 MiB |

Decoded axial, sagittal and coronal preview pixels matched. The axial response shrank from 420,066 to 10,293 bytes. Streaming a 64 MiB DICOM instance reduced traced peak allocations from 64.13 to 2.13 MiB. The instance, bulk pixels and reversed frame stream retained their respective payload hashes.

Run `python -m pytest -q -s backend/tests/imaging_benchmark.py` in the clinical environment to measure current previews and DICOM delivery. Results vary with hardware, compression and load.

For a separate 151-batch test, looking up one local frame read one manifest instead of 151. Repeating an unchanged worklist read required no manifest reads. A 500-study browser fixture rendered 25 rows at a time, reducing the initial page from 11,062 elements to 549 while keeping all rows searchable in server order.

## Verification coverage

- **Backend** — 83 clinical and Linux launcher checks before installing AI dependencies, 760 tests with the AI layer, 14 separate research tests, and two imaging benchmarks. Some suites overlap. The test runner chooses a disposable database before importing the server.
- **Web and viewer** — a clean source export, both production builds, strict lint, TypeScript, standalone route checks in all three modes, 6 shared browser tests, 13 frontend tests, 81 viewer tests and 38 desktop tests. A loopback SMART launch exercised PKCE, a Binary attachment and a nonblank OHIF canvas. Synthetic browser checks covered 320 and 375 pixel widths and desktop layouts.
- **Desktop** — all 14 standard smoke commands, including native picker IPC with injected fixture paths, local rendering, drag and drop, inspection, governed launch, and synthetic voice and viewer actions. Six additional synthetic runs covered OpenAI and Gemini transport and sidebar behavior, audio interruption, image sharing, study exploration and evidence review. The native OS dialog itself was not automated.
- **Compose** — login, worklist, opaque launch, OHIF rendering, competing drafts, finalization, shadow queueing, SR and SEG file storage, WADO retrieval, audit records, restart persistence and logout. See the [clinical checklist](PHASE4_CLINICAL_EXECUTION_CHECKLIST.md#synthetic-stack-verification-on-2026-12-16).
- **Dependencies** — the workspace and OHIF audits, clinical and AI requirement audits, and fully resolved research audit reported no known vulnerabilities at verification time. Upstream bundler size and circular-dependency warnings, transitive npm deprecation notices and NVIDIA SDK model warnings remain visible. Hosted workflow results are reported separately by GitHub.

These checks used synthetic providers. Live model access, hardware microphone and speaker behavior, GPU inference, institutional identity and EHR interoperability, native OHIF measurement or segmentation export and rehydration, and full DICOM IOD conformance remain unverified.
