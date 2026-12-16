"""Explicit checks against the seeded local Compose stack. Writes session and audit events."""
from urllib.parse import urljoin, urlsplit

import httpx

from backend.clinical.seed_orthanc import SEED_STUDIES


ORIGIN = "http://localhost:3000"


def test_seeded_one_origin_reading_session():
    with httpx.Client(base_url=ORIGIN, trust_env=False, timeout=15) as client:
        assert client.get("/api/platform/config").json()["mode"] == "clinical"
        assert client.get("/dicom-web/studies").status_code == 401
        assert client.get("/api/biomedparse/v1/health").status_code == 404
        assert client.get("/worklist").is_success
        assert client.post("/api/auth/local-login", json={"username": "demo-radiologist"}).is_success
        assert client.get("/api/auth/session").json()["authenticated"]
        assert client.get("/dicom-web/servers").status_code == 404
        assert client.post("/dicom-web/studies", content=b"").status_code == 403
        rows = client.get("/api/worklist").json()["rows"]
        for study in SEED_STUDIES:
            uid = study.study_uid
            assert any(row["studyInstanceUID"] == uid for row in rows)
            launch = client.post("/api/imaging/launch", json={"studyInstanceUID": uid}).json()
            url = launch["viewerUrl"]
            assert url.startswith(f"{ORIGIN}/viewer/?launch=") and uid not in url
            redirect = client.get("/viewer", params={"launch": launch["launchToken"]})
            assert urljoin(ORIGIN, redirect.headers["location"]) == url
            assert client.get(url).is_success
            assert client.get("/viewer/radsysx-bootstrap.js").headers["content-type"].startswith("application/javascript")
            resolved = client.get("/api/imaging/launch/resolve", params={"launch": launch["launchToken"]}).json()
            runtime = resolved["viewerRuntime"]
            assert runtime["qidoRoot"] == runtime["wadoRoot"] == "/dicom-web"
            assert not runtime["featureFlags"]["directStow"]
            workspace = client.get(f"/api/studies/{uid}/workspace").json()
            assert workspace["worklistRow"]["studyInstanceUID"] == uid

            study_path = f"/dicom-web/studies/{uid}"
            qido = client.get("/dicom-web/studies", params={"StudyInstanceUID": uid})
            assert qido.json()[0]["0020000D"]["Value"] == [uid]
            metadata = client.get(f"{study_path}/metadata").json()
            image = next(row for row in metadata if row["00080018"]["Value"] == [study.sop_uid])
            assert urlsplit(image["7FE00010"]["BulkDataURI"]).netloc == "localhost:3000"
            frame = client.get(
                f"{study_path}/series/{study.series_uid}/instances/{study.sop_uid}/frames/1",
                headers={"Accept": 'multipart/related; type="application/octet-stream"; transfer-syntax=*'},
            )
            assert frame.is_success and b"\x00\x7f\x7f\xff" in frame.content
            assert "no-store" in frame.headers["cache-control"]
            assert "authorization" not in frame.headers
        assert client.post("/api/auth/logout").is_success
        assert client.get("/dicom-web/studies").status_code == 401
