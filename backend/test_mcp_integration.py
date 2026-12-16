#!/usr/bin/env python3
"""Explicit smoke check for an operator-selected synthetic research FHIR server."""
import argparse
import asyncio
import json
import logging
import os

if __package__:
    from .mcp.client import RadSysXMCPClient
    from .mcp.fhir_server import FHIRMCPServer
else:
    from mcp.client import RadSysXMCPClient
    from mcp.fhir_server import FHIRMCPServer

__test__ = False
logger = logging.getLogger("mcp_test")


def check(result):
    if isinstance(result, dict) and "error" in result:
        raise RuntimeError("FHIR operation unavailable.")
    return result


async def test_mcp_server():
    server = FHIRMCPServer()
    if await server.initialize() is False:
        raise RuntimeError("FHIR capability check failed.")
    resources = await server.list_resources("", None)
    if not resources:
        raise RuntimeError("No accessible FHIR resources.")
    logger.info("Found %d resource types", len(resources))
    if "Patient" in resources:
        bundle = check(await server.call_tool(
            "search_fhir_resources", {"resource_type": "Patient", "params": {"_count": "1"}}
        ))
        if bundle.get("entry"):
            patient_id = bundle["entry"][0]["resource"]["id"]
            check(await server.call_tool("get_patient_demographics", {"patient_id": patient_id}))
            check(await server.call_tool("get_medication_list", {"patient_id": patient_id}))
            logger.info("Patient demographics request completed")
    return server


async def test_mcp_client():
    client = RadSysXMCPClient()
    await client.connect(await test_mcp_server())
    resources = await client.list_resources()
    if not resources:
        raise RuntimeError("Client failed to list resources.")
    if "Patient" in resources:
        bundle = check(await client.search_fhir_resources("Patient", {"_count": "1"}))
        if bundle.get("entry"):
            patient_id = bundle["entry"][0]["resource"]["id"]
            check(await client.get_patient_demographics(patient_id))
            logger.info("Client demographics request completed")
    return client


async def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mode", choices=["server", "client", "agent", "all"], default="all")
    parser.add_argument("--query", help="Optional synthetic FHIR search for the agent toolkit, e.g. Patient?_count=1")
    args = parser.parse_args()
    if not os.getenv("FHIR_BASE_URL"):
        parser.error("Set FHIR_BASE_URL to a synthetic research server.")
    if args.mode == "server":
        await test_mcp_server()
        return
    client = await test_mcp_client()
    if args.mode in {"agent", "all"}:
        if __package__:
            from .mcp.agent_integration import MCPToolkit
        else:
            from mcp.agent_integration import MCPToolkit
        tools = {tool.name: tool for tool in MCPToolkit(client).get_tools()}
        if not json.loads(await tools["list_fhir_resources"].ainvoke("")):
            raise RuntimeError("Agent failed to list resources.")
        if args.query:
            check(json.loads(await tools["search_fhir_resources"].ainvoke(args.query)))
        logger.info("Agent toolkit check completed")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    try:
        asyncio.run(main())
    except Exception:
        raise SystemExit("MCP integration check failed. Verify the research server configuration.") from None
