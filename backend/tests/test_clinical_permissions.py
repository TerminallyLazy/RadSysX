"""Cross-persona tests for governed launch, study access and clinical mutations."""

import pytest
from fastapi.testclient import TestClient

from backend import server

STUDY = "1.2.840.113619.2.55.3.604688123.1234.1700000001.101"
LAUNCH = "/api/imaging/launch"
DRAFT = {"studyInstanceUID": STUDY, "status": "draft", "findingsSummary": "Synthetic", "impression": "Synthetic"}


def signed_in(username="demo-radiologist"):
    browser = TestClient(server.app)
    assert browser.post("/api/auth/local-login", json={"username": username}).status_code == 200
    return browser


def test_read_only_persona_cannot_mutate_studies_or_request_write_permissions(monkeypatch, tmp_path):
    browser = signed_in("qa-reviewer")
    monkeypatch.setattr(server.settings, "local_imaging_enabled", True)
    monkeypatch.setattr(server.settings, "local_imaging_storage_dir", str(tmp_path))
    assert browser.get("/api/worklist").status_code == 200
    assert browser.get(f"/api/audit/studies/{STUDY}").status_code == 200
    for extra in ["report.write", "ai.run", "derived.write", "study.import", "unknown"]:
        request = {"studyInstanceUID": STUDY, "requestedScopes": ["study.read", extra]}
        assert browser.post(LAUNCH, json=request).status_code == 403
    response = browser.post(LAUNCH, json={"studyInstanceUID": STUDY})
    token = response.json()["launchToken"]
    resolved = browser.get(f"{LAUNCH}/resolve", params={"launch": token}).json()
    assert set(resolved["context"]["scopes"]) == {"study.read", "report.read", "audit.read"}
    flags = resolved["viewerRuntime"]["featureFlags"]
    assert flags["reportPanel"] and flags["auditPanel"]
    assert not any(flags[key] for key in ["localFileImport", "aiPanel", "derivedPanel", "directStow"])

    assert browser.post("/api/reports/draft", json=DRAFT).status_code == 403
    assert browser.post("/api/ai/jobs", json={
        "studyInstanceUID": STUDY, "kind": "triage", "modelId": "synthetic",
        "modelVersion": "1", "inputHash": "synthetic", "workflowMode": "shadow",
    }).status_code == 403
    assert browser.post("/api/derived-results", json={"objects": [{
        "studyInstanceUID": STUDY, "objectType": "sr", "storageClass": "SR", "payloadRef": "synthetic",
    }]}).status_code == 403
    files = {"files": ("synthetic.dcm", b"DICM", "application/dicom")}
    assert browser.post("/api/derived-results/stow", files=files, data={
        "studyInstanceUID": STUDY, "objectType": "seg", "storageClass": "SEG",
    }).status_code == 403
    assert browser.post("/api/local-imaging/import", files=files).status_code == 403
    assert not list(tmp_path.iterdir())


def test_launch_is_bound_to_the_issuing_actor_and_current_permissions():
    browser = signed_in()
    token = browser.post(LAUNCH, json={"studyInstanceUID": STUDY}).json()["launchToken"]
    resolve = f"{LAUNCH}/resolve?launch={token}"
    assert signed_in("attending-radiologist").get(resolve).status_code == 404

    restricted = TestClient(server.app)
    manager = server.session_manager
    claims = manager.issue_for_username("demo-radiologist")
    claims.scopes = ["study.read"]
    restricted.cookies.set(manager.cookie_name, manager.dumps(claims))
    assert restricted.get(resolve).status_code == 403
    assert server.clinical_repository.get_launch_session(token).resolved_at is None
    assert browser.get(resolve).status_code == 200
    assert server.clinical_repository.get_launch_session(token).resolved_at is not None
    workspace = restricted.get(f"/api/studies/{STUDY}/workspace").json()
    assert not workspace["audit"] and not workspace["reports"]
    assert restricted.get(f"/api/audit/studies/{STUDY}").status_code == 403


@pytest.mark.parametrize("invalid", ["expired", "signature"])
def test_failed_launch_validation_never_marks_it_resolved(monkeypatch, invalid):
    browser = signed_in()
    if invalid == "expired":
        monkeypatch.setattr(server.settings, "launch_ttl_seconds", -1)
    token = browser.post(LAUNCH, json={"studyInstanceUID": STUDY}).json()["launchToken"]
    if invalid == "signature":
        monkeypatch.setattr(server.settings, "clinical_api_secret", "rotated-synthetic-key")
    before = len(server.clinical_repository.list_audit_events(STUDY))
    response = browser.get(f"{LAUNCH}/resolve", params={"launch": token})
    assert response.status_code == (410 if invalid == "expired" else 404)
    assert server.clinical_repository.get_launch_session(token).resolved_at is None
    assert len(server.clinical_repository.list_audit_events(STUDY)) == before


def test_workspace_reads_and_foreign_report_updates_cannot_create_a_new_study():
    browser = signed_in()
    missing = "2.25.9023155"
    assert browser.get(f"/api/studies/{missing}/workspace").status_code == 404
    report_id = browser.post("/api/reports/draft", json=DRAFT).json()["reportId"]
    response = browser.post("/api/reports/draft", json={**DRAFT, "reportId": report_id, "studyInstanceUID": missing})
    assert response.status_code == 409
    assert server.clinical_repository.get_worklist_row(missing) is None
    assert any(r.report_id == report_id for r in server.clinical_repository.get_study_workspace(STUDY).reports)


def test_explicit_launch_permissions_can_narrow_the_viewer():
    browser = signed_in()
    response = browser.post(LAUNCH, json={"studyInstanceUID": STUDY, "requestedScopes": ["study.read"]})
    assert response.status_code == 200
    launch = browser.get(f"{LAUNCH}/resolve", params={"launch": response.json()["launchToken"]}).json()
    assert launch["context"]["scopes"] == ["study.read"]
    assert not any(launch["viewerRuntime"]["featureFlags"].values())


def test_unreadable_signed_session_expiry_is_anonymous():
    browser = TestClient(server.app)
    manager = server.session_manager
    claims = manager.issue_for_username("demo-radiologist")
    claims.expires_at = "invalid"
    browser.cookies.set(manager.cookie_name, manager.dumps(claims))
    assert browser.get("/api/auth/session").json() == {"authenticated": False, "session": None}
    assert browser.get("/api/worklist").status_code == 401


def test_unknown_study_and_browser_actor_fields_cannot_create_clinical_records():
    browser = signed_in()
    missing = "2.25.9023156"
    job = {"studyInstanceUID": STUDY, "kind": "triage", "modelId": "synthetic",
           "modelVersion": "1", "inputHash": "synthetic", "workflowMode": "shadow"}
    for path, body, field in [
        (LAUNCH, {"studyInstanceUID": STUDY}, "userId"),
        ("/api/reports/draft", DRAFT, "reviewerUserId"),
        ("/api/reports/draft", DRAFT, "authorUserId"),
        ("/api/ai/jobs", job, "requestedBy"),
    ]:
        assert browser.post(path, json={**body, field: "another-user"}).status_code == 422
        assert browser.post(path, json={**body, "studyInstanceUID": missing}).status_code == 404
    assert server.clinical_repository.get_worklist_row(missing) is None


def test_audit_insert_failure_rolls_back_launch_report_and_job():
    from sqlalchemy import event, func, select
    from backend.clinical.models import AIJobModel, AuditEventModel, ImagingLaunchSessionModel, ReportModel

    repository = server.clinical_repository
    browser = signed_in()

    def counts():
        with repository._session_factory() as session:
            return tuple(session.scalar(select(func.count()).select_from(model))
                         for model in (AIJobModel, ImagingLaunchSessionModel, ReportModel, AuditEventModel))

    def fail_insert(*_args):
        raise RuntimeError("synthetic audit failure")

    before = counts()
    study = repository.get_worklist_row(STUDY)
    event.listen(AuditEventModel, "before_insert", fail_insert)
    try:
        for path, body in [
            (LAUNCH, {"studyInstanceUID": STUDY}),
            ("/api/reports/draft", DRAFT),
            ("/api/ai/jobs", {"studyInstanceUID": STUDY, "kind": "triage", "modelId": "synthetic",
                              "modelVersion": "1", "inputHash": "synthetic", "workflowMode": "shadow"}),
        ]:
            with pytest.raises(RuntimeError, match="synthetic audit failure"):
                browser.post(path, json=body)
    finally:
        event.remove(AuditEventModel, "before_insert", fail_insert)
    assert counts() == before
    assert repository.get_worklist_row(STUDY) == study


def test_report_edits_preserve_links_reject_stale_writes_and_keep_final_history():
    browser = signed_in()
    route = "/api/reports/draft"
    links = {"derivedObjectRefs": ["synthetic-sr"], "aiContributionRefs": ["job"], "diagnosticReportId": "external"}
    initial = browser.post(route, json={**DRAFT, **links}).json()
    report_id = initial["reportId"]
    edit = {**DRAFT, "reportId": report_id, "expectedUpdatedAt": initial["updatedAt"]}
    updated = browser.post(route, json={**edit, "impression": "Second version"}).json()
    assert updated["impression"] == "Second version"
    assert all(updated[key] == value for key, value in links.items())
    assert updated["updatedAt"] != initial["updatedAt"]

    repository = server.clinical_repository
    before = len(repository.list_audit_events(STUDY))
    assert browser.post(route, json=edit).status_code == 409
    assert browser.post(route, json={**edit, "reportId": "missing"}).status_code == 409
    assert len(repository.list_audit_events(STUDY)) == before
    assert repository.get_study_workspace(STUDY).reports[0].impression == "Second version"

    final = browser.post(route, json={**edit, "expectedUpdatedAt": updated["updatedAt"],
                                     "status": "final", "aiContributionRefs": []}).json()
    assert final["status"] == "final" and final["aiContributionRefs"] == []
    assert browser.post(route, json={**DRAFT, "reportId": report_id}).status_code == 409
    assert browser.post(route, json=DRAFT).json()["reportId"] != report_id
    reports = repository.get_study_workspace(STUDY).reports
    assert next(report for report in reports if report.report_id == report_id).status == "final"


def test_report_flush_detects_a_racing_update():
    from sqlalchemy.orm.exc import StaleDataError
    from backend.clinical.models import ReportModel

    browser = signed_in()
    route = "/api/reports/draft"
    report_id = browser.post(route, json=DRAFT).json()["reportId"]
    with server.clinical_repository._session_factory() as session:
        stale = session.get(ReportModel, report_id)
        assert browser.post(route, json={**DRAFT, "reportId": report_id, "impression": "Newer"}).is_success
        stale.impression = "Older"
        with pytest.raises(StaleDataError):
            session.commit()
