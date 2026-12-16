# Backend Tools DOX

## Purpose

- Own research agent helper tools for medication, medical information, and literature workflows.

## Ownership

- Owns `medical_info.py`, `medications.py`, `researcher.py`, and the bounded HTTPS reader in `public_sources.py`.

## Local Contracts

- These tools support the research/agent backend and must not be used as clinical authority.
- Network-backed medical and literature lookups should make provenance and limitations clear.
- Do not log or persist patient identifiers through these tools.

- Use fixed HTTPS endpoints without automatic redirects. Limit reads to 8 MiB with a 10-second socket timeout and pace public NCBI requests. Never fetch model-supplied URLs directly.
- Attach primary abstract sections by PMID. Resolve permitted PMC sections from the OAI record with a matching identifier. Keep empty results distinct from source errors.
- Preserve openFDA label identity. A condition search uses one request and returns each result’s own indications and label link. The WikEM tool returns a linked reference extract.

## Work Guidance

- Keep tool inputs/outputs stable for `backend/radsysx.py` agent integration.
- Prefer explicit errors over silent degraded medical claims.

## Verification

- Run `.venv-research/bin/python -m pytest backend/tests/research_tools.py -q` with synthetic fixtures.

## Child DOX Index

- `accept_jev_sidebar.py` is an explicit `--allow-live` acceptance utility, not an agent tool. It resolves only the TypeSafe key from the explicitly requested env file/environment, composes the normal signed-owner router/service against disposable isolated persistence, and sends one fixed synthetic claim to the real TypeSafe transport. NCBI is a clearly labeled synthetic source; no voice, patient history or other provider is used. Refuse before secrets/network without opt-in. Retain sanitized owner-only receipts under ignored `tmp/jev-sidebar-acceptance/`; delete its temporary database/artifacts after each run.
