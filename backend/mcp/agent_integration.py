"""LangChain tools for explicitly enabled research FHIR access."""
import json
from urllib.parse import parse_qs

from langchain_core.tools import Tool

from .client import RadSysXMCPClient, get_client


class MCPToolkit:
    def __init__(self, client: RadSysXMCPClient | None = None):
        self.client = client or get_client()

    async def _list_fhir_resources(self, args: str = "") -> str:
        return json.dumps(await self.client.list_resources())

    async def _get_patient_demographics(self, patient_id: str) -> str:
        return json.dumps(await self.client.get_patient_demographics(patient_id))

    async def _get_medication_list(self, patient_id: str) -> str:
        return json.dumps(await self.client.get_medication_list(patient_id))

    async def _search_fhir_resources(self, query: str) -> str:
        resource_type, _, search = query.strip().partition("?")
        try:
            params = parse_qs(search, strict_parsing=True, keep_blank_values=True, max_num_fields=100)
        except ValueError:
            params = {}
        if not resource_type or not params:
            return "Invalid query format. Use 'ResourceType?param=value'."
        return json.dumps(await self.client.search_fhir_resources(resource_type, params))

    def get_tools(self) -> list[Tool]:
        return [
            Tool(name, func=None, description=description, coroutine=handler)
            for name, description, handler in [
                ("list_fhir_resources", "List accessible FHIR resources.", self._list_fhir_resources),
                ("get_patient_demographics", "Get demographics by patient ID.", self._get_patient_demographics),
                ("get_medication_list", "List medication requests by patient ID.", self._get_medication_list),
                ("search_fhir_resources", "Search using ResourceType?param=value.", self._search_fhir_resources),
            ]
        ]
