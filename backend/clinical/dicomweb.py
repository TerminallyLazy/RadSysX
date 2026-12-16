from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from typing import Any, BinaryIO, Protocol
from uuid import uuid4

import httpx
import pydicom
from fastapi import HTTPException
from pydicom.uid import UID

from .config import ClinicalPlatformSettings
from .contracts import (
    DerivedDicomObject,
    DerivedResultStowRequest,
    SeriesMetadata,
    StudyMetadata,
    StudyQuery,
    StudySearchPage,
)

ALLOWED_STOW_CONTENT_TYPES = {"application/dicom"}


def normalize_dicom_stow_content_type(value: str) -> str:
    normalized = str(value or "").strip().lower()
    if normalized in ALLOWED_STOW_CONTENT_TYPES:
        return normalized
    raise ValueError("Unsupported DICOM STOW contentType. Expected application/dicom.")


class DICOMwebAdapter(Protocol):
    async def search_studies(self, query: StudyQuery) -> StudySearchPage: ...

    async def get_study_metadata(self, study_uid: str) -> StudyMetadata: ...

    async def get_series_metadata(self, study_uid: str, series_uid: str) -> SeriesMetadata: ...

    async def get_wado_rs_uri(self, study_uid: str, series_uid: str | None = None) -> str: ...

    async def store_uploaded_instances(
        self, request: DerivedResultStowRequest, files: list[BinaryIO],
    ) -> tuple[list[DerivedDicomObject], list[str]]: ...


class OrthancDICOMwebAdapter:
    def __init__(self, settings: ClinicalPlatformSettings) -> None:
        self._settings = settings

    async def search_studies(self, query: StudyQuery) -> StudySearchPage:
        if not self._settings.orthanc_base_url:
            return StudySearchPage(items=[], total=0)

        params: dict[str, str | int] = {"limit": query.limit}
        if query.study_instance_uid:
            params["StudyInstanceUID"] = query.study_instance_uid
        if query.accession_number:
            params["AccessionNumber"] = query.accession_number
        if query.modality:
            params["ModalitiesInStudy"] = query.modality

        async with self._client() as client:
            response = await client.get("/studies", params=params)
            response.raise_for_status()
            payload = response.json()

        items = [
            StudyMetadata(
                study_instance_uid=item.get("0020000D", {}).get("Value", ["unknown"])[0],
                patient_ref=item.get("00100020", {}).get("Value", ["unknown"])[0],
                accession_number=item.get("00080050", {}).get("Value", [None])[0],
                modality=item.get("00080061", {}).get("Value", ["OT"])[0],
                description=item.get("00081030", {}).get("Value", ["Untitled study"])[0],
                study_date=item.get("00080020", {}).get("Value", [""])[0],
                archive_ref=self._settings.orthanc_base_url,
            )
            for item in payload
        ]
        return StudySearchPage(items=items, total=len(items))

    async def get_study_metadata(self, study_uid: str) -> StudyMetadata:
        if not self._settings.orthanc_base_url:
            wado_rs = await self.get_wado_rs_uri(study_uid)
            return StudyMetadata(
                study_instance_uid=study_uid,
                patient_ref="external",
                modality="OT",
                description="External DICOMweb study",
                study_date="",
                archive_ref=wado_rs,
            )

        async with self._client() as client:
            response = await client.get("/studies", params={"StudyInstanceUID": study_uid, "limit": 1})
            response.raise_for_status()
            payload = response.json()

        if not payload:
            return StudyMetadata(
                study_instance_uid=study_uid,
                patient_ref="external",
                modality="OT",
                description="External DICOMweb study",
                study_date="",
                archive_ref=await self.get_wado_rs_uri(study_uid),
            )

        item = payload[0]
        return StudyMetadata(
            study_instance_uid=self._tag_value(item, "0020000D", study_uid),
            patient_ref=self._tag_value(item, "00100020", "external"),
            accession_number=self._tag_value(item, "00080050"),
            modality=self._tag_value(item, "00080061", "OT"),
            description=self._tag_value(item, "00081030", "External DICOMweb study"),
            study_date=self._tag_value(item, "00080020", ""),
            archive_ref=await self.get_wado_rs_uri(study_uid),
        )

    async def get_series_metadata(self, study_uid: str, series_uid: str) -> SeriesMetadata:
        if not self._settings.orthanc_base_url:
            return SeriesMetadata(
                study_instance_uid=study_uid,
                series_instance_uid=series_uid,
                modality="OT",
                description="External DICOMweb series",
            )

        async with self._client() as client:
            response = await client.get(f"/studies/{study_uid}/series/{series_uid}/metadata")
            response.raise_for_status()
            payload = response.json()

        first_item = payload[0] if payload else {}
        sop_instance_uids = [
            self._tag_value(item, "00080018", "")
            for item in payload
            if self._tag_value(item, "00080018", "")
        ]
        return SeriesMetadata(
            study_instance_uid=study_uid,
            series_instance_uid=series_uid,
            modality=self._tag_value(first_item, "00080060", "OT"),
            description=self._tag_value(first_item, "0008103E", "External DICOMweb series"),
            sop_instance_uids=sop_instance_uids,
        )

    async def get_wado_rs_uri(self, study_uid: str, series_uid: str | None = None) -> str:
        base = self._settings.orthanc_base_url or "dicomweb://unconfigured"
        if series_uid:
            return f"{base}/studies/{study_uid}/series/{series_uid}"
        return f"{base}/studies/{study_uid}"

    def _inspect_instances(
        self, request: DerivedResultStowRequest, files: list[BinaryIO],
    ) -> dict[str, DerivedDicomObject]:
        storage = request.storage_class.upper()
        if storage not in {"SR", "SEG"} or request.object_type.upper() != storage:
            raise HTTPException(400, "Expected matching SR or SEG object and storage types.")
        objects = {}
        for index, stream in enumerate(files, start=1):
            try:
                ds = pydicom.dcmread(stream, stop_before_pixels=True, specific_tags=[
                    "StudyInstanceUID", "SeriesInstanceUID", "SOPClassUID", "SOPInstanceUID", "Modality",
                ])
                study, series, sop = ds.StudyInstanceUID, ds.SeriesInstanceUID, ds.SOPInstanceUID
                sop_class = UID(ds.SOPClassUID)
                matches = (
                    all(uid.is_valid for uid in (study, series, sop, sop_class))
                    and ds.file_meta.MediaStorageSOPInstanceUID == sop
                    and ds.file_meta.MediaStorageSOPClassUID == sop_class
                    and ds.Modality == storage
                    and sop_class.keyword.endswith("SRStorage" if storage == "SR" else "SegmentationStorage")
                    and study == request.study_instance_uid
                    and request.series_instance_uid in (None, series)
                    and request.sop_instance_uid in (None, sop)
                )
            except Exception:
                raise HTTPException(422, "Unable to read a derived DICOM instance.") from None
            finally:
                stream.seek(0)
            if not matches or sop in objects:
                raise HTTPException(422, "Derived DICOM identity, study or storage type mismatch.")
            objects[sop] = DerivedDicomObject(
                object_type=storage.lower(), storage_class=storage, study_instance_uid=study,
                series_instance_uid=series, sop_instance_uid=sop, content_type=request.content_type,
                payload_ref=self._build_public_instance_ref(study, series, sop),
                metadata={**request.metadata, "stowFileIndex": index, "sopClassUID": sop_class},
            )
        return objects

    async def store_uploaded_instances(
        self, request: DerivedResultStowRequest, files: list[BinaryIO],
    ) -> tuple[list[DerivedDicomObject], list[str]]:
        if not self._settings.orthanc_base_url:
            raise HTTPException(503, "DICOMweb storage is not configured.")
        objects = await asyncio.to_thread(self._inspect_instances, request, files)
        content_type = normalize_dicom_stow_content_type(request.content_type)
        boundary = f"radsysx-{uuid4().hex}"
        headers = {
            "Content-Type": f'multipart/related; type="{content_type}"; boundary={boundary}',
            "Accept": "application/dicom+json",
        }
        try:
            async with self._client() as client:
                response = await client.post(
                    f"/studies/{request.study_instance_uid}", headers=headers,
                    content=self._build_multipart_related_stream(boundary, files, content_type),
                )
                response.raise_for_status()
                payload = response.json()
            # STOW may reorder instances or accept only part of a batch.
            failed = {
                self._tag_value(item, "00081155")
                for item in payload.get("00081198", {}).get("Value", [])
            }
            confirmed = {}
            for item in payload.get("00081199", {}).get("Value", []):
                sop = self._tag_value(item, "00081155")
                if sop not in objects or sop in failed:
                    continue
                if self._tag_value(item, "00081150") == objects[sop].metadata["sopClassUID"]:
                    confirmed[sop] = item
            if not confirmed:
                raise ValueError
        except (httpx.HTTPError, ValueError, TypeError, AttributeError):
            raise HTTPException(502, "Archive did not confirm storage. Verify the archive before retrying.") from None
        warnings = []
        if len(confirmed) != len(objects):
            warnings.append(f"Archive confirmed {len(confirmed)} of {len(objects)} instances. Verify remaining instances.")
        if any("00081196" in item for item in confirmed.values()) or (response.status_code == 202 and not warnings):
            warnings.append("Archive returned a storage warning. Verify the stored instances.")
        return [obj for sop, obj in objects.items() if sop in confirmed], warnings

    def _client(self) -> httpx.AsyncClient:
        auth = None
        if self._settings.orthanc_username and self._settings.orthanc_password:
            auth = (self._settings.orthanc_username, self._settings.orthanc_password)

        return httpx.AsyncClient(
            base_url=self._settings.orthanc_base_url,
            auth=auth,
            timeout=10.0,
        )

    @staticmethod
    def _tag_value(item: dict[str, Any], tag: str, default: Any = None) -> Any:
        field = item.get(tag) if isinstance(item, dict) else None
        values = field.get("Value") if isinstance(field, dict) else None
        return values[0] if isinstance(values, list) and values else default

    async def _stream_file(
        self,
        stream: BinaryIO,
        *,
        chunk_size: int = 1024 * 1024,
    ) -> AsyncIterator[bytes]:
        while True:
            chunk = await asyncio.to_thread(stream.read, chunk_size)
            if not chunk:
                break
            yield chunk

    async def _build_multipart_related_stream(
        self,
        boundary: str,
        files: list[BinaryIO],
        content_type: str,
    ) -> AsyncIterator[bytes]:
        for stream in files:
            yield (
                f"--{boundary}\r\n"
                f"Content-Type: {content_type}\r\n\r\n"
            ).encode("utf-8")
            async for chunk in self._stream_file(stream):
                yield chunk
            yield b"\r\n"
        yield f"--{boundary}--\r\n".encode("utf-8")

    def _build_public_instance_ref(self, study_uid: str, series_uid: str, sop_uid: str) -> str:
        root = self._settings.dicomweb_wado_root or "/dicom-web"
        return f"{root}/studies/{study_uid}/series/{series_uid}/instances/{sop_uid}"
