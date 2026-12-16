"""Direct OpenAI chat for the optional research surface."""
import os
import re
from collections.abc import AsyncIterator
from functools import cache

from langchain_core.messages import HumanMessage
from langchain_openai import ChatOpenAI


_PRIVATE = re.compile(r"<(/?)(think|thinking|analysis)\b[^>]*>", re.IGNORECASE)


async def _answer_text(chunks) -> AsyncIterator[str]:
    """Withhold private text even when the provider splits a tag between chunks."""
    pending = ""
    hidden = []
    async for chunk in chunks:
        pending += chunk.text
        while pending:
            start = pending.find("<")
            if start == -1:
                if not hidden:
                    yield pending
                pending = ""
                break
            if start and not hidden:
                yield pending[:start]
            pending = pending[start:]
            if ">" not in pending:
                break
            tag = _PRIVATE.match(pending)
            if tag:
                name = tag[2].lower()
                if not tag[1]:
                    hidden.append(name)
                elif hidden and name == hidden[-1]:
                    hidden.pop()
                pending = pending[tag.end():]
            else:
                if not hidden:
                    yield "<"
                pending = pending[1:]
    if pending and not hidden and not re.match(r"</?(?:think|analysis)", pending, re.I):
        yield pending


class ChatInterface:
    def __init__(self):
        self.openai_client = self._client("gpt-4o-mini") if os.getenv("OPENAI_API_KEY") else None

    @staticmethod
    def _client(model):
        return ChatOpenAI(model=model, temperature=0.7, streaming=True)

    async def chat(self, message: str, model_provider: str = "openai", model_name: str | None = None) -> str:
        return "".join([text async for text in self.stream_chat(message, model_provider, model_name)])

    async def stream_chat(self, message: str, model_provider: str = "openai",
                          model_name: str | None = None) -> AsyncIterator[str]:
        if model_provider != "openai":
            yield "The selected research chat provider is unavailable."
            return
        if not self.openai_client:
            yield "OpenAI chat is not configured."
            return
        client = self._client(model_name) if model_name else self.openai_client
        async for text in _answer_text(client.astream([HumanMessage(content=message)])):
            yield text

    def get_available_tools(self) -> list[dict]:
        return [{
            "name": "search_medical_literature",
            "description": "Retrieve PubMed summaries and abstracts for a public query or PMID list.",
            "type": "function",
            "category": "medical",
        }]


@cache
def get_chat_interface() -> ChatInterface:
    return ChatInterface()


initialize_chat_interface = get_chat_interface
