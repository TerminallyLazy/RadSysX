# Clinical Stack Deploy DOX

## Purpose and ownership

- Own `Dockerfile`, `nginx.conf`, `orthanc-auth.sh`, `orthanc.json` and `render-orthanc-config.sh`. The root owns `docker-compose.yml` and the build context allowlist in `.dockerignore`.
- Use Docker Engine, Buildx and Compose v2. Use `npm ci --ignore-scripts` with the root lock and default peer resolution. Install the clinical Python requirements in the backend image. Build OHIF from the pinned checkout and frozen pnpm lock. Keep bootstrap credentials out of build arguments and images.
- Copy shared package source into the viewer stage after the frozen upstream OHIF build. Only changes to build inputs should invalidate that expensive layer. Copy shared source before building both RadSysX consumers.

## Local contracts

- Only the container network needs Uvicorn on all interfaces. Keep HTTP access logging off and service logs at warning level to avoid WebSocket session paths.
- Include the root light logo in the Next.js build stage for the home page. Let the standalone shell serve the compiled asset.
- The public local origin is `http://localhost:3000`. Publish only the loopback gateway. nginx serves static OHIF at `/viewer/`, proxies `/api/` to FastAPI and sends shell routes to standalone Next.js. The viewer fallback must retain the origin, port and query.
- Permit only authenticated GET/HEAD requests to the QIDO/WADO study, series and instance trees. Ask FastAPI to authorize `study.read` with the signed cookie. Strip browser credentials and inject Orthanc Basic auth only on the private upstream request. Disable gateway access logs and keep response caching off for clinical data. Browser writes must go through the clinical backend.
- Supply Orthanc credentials and `RADSYSX_CLINICAL_API_SECRET` as runtime environment values. Render the internal auth include and Orthanc configuration on tmpfs with restricted permissions. Do not mount the checkout. Use separate named volumes for the clinical database and Orthanc archive. Back up existing data before an archive upgrade.
- The one-shot seeder runs against Orthanc before nginx becomes ready. Repeated startup must leave existing studies intact.

## Verification

- Follow [the local stack instructions](../../README.md#run-the-local-one-origin-stack). Run `docker compose config --quiet`, `docker compose up --build -d --wait` and `python3 -m pytest backend/tests/compose_smoke.py -q` with the clinical Python environment.
- Verify a real, nonblank viewer render through the gateway separately. Keep the HTTP smoke distinct from viewer rendering and from SR/SEG writeback acceptance.

## Child DOX Index
