# Backend MCP DOX

## Purpose

- Own research-oriented Model Context Protocol integration, especially FHIR access for the agent stack.

## Ownership

- Owns `agent_integration.py`, `client.py`, `fhir_server.py`, `installer.py`, and `README.md`.

## Local Contracts

- MCP/FHIR integration is research/agent infrastructure, not the governed clinical data authority.
- Do not use MCP as a shortcut around clinical contracts, actor identity, audit, DICOMweb, or reporting APIs.
- FHIR configuration is env-driven through values such as `FHIR_BASE_URL` and `FHIR_ACCESS_TOKEN`.
- Treat FHIR payloads and patient identifiers as sensitive; do not log them casually.
- Construct clients lazily on the caller’s event loop. Pass instance settings without changing environment variables. Never substitute example patients. Restrict resource paths, use HTTPS for bearer tokens outside loopback, reject redirects, and bound each decoded read to 8 MiB and 15 seconds.

## Work Guidance

- Keep client/server/toolkit boundaries clear.
- The stdio transport answers one-line JSON-RPC requests with string or numeric IDs, including discovery, legacy initialization and read-only resources/tools. Keep stdout protocol-only. Agent tools run asynchronously.
- Preserve graceful unavailability behavior where optional MCP dependencies are absent.
- Keep examples and README guidance aligned with executable scripts.

## Verification

- Run `.venv-research/bin/python -m pytest backend/tests/test_fhir_mcp.py -q`. Only run `.venv-research/bin/python backend/test_mcp_integration.py` with an explicitly configured synthetic research server. The command can read sample records.

## Child DOX Index
