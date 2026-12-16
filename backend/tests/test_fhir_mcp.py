"""Research-only FHIR regression checks against a loopback synthetic service."""
import asyncio
import json
import logging
import os
import subprocess
import sys
from contextlib import asynccontextmanager

import pytest
from aiohttp import web
from aiohttp.test_utils import TestServer

from backend.mcp import client, fhir_server
from backend.mcp.agent_integration import MCPToolkit
from backend.mcp.fhir_server import FHIRMCPServer, JSONRPCRequest

PRIVATE = "synthetic-private-token"


@asynccontextmanager
async def synthetic_fhir():
    calls = []

    async def get(request):
        path = request.match_info["path"]
        calls.append((path, request.query, request.headers.get("Authorization")))
        if path == "metadata":
            return web.json_response({"resourceType": "CapabilityStatement", "rest": [
                {"mode": "server", "resource": [{"type": "Patient"}, {"type": "MedicationRequest"}]},
                {"mode": "client", "resource": [{"type": "Encounter"}]},
            ]})
        if path == "Patient":
            return web.json_response({"resourceType": "Bundle", "entry": [{"resource": {"id": "test"}}]})
        if path == "Patient/redirect":
            raise web.HTTPFound(location="/r4/Patient/unexpected")
        if path == "Patient/mismatch":
            return web.json_response({"resourceType": "Patient", "id": "another"})
        if path == "Patient/broken":
            return web.Response(status=500, text=PRIVATE)
        if path == "Patient/malformed":
            return web.Response(text=PRIVATE)
        if path.startswith("Patient/"):
            return web.json_response({"resourceType": "Patient", "id": path.split("/")[1],
                                      "name": [{"text": PRIVATE}], "telecom": [], "address": []})
        if path == "MedicationRequest":
            return web.json_response({"resourceType": "Bundle", "entry": [
                {"resource": {"resourceType": "MedicationRequest", "medicationReference": {"reference": "Medication/a"},
                              "dosageInstruction": []}},
                {"resource": {"resourceType": "Medication", "id": "a", "code": {"coding": [{"display": "Synthetic"}]}}},
            ]})
        raise web.HTTPNotFound()

    app = web.Application()
    app.router.add_get("/r4/{path:.*}", get)
    async with TestServer(app, access_log=None) as server:
        yield str(server.make_url("/r4")), calls


def test_lazy_mcp_inside_running_loop_and_toolkit(monkeypatch, caplog):
    async def exercise():
        async with synthetic_fhir() as (url, calls):
            monkeypatch.setenv("FHIR_BASE_URL", url + "/")
            monkeypatch.setenv("FHIR_ACCESS_TOKEN", PRIVATE)
            client.get_server.cache_clear()
            browser = client.RadSysXMCPClient()
            try:
                assert not browser.connected
                expected = ["MedicationRequest", "Patient"]
                assert await asyncio.gather(browser.list_resources(), browser.list_resources()) == [expected, expected]
                assert browser.connected and len(calls) == 1
                tools = {tool.name: tool for tool in MCPToolkit(browser).get_tools()}
                assert json.loads(await tools["list_fhir_resources"].ainvoke("")) == expected
                for identifier in ("example", "test"):
                    person = json.loads(await tools["get_patient_demographics"].ainvoke(identifier))
                    assert person["id"] == identifier and person["name"] == PRIVATE
                medications = json.loads(await tools["get_medication_list"].ainvoke("test"))
                assert medications[0]["medication"] == "Synthetic"
                assert calls[-1][1]["patient"] == "test"
                bundle = json.loads(await tools["search_fhir_resources"].ainvoke("Patient?name=a%26b&name=c%20d"))
                assert bundle["resourceType"] == "Bundle"
                assert calls[-1][1].getall("name") == ["a&b", "c d"]
                assert await browser.disconnect() and not browser.connected
                assert (await browser.read_resource("Patient", "test"))["id"] == "test"
                assert await browser.search_fhir_resources("Patient", "bad") == {"error": "Invalid FHIR search parameters."}
                assert all(auth == f"Bearer {PRIVATE}" for _, _, auth in calls)
            finally:
                client.get_server.cache_clear()

    with caplog.at_level(logging.DEBUG):
        asyncio.run(exercise())
    assert PRIVATE not in caplog.text


def test_fhir_errors_are_private_and_never_redirect_or_read_other_ids(monkeypatch, caplog):
    async def exercise():
        async with synthetic_fhir() as (url, calls):
            monkeypatch.setenv("FHIR_BASE_URL", "https://other.invalid")
            monkeypatch.setenv("FHIR_ACCESS_TOKEN", PRIVATE)
            service = FHIRMCPServer(url)
            assert os.environ["FHIR_BASE_URL"] == "https://other.invalid"
            assert os.environ["FHIR_ACCESS_TOKEN"] == PRIVATE
            for uri in ("fhir://Patient/..", "fhir://Patient/a/b", "http://Patient/test", "fhir://Patient/test?x=1"):
                response = await service.server.handle_request(JSONRPCRequest(method="resources/read", params={"uri": uri}))
                assert response.error["code"] == -32602
            assert "error" in await service.call_tool("search_fhir", {"resourceType": "Patient/../metadata"})
            assert not calls
            for identifier in ("redirect", "mismatch", "malformed", "broken"):
                result = await service.call_tool("get_patient_demographics", {"patient_id": identifier})
                assert "error" in result and PRIVATE not in str(result)
            assert len(calls) == 4 and all(auth is None for _, _, auth in calls)
            monkeypatch.setattr(fhir_server, "MAX_RESPONSE_BYTES", 8)
            assert "error" in await service.read_resource("Patient", "test")
            async def fail(*args):
                raise TimeoutError(PRIVATE)
            monkeypatch.setattr(service.server, "_get", fail)
            assert await service.call_tool("get_patient_demographics", {"patient_id": PRIVATE}) == {"error": "FHIR tool unavailable."}

    with caplog.at_level(logging.DEBUG):
        asyncio.run(exercise())
    assert PRIVATE not in caplog.text
    with pytest.raises(ValueError):
        FHIRMCPServer("http://nonlocal.invalid", PRIVATE)


def test_research_command_checks_real_toolkit_on_loopback():
    async def exercise():
        async with synthetic_fhir() as (url, calls):
            process = await asyncio.create_subprocess_exec(
                sys.executable, "backend/test_mcp_integration.py", "--query", "Patient?_count=1",
                env={**os.environ, "FHIR_BASE_URL": url, "FHIR_ACCESS_TOKEN": PRIVATE},
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            )
            output = b"".join(await asyncio.wait_for(process.communicate(), timeout=20))
            assert PRIVATE.encode() not in output
            assert process.returncode == 0 and b"Agent toolkit check completed" in output
            assert sum(path == "metadata" for path, _, _ in calls) == 1

            process = await asyncio.create_subprocess_exec(
                sys.executable, "-m", "backend.mcp.fhir_server",
                env={**os.environ, "FHIR_BASE_URL": url, "FHIR_ACCESS_TOKEN": PRIVATE},
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            )
            requests = [
                {"id": 1, "method": "resources/read", "params": {"uri": "fhir://Patient/example"}},
                {"id": 2, "method": "tools/call", "params": {"name": "medication_list", "arguments": {"patientId": "test"}}},
            ]
            lines = "".join(json.dumps({"jsonrpc": "2.0", **request}) + "\n" for request in requests)
            output, errors = await asyncio.wait_for(process.communicate(lines.encode()), timeout=20)
            assert process.returncode == 0 and PRIVATE.encode() not in errors
            resource, tool = [json.loads(line)["result"] for line in output.splitlines()]
            assert json.loads(resource["contents"][0]["text"])["id"] == "example"
            assert json.loads(tool["content"][0]["text"])[0]["medication"] == "Synthetic"

    asyncio.run(exercise())


def test_stdio_accepts_numeric_ids_notifications_discovery_and_invalid_json():
    methods = ["server/discover", "initialize", "tools/list", "ping"]
    lines = [json.dumps({"jsonrpc": "2.0", "id": index, "method": method}) for index, method in enumerate(methods)]
    lines.insert(2, '{"jsonrpc":"2.0","method":"notifications/initialized"}')
    lines.extend(["{broken-" + PRIVATE, '{"id":true,"method":"ping"}',
                  '{"id":"last","method":"ping","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"unknown"}}}'])
    process = subprocess.run(
        [sys.executable, "-W", "error::DeprecationWarning", "-m", "backend.mcp.fhir_server"],
        env={**os.environ, "FHIR_BASE_URL": "http://127.0.0.1:1", "FHIR_ACCESS_TOKEN": PRIVATE},
        input="\n".join(lines) + "\n", text=True, capture_output=True, timeout=15, check=True,
    )
    assert PRIVATE not in process.stdout + process.stderr
    responses = [json.loads(line) for line in process.stdout.splitlines()]
    assert [response["id"] for response in responses] == [0, 1, 2, 3, None, None, "last"]
    assert responses[0]["result"]["supportedVersions"] == ["2026-07-28", "2025-11-25"]
    assert responses[1]["result"]["protocolVersion"] == "2025-11-25"
    assert "read_fhir" in {tool["name"] for tool in responses[2]["result"]["tools"]}
    assert [response["error"]["code"] for response in responses[-3:]] == [-32700, -32600, -32022]
