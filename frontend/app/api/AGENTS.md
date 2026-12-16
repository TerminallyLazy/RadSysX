# Frontend API Routes DOX

## Purpose

- Own Next.js API route handlers used by research-only prototype flows.

## Ownership

- Owns `analyze/route.ts`, `upload/route.ts` and `upload/[id]/route.ts`.

## Local Contracts

- These routes are disabled outside `research` mode.
- Do not make these routes part of the `pilot` or `clinical` workflow.
- Do not write clinical uploads into public static paths.
- Do not use browser-originated uploads here as a governed archive ingest path.

## Work Guidance

- Keep mode checks at the top of each handler.
- Keep temporary files out of committed paths and clean them up where practical.
- Route clinical AI work through backend AI job contracts instead.

## Verification

- `npm run type-check --workspace frontend`

## Child DOX Index

## Research HTTP boundaries

- `POST /api/upload` accepts a single nonempty research file up to 64 MiB with a format, series ID and optional JSON metadata. Store only under private `.research-uploads/` with random server-generated IDs. Neither the source filename nor series ID determines the storage path. `GET /api/upload/[id]` and its metadata variant are mode-gated, private attachments. Do not copy or serve legacy public uploads.
- `POST /api/analyze` accepts at most 16 MiB. DICOM receives a local header summary. For explicit Gemini sharing require `shareSyntheticOrDeidentified=true` and re-encode a single supported raster without metadata. Never upload DICOM bytes or save a temporary input. Never reflect provider details or private reasoning.
- After a research frontend build, `npm run test:routes --workspace frontend` starts the standalone shell on disposable loopback ports. Verify legacy URL blocking and the upload and analysis gates in all three modes without external calls.
