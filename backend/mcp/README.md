# Research FHIR tools

The research agent can read FHIR resources through the in-process `RadSysXMCPClient` or the standalone JSON-RPC server. The separate SMART viewer and governed clinical APIs have their own permissions. The research tools do not issue clinical sessions or save reports.

Use synthetic or explicitly deidentified research data. Agent tools may put their results into a model conversation. Never pass patient identifiers, credentials or private queries as command-line arguments.

## Configuration

Use the [separate research environment](../../README.md#multi-agent-orchestration). Supply the FHIR service root in `FHIR_BASE_URL` and an optional bearer token in the backend environment as `FHIR_ACCESS_TOKEN`. There is no public fallback or fabricated patient response. Use HTTPS for credentials outside loopback. Configure the final service URL because redirects are rejected.

Each read has a 15-second deadline and an 8 MiB decoded limit. The adapter checks resource type and identity, caches the server's capability statement and keeps payloads, identifiers, URLs and authorization headers out of logs and failure messages. Unavailable discovery yields an empty list. Unavailable reads and tools return an error object.

## Calling the tools

Inside an async Python function, use `await get_client().list_resources()` or `await get_client().search_fhir_resources("Patient", {"_count": "1"})` after importing `get_client` from `backend.mcp.client`. Client construction does no I/O. Pass an explicit `FHIRMCPServer` to `await client.connect(server)` to select an instance without changing process settings.

`MCPToolkit().get_tools()` exposes asynchronous LangChain tools for resource discovery, search, demographics and medication requests. Search accepts a FHIR query such as `Patient?_count=1`. Repeated query parameters are preserved. The research supervisor can select tools per request. Clinical and pilot modes do not expose these research routes.

Run `.venv-research/bin/python -m backend.mcp.fhir_server` for line-delimited JSON-RPC over stdio. The read-only subset includes `server/discover`, the legacy `initialize` handshake, `ping`, `resources/list`, `resources/read`, `tools/list` and `tools/call`. A read URI has the form `fhir://ResourceType/id`. Only send protocol messages over the server's stdin.

## Verification

Run the loopback tests from the repository root. They use synthetic HTTP responses and exercise both transports without a hosted model.

```bash
.venv-research/bin/python -m pytest backend/tests/test_fhir_mcp.py backend/tests/research_runtime.py -q
```

With a dedicated synthetic `FHIR_BASE_URL` set, run `.venv-research/bin/python backend/test_mcp_integration.py` to check the configured server. It reads a sample patient and medication requests if available. The default also checks the async client and LangChain toolkit. `--mode server` stops after server checks, `--mode client` adds the client, and `--mode agent` or `--mode all` includes the toolkit. An optional `--query 'Patient?_count=1'` exercises FHIR search through the toolkit. These checks do not invoke an LLM.
