"""Async in-process MCP client for the research tools."""
from __future__ import annotations

import json
from functools import cache


@cache
def get_client() -> RadSysXMCPClient:
    return RadSysXMCPClient()


@cache
def get_server():
    from .fhir_server import FHIRMCPServer

    return FHIRMCPServer()


class RadSysXMCPClient:
    def __init__(self):
        self.server = None

    @property
    def connected(self) -> bool:
        return self.server is not None

    async def connect(self, server) -> bool:
        self.server = server
        return self.connected

    async def disconnect(self) -> bool:
        self.server = None
        return True

    def _server(self):
        # Construction is synchronous. FHIR I/O runs on the caller's event loop.
        if self.server is None:
            self.server = get_server()
        return self.server

    async def list_resources(self) -> list[str]:
        try:
            return await self._server().list_resources("", None)
        except Exception:
            return []

    async def read_resource(self, resource_type: str, resource_id: str) -> dict:
        try:
            return await self._server().read_resource(resource_type, resource_id, None)
        except Exception:
            return {"error": "FHIR read unavailable."}

    async def call_tool(self, tool_name: str, params: dict) -> dict | list:
        try:
            return await self._server().call_tool(tool_name, params)
        except Exception:
            return {"error": "FHIR tool unavailable."}

    async def search_fhir_resources(self, resource_type: str, params: dict | str) -> dict:
        if isinstance(params, str):
            try:
                params = json.loads(params)
            except json.JSONDecodeError:
                try:
                    params = dict(pair.strip().split("=", 1) for pair in params.split(","))
                except ValueError:
                    return {"error": "Invalid FHIR search parameters."}
        if not resource_type or not isinstance(params, dict):
            return {"error": "Invalid FHIR search parameters."}
        return await self.call_tool("search_fhir_resources", {"resource_type": resource_type, "params": params})

    async def get_patient_demographics(self, patient_id: str) -> dict:
        return await self.call_tool("get_patient_demographics", {"patient_id": patient_id})

    async def get_medication_list(self, patient_id: str) -> list | dict:
        return await self.call_tool("get_medication_list", {"patient_id": patient_id})
