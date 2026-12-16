# Viewer DOX

## Purpose

- Own the dedicated OHIF-based clinical viewer app.

## Ownership

- Owns `package.json`, `tsconfig*.json`, generated `dist/`, viewer scripts, and RadSysX viewer runtime assets.
- Child docs own build scripts and runtime asset contracts.

## Local Contracts

- The clinical public `/viewer` route is served from this app, usually through nginx at `http://localhost:3000/viewer/`.
- Do not add or rely on a Next.js clinical `/viewer` fallback.
- `dist/` is generated output from `npm run build --workspace viewer`; do not hand-edit generated bundles for durable behavior.
- Governed viewer runtime must resolve opaque launch sessions through the backend and bind OHIF to returned same-origin DICOMweb roots. Standalone desktop/local OHIF routes may use OHIF's `dicomlocal` data source without a governed launch.
- `/viewer/fhir-viewer` is the standalone SMART on FHIR route. It uses the pinned FHIR R4 data source, keeps SMART launch handling separate from RadSysX opaque launches, and must not imply governed report, audit, derived-result, or STOW behavior.
- Only the SMART route loads the FHIR data source. Use the reviewed OHIF core peer and separate SMART authorization. Discover studies once per launch, match patient context and DICOM UIDs, and release attachment URLs on study reload or replacement. Keep data requests on the issuer origin, with no redirects or ambient cookies.
- RadSysX report, AI, derived-result, and audit UI belongs in the OHIF extension/mode assets or backend contracts, not an ad hoc sidecar. The AI sidebar uses the backend Live contract for selectable Gemini/OpenAI providers and a persistent typed controller, with explicit data attestation and media controls. It retains unsent local drafts when unavailable. Session allocation is not readiness; only provider setup completion may enable live media.

## Work Guidance

- Keep bootstrap minimal and move durable workflow behavior into extension, mode, service, or backend seams when possible.
- Preserve OHIF and Cornerstone as the clinical rendering/tooling substrate.
- Never expose PHI-bearing launch context in URLs.

## Verification

- `npm run type-check --workspace viewer`
- `npm run build --workspace viewer`
- `npm run test:fhir-bridge --workspace viewer`
- `npm run test:live --workspace viewer`
- For governed flow, validate through `http://localhost:3000/viewer/` in the composed stack rather than raw port `3001`.

## Child DOX Index

- `viewer/assets/AGENTS.md`: RadSysX OHIF bootstrap, extension, mode, and CSS assets.
- `viewer/scripts/AGENTS.md`: OHIF dist build wrapper.

## Security build

- Build OHIF and resolve its React runtime from the commit and frozen dependencies in `ohif-build/`, using `scripts/build-ohif-source.mjs`. Only the RadSysX viewer tools and extension dependencies belong in the npm workspace.
- The FHIR adapter uses workspace dcmjs to parse DICOM attachments. Exercise the built bundle with `npm run test:security --workspace viewer`. Keep Node types confined to the build scripts.
- Generated source, dependency caches, upstream source maps and packaging scratch space belong in ignored `.cache/`. Only publish a completed viewer to `dist/`. The `radsysx-build.json` receipt records the pinned OHIF commit and separate upstream and runtime fingerprints.
- First builds need Git, Node.js 24+, registry/GitHub access, and space for the upstream checkout and build dependencies. Later builds reuse a matching source cache.
- `ohif-build/AGENTS.md` owns pinned source-build policy and lockfiles.
