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


def test_direct_research_script_import(tmp_path):
    code = """
import runpy, socket, dotenv
def offline(*args, **kwargs):
    raise AssertionError('Unexpected network request')
socket.socket.connect = offline
dotenv.dotenv_values = lambda *args, **kwargs: {}
module = runpy.run_path('server.py', run_name='test_research_import')
assert module['RADSYSX_IMPORT_ERROR'] is None
assert module['process_query'].__module__ == 'radsysx'
"""
    result = subprocess.run(
        [sys.executable, "-s", "-c", code], cwd=Path(__file__).resolve().parents[1],
        env={"RADSYSX_APP_MODE": "research", "OPENAI_API_KEY": "synthetic-research-test",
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
