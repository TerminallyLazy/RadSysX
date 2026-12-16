"""RadSysX multi-agent medical research system built on deepagents.

Uses a supervisor deep agent that delegates to specialist subagents
(pharmacist, researcher, medical_analyst) via the built-in task tool.
"""

import asyncio
import os
import re
from collections.abc import AsyncIterator
from functools import lru_cache
from pathlib import Path

from deepagents import FilesystemPermission, create_deep_agent
from deepagents.backends import CompositeBackend, FilesystemBackend, StateBackend
from dotenv import load_dotenv
from langchain_core.messages import AIMessage
from langchain_openai import ChatOpenAI
from langgraph.types import Overwrite

if __package__:
    from .clinical.ai_research_worker import strip_private_blocks
    from .mcp.agent_integration import MCPToolkit
    from .tools import medical_info, medications, researcher
else:
    from clinical.ai_research_worker import strip_private_blocks
    from mcp.agent_integration import MCPToolkit
    from tools import medical_info, medications, researcher

BACKEND_DIR = Path(__file__).resolve().parent
load_dotenv(BACKEND_DIR.parent / ".env.local")

llm = ChatOpenAI(model="gpt-4o-mini", api_key=lambda: os.environ["OPENAI_API_KEY"])
mcp_toolkit = MCPToolkit()
_mcp_enabled = True

PHARMACIST_TOOLS = [medications.get_drug_use_cases, medications.search_drugs_for_condition]
RESEARCHER_TOOLS = [
    researcher.search_pubmed,
    researcher.fetch_pubmed_details,
    researcher.get_pubmed_identifiers,
    researcher.get_pmc_link,
    researcher.retrieve_article_text,
]
MEDICAL_ANALYST_TOOLS = [medical_info.search_wikem]


PHARMACIST_PROMPT = """Summarize medication information, relevant interactions and
contraindications. Cite sources, state uncertainty and flag questions for clinician review."""

RESEARCHER_PROMPT = """Find and summarize relevant research. Cite the sources you actually
retrieved and describe important limitations. Use direct links for PubMed and PMC:
https://pubmed.ncbi.nlm.nih.gov/{PMID}/ and https://pmc.ncbi.nlm.nih.gov/articles/{PMCID}/."""

MEDICAL_ANALYST_PROMPT = """Summarize the available evidence for the clinical question.
Distinguish observations from hypotheses and flag uncertainty and missing information."""

SUPERVISOR_PROMPT = """\
You are a medical research supervisor managing three specialist agents:

1. **pharmacist** — medication queries, drug interactions, prescriptions, \
finding drugs for conditions
2. **researcher** — PubMed literature search, clinical evidence, research papers
3. **medical_analyst** — diagnosis, differential diagnosis, treatment options, \
emergency medicine (uses WikEM)

For each user query, delegate to the most appropriate specialist using the \
task tool. You may delegate to multiple specialists if the query spans domains. \
Synthesize their responses into a cohesive answer for the user.

Return a concise research summary with supporting evidence and limitations.
Keep private reasoning, tool payloads and identifiers out of the answer."""


def _build_subagents(mcp_enabled: bool) -> list[dict]:
    """Build subagent configs, including MCP tools when enabled."""
    mcp_tools_all = mcp_toolkit.get_tools() if mcp_enabled else []
    mcp_tools_meds = [tool for tool in mcp_tools_all if tool.name in {"get_medication_list", "search_fhir_resources"}]
    mcp_tools_research = [tool for tool in mcp_tools_all if tool.name in {"list_fhir_resources", "search_fhir_resources"}]

    return [
        {
            "name": "pharmacist",
            "description": (
                "Pharmaceutical specialist for medication queries, drug interactions, "
                "prescriptions, and finding medications for conditions."
            ),
            "system_prompt": PHARMACIST_PROMPT,
            "tools": PHARMACIST_TOOLS + mcp_tools_meds,
            "model": llm,
        },
        {
            "name": "researcher",
            "description": (
                "Medical research specialist for PubMed literature search, clinical "
                "evidence, research papers, and scientific analysis."
            ),
            "system_prompt": RESEARCHER_PROMPT,
            "tools": RESEARCHER_TOOLS + mcp_tools_research,
            "model": llm,
        },
        {
            "name": "medical_analyst",
            "description": (
                "Medical analysis specialist for diagnosis, differential diagnosis, "
                "treatment options, emergency medicine, and clinical assessment."
            ),
            "system_prompt": MEDICAL_ANALYST_PROMPT,
            "tools": MEDICAL_ANALYST_TOOLS + mcp_tools_all,
            "model": llm,
        },
    ]


@lru_cache(maxsize=2)
def _create_graph(mcp_enabled: bool):
    backend = CompositeBackend(
        default=StateBackend(),
        routes={"/skills/": FilesystemBackend(root_dir=BACKEND_DIR / "skills", virtual_mode=True)},
    )
    return create_deep_agent(
        model=llm,
        system_prompt=SUPERVISOR_PROMPT,
        subagents=_build_subagents(mcp_enabled),
        skills=["/skills/"],
        permissions=[FilesystemPermission(operations=["write"], paths=["/skills/**"], mode="deny")],
        backend=backend,
        name="radsysx_supervisor",
    )


# LangGraph loads this export directly from backend/langgraph.json.
graph = _create_graph(_mcp_enabled)


def is_mcp_enabled() -> bool:
    return _mcp_enabled


def enable_disable_mcp(enabled: bool = True) -> str:
    global graph, _mcp_enabled
    graph = _create_graph(enabled)
    _mcp_enabled = enabled
    return f"MCP integration {'enabled' if enabled else 'disabled'} for all agents."


def _responses(event):
    for node, update in event.items():
        if not isinstance(update, dict) or "middleware" in node.lower():
            continue
        messages = update.get("messages", [])
        if isinstance(messages, Overwrite):
            messages = messages.value
        if not isinstance(messages, list):
            messages = [messages]
        for message in messages:
            if not isinstance(message, AIMessage) or message.tool_calls:
                continue
            text = strip_private_blocks(message.text)
            if text:
                agent = re.sub(r"[^a-zA-Z0-9_-]", "_", message.name or node)
                yield {"chunk": f"## {agent.capitalize()} Response:\n{text}", "agent": agent}


async def stream_query(query: str, mcp_enabled: bool | None = None) -> AsyncIterator[dict[str, str]]:
    if not os.getenv("OPENAI_API_KEY", "").strip():
        yield {"chunk": "The research supervisor needs OPENAI_API_KEY in the backend environment.", "agent": "system"}
        return
    selected = graph if mcp_enabled is None else await asyncio.to_thread(_create_graph, mcp_enabled)
    sent = False
    async for event in selected.astream(
        {"messages": [{"role": "user", "content": query}]}, stream_mode="updates",
    ):
        for response in _responses(event):
            sent = True
            yield response
    if not sent:
        yield {"chunk": "I couldn't process your query. Please try again with a different question.", "agent": "system"}


async def process_query(query: str) -> list[str]:
    return [response["chunk"] async for response in stream_query(query)]
