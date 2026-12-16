# Backend DOX

## Purpose

- Own the Python backend surfaces for RadSysX.
- Keep the governed clinical FastAPI platform separate from the research/agent backend and optional MCP/BiomedParse seams.

## Ownership

- Owns `backend/server.py`, `backend/main.py`, Python requirements, backend package initialization, `backend/langgraph.json`, research backend modules, and local backend runtime artifacts.
- `backend/radsysx_clinical.db` is a local dev artifact and must not be committed.
- Child docs own clinical platform code, MCP integration, model utilities, skills, backend tests, and research tool modules.

## Local Contracts

- `backend/server.py` constructs settings once before optional imports and includes the legacy research router only in research mode. The API root returns the service name and mode. Next.js owns static browser assets.
- `backend/server.py` is the FastAPI entrypoint and may gracefully degrade optional research imports, but new clinical behavior must route through `backend/clinical/*`.
- `backend/radsysx.py` exports the LangGraph supervisor and async `process_query` / `stream_query` helpers for research only. Missing OPENAI_API_KEY must leave imports, MCP status and public tools available. Answer direct and streamed supervisor requests with a setup message before issuing any provider request. Reuse the two compiled MCP choices and keep each stream's choice independent of the process default. Only assistant text may enter responses. Use transient state for scratch work and a read-only `/skills/` route for packaged guidance.
- Research FHIR reads require an explicitly configured `FHIR_BASE_URL`. Keep MCP and its smoke client isolated from SMART and governed clinical workflows. Test transports on synthetic loopback data.
- `backend/main.py` is an explicit research-only stdin CLI using the shared supervisor without MCP. Importing it must not start a provider request, contact a diagram service or write files. Direct and streamed research chat share one visible-text filter. The research API exposes actual PubMed lookup and configured FHIR operations. Unknown tools and API-based MCP installation must not report success.
- Check the signed actor scopes on governed reads and writes. The local QA persona is read-only. Report IDs cannot move between studies, and workspace reads must never create studies.
- The clinical service layer is authoritative for governed workflow, actor identity, audit, DICOMweb, reports, AI jobs, and derived results.
- Research modules such as `backend/radsysx.py`, `backend/chat_interface.py`, `backend/biomedparse_api.py`, `backend/biomedparse_api_simple.py`, `backend/biomedparse_demo.py`, and `backend/biomedparse_demo_worker.py` must not become clinical shortcuts.
- `GET /api/auth/dicomweb` is a no-store authorization check for the nginx archive proxy. Require a signed session with `study.read` and return 204 without any credentials.
- The derived-results STOW endpoint accepts a JSON metadata object and spooled SR/SEG files. The clinical adapter validates study and SOP identity, then records only archive-confirmed objects. Never persist local filenames or expose raw archive errors.
- The optional research router in `backend/biomedparse_api.py` must support schema and NPZ checks without importing PyTorch or the model checkout. Load inference dependencies on demand, return 503 for missing PyTorch on its health route and keep inference errors private. Read repeated prompts from multipart forms or legacy query values. Use the spooled upload, serialize model operations off the event loop, reject mixed DICOM series and serve only individual NPZ outputs under the research router. Keep `DEPLOY_GPU.md` aligned with upload limits and retention.
- `backend/biomedparse_demo.py` is a lightweight optional integration demo router/helper. It may expose capabilities and spawn a configured external BioMedParse worker, but it must not import CUDA, Detectron2, or BioMedParse dependencies into the clinical FastAPI process at import time.
- `backend/biomedparse_demo_worker.py` is the subprocess worker entrypoint for the demo. It assumes a separately prepared BioMedParse checkout, Python environment, and checkpoint path supplied through environment variables.
- Pin Starlette’s httpx2 test client alongside the httpx transport used by the archive and evidence adapters. Run the clinical tests before layering the desktop packages.
- Keep dependency guidance split: `requirements-clinical.txt` is the clinical base; `requirements-ai.txt` layers the modern Gemini/OpenAI transports, NVIDIA research adapter and DeepAgents/LangGraph desktop runtime on it. `requirements.txt` is the incompatible legacy research set and requires its own Python 3.12 environment in `.venv-research`. Never combine the two agent sets.

## Work Guidance

- Direct FastAPI startup listens on IPv4 loopback with HTTP access logging disabled and warning-level service logs. The Linux launcher uses python-dotenv from the clinical base to preflight the same settings as Uvicorn.
- FastAPI lifespan recovers interrupted sessions and evidence reviews before research-only startup. Shutdown must run even on startup failure. Keep startup errors free of exception text.
- Pass multipart file streams to the synchronous local importer in a worker. The clinical service registers all worklist rows and corresponding audit events in one transaction. Reject attempts to replace archive-sourced studies with local uploads.
- Use async endpoints for I/O boundaries. Offload synchronous local import, volume and DICOM reads from the event loop. Guard all local DICOMweb reads with the signed session and `study.read`. Return 404 while local imaging is disabled.
- Keep clinical request/response schema in contracts, orchestration in services, persistence in repositories, and archive access behind adapters.
- Avoid ad hoc `PYTHONPATH` or machine-local dependency shims; make imports and requirements reproducible.
- FastAPI applies `Cache-Control: no-store` at HTTP response start, including errors and streams. Keep 422 validation details limited to source, type and fixed text. Rejected bodies, extra field names and validation context must stay private.
- Do not casually log PHI, DICOM tags, FHIR payloads, launch context, or identifiers.

## Verification

- `python3 -m pytest backend/tests/test_clinical_platform.py`
- `python3 -m compileall backend/clinical backend/server.py backend/radsysx.py`

## Child DOX Index

- `backend/evidence_review/AGENTS.md`: pure public/synthetic PubMed evidence evaluation and private artifacts reused by the standalone CLI and explicit sidebar service; this package owns no HTTP routes or answer modification.
- `backend/clinical/AGENTS.md`: governed clinical platform implementation.
- `backend/mcp/AGENTS.md`: research MCP/FHIR integration.
- `backend/models_utils/AGENTS.md`: optional model/GPU utility materials.
- `backend/skills/AGENTS.md`: research agent skill prompts.
- `backend/tests/AGENTS.md`: backend pytest suites.
- `backend/tools/AGENTS.md`: research agent tools.

## Security boundaries

- Research JSON/SSE failures and optional-import fallbacks expose fixed messages, never exception strings, stack traces, worker stderr, or request credentials. SSE failures terminate the stream.
- BioMedParse artifact downloads accept only generated run IDs and allowlisted filenames, reject symlinks, and enforce resolved containment under the configured runs directory.
- The unused NLTK/Unstructured document loaders are intentionally absent from research requirements; review security before introducing one.
