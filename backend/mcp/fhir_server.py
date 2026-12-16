"""Read-only research FHIR tools shared by the in-process client and MCP stdio."""
from __future__ import annotations

import asyncio
import json
import os
import re
import sys
from typing import Any, Literal
from urllib.parse import urlsplit

import aiohttp
from pydantic import BaseModel, Field, StrictInt, ValidationError

SERVER_INFO = {"name": "radsysx-mcp-fhir", "version": "0.1.0"}
CAPABILITIES = {"resources": {}, "tools": {}}
VERSIONS = ["2026-07-28", "2025-11-25"]
FHIR_JSON = "application/fhir+json"
MAX_RESPONSE_BYTES = 8 * 1024 * 1024
RESOURCE_TYPE = re.compile(r"[A-Z][A-Za-z0-9]{0,63}")
RESOURCE_ID = re.compile(r"[A-Za-z0-9.-]{1,64}")


class JSONRPCRequest(BaseModel):
    jsonrpc: Literal["2.0"] = "2.0"
    id: StrictInt | str | None = None
    method: str
    params: dict[str, Any] = Field(default_factory=dict)


class JSONRPCResponse(BaseModel):
    jsonrpc: Literal["2.0"] = "2.0"
    id: StrictInt | str | None = None
    result: Any = None
    error: dict[str, Any] | None = None


def _tool(name, description, required, optional=None):
    properties = {required: {"type": "string"}}
    if optional:
        properties[optional] = {"type": "object"}
    return {
        "name": name, "description": description,
        "inputSchema": {"type": "object", "properties": properties, "required": [required]},
    }


TOOLS = [
    _tool("search_fhir", "Search FHIR resources", "resourceType", "searchParams"),
    _tool("search_fhir_resources", "Search FHIR resources", "resource_type", "params"),
    _tool("read_fhir", "Read a fhir://ResourceType/id URI", "uri"),
    _tool("patient_demographics", "Read demographics for a patient", "patientId"),
    _tool("get_patient_demographics", "Read demographics for a patient", "patient_id"),
    _tool("medication_list", "List medication requests for a patient", "patientId"),
    _tool("get_medication_list", "List medication requests for a patient", "patient_id"),
]


def _identifier(value):
    if not isinstance(value, str) or not RESOURCE_ID.fullmatch(value) or value in {".", ".."}:
        raise ValueError
    return value


def _resource(value):
    if not isinstance(value, str) or not RESOURCE_TYPE.fullmatch(value):
        raise ValueError
    return value


def _first(items):
    return items[0] if isinstance(items, list) and items and isinstance(items[0], dict) else {}


def _demographics(patient):
    name = _first(patient.get("name"))
    contact = _first(patient.get("telecom"))
    return {
        "id": patient["id"],
        "name": name.get("text") or " ".join([*name.get("given", []), name.get("family", "")]).strip(),
        "gender": patient.get("gender", "unknown"),
        "birthDate": patient.get("birthDate", "unknown"),
        "contact": f"{contact.get('system', 'unknown')}: {contact.get('value', 'unknown')}",
        "address": _first(patient.get("address")),
    }


def _medications(bundle):
    resources = [entry["resource"] for entry in bundle.get("entry", []) if "resource" in entry]
    codes = {f"Medication/{r['id']}": r.get("code", {}) for r in resources if r.get("resourceType") == "Medication"}
    medications = []
    for resource in resources:
        if resource.get("resourceType") != "MedicationRequest":
            continue
        reference = resource.get("medicationReference", {})
        code = resource.get("medicationCodeableConcept") or codes.get(reference.get("reference"), {})
        medications.append({
            "medication": code.get("text") or _first(code.get("coding")).get("display") or reference.get("display", "unknown"),
            "status": resource.get("status", "unknown"),
            "dosage": _first(resource.get("dosageInstruction")).get("text", "unknown"),
            "dateWritten": resource.get("authoredOn", "unknown"),
        })
    return medications


class FHIRServer:
    def __init__(self, fhir_base_url=None, access_token=None):
        configured = os.getenv("FHIR_BASE_URL", "").rstrip("/")
        self.base_url = configured if fhir_base_url is None else fhir_base_url.rstrip("/")
        url = urlsplit(self.base_url)
        if (url.scheme not in {"http", "https"} or not url.hostname or url.username is not None
                or url.query or url.fragment):
            raise ValueError("Configure a FHIR_BASE_URL without user information, search or fragment.")
        if access_token is None and self.base_url == configured:
            access_token = os.getenv("FHIR_ACCESS_TOKEN")
        self.headers = {"Accept": FHIR_JSON}
        if access_token:
            if url.scheme != "https" and url.hostname not in {"localhost", "127.0.0.1", "::1"}:
                raise ValueError("FHIR bearer credentials require HTTPS outside loopback.")
            self.headers["Authorization"] = f"Bearer {access_token}"
        self.capability_statement = None
        self._metadata_lock = asyncio.Lock()

    async def _get(self, path, expected, params=None):
        timeout = aiohttp.ClientTimeout(total=15, connect=5)
        async with aiohttp.ClientSession(headers=self.headers, timeout=timeout) as session:
            async with session.get(f"{self.base_url}/{path}", params=params, allow_redirects=False) as response:
                if response.status != 200:
                    raise RuntimeError("FHIR read failed.")
                data = bytearray()
                async for chunk in response.content.iter_chunked(64 * 1024):
                    if len(data) + len(chunk) > MAX_RESPONSE_BYTES:
                        raise RuntimeError("FHIR response too large.")
                    data.extend(chunk)
        payload = json.loads(data)
        if not isinstance(payload, dict) or payload.get("resourceType") != expected:
            raise RuntimeError("Unexpected FHIR resource type.")
        return payload

    async def get_capability_statement(self):
        async with self._metadata_lock:
            if self.capability_statement is None:
                self.capability_statement = await self._get("metadata", "CapabilityStatement")
        return self.capability_statement

    async def resource_types(self):
        capability = await self.get_capability_statement()
        return sorted({_resource(item["type"]) for rest in capability.get("rest", [])
                       if rest.get("mode", "server") == "server" for item in rest.get("resource", [])})

    async def read(self, kind, identifier):
        path = f"{_resource(kind)}/{_identifier(identifier)}"
        resource = await self._get(path, kind)
        if resource.get("id") != identifier:
            raise RuntimeError("Unexpected FHIR resource identity.")
        return resource

    async def _read_uri(self, uri):
        if not isinstance(uri, str) or not uri.startswith("fhir://"):
            raise ValueError
        kind, _, identifier = uri[7:].partition("/")
        return await self.read(kind, identifier)

    async def call(self, name, arguments):
        if not isinstance(arguments, dict):
            raise ValueError
        if name in {"search_fhir", "search_fhir_resources"}:
            kind = _resource(arguments.get("resourceType", arguments.get("resource_type")))
            params = arguments.get("searchParams", arguments.get("params", {}))
            if not isinstance(params, dict):
                raise ValueError
            return await self._get(kind, "Bundle", params)
        if name == "read_fhir":
            return await self._read_uri(arguments.get("uri"))
        patient = _identifier(arguments.get("patientId", arguments.get("patient_id")))
        if name in {"patient_demographics", "get_patient_demographics"}:
            return _demographics(await self.read("Patient", patient))
        if name in {"medication_list", "get_medication_list"}:
            bundle = await self._get("MedicationRequest", "Bundle", {
                "patient": patient, "_include": "MedicationRequest:medication",
            })
            return _medications(bundle)
        raise ValueError

    async def handle_request(self, request: JSONRPCRequest) -> JSONRPCResponse:
        method, params = request.method, request.params
        try:
            version = params.get("_meta", {}).get("io.modelcontextprotocol/protocolVersion")
            if version is not None and version not in VERSIONS:
                return JSONRPCResponse(id=request.id, error={
                    "code": -32022, "message": "Unsupported protocol version",
                    "data": {"supported": VERSIONS, "requested": version},
                })
            if method == "server/discover":
                result = {"supportedVersions": VERSIONS, "capabilities": CAPABILITIES,
                          "_meta": {"io.modelcontextprotocol/serverInfo": SERVER_INFO}}
            elif method == "initialize":
                result = {"protocolVersion": VERSIONS[-1], "serverInfo": SERVER_INFO, "capabilities": CAPABILITIES}
            elif method == "ping":
                result = {}
            elif method == "resources/list":
                result = {"resources": [
                    {"name": kind, "uri": f"fhir://{kind}", "mimeType": FHIR_JSON, "description": f"FHIR {kind} resource"}
                    for kind in await self.resource_types()
                ]}
            elif method == "resources/read":
                data = await self._read_uri(params.get("uri"))
                result = {"contents": [{"uri": params["uri"], "mimeType": FHIR_JSON, "text": json.dumps(data)}]}
            elif method == "tools/list":
                result = {"tools": TOOLS}
            elif method == "tools/call":
                data = await self.call(params.get("name"), params.get("arguments", {}))
                result = {"content": [{"type": "text", "text": json.dumps(data)}]}
            else:
                return JSONRPCResponse(id=request.id, error={"code": -32601, "message": "Method not found"})
            return JSONRPCResponse(id=request.id, result=result)
        except (ValueError, TypeError):
            return JSONRPCResponse(id=request.id, error={"code": -32602, "message": "Invalid FHIR request"})
        except Exception:
            return JSONRPCResponse(id=request.id, error={"code": -32603, "message": "FHIR operation unavailable"})


class FHIRMCPServer:
    """In-process adapter. No need to serialize FHIR data to JSON-RPC and back."""

    def __init__(self, fhir_base_url=None, access_token=None):
        self.server = FHIRServer(fhir_base_url, access_token)
        self.initialized = False

    async def initialize(self):
        try:
            await self.server.get_capability_statement()
            self.initialized = True
        except Exception:
            self.initialized = False
        return self.initialized

    async def list_resources(self, uri_pattern="", mime_type=None):
        try:
            return await self.server.resource_types()
        except Exception:
            return []

    async def read_resource(self, resource_type, resource_id, mime_type=None):
        try:
            return await self.server.read(resource_type, resource_id)
        except Exception:
            return {"error": "FHIR read unavailable."}

    async def list_tools(self):
        return [tool["name"] for tool in TOOLS]

    async def call_tool(self, tool_name, params):
        try:
            return await self.server.call(tool_name, params)
        except Exception:
            return {"error": "FHIR tool unavailable."}


async def stdio_transport_main():
    server = FHIRServer()
    for line in sys.stdin.buffer:
        if not line.strip():
            continue
        try:
            request = JSONRPCRequest.model_validate_json(line)
        except ValidationError as exc:
            parse = exc.errors(include_input=False)[0]["type"] == "json_invalid"
            error = {"code": -32700 if parse else -32600, "message": "Parse error" if parse else "Invalid request"}
            response = JSONRPCResponse(error=error)
        else:
            if request.id is None:
                continue
            response = await server.handle_request(request)
        print(response.model_dump_json(exclude={"result" if response.error else "error"}), flush=True)


if __name__ == "__main__":
    try:
        asyncio.run(stdio_transport_main())
    except KeyboardInterrupt:
        pass
    except Exception:
        sys.exit("FHIR MCP server unavailable. Check the research configuration.")
