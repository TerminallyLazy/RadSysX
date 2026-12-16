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


def test_research_upload_accepts_repeated_form_fields_and_legacy_query(monkeypatch):
    from backend.server import app

    calls = []

    def synthetic(source, prompts, **options):
        calls.append((source.read(), prompts, options))
        return []

    monkeypatch.setattr(api, "_infer_2d", synthetic)
    client = TestClient(app)
    url = f"{api.router.prefix}/predict-2d"
    files = {"file": ("sample.png", b"sample")}
    assert client.post(url, files=files, data={"prompts": ["one", " two "]}).status_code == 200
    assert calls[0][:2] == (b"sample", ["one", "two"])
    assert client.post(url, files=files, params={"prompts": ["old", "client"]}).status_code == 200
    assert calls[1][1] == ["old", "client"]
    assert client.post(url, files=files, params={"prompts": "a"}, data={"prompts": "b"}).status_code == 400
    assert client.post(url, files=files, data={"prompts": " "}).status_code == 400
    assert client.post(url, files=files, data={"prompts": "a"}, params={"threshold": 2}).status_code == 422
    monkeypatch.setattr(api, "MAX_UPLOAD_BYTES", 1)
    assert client.post(url, files=files, data={"prompts": "a"}).status_code == 413
    assert len(calls) == 2


def test_research_zip_orders_slices_without_extracting_or_mixing_series(tmp_path, monkeypatch):
    import io
    import zipfile
    import pydicom
    from backend.tests.test_clinical_platform import make_test_dicom_bytes

    def archive(second_series="1.2.3"):
        buffer = io.BytesIO()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as output:
            output.writestr("DICOMDIR", b"index")
            output.writestr("notes.txt", b"readme")
            for i, series in ((2, second_series), (1, "1.2.3")):
                ds = pydicom.dcmread(io.BytesIO(make_test_dicom_bytes(series_uid=series, sop_uid=f"1.2.3.{i}")))
                ds.ImageOrientationPatient = [1, 0, 0, 0, 1, 0]
                ds.ImagePositionPatient = [0, 0, i]
                ds.RescaleIntercept = -10
                ds.PixelData = bytes([i] * 4)
                raw = io.BytesIO()
                ds.save_as(raw, enforce_file_format=True)
                output.writestr(f"images/{i}", raw.getvalue())
        buffer.seek(0)
        return buffer

    monkeypatch.chdir(tmp_path)
    volume = api._stack_dicom_series(archive())
    assert volume.shape == (2, 2, 2) and volume.dtype == np.float32
    assert list(volume[:, 0, 0]) == [-9, -8]
    assert not list(tmp_path.iterdir())
    with pytest.raises(HTTPException) as mixed:
        api._stack_dicom_series(archive("1.2.4"))
    assert mixed.value.status_code == 422
    monkeypatch.setattr(api, "MAX_UPLOAD_BYTES", 100)
    with pytest.raises(HTTPException) as oversized:
        api._stack_dicom_series(archive())
    assert oversized.value.status_code == 413


def test_explicit_research_artifact_download(tmp_path, monkeypatch):
    from backend.server import app

    monkeypatch.setattr(api, "TMP_DIR", tmp_path)
    artifact = tmp_path / "seg_example.npz"
    np.savez_compressed(artifact, seg=np.zeros((1, 2), dtype=np.uint8))
    client = TestClient(app)
    response = client.get(f"{api.router.prefix}/files/{artifact.name}")
    assert response.content == artifact.read_bytes()
    assert response.headers["cache-control"] == "no-store"
    assert client.get(f"{api.router.prefix}/files/other.txt").status_code == 400
    assert client.get(f"{api.router.prefix}/files/absent.npz").status_code == 404
    assert client.get(f"{api.router.prefix}/fetch-npz", params={"name": "../other.npz"}).status_code == 403
