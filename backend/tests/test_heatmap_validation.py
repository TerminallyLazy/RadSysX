import sys
from pathlib import Path

import numpy as np
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend import biomedparse_api as api


def test_validate_heatmap_npz_default(tmp_path: Path, monkeypatch):
    monkeypatch.delenv("BP_VALIDATE_HEATMAP", raising=False)
    path = tmp_path / "ok.npz"
    np.savez_compressed(path, prob=np.zeros((4, 4, 4), dtype=np.uint8))
    api._validate_heatmap_npz(path)


@pytest.mark.parametrize(("key", "dtype", "reason"), [
    ("notprob", np.uint8, "missing"),
    ("prob", np.float32, "uint8"),
])
def test_validate_heatmap_npz_rejects_invalid_data(tmp_path: Path, monkeypatch, key, dtype, reason):
    monkeypatch.setenv("BP_VALIDATE_HEATMAP", "1")
    path = tmp_path / "invalid.npz"
    np.savez_compressed(path, **{key: np.zeros((4, 4, 4), dtype=dtype)})
    with pytest.raises(HTTPException) as error:
        api._validate_heatmap_npz(path)
    assert error.value.status_code == 500
    assert reason in error.value.detail


def test_heatmap_validation_hides_file_errors_and_honors_opt_out(tmp_path: Path, monkeypatch):
    path = tmp_path / "private.npz"
    monkeypatch.delenv("BP_VALIDATE_HEATMAP", raising=False)
    with pytest.raises(HTTPException) as error:
        api._validate_heatmap_npz(path)
    assert error.value.detail == "Heatmap artifact validation failed"
    monkeypatch.setenv("BP_VALIDATE_HEATMAP", "0")
    api._validate_heatmap_npz(path)


def test_research_router_without_gpu_runtime(tmp_path: Path, monkeypatch):
    monkeypatch.setitem(sys.modules, "torch", None)
    monkeypatch.setattr(api, "TMP_DIR", tmp_path)
    np.savez_compressed(tmp_path / "prob.npz", prob=np.array([0, 255], dtype=np.uint8))
    app = FastAPI()
    app.include_router(api.router)
    with TestClient(app) as client:
        assert client.get(f"{api.router.prefix}/health").status_code == 503
        response = client.get(f"{api.router.prefix}/fetch-npz", params={"name": "prob.npz", "key": "prob"})
        assert response.json() == {"shape": [2], "dtype": "uint8", "data_base64": "AP8="}
        response = client.post(f"{api.router.prefix}/predict-2d", params={"prompts": "demo"},
                               files={"file": ("sample.png", b"sample")})
        assert response.status_code == 500
        assert response.json() == {"detail": "2D inference failed"}
