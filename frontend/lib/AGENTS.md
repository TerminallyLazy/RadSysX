# Frontend Libraries DOX

## Purpose

- Own frontend clients, env helpers, services, hooks, types, and utilities.

## Ownership

- Owns `api.ts`, `clinical/`, `hooks/`, `server/`, `services/`, `types/`, `utils/`, `env.ts`, and toast helpers.

## Local Contracts

- `clinical/client.ts` and `clinical/contracts.ts` are thin re-exports from `@radsysx/clinical-web`.
- Shared clinical browser contracts belong in `packages/clinical-web`, not duplicated here.
- `env.ts` re-exports shared browser mode helpers. Keep `GEMINI_API_KEY` access inside the research-only analysis handler. `server/researchUpload.ts` bounds multipart parsing and `server/researchImage.ts` strips container metadata and validates structured Gemini output.
- Research API helpers must not become governed clinical clients.
- `utils/cornerstoneInit.ts` owns lazy research-only Cornerstone initialization, the shared engine and resize observer, and per-viewport tool groups. Use installed types. Keep right-button pan and wheel zoom when changing the primary tool. Only stacks share a camera.
- Local research selection inspects at most 64 KiB for DICOM metadata. Unknown fields stay absent. DICOMDIR is an index, not a slice. Revoke object URLs for failed, superseded or unmounted selections.
- Only a research build may call BioMedParse. Send prompts in the multipart body to the selected endpoint. Do not replay an upload to another backend on failure. Only link generated, named NPZ artifacts under that same endpoint.
- The Open-i helper uses bounded native fetch requests. Classify known extensions locally and restrict header probes to the Open-i origin. Never log query data, remote errors or image metadata.
- The legacy Gemini bridge in `hooks/researchSession.ts` runs only in research mode. Wait for the loopback server acknowledgment before streaming, cancel retries on disconnect and never log media, keys or provider errors.

## Work Guidance

- Prefer the shared clinical package for any type/client used by both Next.js and OHIF.
- Keep server-only helpers out of browser bundles.
- Maintain mode gating for experimental imaging features.

## Verification

- `npm run type-check --workspace frontend`

## Child DOX Index
