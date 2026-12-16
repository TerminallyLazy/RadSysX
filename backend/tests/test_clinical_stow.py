"""STOW transport and archive receipts using synthetic PS3.10 headers."""
from io import BytesIO

import httpx
import pytest
from fastapi.testclient import TestClient
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import BasicTextSRStorage, ExplicitVRLittleEndian, SegmentationStorage, generate_uid
from sqlalchemy.exc import SQLAlchemyError

from backend import server

STUDY = "1.2.840.113619.2.55.3.604688123.1234.1700000001.101"
SERIES = "2.25.3100"
WORKSPACE = f"/api/studies/{STUDY}/workspace"
CLASSES = {"SR": BasicTextSRStorage, "SEG": SegmentationStorage}


def dicom(sop, storage="SR", study=STUDY):
    meta = FileMetaDataset()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    data = FileDataset(None, {}, file_meta=meta, preamble=bytes(128))
    data.StudyInstanceUID = study
    data.SeriesInstanceUID = SERIES
    data.SOPClassUID = CLASSES[storage]
    data.SOPInstanceUID = sop
    data.Modality = storage
    output = BytesIO()
    data.save_as(output, enforce_file_format=True)
    return output.getvalue()


def reference(sop, storage="SR"):
    return {"00081150": {"Value": [CLASSES[storage]]}, "00081155": {"Value": [sop]}}


def stow(browser, *files, storage="SR", **fields):
    data = {"studyInstanceUID": STUDY, "objectType": storage.lower(), "storageClass": storage,
            "metadata": '{"source":"synthetic"}', **fields}
    return browser.post("/api/derived-results/stow", data=data, files=[
        ("files", ("private-name.dcm", content, "application/dicom")) for content in files
    ])


@pytest.fixture()
def browser(monkeypatch):
    client = TestClient(server.app)
    assert client.post("/api/auth/local-login", json={"username": "demo-radiologist"}).is_success
    adapter = server.clinical_service._dicomweb
    url = "https://archive.invalid/dicom-web"
    monkeypatch.setattr(server.settings, "orthanc_base_url", url)

    def archive(response):
        def receive(request):
            assert request.method == "POST" and request.url.path == f"/dicom-web/studies/{STUDY}"
            assert request.headers["Content-Type"].startswith('multipart/related; type="application/dicom";')
            assert request.headers["Accept"] == "application/dicom+json"
            assert b"private-name" not in request.content
            if isinstance(response, Exception):
                raise response
            return response

        return httpx.AsyncClient(base_url=url, transport=httpx.MockTransport(receive))

    monkeypatch.setattr(adapter, "_client", lambda: pytest.fail("Unexpected archive request"))
    def respond(payload, status=200):
        response = payload if isinstance(payload, Exception) else httpx.Response(status, json=payload)
        monkeypatch.setattr(adapter, "_client", lambda: archive(response))

    client.respond = respond
    return client


@pytest.mark.parametrize("storage", ["SR", "SEG"])
def test_stow_reorders_receipts_and_persists_only_confirmed_identities(browser, monkeypatch, storage):
    sops = [generate_uid() for _ in range(3)]
    first, second, failed = [reference(sop, storage) for sop in sops]
    browser.respond({"00081199": {"Value": [second, first, failed]}, "00081198": {"Value": [failed]}}, 202)
    adapter = server.clinical_service._dicomweb
    inspect = adapter._inspect_instances
    captured = []

    def capture(request, files):
        captured.extend(files)
        return inspect(request, files)

    monkeypatch.setattr(adapter, "_inspect_instances", capture)
    response = stow(browser, *(dicom(sop, storage) for sop in sops), storage=storage)
    assert response.status_code == 200 and len(captured) == 3 and all(f.closed for f in captured)
    refs = [f"/dicom-web/studies/{STUDY}/series/{SERIES}/instances/{sop}" for sop in sops[:2]]
    result = response.json()["result"]
    assert result["stored"] == refs and "2 of 3" in result["warnings"][0]
    workspace = browser.get(WORKSPACE).json()
    rows = {r["sopInstanceUID"]: r for r in workspace["derivedResults"] if r["sopInstanceUID"] in sops}
    assert set(rows) == set(sops[:2])
    for index, (sop, ref) in enumerate(zip(sops[:2], refs), start=1):
        row = rows[sop]
        assert row["seriesInstanceUID"] == SERIES and row["payloadRef"] == ref
        assert row["metadata"] == {"source": "synthetic", "stowFileIndex": index, "sopClassUID": CLASSES[storage]}
        assert [e["action"] for e in workspace["audit"] if e["resourceId"] == ref] == [f"STORE_{storage}"]


def test_stow_fails_closed_before_upload(browser, monkeypatch):
    content = dicom(generate_uid())
    assert stow(browser, content, content).status_code == 422
    assert stow(browser, b"DICM").status_code == 422
    assert stow(browser, dicom(generate_uid(), study="2.25.33")).status_code == 422
    assert stow(browser, content, storage="SEG").status_code == 422
    assert stow(browser, content, objectType="seg").status_code == 400
    assert stow(browser, content, studyInstanceUID="2.25.33").status_code == 404
    for field in ("seriesInstanceUID", "sopInstanceUID"):
        assert stow(browser, content, **{field: "2.25.44"}).status_code == 422
    for metadata in ("[]", "false", '{"bad":NaN}', "malformed"):
        assert stow(browser, content, metadata=metadata).status_code == 400
    monkeypatch.setattr(server.settings, "orthanc_base_url", "")
    assert stow(browser, content).status_code == 503


def test_stow_never_invents_refs_from_transport_success_or_errors(browser):
    sop = generate_uid()
    content = dicom(sop)
    before = browser.get(WORKSPACE).json()
    for payload in [
        {}, [], {"00081199": {"Value": [reference(generate_uid())]}},
        {"00081199": {"Value": [reference(sop, "SEG")]}},
        {"00081199": {"Value": [None]}}, {"00081199": {"Value": None}},
        {"00081198": {"Value": [reference(sop)]}}, httpx.ReadTimeout("private-error"),
    ]:
        browser.respond(payload)
        response = stow(browser, content)
        assert response.status_code == 502 and "private" not in response.text
    browser.respond({"00081199": {"Value": [reference(sop)]}}, 409)
    assert stow(browser, content).status_code == 502
    after = browser.get(WORKSPACE).json()
    assert after["derivedResults"] == before["derivedResults"]
    assert [event for event in after["audit"] if event["action"] != "OPEN_STUDY"] == [
        event for event in before["audit"] if event["action"] != "OPEN_STUDY"
    ]


def test_stow_warns_on_archive_warning_or_failed_local_registration(browser, monkeypatch):
    sop = generate_uid()
    browser.respond({"00081199": {"Value": [{**reference(sop), "00081196": {"Value": [45056]}}]}})
    assert stow(browser, dicom(sop)).json()["result"]["warnings"]

    def fail(*args):
        raise SQLAlchemyError("private-error")

    monkeypatch.setattr(server.clinical_repository, "store_derived_results", fail)
    response = stow(browser, dicom(sop))
    assert response.status_code == 502 and "registration failed" in response.text and "private" not in response.text
