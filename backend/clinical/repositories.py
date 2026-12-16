from __future__ import annotations

from uuid import uuid4

from sqlalchemy import select, update

from .contracts import (
    AIJobCreateRequest,
    AIJobRecord,
    AIJobStatus,
    AuditEvent,
    DerivedDicomObject,
    DerivedResultRecord,
    LaunchSessionRecord,
    LocalImagingImportedStudy,
    ReportDraftRequest,
    ReportRecord,
    ReportStatus,
    StudyWorkspace,
    WorklistRow,
    parse_iso_z,
    to_iso_z,
    utc_now,
)
from .db import Base, create_session_factory, create_sqlalchemy_engine
from .models import (
    AIJobModel,
    AuditEventModel,
    ClinicalTaskModel,
    DerivedResultModel,
    GovernanceDecisionModel,
    ImagingLaunchSessionModel,
    LocalImportHistoryModel,
    ModelRegistryModel,
    ReportModel,
    StudyModel,
)


class StudyNotFound(LookupError):
    """The clinical operation requires a registered study."""


class ReportConflict(ValueError):
    """An existing report is unavailable for this edit."""


class ClinicalRepository:
    def __init__(self, database_url: str) -> None:
        self._engine = create_sqlalchemy_engine(database_url)
        self._session_factory = create_session_factory(self._engine)

    def initialize(self) -> None:
        Base.metadata.create_all(self._engine)
        self._seed_if_empty()

    def list_worklist(self) -> list[WorklistRow]:
        with self._session_factory() as session:
            rows = session.scalars(select(StudyModel)).all()
            return [self._to_worklist_row(row) for row in rows]

    def get_worklist_row(self, study_uid: str) -> WorklistRow | None:
        with self._session_factory() as session:
            row = session.get(StudyModel, study_uid)
            return self._to_worklist_row(row) if row else None

    def local_archive_refs(self, study_uid: str | None) -> list[tuple[str, str]]:
        history = LocalImportHistoryModel
        query = (
            select(StudyModel.study_instance_uid, StudyModel.archive_ref, history.archive_ref)
            .outerjoin(history, history.study_instance_uid == StudyModel.study_instance_uid)
            .where(StudyModel.source_of_truth == "local-import")
            .order_by(history.superseded_at.desc())
        )
        if study_uid is not None:
            query = query.where(StudyModel.study_instance_uid == study_uid)
        with self._session_factory() as session:
            rows = session.execute(query).all()
        archives = list(dict.fromkeys((uid, ref) for uid, ref, _ in rows))
        archives.extend((uid, previous) for uid, _, previous in rows if previous)
        return archives

    def register_local_imported_studies(
        self, studies: list[LocalImagingImportedStudy], events: list[AuditEvent],
    ) -> bool:
        if not studies:
            return True
        with self._session_factory.begin() as session:
            uids = [study.study_instance_uid for study in studies]
            existing = {
                row.study_instance_uid: row
                for row in session.scalars(select(StudyModel).where(StudyModel.study_instance_uid.in_(uids)))
            }
            if any(row.source_of_truth != "local-import" for row in existing.values()):
                return False

            now = utc_now()
            for study in studies:
                model = existing.get(study.study_instance_uid)
                if model is None:
                    model = StudyModel(
                        study_instance_uid=study.study_instance_uid,
                        created_at=now,
                        patient_ref="Patient/local-import",
                        encounter_ref="Encounter/local-import",
                        source_of_truth="local-import",
                    )
                    session.add(model)
                else:
                    session.add(LocalImportHistoryModel(
                        study_instance_uid=study.study_instance_uid,
                        archive_ref=model.archive_ref,
                        superseded_at=now,
                    ))
                model.accession_number = study.accession_number
                model.modality = study.modality
                # A batch count would misstate the size of an accumulated study.
                model.description = study.description.partition(" (")[0] if study.study_instance_uid in existing else study.description
                model.archive_ref = study.archive_ref
                model.last_updated_at = now
            session.add_all(self._audit_model(event) for event in events)
        return True

    def create_launch_session(
        self,
        *,
        context,
        event: AuditEvent,
        signature: str,
    ) -> str:
        with self._session_factory.begin() as session:
            study = self._require_study(session, context.study_instance_uid)
            launch_token = f"launch-{uuid4()}"
            session.add(
                ImagingLaunchSessionModel(
                    launch_token=launch_token,
                    study_instance_uid=study.study_instance_uid,
                    actor_user_id=event.actor_user_id,
                    actor_role=event.actor_role,
                    signature=signature,
                    context_json=context.model_dump(by_alias=True),
                    expires_at=parse_iso_z(context.expires_at),
                    created_at=utc_now(),
                )
            )
            session.add(self._audit_model(event))
            return launch_token

    def get_launch_session(self, launch_token: str) -> LaunchSessionRecord | None:
        with self._session_factory() as session:
            model = session.get(ImagingLaunchSessionModel, launch_token)
            if model is None:
                return None

            return LaunchSessionRecord(
                launch_token=model.launch_token,
                context=model.context_json,
                signature=model.signature,
                actor_user_id=model.actor_user_id,
                actor_role=model.actor_role,
                expires_at=to_iso_z(model.expires_at),
                created_at=to_iso_z(model.created_at),
                resolved_at=to_iso_z(model.resolved_at) if model.resolved_at else None,
            )

    def record_launch_resolution(self, launch_token: str, event: AuditEvent) -> None:
        with self._session_factory.begin() as session:
            session.execute(
                update(ImagingLaunchSessionModel)
                .where(ImagingLaunchSessionModel.launch_token == launch_token)
                .values(resolved_at=utc_now())
            )
            session.add(self._audit_model(event))

    def save_report(
        self,
        request: ReportDraftRequest,
        *,
        event: AuditEvent,
    ) -> ReportRecord:
        with self._session_factory.begin() as session:
            model = session.get(ReportModel, request.report_id) if request.report_id else None
            if request.report_id is not None or request.expected_updated_at is not None:
                if model is None or model.study_instance_uid != request.study_instance_uid:
                    raise ReportConflict()
                if model.status in {ReportStatus.FINAL, ReportStatus.AMENDED}:
                    raise ReportConflict()
                if request.expected_updated_at is not None and request.expected_updated_at != to_iso_z(model.updated_at):
                    raise ReportConflict()
            study = self._require_study(session, request.study_instance_uid)
            now = utc_now()
            request_status = self._enum_value(request.status)

            if model is None:
                model = ReportModel(
                    report_id=event.resource_id,
                    study_instance_uid=study.study_instance_uid,
                    created_at=now,
                )
                session.add(model)

            if "diagnostic_report_id" in request.model_fields_set:
                model.diagnostic_report_id = request.diagnostic_report_id
            model.status = request_status
            model.author_user_id = event.actor_user_id
            model.findings_summary = request.findings_summary
            model.impression = request.impression
            if "derived_object_refs" in request.model_fields_set:
                model.derived_object_refs = request.derived_object_refs
            if "ai_contribution_refs" in request.model_fields_set:
                model.ai_contribution_refs = request.ai_contribution_refs
            model.updated_at = now

            study_status = (
                ReportStatus.DRAFTED.value
                if request_status == ReportStatus.DRAFT.value
                else request_status
            )
            study.status = study_status
            study.workflow_status = study_status
            study.review_status = study_status
            study.last_updated_at = now

            session.add(self._audit_model(event))
            return self._to_report_record(model)

    def create_ai_job(
        self,
        request: AIJobCreateRequest,
        *,
        event: AuditEvent,
    ) -> AIJobRecord:
        with self._session_factory.begin() as session:
            study = self._require_study(session, request.study_instance_uid)
            now = utc_now()
            model = AIJobModel(
                job_id=event.resource_id,
                study_instance_uid=study.study_instance_uid,
                series_instance_uid=request.series_instance_uid,
                kind=self._enum_value(request.kind),
                workflow_mode=self._enum_value(request.workflow_mode),
                model_id=request.model_id,
                model_version=request.model_version,
                input_hash=request.input_hash,
                requested_by=event.actor_user_id,
                status=AIJobStatus.QUEUED.value,
                output_refs=request.output_refs,
                created_at=now,
            )
            study.last_updated_at = now
            session.add(model)
            session.add(self._audit_model(event))
            return self._to_ai_job_record(model)

    def store_derived_results(self, objects: list[DerivedDicomObject], events: list[AuditEvent]) -> None:
        with self._session_factory.begin() as session:
            now = utc_now()
            for obj, event in zip(objects, events, strict=True):
                study = self._require_study(session, obj.study_instance_uid)
                study.last_updated_at = now
                session.add(DerivedResultModel(
                    id=f"derived-{uuid4()}",
                    study_instance_uid=study.study_instance_uid,
                    series_instance_uid=obj.series_instance_uid,
                    sop_instance_uid=obj.sop_instance_uid,
                    object_type=obj.object_type,
                    storage_class=obj.storage_class,
                    content_type=obj.content_type,
                    payload_ref=obj.payload_ref,
                    metadata_json=obj.metadata,
                    created_at=now,
                ))
                session.add(self._audit_model(event))

    @staticmethod
    def _audit_model(event: AuditEvent) -> AuditEventModel:
        return AuditEventModel(
            **event.model_dump(exclude={"occurred_at"}),
            occurred_at=parse_iso_z(event.occurred_at),
        )

    def add_audit_event(self, event: AuditEvent) -> None:
        with self._session_factory.begin() as session:
            if event.study_instance_uid:
                self._require_study(session, event.study_instance_uid)
            session.add(self._audit_model(event))

    def list_audit_events(self, study_uid: str) -> list[AuditEvent]:
        with self._session_factory() as session:
            rows = session.scalars(
                select(AuditEventModel)
                .where(AuditEventModel.study_instance_uid == study_uid)
                .order_by(AuditEventModel.occurred_at.desc())
            ).all()
            return [self._to_audit_event(row) for row in rows]

    def get_study_workspace(self, study_uid: str) -> StudyWorkspace:
        with self._session_factory() as session:
            study = session.get(StudyModel, study_uid)
            reports = session.scalars(
                select(ReportModel)
                .where(ReportModel.study_instance_uid == study_uid)
                .order_by(ReportModel.updated_at.desc())
            ).all()
            ai_jobs = session.scalars(
                select(AIJobModel)
                .where(AIJobModel.study_instance_uid == study_uid)
                .order_by(AIJobModel.created_at.desc())
            ).all()
            derived_results = session.scalars(
                select(DerivedResultModel)
                .where(DerivedResultModel.study_instance_uid == study_uid)
                .order_by(DerivedResultModel.created_at.desc())
            ).all()
            audit = session.scalars(
                select(AuditEventModel)
                .where(AuditEventModel.study_instance_uid == study_uid)
                .order_by(AuditEventModel.occurred_at.desc())
            ).all()
            return StudyWorkspace(
                worklist_row=self._to_worklist_row(study) if study else None,
                reports=[self._to_report_record(report) for report in reports],
                ai_jobs=[self._to_ai_job_record(job) for job in ai_jobs],
                derived_results=[
                    self._to_derived_result_record(result) for result in derived_results
                ],
                audit=[self._to_audit_event(event) for event in audit],
            )

    def _seed_if_empty(self) -> None:
        with self._session_factory() as session:
            existing = session.scalar(select(StudyModel.study_instance_uid).limit(1))
            if existing:
                return

            now = utc_now()
            session.add_all(
                [
                    StudyModel(
                        study_instance_uid="1.2.840.113619.2.55.3.604688123.1234.1700000001.101",
                        accession_number="ACC-CT-24001",
                        patient_ref="Patient/example-ct-01",
                        modality="CT",
                        description="Chest CT with contrast",
                        status=ReportStatus.NEW.value,
                        archive_ref="orthanc://default",
                        encounter_ref="Encounter/example-enc-01",
                        prior_study_uids=["1.2.840.113619.2.55.3.604688123.1234.1699999000.100"],
                        triage_score=0.23,
                        workflow_status=ReportStatus.NEW.value,
                        review_status=ReportStatus.NEW.value,
                        last_updated_at=now,
                        created_at=now,
                    ),
                    StudyModel(
                        study_instance_uid="1.2.840.113619.2.55.3.604688123.1234.1700000002.201",
                        accession_number="ACC-MR-24017",
                        patient_ref="Patient/example-mr-02",
                        modality="MR",
                        description="Brain MRI follow-up",
                        status=ReportStatus.IN_REVIEW.value,
                        archive_ref="orthanc://default",
                        encounter_ref="Encounter/example-enc-02",
                        prior_study_uids=["1.2.840.113619.2.55.3.604688123.1234.1699997000.150"],
                        triage_score=0.81,
                        workflow_status=ReportStatus.IN_REVIEW.value,
                        review_status=ReportStatus.IN_REVIEW.value,
                        last_updated_at=now,
                        created_at=now,
                    ),
                ]
            )
            session.add(
                ModelRegistryModel(
                    model_id="triage-model",
                    version="1.0.0",
                    intended_use="Shadow-mode prioritization research and internal validation.",
                    workflow_modes=["shadow", "assistive"],
                    validation_evidence=["validation-packet/pending"],
                    rollback_criteria="Disable model if false-negative review exceeds clinical threshold.",
                    active=True,
                    created_at=now,
                    updated_at=now,
                )
            )
            session.add(
                GovernanceDecisionModel(
                    id=f"gov-{uuid4()}",
                    model_id="triage-model",
                    decision_type="initial_enablement",
                    status="shadow_only",
                    rationale="Default posture remains shadow mode until clinical validation is complete.",
                    approved_by="governance-board",
                    evidence_ref="validation-packet/pending",
                    created_at=now,
                    updated_at=now,
                )
            )
            session.add(
                ClinicalTaskModel(
                    id=f"task-{uuid4()}",
                    study_instance_uid="1.2.840.113619.2.55.3.604688123.1234.1700000002.201",
                    task_type="peer_review",
                    status="open",
                    owner_user_id="demo-radiologist",
                    payload_json={"reason": "high triage score requires structured review"},
                    created_at=now,
                    updated_at=now,
                )
            )
            session.commit()

    @staticmethod
    def _require_study(session, study_uid: str) -> StudyModel:
        study = session.get(StudyModel, study_uid)
        if study is None:
            raise StudyNotFound()
        return study

    @staticmethod
    def _to_worklist_row(model: StudyModel) -> WorklistRow:
        return WorklistRow(
            viewer_supported=model.source_of_truth != "local-import",
            study_instance_uid=model.study_instance_uid,
            accession_number=model.accession_number,
            patient_ref=model.patient_ref,
            modality=model.modality,
            description=model.description,
            status=model.status,
            archive_ref=model.archive_ref,
            encounter_ref=model.encounter_ref,
            prior_study_uids=model.prior_study_uids or [],
            triage_score=model.triage_score,
            last_updated_at=to_iso_z(model.last_updated_at),
        )

    @staticmethod
    def _to_report_record(model: ReportModel) -> ReportRecord:
        return ReportRecord(
            report_id=model.report_id,
            study_instance_uid=model.study_instance_uid,
            diagnostic_report_id=model.diagnostic_report_id,
            status=model.status,
            author_user_id=model.author_user_id,
            reviewer_user_id=model.reviewer_user_id,
            findings_summary=model.findings_summary,
            impression=model.impression,
            derived_object_refs=model.derived_object_refs or [],
            ai_contribution_refs=model.ai_contribution_refs or [],
            created_at=to_iso_z(model.created_at),
            updated_at=to_iso_z(model.updated_at),
        )

    @staticmethod
    def _to_ai_job_record(model: AIJobModel) -> AIJobRecord:
        return AIJobRecord(
            job_id=model.job_id,
            kind=model.kind,
            workflow_mode=model.workflow_mode,
            study_instance_uid=model.study_instance_uid,
            series_instance_uid=model.series_instance_uid,
            model_id=model.model_id,
            model_version=model.model_version,
            input_hash=model.input_hash,
            requested_by=model.requested_by,
            status=model.status,
            output_refs=model.output_refs or [],
            reviewer_decision=model.reviewer_decision,
            created_at=to_iso_z(model.created_at),
        )

    @staticmethod
    def _to_derived_result_record(model: DerivedResultModel) -> DerivedResultRecord:
        return DerivedResultRecord(
            id=model.id,
            study_instance_uid=model.study_instance_uid,
            series_instance_uid=model.series_instance_uid,
            sop_instance_uid=model.sop_instance_uid,
            object_type=model.object_type,
            storage_class=model.storage_class,
            content_type=model.content_type,
            payload_ref=model.payload_ref,
            metadata=model.metadata_json or {},
            created_at=to_iso_z(model.created_at),
        )

    @staticmethod
    def _to_audit_event(model: AuditEventModel) -> AuditEvent:
        return AuditEvent(
            event_id=model.event_id,
            occurred_at=to_iso_z(model.occurred_at),
            actor_user_id=model.actor_user_id,
            actor_role=model.actor_role,
            action=model.action,
            patient_ref=model.patient_ref,
            study_instance_uid=model.study_instance_uid,
            resource_type=model.resource_type,
            resource_id=model.resource_id,
            trace_id=model.trace_id,
            source_ip=model.source_ip,
            outcome=model.outcome,
        )

    @staticmethod
    def _enum_value(value) -> str:
        return value.value if hasattr(value, "value") else str(value)
