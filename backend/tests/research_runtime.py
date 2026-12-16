"""Run separately with the research requirements and a synthetic model."""
import json
import socket
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from langchain_openai import ChatOpenAI


def test_research_agent_and_request_scoped_mcp(monkeypatch, capsys):
    def offline(*args, **kwargs):
        raise AssertionError("Unexpected network request")

    async def generate(self, messages, **kwargs):
        assert "researcher" in messages[0].text
        message = AIMessage(content="<think>private draft</think>Synthetic answer")
        return ChatResult(generations=[ChatGeneration(message=message)])

    monkeypatch.setattr(socket.socket, "connect", offline)
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-research-test")
    monkeypatch.setattr(ChatOpenAI, "_agenerate", generate)
    from backend import server, radsysx

    assert server.RADSYSX_IMPORT_ERROR is None
    client = TestClient(server.app)
    assert client.get("/mcp/status").json() == {"enabled": True}
    body = {"query": "synthetic question"}
    answer, = client.post("/process", json=body).json()["result"]
    assert answer.endswith("Synthetic answer") and "private draft" not in answer
    for _ in range(2):
        response = client.post("/stream", json={**body, "mcp_enabled": False})
        chunk, done = response.text.strip().split("\n\n")
        assert json.loads(chunk.removeprefix("data: "))["chunk"] == answer
        assert done == "data: [DONE]"
    assert client.get("/mcp/status").json() == {"enabled": True}
    assert client.post("/mcp/toggle", json={"enabled": False}).json()["enabled"] is False
    assert client.get("/mcp/status").json() == {"enabled": False}
    assert radsysx._create_graph.cache_info().misses == 2
    assert all("fhir" not in tool.name for sub in radsysx._build_subagents(False) for tool in sub["tools"])
    assert "synthetic question" not in capsys.readouterr().out


def test_direct_research_script_without_model_credentials(tmp_path):
    code = """
import runpy, socket, dotenv
def offline(*args, **kwargs):
    raise AssertionError('Unexpected network request')
socket.socket.connect = offline
dotenv.dotenv_values = lambda *args, **kwargs: {}
module = runpy.run_path('server.py', run_name='test_research_import')
assert module['RADSYSX_IMPORT_ERROR'] is None
assert module['process_query'].__module__ == 'radsysx'
from fastapi.testclient import TestClient
client = TestClient(module['app'])
assert client.get('/mcp/status').json() == {'enabled': True}
assert 'OPENAI_API_KEY' in client.post('/process', json={'query':'synthetic'}).json()['result'][0]
response = client.post('/stream', json={'query':'synthetic'})
assert 'OPENAI_API_KEY' in response.text and response.text.strip().endswith('data: [DONE]')
"""
    result = subprocess.run(
        [sys.executable, "-s", "-c", code], cwd=Path(__file__).resolve().parents[1],
        env={"RADSYSX_APP_MODE": "research",
             "PYTHON_DOTENV_DISABLED": "1", "RADSYSX_CLINICAL_DATABASE_URL": f"sqlite:///{tmp_path / 'test.db'}"},
        timeout=30, capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stderr


def test_nifti_uploads_preserve_shape_and_values_without_a_model(tmp_path, monkeypatch):
    import nibabel as nib
    import numpy as np
    from backend import biomedparse_api, server

    volumes = []

    def synthetic(volume, prompts, **options):
        assert prompts == ["synthetic"]
        volumes.append(volume)
        return []

    monkeypatch.setattr(biomedparse_api, "_infer_3d_volume", synthetic)
    client = TestClient(server.app)
    values = np.arange(24, dtype=np.int16).reshape(2, 3, 4)
    for name in ("test.nii", "test.nii.gz"):
        target = tmp_path / name
        nib.save(nib.Nifti1Image(values, np.eye(4)), target)
        response = client.post("/api/biomedparse/v1/predict-3d-nifti",
                               files={"file": (name, target.read_bytes())}, data={"prompts": "synthetic"})
        assert response.status_code == 200
        np.testing.assert_array_equal(volumes[-1], values)
        assert volumes[-1].dtype == np.float32


def test_research_cli_import_is_inert_and_explicit_input_reuses_supervisor(monkeypatch, tmp_path, capsys):
    import asyncio
    import io
    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-research-test")
    from backend import main, radsysx

    async def stream(question, mcp_enabled):
        assert question == "Synthetic" and mcp_enabled is False
        yield {"chunk": "Public answer"}

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(radsysx, "stream_query", stream)
    monkeypatch.setattr(sys, "stdin", io.StringIO("Synthetic\n"))
    asyncio.run(main.main())
    assert capsys.readouterr().out.strip() == "Public answer"
    assert not list(tmp_path.iterdir())
    cli = Path(main.__file__)
    for mode in ("clinical", "pilot", "research"):
        result = subprocess.run([sys.executable, str(cli)], env={"RADSYSX_APP_MODE": mode}, input="",
                                capture_output=True, text=True, timeout=10)
        assert result.returncode != 0
        assert ("stdin" if mode == "research" else "unavailable") in result.stderr
        assert not result.stdout


def test_research_chat_keeps_private_content_out_of_both_transports(monkeypatch):
    from langchain_core.messages import AIMessageChunk
    from backend import chat_interface, server

    async def generate(self, messages):
        assert messages[0].content == "Synthetic"
        for text in ["Answer ", "<th", "ink>hidden <analysis>", "inner</analysis></thi", "nk>2 < 3 ", "<analysis>hidden"]:
            yield AIMessageChunk(content=text)

    monkeypatch.setenv("OPENAI_API_KEY", "synthetic-research-test")
    monkeypatch.setattr(ChatOpenAI, "astream", generate)
    monkeypatch.setattr(server, "get_chat_interface", chat_interface.ChatInterface)
    client = TestClient(server.app)
    request = {"message": "Synthetic"}
    answer = client.post("/chat", json=request).json()["response"]
    assert answer == "Answer 2 < 3 "
    streamed = client.post("/chat/stream", json=request)
    assert streamed.headers["cache-control"] == "no-store"
    chunks = streamed.text.strip().split("\n\n")
    assert chunks[-1] == "data: [DONE]"
    assert "".join(json.loads(chunk[6:])["chunk"] for chunk in chunks[:-1]) == answer
    response = client.post("/chat", json={**request, "model_provider": "private-token"})
    assert "private-token" not in response.text


def test_research_tools_catalog_and_real_dispatch_do_not_confirm_mock_operations(monkeypatch):
    from backend import server
    from backend.tools import researcher

    async def lookup(params):
        assert params == {"query": "synthetic"}
        return {"result": {"uids": ["1"]}}

    monkeypatch.setattr(type(researcher.fetch_pubmed_details), "ainvoke", staticmethod(lookup))
    client = TestClient(server.app)
    assert [tool["name"] for tool in client.get("/tools").json()] == ["search_medical_literature"]
    request = {"tool_name": "search_medical_literature", "params": {"query": "synthetic"}}
    assert client.post("/execute_tool", json=request).json()["result"]["result"]["uids"] == ["1"]
    assert client.post("/execute_tool", json={**request, "params": {"type": "tool_call"}}).status_code == 400
    for name in ("search_web", "private-token"):
        response = client.post("/execute_tool", json={**request, "tool_name": name})
        assert response.status_code == 404 and "private-token" not in response.text
    response = client.post("/mcp/install", json={"server_name": "private-token"})
    assert response.status_code == 501 and "private-token" not in response.text
