# RadSysX Agent Guidance

Last updated: 2026-12-16

## Purpose

- This file is the root DOX rail for RadSysX: project-wide instructions, global preferences, durable workflow rules, and the top-level Child DOX Index.
- RadSysX has two parallel product surfaces:
  - `research`: rapid experimentation, legacy viewer flows, browser-side AI prototypes, and agent/MCP exploration.
  - `clinical`: governed FastAPI contracts, worklist-driven launch, opaque viewer sessions, OHIF reading, audited reporting, AI workflow state, and backend-mediated derived DICOM writeback.
- RadSysX now also has a `desktop` runtime path: an Electron fast path that starts the local backend, Next.js shell, and OHIF viewer bridge under one localhost origin without Docker; by default it opens directly into OHIF's native local DICOM route at `/viewer/local`, keeps the visible app name as RadSysX, and exposes a RadSysX AI sidebar with independent typed chat/research and explicitly selected Gemini Live or OpenAI Realtime for attested synthetic/deidentified content while preserving an unsent local draft.
- The OHIF app also exposes `/viewer/fhir-viewer` for FHIR R4 imaging discovery through SMART on FHIR. That route has its own SMART authorization context and is not a shortcut around the governed RadSysX launch/report/writeback contracts.
- Do not treat the research and clinical surfaces as equivalent.

## Ownership

- Root owns project-wide posture, root manifests, root docs, root Docker Compose, top-level scripts, logo/assets, and cross-domain workflow guidance.
- Child `AGENTS.md` files own domain-specific instructions for their subtrees. When a path has a child doc, read the full chain from this file to the nearest child before editing.
- Root-owned files and folders include `README.md`, `MODERNIZATION_VERIFICATION.md`, `CLAUDE.md`, `WARP.md`, `DEPLOY_GPU.md`, `DEPLOY_LOCAL.md`, `PHASE4_CLINICAL_EXECUTION_CHECKLIST.md`, `package.json`, `package-lock.json`, `docker-compose.yml`, `.gitignore`, `dev.sh`, `RadSysX-Logo.png`, `RadSysX-Logo-Light.png`, `test-biomedparse.py`, `test-files-inventory.txt`, `.claude/`, `.cursor/`, `.handoffs/`, `roadmap/`, and `.serena/`.

## DOX Core Contract

- `AGENTS.md` files are binding work contracts for their subtrees.
- Work products, source materials, instructions, records, assets, and durable docs must stay understandable from the nearest applicable `AGENTS.md` plus every parent `AGENTS.md` above it.
- Before editing, re-read this file, identify every path you expect to touch, walk from the repository root to each target path, and read every `AGENTS.md` found along each route.
- If a parent `AGENTS.md` lists a child whose scope contains the path, read that child and continue from there.
- The closer doc controls local work details when instructions conflict, but no child doc may weaken this DOX contract or project-wide safety rules.
- After every meaningful change, do a DOX pass: update the closest owning `AGENTS.md` when purpose, scope, ownership, durable structure, contracts, workflows, inputs, outputs, permissions, constraints, side effects, artifacts, or durable user preferences change.
- Update parent docs when parent-level structure, ownership, workflow, or a Child DOX Index changes. Update children when parent changes alter local rules. Remove stale or contradictory text immediately.
- Small edits that do not change behavior or contracts may leave docs unchanged, but the DOX pass still must happen and closeout should state why docs were unchanged.

## Host Environment Posture

- The primary development and validation target is native Ubuntu/Linux.
- Do not assume WSL, Windows path translation, Docker Desktop integration, `fnm`, or Windows-only shell behavior.
- Prefer Linux paths and commands. Use `./.venv/bin/python` style paths, not Windows virtualenv paths.
- Prefer a repo-local Python virtual environment in `.venv` and the workspace `package.json` plus root `package-lock.json` for Node dependencies.
- Treat Docker Engine plus Compose on Linux as the reference container runtime.
- Do not rely on machine-specific temporary dependency paths, ad hoc `PYTHONPATH` overrides, or globally preinstalled packages that are not documented.
- On a fresh Linux host, first do quick repo/context recon, then stop and wait for the user's report about the first Linux app test pass before deeper code changes.

## Bootstrap

- Use Node.js 24+ (root `.nvmrc`) and Git. The root npm lockfile owns RadSysX and the React 19 shell. `viewer/ohif-build/pnpm-lock.yaml` owns the pinned upstream OHIF build including its React runtime.

- Keep default npm peer resolution enabled for the imaging stack. After upgrading an older checkout, run `npm ci` at the root and verify `npm ls --all`.

- Clinical-first local bootstrap:
  - `python3 -m venv .venv`
  - `. .venv/bin/activate`
  - `python3 -m pip install --upgrade pip`
  - `python3 -m pip install -r backend/requirements-clinical.txt`
  - `npm install`
- Desktop uses `.venv` on fresh checkouts. If its Python is incompatible, desktop uses or creates `.venv-ai` without modifying the original. An explicit `RADSYSX_DESKTOP_PYTHON` or `PYTHON` virtual environment takes priority and must use Python 3.12.

- Desktop fast-path bootstrap:
  - `npm run desktop`
  - This checks the desktop bootstrap, runs the cross-platform bootstrap helper if setup is incomplete, then opens Electron directly to OHIF local mode at `/viewer/local`.
  - Use `npm run desktop:bootstrap -- --check` for a non-mutating setup preflight, and `npm run desktop:run` only when intentionally bypassing the launcher after setup.
- `backend/requirements.txt` is the broader research/agent dependency set. Use it only when intentionally working on the research surface and its extra dependencies.
- Use Python `3.12` for the desktop AI runtime. Desktop installs `backend/requirements-ai.txt` over the clinical base; the legacy full research manifest must use a separate environment because its provider and transport pins differ. CI runs its offline graph tests in isolation.
- If the host is missing a required system dependency, surface that explicitly instead of patching around it with host-local hacks.

## Project Operating Rules

1. Update docs in the same tranche as code when behavior, architecture, env vars, commands, or operational expectations change.
2. Treat `AGENTS.md` as authoritative and keep `README.md`, `CLAUDE.md`, `WARP.md`, and active checklists aligned instead of letting them drift.
3. Keep the research and clinical surfaces explicitly separated; do not solve a clinical gap by routing through a research-only shortcut.
4. Prefer backend-authoritative contracts over browser-local state or inferred client behavior whenever clinical workflow, actor identity, reporting, AI, DICOM, or audit data is involved.
5. Keep the viewer bootstrap minimal; if behavior can live in an OHIF extension, mode, service, or backend contract, move it there.
6. Never normalize insecure local habits into maintained guidance: no committed live credentials, no PHI-bearing URLs, no casual identifier logging, and no dependence on machine-local temp paths.
7. Make environment setup reproducible from the repo itself: `.venv`, declared Python requirements, workspace-managed npm installs, and env-driven secrets.
8. When review comments expose a real defect or ambiguity, fix the code and capture the durable lesson in guidance or checklists if it is likely to recur.
9. After substantial changes, record what was actually verified and what was not; do not imply Docker, viewer, or end-to-end validation if it did not happen.
10. On new machines or major environment transitions, do initial recon first, then anchor next decisions to observed runtime behavior from the first user-reported test pass.

## Runtime Modes

- Mode is controlled by `RADSYSX_APP_MODE`.
- Valid modes are `research`, `pilot`, and `clinical`. One shared parser normalizes casing/whitespace; invalid explicit values fail startup before optional research imports. An absent value retains the documented research default.
- Only `research` may expose experimental upload/analyze flows and legacy FastAPI chat, streaming, MCP and FHIR tools. Both server and browser helpers reject invalid explicit modes. The API does not serve the frontend source tree.
- `pilot` and `clinical` must use the clinical FastAPI surface and worklist/viewer flow.
- Do not send DICOM bytes directly from the browser to third-party AI services in `pilot` or `clinical`.
- Keep the Electron renderer sandboxed with context isolation and no page-level Node integration. Use the narrow preload bridge for native actions.
- The Electron desktop fast path defaults to `pilot` with local development secrets and seeded local auth; override via env only when intentionally validating another mode.

## Clinical Workflow Contract

1. Establish a clinical session via `POST /api/auth/local-login` and confirm it with `GET /api/auth/session`.
2. Open `/worklist` in the Next.js shell.
3. Create an opaque launch session via `POST /api/imaging/launch`.
4. Resolve that session in `/viewer/?launch=...` via `GET /api/imaging/launch/resolve`.
5. Let the dedicated OHIF viewer app bind to returned `viewerRuntime` and same-origin DICOMweb roots.
6. Load study workspace state via `GET /api/studies/{studyUid}/workspace`.
7. Persist reports, AI jobs, derived results, and audit events through backend contracts, including backend-mediated STOW via `POST /api/derived-results/stow`.

## Clinical Runtime Paths

- Backend authority:
  - `backend/server.py`
  - `backend/clinical/auth.py`
  - `backend/clinical/config.py`
  - `backend/clinical/contracts.py`
  - `backend/clinical/dicomweb.py`
  - `backend/clinical/local_imaging.py`
  - `backend/clinical/models.py`
  - `backend/clinical/repositories.py`
  - `backend/clinical/seed_orthanc.py`
  - `backend/clinical/services.py`
- Clinical frontend shell:
  - `frontend/app/page.tsx`
  - `frontend/app/login/page.tsx`
  - `frontend/app/worklist/page.tsx`
  - `frontend/lib/clinical/client.ts`
  - `frontend/lib/clinical/contracts.ts`
  - `frontend/lib/env.ts`
- Shared browser package:
  - `packages/clinical-web/src/client.ts`
  - `packages/clinical-web/src/contracts.ts`
  - `packages/clinical-web/src/env.ts`
- OHIF viewer runtime:
  - `viewer/scripts/build-ohif-dist.mjs`
  - `viewer/assets/radsysx-bootstrap.js`
  - `viewer/assets/radsysx-fhir-extension.js`
  - `viewer/assets/radsysx-ohif-extension.js`
  - `viewer/assets/radsysx-ohif-mode.js`
  - `viewer/assets/radsysx-viewer.css`
  - `viewer/vendor/ohif-fhir-viewer/*`
- Desktop fast path:
  - `desktop/package.json`
  - `desktop/src/main.mjs`
  - `desktop/src/preload.cjs`
  - `desktop/scripts/bootstrap.mjs`
  - `desktop/scripts/doctor.mjs`
- Local clinical stack:
  - `docker-compose.yml`
  - `deploy/clinical-stack/Dockerfile`
  - `deploy/clinical-stack/nginx.conf`
  - `deploy/clinical-stack/orthanc.json`

## Research Surface Contract

- Research-only routes and components remain valid for experimentation, but are not authoritative clinical paths:
  - `frontend/components/core/CoreViewer.tsx`
  - `frontend/components/DicomViewer.tsx`
  - `frontend/app/api/analyze/route.ts`
  - `frontend/app/api/upload/route.ts` and `frontend/app/api/upload/[id]/route.ts` for private research files
  - `frontend/components/toolbars/RightPanel.tsx`
  - `backend/radsysx.py`
  - `backend/chat_interface.py`
  - `backend/biomedparse_demo.py`
  - `backend/biomedparse_demo_worker.py`
  - `backend/mcp/*`
  - `backend/biomedparse_api.py` (research only, mounted at `/api/biomedparse/v1` when NumPy and Pillow are installed, see `DEPLOY_GPU.md`)
- Research-only routes must stay gated outside `pilot` and `clinical` modes.

## Security And PHI Rules

- Do not put PHI-bearing launch context directly into viewer URLs.
- SMART launches may use the standard opaque `iss`, `launch`, `client_id`, `code`, and `state` parameters on `/viewer/fhir-viewer`; do not add patient identifiers, FHIR payloads, or access tokens to that URL.
- SMART data access belongs to the authorized FHIR origin. Require HTTPS except on loopback. When configured, `RADSYSX_FHIR_SERVER_URL` pins the issuer. Never forward a bearer token to another attachment origin or follow resource redirects.
- Use opaque launch tokens. On resolution, verify the issuing actor and role, context signature, expiry, and current permissions before recording a successful view. A requested viewer scope can only narrow the signed session.
- The seeded QA persona reads studies, reports and audit history. Both radiologist personas can also import studies, save reports, run AI and store derived results. Authorize every mutation on the backend, including when a UI control is hidden.
- Do not write uploads into public static paths for clinical workflows. Protect local DICOMweb reads with signed `study.read` authorization and no-store responses.
- Do not log patient names, identifiers, DICOM tags, or FHIR payloads casually.
- Keep AI execution server-side for governed workflows.
- Treat `frontend/app/api/analyze` and `frontend/app/api/upload` as research-only.
- Do not reintroduce browser-supplied `role`, `user_id`, `requestedBy`, or other actor identity inputs into governed clinical APIs.
- Treat backend-issued signed session cookies as the source of clinical actor context until a real OIDC provider replaces the local issuer.
- Keep DICOM SR and DICOM SEG writeback mediated by the backend rather than letting the browser store directly to Orthanc.

## Working Conventions

- Backend: use async endpoints for I/O boundaries; keep orchestration in services, persistence in repositories, and request/response definitions in contracts.
- Frontend: use TypeScript strict-mode patterns already present in the repo; keep viewer and worklist pages study-centric, not file-centric.
- Clinical frontend code should import the client from `@/lib/clinical/client`, which re-exports the shared `@radsysx/clinical-web` package.
- Do not treat `frontend/lib/api.ts` as the primary clinical API client; it remains a legacy convenience surface.
- The clinical public `/viewer` route is owned exclusively by the dedicated OHIF app in `viewer/`. There is no supported Next.js `/viewer` fallback route.
- Cornerstone remains the rendering and tooling substrate inside OHIF.
- For Agent Zero plugin/backend code outside this repo, treat the Docker container at `localhost:32080` as the live runtime code and always copy live runtime changes into `/home/eclypso/a0/agent-zero/plugins`.

## Verification

- Preferred focused checks for the clinical slice:
  - `python3 -m pytest backend/tests/test_clinical_platform.py`
  - `python3 -m compileall backend/clinical backend/server.py backend/radsysx.py`
  - `npm run desktop:doctor`
  - `npm run desktop:smoke`
  - `npm run desktop:smoke:launch`
  - `npm run desktop:smoke:import`
  - `npm run desktop:smoke:local-start`
  - `npm run desktop:smoke:local-start-drop`
  - `npm run desktop:smoke:local-start-nondicom`
  - `npm run desktop:smoke:picker-files-import`
  - `npm run desktop:smoke:picker-large-import`
  - `npm run desktop:smoke:picker-many-import`
  - `npm run desktop:smoke:picker-import`
  - `npm run desktop:smoke:ui-import`
  - `npm run desktop:smoke:viewer-launch`
  - `npm run lint --workspace frontend`
  - `npm run type-check --workspace frontend`
  - `npm run build --workspace frontend`
  - `npm run type-check --workspace viewer`
  - `npm run build --workspace viewer`
  - `npm run test:fhir-bridge --workspace viewer`
- Use broader suites only when the change demands it.
- Install missing Python dependencies into `.venv`; do not normalize one-off temp-path dependency shims as part of expected workflow.
- If Docker Engine and Compose are available on the Linux host, validate the composed stack with Orthanc and nginx for clinical end-to-end work.

## Commands

- Linux development pair: `./dev.sh` uses the active virtual environment or `.venv`. Select `.venv-research` for the agent stack. Both servers bind to loopback. Parse `.env.local` as backend settings only, keep the frontend mode aligned, and stop both process groups on exit. Use Electron or Compose for OHIF.
- Backend dev server: `. .venv/bin/activate && python3 backend/server.py`
- Desktop bootstrap: `npm run desktop:bootstrap`
- Desktop bootstrap check: `npm run desktop:bootstrap -- --check`
- Desktop launcher check: `npm run desktop -- --check-only`
- Desktop preflight: `npm run desktop:doctor`
- Desktop app: `npm run desktop`
- Desktop direct run after setup: `npm run desktop:run`
- Desktop app with live Next.js dev frontend: `npm run desktop:dev-frontend`
- Desktop startup smoke test: `npm run desktop:smoke`
- Desktop user-facing launcher smoke test: `npm run desktop:smoke:launch`
- Desktop local import smoke test: `npm run desktop:smoke:import`
- Desktop OHIF local DICOM input/render smoke test: `npm run desktop:smoke:local-start`
- Desktop OHIF local DICOM drag/drop render smoke test: `npm run desktop:smoke:local-start-drop`
- Desktop OHIF-first non-DICOM inspection smoke test: `npm run desktop:smoke:local-start-nondicom`
- Desktop native file picker bridge import smoke test: `npm run desktop:smoke:picker-files-import`
- Desktop large native picker import smoke test: `npm run desktop:smoke:picker-large-import`
- Desktop many-file native picker import smoke test: `npm run desktop:smoke:picker-many-import`
- Desktop native picker bridge import smoke test: `npm run desktop:smoke:picker-import`
- Desktop hydrated UI local import smoke test: `npm run desktop:smoke:ui-import`
- Desktop imported-DICOM viewer launch smoke test: `npm run desktop:smoke:viewer-launch`
- Clinical backend tests: `. .venv/bin/activate && python3 -m pytest backend/tests/test_clinical_*.py backend/tests/test_local_imaging.py`
- Legacy research runtime: `RADSYSX_APP_MODE=research .venv-research/bin/python backend/server.py` after installing `backend/requirements.txt` into that separate Python 3.12 environment.
- Frontend dev server: `npm run dev --workspace frontend`
- Viewer dev server: `npm run dev --workspace viewer`
- Frontend type check: `npm run type-check --workspace frontend`
- Frontend build: `npm run build --workspace frontend`
- Viewer type check: `npm run type-check --workspace viewer`
- Viewer build: `npm run build --workspace viewer`
- Viewer FHIR bridge check: `npm run test:fhir-bridge --workspace viewer`
- Root type check: `npm run type-check`

## Local Clinical Stack

- Fast local desktop path:
  - Run `npm run desktop` from the repo root.
  - The user-facing desktop launcher first runs the non-mutating bootstrap check, runs `npm run desktop:bootstrap` if setup is incomplete, then opens the Electron app.
  - `npm run desktop:bootstrap` remains the explicit cross-platform Node helper that uses the selected Python 3.12 virtual environment or creates the appropriate repo-local environment, installs the clinical plus AI requirements, runs workspace `npm install`, and then runs desktop doctor; use `npm run desktop:bootstrap -- --check` or `npm run desktop -- --check-only` to verify an existing bootstrap without reinstalling dependencies.
  - Use `npm run desktop:run` only for a lower-level direct Electron run after setup is known good.
  - Electron exposes one local origin, usually `http://127.0.0.1:3000`, and internally supervises FastAPI, a stamped production Next.js standalone shell, and the generated OHIF viewer bridge.
  - Desktop runtime, doctor, bootstrap, and smoke helpers resolve the repo-local venv Python using platform-specific paths (`.venv/bin/python` on Unix-like hosts, `.venv/Scripts/python.exe` on Windows) and accept a virtual environment interpreter through `RADSYSX_DESKTOP_PYTHON` or `PYTHON`. A base Python 3.12 interpreter can create a missing `.venv`. Bootstrap never installs to the system Python. Desktop smokes use disposable profiles and isolated pilot data.
  - Electron opens `/viewer/local` by default so OHIF's native local DICOM loader is the first visible screen. The viewer bootstrap no longer requires a governed launch for local OHIF routes, suppresses the clinical workspace panel in standalone local mode, rewrites local DICOM navigation to `/viewer/dicomlocal`, and keeps the window/document title as `RadSysX`; use `RADSYSX_DESKTOP_START_PATH` only when intentionally validating a different first route.
  - The RadSysX AI sidebar uses `/api/ai/sidebar/*` owned session/history/approval contracts and a same-origin Live WebSocket. Gemini Developer API credentials come from backend-only `.env.ai` (`RADSYSX_GEMINI_API_KEY`) or exported settings. The default Gemini model is `gemini-3.8-live-extended-thinking` with LOW thinking; custom tools are NON_BLOCKING and `serverContent.interactionStatus` controls completion. Enable microphone and selected-viewport sharing explicitly after synthetic/deidentified attestation. Raw media and private reasoning are transient. Real OHIF context chips, reversible drafts, reviewed backend report saves, and bounded Gemini research delegates replace the deterministic stub. Separate segmentation inference and real-patient clinical use remain deferred; `clinical` mode disables this cloud feature. Provider readiness requires setup acknowledgment and must expose quota/auth failures honestly.
  - `/viewer/fhir-viewer` activates the pinned FHIR R4 data source and supports SMART EHR launch with PKCE. The browser calls the configured FHIR origin directly, so that server must allow the RadSysX origin through CORS. Set the public SMART client with `RADSYSX_FHIR_CLIENT_ID` before building the viewer or pass `client_id` on the launch URL; optional build settings are `RADSYSX_FHIR_SERVER_URL` and `RADSYSX_FHIR_SCOPE`.
  - The desktop launcher builds or refreshes the frontend production shell when the build fingerprint of shell and shared client sources, config, public assets, dependencies and public settings is missing or mismatched; the default public frontend API/viewer settings are same-origin so the build is not tied to a specific localhost port. Use `npm run desktop:dev-frontend` or `RADSYSX_DESKTOP_FRONTEND_MODE=development npm run desktop` only when intentionally doing live Next.js UI development.
  - This path validates local login, native local file/folder selection, local imaging import, imported-study asset summaries/previews/technical analysis, worklist, launch, workspace, report, AI job, and audit contracts without Docker.
  - Run `npm run desktop:smoke:launch` to prove the same user-facing launcher checks setup and reaches service-ready Electron startup through a cross-platform smoke shutdown; `npm run desktop:smoke:local-start` remains the first-screen OHIF local-mode assertion.
  - Run `npm run desktop:smoke:import` to start the desktop runtime, import synthetic DICOMDIR/DICOM/NIFTI `.nii`/`.nii.gz`/paired `.hdr+.img`, NRRD `.nrrd`, ZIP archives containing supported files, plus PNG/JPEG/TIFF files, verify worklist/asset-summary/preview/analysis/DICOMweb/launch behavior, and cleanly shut down.
  - Run `npm run desktop:smoke:local-start` to start Electron at `/viewer/local`, verify there is no RadSysX bootstrap card or governed launch, verify the title is `RadSysX`, load a synthetic DICOM through OHIF's local file input, route to `/viewer/dicomlocal`, verify a nonblank OHIF canvas, and assert the RadSysX AI right-sidebar composer with voice and `@` ROI/segmentation controls.
  - Run `npm run desktop:smoke:local-start-drop` to start Electron at `/viewer/local`, drop a synthetic DICOM directly onto the OHIF local screen, route to `/viewer/dicomlocal`, and verify the same `RadSysX` title, nonblank OHIF canvas, and RadSysX AI composer without a governed launch.
  - Run `npm run desktop:smoke:local-start-nondicom` to start Electron at `/viewer/local`, then validate NIFTI/NRRD/image/ZIP inspection through `/worklist`, local asset previews, NIFTI axis switching, and backend technical analysis.
  - Run `npm run desktop:smoke:ui-import` to drive the hydrated Electron worklist UI, dispatch a local imaging drag/drop import, inspect imported studies, verify NIFTI previews including a coronal slice, run backend technical analysis, and cleanly shut down.
  - Run `npm run desktop:smoke:viewer-launch` to drive the hydrated Electron worklist UI through local DICOM import, `Open viewer`, opaque launch resolution, launch-token stripping, same-origin local DICOMweb binding, viewer-origin workspace retrieval, and imported-study DICOMweb discovery.
  - Run `npm run desktop:smoke:picker-files-import` to drive the hydrated Electron worklist UI through the native file picker bridge using smoke-injected individual file paths, proving the `Import files` button, preload IPC, direct main-process upload to backend import, inspection, NIFTI preview controls, and analysis path without automating the OS dialog itself.
  - Run `npm run desktop:smoke:picker-import` to drive the hydrated Electron worklist UI through the native picker bridge using smoke-injected test paths, proving the renderer button, preload IPC, main-process recursive collector, direct main-process upload to backend import, inspection, NIFTI preview controls, and analysis path without automating the OS dialog itself.
  - Run `npm run desktop:smoke:picker-large-import` to repeat the native picker bridge path with an additional 8 MiB synthetic NIFTI volume, proving direct main-process upload and backend preview/analysis behavior beyond the tiny focused fixtures.
  - Run `npm run desktop:smoke:picker-many-import` to repeat the native picker bridge path with 32 additional nested extensionless DICOM instances, proving recursive folder traversal and many-file upload behavior.
  - Local imaging import is controlled by `RADSYSX_LOCAL_IMAGING_ENABLED`; the Electron desktop runtime enables it by default for the fast path. `RADSYSX_LOCAL_IMAGING_MAX_TOTAL_BYTES` bounds a batch before and after ZIP expansion (1 GiB by default). Preserve archive-backed studies and prior report status.
  - Full Orthanc-backed DICOMweb retrieval and durable STOW validation still require the compose stack or an explicitly configured local DICOMweb target.
- Before starting compose:
  - `export RADSYSX_ORTHANC_USERNAME=local-user`
  - Set `RADSYSX_ORTHANC_PASSWORD` and `RADSYSX_CLINICAL_API_SECRET` to independent private values. For a fresh disposable stack generate each with `openssl rand -hex 32`.
- Use Docker Engine, Buildx and Compose v2. The root `.dockerignore` limits the build to clinical inputs. nginx serves compiled OHIF and authenticates archive reads against FastAPI. The Next.js shell and clinical backend run from separate production images. The stack uses named volumes and never mounts the developer checkout or its databases.
- Start the stack with `docker compose up --build -d --wait`, then run `python3 -m pytest backend/tests/compose_smoke.py -q` against its synthetic studies.
- This stack validates the governed clinical surface only; it is not the full research plus clinical runtime.
- Clinical public origin: `http://localhost:3000`
- Do not validate the governed viewer flow by opening the raw viewer dev server on port `3001`; use the nginx-served `http://localhost:3000` origin instead.
- Next.js shell: `/`
- OHIF viewer: `/viewer/`
- FastAPI: `/api`
- Orthanc DICOMweb: `/dicom-web`

## Avoid These Wrong Assumptions

- The home page shows the server mode and links to account selection and the worklist. `/worklist` owns study selection and governed launch.
- `frontend/lib/api.ts` is not the authoritative clinical API client.
- `frontend/app/api/analyze/route.ts` and `frontend/app/api/upload/route.ts` are not normal production paths.
- `frontend/components/core/CoreViewer.tsx` is not the long-term clinical viewer shell.
- Prisma is not the backend clinical runtime datastore.
- Viewer launch should not trust raw query parameters like `study=...&patient=...`.
- The Electron fast path is not a reason to reintroduce a Next.js `/viewer` fallback or browser-local clinical state.

## User Preferences

- Favor rigorous, beautiful, professional solutions with high signal-to-noise.
- Prefer Linux-native commands and paths.
- Record durable behavior changes in this file or the nearest relevant child `AGENTS.md`.
- Keep sidebar information separated into Chat, Research and Jev review views. Use a quiet reading-room palette and progressive disclosure; technical receipts and full abstracts stay collapsed by default. Jev judgment groups use subtle horizontal separators; the old side-accent exception is removed.
- Transient viewport previews are created only with a validated captured JPEG source and removed on release. No broken-image detector exception is required.

## Child DOX Index

- `backend/AGENTS.md`: FastAPI backend, clinical/research backend split, Python dependencies, backend tests, MCP, skills, tools, and model utilities.
- `docs/AGENTS.md`: written design specifications and implementation plans, with explicit review and implementation status; exploratory research remains under `roadmap/`.
- `deploy/AGENTS.md`: deploy/runtime configuration, especially the clinical nginx and Orthanc stack.
- `desktop/AGENTS.md`: Electron desktop fast path, local process supervision, one-origin bridge, and desktop preflight/smoke checks.
- `dicom-test-files/AGENTS.md`: local DICOM fixtures and non-production imaging test assets.
- `frontend/AGENTS.md`: Next.js shell, clinical login/worklist pages, research UI, frontend libraries, and styling.
- `ideas-inspo/AGENTS.md`: source inspiration documents and exploratory materials.
- `packages/AGENTS.md`: workspace packages shared across app surfaces.
- `roadmap/AGENTS.md`: durable future planning docs, AI backend roadmaps, GPU evaluation runbooks, and compaction-resistant todo ledgers.
- `related-papers/AGENTS.md`: research papers and media used as source material.
- `tests/AGENTS.md`: root-level legacy/test harness scripts outside `backend/tests`.
- `viewer/AGENTS.md`: dedicated OHIF clinical viewer app, build wrapper, runtime assets, and generated viewer distribution.

## Security verification

- CI first tests the clinical bootstrap and bounded volume reads in isolation. It then installs and audits the layered AI requirements, discovers all tests under `backend/tests` with NumPy and checks pip consistency. Separate jobs type-check and build the frontend and viewer, run viewer and desktop protocol tests, and preserve CodeQL analysis. Do not dismiss alerts or suppress advisories to obtain a passing result. Hosted CI is distinct from locally run checks.
- `npm audit` checks the RadSysX workspace; `npm run audit:ohif --workspace viewer` checks the pinned upstream build.

## Live assistant workflow

- Canonical map: https://github.com/TerminallyLazy/RadSysX/issues/75; prototype acceptance: issue #76. `roadmap/ai-backend/LIVE_IMPLEMENTATION.md` records the contract and verification evidence.
- `npm run desktop:smoke:ai-live` uses a guarded synthetic provider through the real Electron bridge, including two delayed research tasks while audio continues. `npm run desktop:smoke:ai-viewer` exercises the real sidebar and OHIF actions on synthetic DICOM. Neither contacts Google. `npm run test:live --workspace viewer` verifies the typed runtime.
- Session ownership, `ai.run`, same-origin WebSocket authorization, context/attestation binding, action idempotency and review gates are enforced in `backend/clinical/ai_*`. Only backend-resolved imported/governed studies can save reports.
- Users may enter personal Gemini/OpenAI keys through the sidebar's API-key settings. Keep these write-only inputs out of browser persistence, provider prompts, logs, errors and history. The backend stores per-actor encrypted credentials and returns status only; saved credentials override operator `.env.ai`/environment configuration only for their owner. Changing or removing credentials ends that actor's live sessions/jobs. Never commit `.env.ai`, private `.ai-secrets/` master-key files or local databases, and never derive credential encryption from the known desktop signing defaults.
- History stays local until user deletion. Backend restarts invalidate attestation and mark unfinished work interrupted; never replay media or mutations.
- Desktop bootstrap/doctor validate AI dependencies separately from provider connection. Never call configured credentials proof of provider/model availability or hardware audio acceptance.

## OpenAI Realtime provider

- The sidebar also supports the explicitly selected `gpt-realtime-2.1-mini`, with backend-only `RADSYSX_OPENAI_API_KEY`, low reasoning, and a GA Realtime WebSocket. Gemini remains the default choice; never silently substitute providers or model IDs. NVIDIA VoiceChat remains deferred.
- The persisted exact model ID freezes each session's provider and audio profile. Selecting another provider ends the prior session, pauses media and requires renewed attestation. OpenAI uses 24 kHz PCM16 input/output; Gemini input remains 16 kHz.
- OpenAI transport lives in `backend/clinical/ai_openai.py`; the shared broker retains all ownership, action-scope, approval and idempotency authority. Only completed function calls execute. Browser playback receipts truncate unheard output on interruption; audio-chunk metadata is transient.
- Provider audio may arrive faster than real time. Preserve normal playback speed while buffering ordinary replies; the shared viewer output queue caps duration at 60 seconds plus scheduling lead and scheduled sources at 3,000, including incoming audio before allocation. Barge-in must clear the entire queue immediately and receipts must count only heard audio. Use the synthetic Electron `--local-start --audio-playback` smoke for burst timing without cloud calls.
- Research workers default to the separately configured Gemini Flash lane. Operators may explicitly select `RADSYSX_RESEARCH_PROVIDER=nvidia_nim` and `RADSYSX_NIM_RESEARCH_MODEL` with backend-only `RADSYSX_NVIDIA_API_KEY` for PubMed-only DeepAgents/LangGraph research. No research-model substitution is implied by selecting a conversation provider. Primary OpenAI WebSocket reconnection uses fresh bounded text context, never media or mutation replay.
- A lost OpenAI browser connection also resets the upstream conversation and cancels pending work because final playback is unknown. Fresh OpenAI context includes prior user text; unconfirmed generated assistant speech remains local history only. Detachment and replacement acceptance serialize; queued input must match the ready provider instance after every awaited boundary.
- The provider catalog can be retried explicitly if desktop authentication was not ready on the first fetch. Runtime readiness follows acknowledged setup and successful initial context delivery, never key presence alone.
- Image sharing remains a separate opt-in from microphone use. Show backend-confirmed waiting/image-sent/off states and the selected image scope. Tell the model explicitly when no image is available or prior images are historical; `viewer_get_state` alone is not pixel awareness. Never infer historical sharing from journals that intentionally omit frame activity.
- `backend/tests/test_ai_openai.py`, `test_ai_providers.py` and `test_ai_connection_races.py` cover transport, provider/session boundaries and reconnect authority. `node desktop/scripts/ai-live-smoke.mjs --openai` is synthetic Electron bridge validation, not live-provider acceptance.

## Explicit public evidence evaluation

The standalone [evidence-review runbook](backend/evidence_review/README.md) documents private public/synthetic PubMed capture, Jev/Gemini replay, blind references and comparative reports. Run `.venv/bin/python -m backend.evidence_review --help`. The CLI remains independent of live conversation and never changes assistant answers. The sidebar now offers a separate explicit **Review evidence with Jev** action on completed PubMed research cards; see the [sidebar implementation runbook](roadmap/ai-backend/JEV_SIDEBAR_IMPLEMENTATION.md). Preview the exact claims and original abstracts, exclude claims as needed, and confirm public/synthetic text before TypeSafe receives anything. Saved claim-level judgments and resolved-model receipts establish what ran; the Settings configuration row alone does not. Clinical mode disables its network commands; local report/validation commands need no credentials. Software completion does not imply human-quality or live-provider acceptance.

## NVIDIA NIM evidence and research

- `backend/evidence_review/nim.py` provides explicit hosted model discovery and a single-turn NIM evaluator with exact operator-selected model IDs; it does not change answers. Catalog membership is not capability, entitlement or pricing proof.
- The native `ChatNVIDIA` adapter runs inside the existing bounded DeepAgents/LangGraph subprocess. Gemini remains default; NIM research exposes PubMed plus virtual scratch/todo tools, never Google web tools, shell, MCP or subagents. No NIM live voice profile is added.
- See `roadmap/ai-backend/NIM_IMPLEMENTATION.md` for configuration, commands and dated acceptance. Keep provider keys separate and never silently fall back when the chosen model fails.

- The sidebar **Settings → Research models** saves Gemini/NVIDIA NIM provider and exact model per signed account. Environment supplies the default until a saved choice exists. The dropdown includes the entire hosted NVIDIA catalog; catalog inclusion does not verify tool support or entitlement. Saving closes that account's sessions/jobs and requires reconnection; live voice selection and offline evidence CLI model flags remain separate.
- Keep the AI sidebar compact: show the text/research model near the header and separate Chat, Research and Jev review views. Optional voice setup is behind the header Voice button; data attestation and disclosure live by the composer. Images default to None; explicit scope plus Send captures fresh pixels automatically. Keep acknowledged delivery near the composer, collapse completed native activity, and preserve separate microphone/image consent.

- Sidebar Jev reviews run through backend-owned `/api/ai/sidebar/*/evidence-reviews` contracts in research/pilot only, using backend-only `RADSYSX_TYPESAFE_AI_API_KEY`. They retain original answers, require independent text confirmation, and persist POSIX-private artifacts in `.ai-evidence/` beside the actual database (or absolute `RADSYSX_AI_EVIDENCE_DIR`). Ending voice preserves review; explicit cancel/account changes/logout stop it; source-history deletion cancels jobs and removes their artifacts. Clinical use and the qualified human evidence-quality study remain unapproved/pending.

- Typed chat and explicit Research do not require a Realtime connection. They use the account-selected standard Gemini/NVIDIA/Codex text/research model, owned HTTP text sessions and the same attestation/context/lifecycle authority. Voice remains optional. Codex Chat/Research can send one explicitly attached, previewed active-viewport JPEG; ordinary text requests never capture images automatically. Exact catalog image support, fresh context/attestation and transient pixels are required; saved receipts establish submission, not diagnostic validity. See `backend/clinical/AGENTS.md` and `viewer/assets/live/AGENTS.md` for the bounded worker and UI contracts.

## ChatGPT subscription access

- The desktop sidebar supports a separately managed ChatGPT/Codex subscription login for typed chat and public PubMed research. Read `roadmap/ai-backend/CODEX_SUBSCRIPTION.md` for its account, execution and validation boundaries. Realtime voice still uses its own API-key billing. Gemini/NVIDIA retain DeepAgents/LangGraph; subscription execution uses pinned Codex App Server. Never reuse subscription tokens as API keys or read/copy the user's existing Codex credentials.
- Root npm pins `@openai/codex` 0.154.0. Desktop enables `RADSYSX_CODEX_ENABLED`; other backends default off. Private `.ai-codex/` directories and OS-keyring entries are per RadSysX actor and must never be committed. Clinical mode remains disabled.

## Scoped study exploration

- Codex text/research supports explicit current-image, reading-view and entire-series sharing, plus separately permitted native viewer tools. It does not require a Realtime connection. Backend grants, renderer claims, acknowledged frame coverage, reversible action receipts and Stop/Take over own this path. See `roadmap/ai-backend/CODEX_STUDY_EXPLORATION.md`. Do not equate image delivery with diagnosis or claim unverified specialized modality parity.
