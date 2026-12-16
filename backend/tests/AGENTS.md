# Backend Tests DOX

## Purpose

- Own backend pytest coverage.

## Ownership

- Owns clinical platform tests and research/model validation tests under `backend/tests`.

## Local Contracts

- `test_clinical_permissions.py` exercises cross-persona launch isolation, narrowed scopes, read-only QA, signature rotation, expiry and report ownership.
- Report tests verify stale edit rejection, concurrent transaction rollback, immutable final history, and preservation of linked AI and derived records when text changes.
- `test_clinical_stow.py` sends synthetic PS3.10 headers through the real STOW adapter with an HTTP fixture. Cover mismatches, out-of-order and partial confirmations, unconfigured storage, safe failures, closed streams and workspace/audit identity.
- `test_fhir_mcp.py` runs the research MCP client, stdio transport, toolkit and configured-server command with a synthetic loopback service. Verify privacy on failures, capability caching, response bounds, resource identity and repeated query keys.
- Exercise `viewerSupported` across local import, worklist, workspace and launch, including missing files, replacement manifests, incomplete DICOM and index-only imports. Verify that Live study aliases do not change targets when the worklist reorders.
- Clinical tests should exercise backend-authoritative contracts rather than browser-local state.
- Tests must not depend on committed local databases, live PHI, or machine-local dependency paths.
- Use fixtures and synthetic/de-identified data. `conftest.py` must select a unique temporary database and imaging root and isolate operator settings before collection. Several modules import the application at module scope, so a per-test fixture is too late. Never unlink a shared test database.

## Work Guidance

- Verify that clinical settings skip the operator AI file and provider credentials even if the Python environment includes all desktop dependencies.
- Exercise the legacy supervisor in a fresh process without a provider key as well as a synthetic model environment. Neither path requires live connectivity.

- Prefer focused tests near the contract being changed. For imports, verify bounded streaming, ZIP limits, rejected-file cleanup, registration and audit rollback, and preservation of existing studies and reports.
- Check non-cacheable responses for authenticated and denied reads and failed writes. Invalid request errors must omit submitted field names and values.
- Expand coverage when touching shared clinical contracts, launch/session behavior, audit, DICOMweb, or persistence. Local DICOMweb coverage includes unauthenticated and insufficient-scope requests, private storage boundaries, deferred metadata reads, frame order across transfer syntaxes, multipart lengths, bounded reads, cancelled transfers and preview ranges.
- Exercise multi-batch imports with shared and distinct SOPs, a staged-only upload, failed registration, cached frame retrieval and a replaced manifest. Asset lists, analysis and DICOMweb must agree on committed instances.

## Verification

- Run `python3 -m pytest -q -s backend/tests/imaging_benchmark.py` explicitly to measure synthetic 64 MiB volume previews and streaming DICOM retrieval. Keep large files temporary and outside default CI discovery. Compare bytes directly and report timing and traced allocation metrics without hardware-specific pass thresholds.

- `test_clinical_permissions.py` covers missing studies, actor spoofing and rollback of launches, report saves and AI job submissions when an audit insert fails.
- Run `python3 -m pytest backend/tests/compose_smoke.py -q` explicitly against the local seeded Compose stack only. It creates a clinical session, launches the synthetic cases, verifies QIDO and frame retrieval through nginx and logs out. It writes normal audit events.

- Test BioMedParse form/query compatibility, ZIP ordering and mode isolation without loading model weights. The separate research suite also reads real synthetic raw and compressed NIfTI volumes using NiBabel.

- `python3 -m pytest backend/tests/test_clinical_*.py backend/tests/test_local_imaging.py`
- CI tests the clinical platform and `test_local_imaging.py` before installing AI dependencies, then runs `python3 -m pytest backend/tests -q` with the AI requirements and NumPy. Keep collection GPU-independent. `test_heatmap_validation.py` exercises the research router and synthetic NPZ files without model weights.

- Run `.venv-research/bin/python -m pytest backend/tests/research_runtime.py backend/tests/test_fhir_mcp.py backend/tests/research_tools.py -q` separately in the resolved research environment. This check constructs the actual graph with synthetic model output and blocks network access.

- The isolated research suite also checks inert CLI import, mode enforcement, tool dispatch, provider text filtering across chunk boundaries, and source-specific public lookups without contacting a hosted model.

## Child DOX Index

## Security regression suite

- In deadline tests, advance the event-loop clock after the intended submissions reach the synthetic evaluator. Avoid wall-clock assumptions about durable filesystem writes.
- `evidence_review/` owns synthetic network-isolated tests for immutable snapshots, original abstracts, bounded evaluators and private review artifacts. Fixtures clear provider credentials; live inference and qualified human labels are separate acceptance work.
- `python3 -m pytest backend/tests/test_security_regressions.py` covers governed route exclusion, synthetic error privacy, streaming completion, artifact traversal/symlink rejection, worker failures, and DICOM/FHIR logging. It must not contact a real FHIR server or process live patient data.

- `test_ai_live.py` verifies synthetic Live ownership, media/lifecycle, action approval/idempotency/recovery without Google; `test_ai_research.py` verifies bounded isolated delegates, shared dispatch limits across public and virtual tools, and citation contracts. Tests must not read a real provider key into fixtures or accidentally call Google.
- `test_ai_openai.py` verifies the OpenAI transport without cloud access; `test_ai_providers.py` verifies selected-provider routing, immutable session identity, readiness, media markers and shared tool authority. Mock both providers and isolate `.env.ai` reads in fixtures; authenticated provider probes are separate, explicitly synthetic acceptance work.
- `test_ai_connection_races.py` covers queued-input provider replacement and authority revocation, context-before-ready ordering, atomic audio markers, serialized detach/accept, no mutation replay, and exclusion of unconfirmed assistant speech from fresh OpenAI context.
- `test_ai_screen_awareness.py` covers explicit sharing off/pending/received state, nonpersistent receipts, first-frame failures, stop/reconnect resets, historical-image honesty and stale provider notification races.
- `test_ai_credentials.py` covers encrypted personal keys, signed owner/provider isolation, deployment fallback, live/research key selection, fixed nonreflecting validation errors, no-store replies, unsafe/missing/corrupt master storage, FIFO rejection and actor-scoped session/job shutdown before key mutation. Use only synthetic key strings and isolated SQLite-adjacent key directories. Never read, change or validate a real account key in these tests.

The evidence-review CLI tests exercise real private artifacts and mocked capture/providers, including capture/replay/resume, offline blind/reference/comparison flows, mode gates and SIGINT. They do not claim live inference, browser rendering, or qualified human review.

- NIM tests cover bounded catalog/evaluator HTTP, cancellation, immutable CLI resume, provider configuration and key isolation, and actual DeepAgents graphs with synthetic NVIDIA model calls. Shared dispatch-budget tests run against both Gemini and NIM. Live NIM acceptance remains a separate public/synthetic probe.

- `test_ai_research_settings.py` covers signed owner-only model preferences, persistence/runtime resolution, session invalidation, catalog membership, provider readiness, mode/auth/origin gates and fixed no-store failures. Mock discovery and provider keys; live catalog checks are separate from these network-isolated tests.
- `test_ai_evidence_review.py` composes the actual owned service, temporary database and private artifacts with HTTP-only fixtures. It verifies exact text confirmation/selection, payload isolation, ownership, capacity, idempotency/atomic starts, cancellation/backoff, expiry/settings changes, deletion, restart and unknown billing. Clear TypeSafe environment keys and block external sockets; synthetic fixture responses never establish live acceptance.
- Evidence regression coverage includes whole cited passages, grouped citation aliases evaluated separately, unchanged v1 plan behavior, and honest zero-pair status for new/legacy preparations. A ready fixture alone is insufficient: verify actual executable pairs and resolved-model assessments.
- `test_ai_evidence_routes.py` exercises production router composition with isolated persistence and synthetic HTTP: all six ownership/auth/mode/origin gates, strict bounded bodies, fixed private failures, preview/start/idempotency, unchanged answer and source deletion. No real key or external network is permitted.

- Pre-merge Live regressions cover privacy-class attestation revocation, required update context, unchanged sessions on oversized input, private credential-database failures and invalid mode rejection before research imports. CI includes all three Jev sidebar service/routes/provenance modules as well as the pure evaluator suite.

- Research observability regressions cover actual graph model-wait/tool stages, fixed private timeout frames, persisted broker progress, recorded provider/model history and no late progress after terminal completion. Adapt supervisor fixtures to the optional `on_progress` callback without contacting hosted models.

- `test_ai_text.py` verifies chat/research without Realtime keys, native text adapter input, public research isolation, owner/Origin/private-error gates, idempotency, cancellation before execution and context invalidation. Use synthetic keys/workers; never let tests read owner `.env.ai`.

- `test_ai_codex.py` uses synthetic App Server frames/factories to cover isolated account login, model selection, subscription chat/research, receipts, tool budgets, cancellation, private HTTP gates and model drift. It must not read real Codex credentials or initiate real sign-in. Native signed-out protocol checks and user-completed subscription inference are separate acceptance evidence.

- Codex vision regressions cover explicit inline image dispatch for chat/research, exact duplicate identity, receipt-only persistence, historical-image disclosure, bounded malformed image/private errors, stale captures and absent model modality. Desktop synthetic capture acceptance and a real subscription image response are distinct checks; never use a patient's viewport as a test fixture.

- `test_ai_exploration_contracts.py` and `test_ai_exploration_coverage.py` verify untrusted metadata/JPEG bounds, receipt-only serialization, distinct acknowledged coverage, duplicate/foreign frames and run budgets. `test_ai_actions.py` verifies the shared broker against real temporary persistence, including immutable approvals, exactly-once native effects, transport-loss uncertainty and backend report authority.

- Exploration route/lifecycle tests use signed owner routes and synthetic renderer claims against production persistence. Cover body/origin/mode gates, duplicate and changed completions, old epochs, expiry, owner/global capacity, account/model/context invalidation, history deletion and restart. Rejected results must not poison valid retries; completion futures and history retain no image bytes. No provider calls or actual viewer execution are implied.

- `test_ai_exploration_tools.py` checks the native reading allowlist, finite arguments, pane/layer handles, constrained panels and advanced rendering bounds. Actual geometry/rendering remains a separate native desktop acceptance gate.

- Geometry regressions cover per-tool point counts, duplicate/nonfinite/out-of-range coordinates, captured-frame pairs, bounded regions and reviewed calibration. The existing context-change deletion fixture uses an actual opaque measurement-handle format so it still reaches the approval/cancellation path.

- `test_ai_codex_exploration.py` covers dynamic tool identity, image acknowledgment/release, duplicate mutation receipts, geometry authority, grant expiry and bounded private stdio failure using synthetic data. Native desktop and real subscription acceptance are recorded separately in `roadmap/ai-backend/CODEX_STUDY_EXPLORATION.md`.
- Its initial-input regression checks actual image items before clearing buffers and rejects the former conflicting text-only instructions. `test_ai_radiology.py` checks exact report offsets/units/qualifiers and DICOM technical allowlisting against injected patient fields. PubMed tests preserve original labelled abstract text and exact search/PMID receipts. These checks do not establish clinical interpretation or OpenMed NER inference.

- Scoped Codex regressions also enforce whole-view frame denial, terminal-only continuation, preservation of Stop/Take over status, remaining-frame capture, and nullable/bounded PubMed limits with actionable errors. Public network and signed-in subscription probes remain separate from these synthetic tests.
