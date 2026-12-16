from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from .contracts import utc_now
from .db import Base


class AICredentialModel(Base):
    __tablename__ = "ai_credentials"
    owner: Mapped[str] = mapped_column(String(128), primary_key=True)
    provider: Mapped[str] = mapped_column(String(32), primary_key=True)
    ciphertext: Mapped[str] = mapped_column(Text)


class AIResearchPreferenceModel(Base):
    __tablename__ = "ai_research_preferences"
    owner: Mapped[str] = mapped_column(String(128), primary_key=True)
    provider: Mapped[str] = mapped_column(String(32))
    model_id: Mapped[str] = mapped_column(String(241))


class AIResearchGenerationModel(Base):
    __tablename__ = "ai_research_generations"
    id: Mapped[str] = mapped_column(String(256), primary_key=True)
    session_id: Mapped[str] = mapped_column(String(128), index=True)
    provider: Mapped[str] = mapped_column(String(32))
    model_id: Mapped[str] = mapped_column(String(241))
    recorded_at: Mapped[str] = mapped_column(String(64))


class AIJevReviewModel(Base):
    __tablename__ = "ai_jev_reviews"
    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    owner: Mapped[str] = mapped_column(String(128), index=True)
    session_id: Mapped[str] = mapped_column(String(128), index=True)
    tool_id: Mapped[str] = mapped_column(String(128))
    context_version: Mapped[int] = mapped_column()
    source_hash: Mapped[str] = mapped_column(String(64))
    run_id: Mapped[str] = mapped_column(String(80))
    preview_ref: Mapped[str | None] = mapped_column(String(100), nullable=True)
    preview_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(32))
    selection: Mapped[list | None] = mapped_column(JSON, nullable=True)
    confirmation: Mapped[str | None] = mapped_column(String(32), nullable=True)
    generation: Mapped[int] = mapped_column(default=1)
    deleting: Mapped[bool] = mapped_column(Boolean, default=False)
    progress_json: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[str] = mapped_column(String(64))
    updated_at: Mapped[str] = mapped_column(String(64))
    reason: Mapped[str | None] = mapped_column(String(64), nullable=True)


class AIJevOperationModel(Base):
    __tablename__ = "ai_jev_operations"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    owner: Mapped[str] = mapped_column(String(128), index=True)
    operation: Mapped[str] = mapped_column(String(16))
    idempotency_key: Mapped[str] = mapped_column(String(80))
    request_hash: Mapped[str] = mapped_column(String(64))
    review_id: Mapped[str] = mapped_column(String(128), index=True)


class AILiveSessionModel(Base):
    __tablename__ = "ai_live_sessions"
    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    owner: Mapped[str] = mapped_column(String(128), index=True)
    created_at: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(32))
    model_id: Mapped[str] = mapped_column(String(128))
    context_version: Mapped[int] = mapped_column(default=1)
    context_json: Mapped[dict] = mapped_column(JSON, default=dict)
    attestation: Mapped[str | None] = mapped_column(String(32), nullable=True)
    sequence: Mapped[int] = mapped_column(default=0)


class AITextSessionModel(Base):
    """Additive transport marker; existing live sessions need no migration."""
    __tablename__ = "ai_text_sessions"
    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    provider: Mapped[str] = mapped_column(String(32))


class AILiveEventModel(Base):
    __tablename__ = "ai_live_events"
    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    session_id: Mapped[str] = mapped_column(String(128), index=True)
    sequence: Mapped[int] = mapped_column(index=True)
    event_json: Mapped[dict] = mapped_column(JSON)


class AILiveToolModel(Base):
    __tablename__ = "ai_live_tools"
    id: Mapped[str] = mapped_column(String(256), primary_key=True)
    session_id: Mapped[str] = mapped_column(String(128), index=True)
    provider_id: Mapped[str] = mapped_column(String(128))
    name: Mapped[str] = mapped_column(String(128))
    arguments: Mapped[dict] = mapped_column(JSON)
    context_version: Mapped[int] = mapped_column()
    status: Mapped[str] = mapped_column(String(32))
    requires_approval: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[str] = mapped_column(String(64))
    expires_at: Mapped[str] = mapped_column(String(64))
    result_json: Mapped[dict | None] = mapped_column(JSON, nullable=True)


class StudyModel(Base):
    __tablename__ = "clinical_studies"

    study_instance_uid: Mapped[str] = mapped_column(String(255), primary_key=True)
    accession_number: Mapped[str] = mapped_column(String(64), index=True)
    patient_ref: Mapped[str] = mapped_column(String(255), index=True)
    modality: Mapped[str] = mapped_column(String(32))
    description: Mapped[str] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(64), default="new")
    archive_ref: Mapped[str] = mapped_column(String(255))
    encounter_ref: Mapped[str | None] = mapped_column(String(255), nullable=True)
    prior_study_uids: Mapped[list[str]] = mapped_column(JSON, default=list)
    triage_score: Mapped[float | None] = mapped_column(Float, nullable=True)
    workflow_status: Mapped[str] = mapped_column(String(64), default="new")
    review_status: Mapped[str] = mapped_column(String(64), default="new")
    source_of_truth: Mapped[str] = mapped_column(String(64), default="dicomweb")
    last_updated_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)

    reports: Mapped[list["ReportModel"]] = relationship(back_populates="study")
    ai_jobs: Mapped[list["AIJobModel"]] = relationship(back_populates="study")
    derived_results: Mapped[list["DerivedResultModel"]] = relationship(back_populates="study")
    audit_events: Mapped[list["AuditEventModel"]] = relationship(back_populates="study")
    clinical_tasks: Mapped[list["ClinicalTaskModel"]] = relationship(back_populates="study")
    launch_sessions: Mapped[list["ImagingLaunchSessionModel"]] = relationship(
        back_populates="study"
    )


class LocalImportHistoryModel(Base):
    """Previous registered batches that may contain other instances of a study."""

    __tablename__ = "clinical_local_import_history"

    archive_ref: Mapped[str] = mapped_column(String(255), primary_key=True)
    study_instance_uid: Mapped[str] = mapped_column(ForeignKey("clinical_studies.study_instance_uid"), index=True)
    superseded_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)


class ReportModel(Base):
    __tablename__ = "clinical_reports"

    report_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    study_instance_uid: Mapped[str] = mapped_column(
        ForeignKey("clinical_studies.study_instance_uid"),
        index=True,
    )
    diagnostic_report_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    status: Mapped[str] = mapped_column(String(64), default="draft")
    author_user_id: Mapped[str] = mapped_column(String(128))
    reviewer_user_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    findings_summary: Mapped[str] = mapped_column(Text)
    impression: Mapped[str] = mapped_column(Text)
    derived_object_refs: Mapped[list[str]] = mapped_column(JSON, default=list)
    ai_contribution_refs: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now, onupdate=utc_now)

    # Match the version read in this transaction even if another writer races the flush.
    __mapper_args__ = {"version_id_col": updated_at, "version_id_generator": False}

    study: Mapped[StudyModel] = relationship(back_populates="reports")


class AIJobModel(Base):
    __tablename__ = "clinical_ai_jobs"

    job_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    study_instance_uid: Mapped[str] = mapped_column(
        ForeignKey("clinical_studies.study_instance_uid"),
        index=True,
    )
    series_instance_uid: Mapped[str | None] = mapped_column(String(255), nullable=True)
    kind: Mapped[str] = mapped_column(String(64))
    workflow_mode: Mapped[str] = mapped_column(String(64))
    model_id: Mapped[str] = mapped_column(String(128))
    model_version: Mapped[str] = mapped_column(String(64))
    input_hash: Mapped[str] = mapped_column(String(255))
    requested_by: Mapped[str] = mapped_column(String(128))
    status: Mapped[str] = mapped_column(String(64), default="queued")
    reviewer_decision: Mapped[str | None] = mapped_column(String(64), nullable=True)
    output_refs: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)

    study: Mapped[StudyModel] = relationship(back_populates="ai_jobs")


class DerivedResultModel(Base):
    __tablename__ = "clinical_derived_results"

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    study_instance_uid: Mapped[str] = mapped_column(
        ForeignKey("clinical_studies.study_instance_uid"),
        index=True,
    )
    series_instance_uid: Mapped[str | None] = mapped_column(String(255), nullable=True)
    sop_instance_uid: Mapped[str | None] = mapped_column(String(255), nullable=True)
    object_type: Mapped[str] = mapped_column(String(64))
    storage_class: Mapped[str] = mapped_column(String(64))
    content_type: Mapped[str] = mapped_column(String(128), default="application/dicom")
    payload_ref: Mapped[str | None] = mapped_column(String(255), nullable=True)
    metadata_json: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)

    study: Mapped[StudyModel] = relationship(back_populates="derived_results")


class ImagingLaunchSessionModel(Base):
    __tablename__ = "clinical_launch_sessions"

    launch_token: Mapped[str] = mapped_column(String(128), primary_key=True)
    study_instance_uid: Mapped[str] = mapped_column(
        ForeignKey("clinical_studies.study_instance_uid"),
        index=True,
    )
    actor_user_id: Mapped[str] = mapped_column(String(128))
    actor_role: Mapped[str] = mapped_column(String(128))
    signature: Mapped[str] = mapped_column(String(255))
    context_json: Mapped[dict] = mapped_column(JSON, default=dict)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)

    study: Mapped[StudyModel] = relationship(back_populates="launch_sessions")


class AuditEventModel(Base):
    __tablename__ = "clinical_audit_events"

    event_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    study_instance_uid: Mapped[str | None] = mapped_column(
        ForeignKey("clinical_studies.study_instance_uid"),
        index=True,
        nullable=True,
    )
    occurred_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)
    actor_user_id: Mapped[str] = mapped_column(String(128), index=True)
    actor_role: Mapped[str] = mapped_column(String(128))
    action: Mapped[str] = mapped_column(String(64))
    patient_ref: Mapped[str | None] = mapped_column(String(255), nullable=True)
    resource_type: Mapped[str] = mapped_column(String(64))
    resource_id: Mapped[str] = mapped_column(String(255))
    trace_id: Mapped[str] = mapped_column(String(128), index=True)
    source_ip: Mapped[str] = mapped_column(String(128))
    outcome: Mapped[str] = mapped_column(String(64))

    study: Mapped[StudyModel | None] = relationship(back_populates="audit_events")


class ClinicalTaskModel(Base):
    __tablename__ = "clinical_tasks"

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    study_instance_uid: Mapped[str] = mapped_column(
        ForeignKey("clinical_studies.study_instance_uid"),
        index=True,
    )
    task_type: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(64))
    owner_user_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    payload_json: Mapped[dict] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now, onupdate=utc_now)

    study: Mapped[StudyModel] = relationship(back_populates="clinical_tasks")


class ModelRegistryModel(Base):
    __tablename__ = "clinical_model_registry"

    model_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    version: Mapped[str] = mapped_column(String(64))
    intended_use: Mapped[str] = mapped_column(Text)
    workflow_modes: Mapped[list[str]] = mapped_column(JSON, default=list)
    validation_evidence: Mapped[list[str]] = mapped_column(JSON, default=list)
    rollback_criteria: Mapped[str | None] = mapped_column(Text, nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now, onupdate=utc_now)

    governance_decisions: Mapped[list["GovernanceDecisionModel"]] = relationship(back_populates="model")


class GovernanceDecisionModel(Base):
    __tablename__ = "clinical_governance_decisions"

    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    model_id: Mapped[str | None] = mapped_column(
        ForeignKey("clinical_model_registry.model_id"),
        nullable=True,
    )
    decision_type: Mapped[str] = mapped_column(String(64))
    status: Mapped[str] = mapped_column(String(64))
    rationale: Mapped[str] = mapped_column(Text)
    approved_by: Mapped[str | None] = mapped_column(String(128), nullable=True)
    evidence_ref: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now)
    updated_at: Mapped[datetime] = mapped_column(DateTime, default=utc_now, onupdate=utc_now)

    model: Mapped[ModelRegistryModel | None] = relationship(back_populates="governance_decisions")


class AIExplorationModel(Base):
    __tablename__ = 'ai_explorations'
    id: Mapped[str] = mapped_column(String(128), primary_key=True)
    owner: Mapped[str] = mapped_column(String(128), index=True)
    session_id: Mapped[str] = mapped_column(ForeignKey('ai_live_sessions.id'), index=True)
    status: Mapped[str] = mapped_column(String(32))
    payload_json: Mapped[dict] = mapped_column(JSON)
